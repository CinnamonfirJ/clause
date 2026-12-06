/**
 * TAP-02 ("Circuit Netlist Format and Evaluation Semantics", TapeOutProtocol/TAPs) — the format and
 * evaluation rules of the TapeOut processors on X Layer.
 *
 * Verified facts this module relies on (see docs/TAPE-X-INTEGRATION.md §2 for sources):
 *   - Processor ABI: `eval(uint256 id, bytes inputs) returns (bytes)` — confirmed by eth_call against the live
 *     X Layer processor 0xDd3F87Ef37e0CA4f04431eB70D8Ecb9227f4e82f (eval(1, 0x9f) → 0x01).
 *   - Netlist bytes: records with no header. NAND = 0x00 a:u24 b:u24 (7 bytes). LATCH = 0x01 d:u24.
 *     REF = 0x02 cpu:20 id:u64 nIns:u8 nOuts:u8 ins:u24×nIns. Big-endian.
 *   - Signals: 0 = constant 0, 1 = constant 1, 2+i = input i, then the outputs of each record in order.
 *     NAND/REF inputs must be earlier signals. Outputs are the LAST nOut signals.
 *   - Packing: bit i of a vector is bit (i mod 8) of byte ⌊i/8⌋ (LSB first). Short inputs read as 0,
 *     extra bytes are ignored. Outputs are exactly ⌈nOut/8⌉ bytes.
 *
 * The Clause 41-byte input is byte-addressed and unchanged; only the netlist's wire numbering is mapped
 * to TAP-02's LSB-first bit order. `evalTap02` is a Clause port of the TAP-02 reference semantics for
 * combinational (NAND-only) circuits; it is cross-checked against the live processor by
 * `npm run tap02:live` (packages/core/scripts/tap02-live-check.ts).
 */
import { keccak256 } from 'ethers';
import { bytesToHex } from './input.js';
import { CONST0, CONST1, FIRST_GATE, INPUT_BITS, type Netlist } from './netlist.js';

export const TAP02_NAND = 0x00;
export const TAP02_LATCH = 0x01;
export const TAP02_REF = 0x02;
export const TAP02_MAX_SIGNALS = 1 << 24;
export const TAP02_MAX_PINS = 1 << 16;

/** The live TapeOut processor ABI (TAP-02 §6, read-only part). */
export const TAP02_PROCESSOR_ABI = [
  'function eval(uint256 id, bytes inputs) view returns (bytes)',
  'function circuitInfo(uint256 id) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)',
  'function netlist(uint256 id) view returns (bytes)',
  'function nextId() view returns (uint256)',
] as const;

/** State-changing tape-out entry point (TAP-02 §6). Payable; the live processor also burns transistor tokens. */
export const TAP02_TAPEOUT_ABI = ['function tapeout(bytes netlist, uint32 nIn, uint32 nOut) payable returns (uint256 id)'] as const;

export class Tap02Error extends Error {}

export interface Tap02Element {
  op: number;
  ins: number[];
  cpu?: string;
  cid?: bigint;
  nOut: number;
  firstOut: number;
}

export interface Tap02Circuit {
  netlist: Uint8Array;
  nIn: number;
  nOut: number;
  /** keccak256 of the netlist bytes — what anyone can compare with `netlist(id)` on-chain. */
  netlistHash: string;
  gateCount: number;
}

/** Map a Clause netlist wire to its TAP-02 signal index. */
export function clauseWireToTap02(w: number): number {
  if (w === CONST0) return 0;
  if (w === CONST1) return 1;
  if (w < INPUT_BITS) {
    // Clause wire w = byte ⌊w/8⌋, bit (7 − w mod 8) counted from the MSB; TAP-02 input i = byte ⌊i/8⌋, bit (i mod 8) from the LSB.
    const byte = w >> 3;
    const lsbBit = 7 - (w & 7);
    return 2 + byte * 8 + lsbBit;
  }
  return w; // gate g: Clause wire FIRST_GATE + g == TAP-02 signal 2 + INPUT_BITS + g
}

function u24(n: number): number[] {
  if (n < 0 || n >= TAP02_MAX_SIGNALS) throw new Tap02Error(`signal ${n} out of u24 range`);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** Encode a Clause NAND netlist as TAP-02 netlist bytes (nIn = 328, nOut = 1, output = last signal). */
export function toTap02(net: Netlist): Tap02Circuit {
  if (FIRST_GATE !== 2 + INPUT_BITS) throw new Tap02Error('wire layout changed: FIRST_GATE must equal 2 + INPUT_BITS');
  const recs: number[][] = net.gates.map(([a, b]) => [TAP02_NAND, ...u24(clauseWireToTap02(a)), ...u24(clauseWireToTap02(b))]);
  const lastSignal = FIRST_GATE + net.gates.length - 1;
  if (net.output !== lastSignal) {
    // TAP-02 outputs are the last nOut signals: route the verdict through two inverters so it is last.
    const out = clauseWireToTap02(net.output);
    const inv = lastSignal + 1;
    recs.push([TAP02_NAND, ...u24(out), ...u24(out)]);
    recs.push([TAP02_NAND, ...u24(inv), ...u24(inv)]);
  }
  const netlist = Uint8Array.from(recs.flat());
  return { netlist, nIn: INPUT_BITS, nOut: 1, netlistHash: keccak256(netlist), gateCount: recs.length };
}

/** Parse + check well-formedness per TAP-02 §2–§3 (reference.py `decode`/`load`). */
export function decodeTap02(netlist: Uint8Array, nIn: number, nOut: number): Tap02Element[] {
  if (!(nIn >= 0 && nIn <= TAP02_MAX_PINS && nOut >= 1 && nOut <= TAP02_MAX_PINS)) throw new Tap02Error('nIn/nOut out of range');
  const els: Tap02Element[] = [];
  let p = 0;
  let next = 2 + nIn;
  const take = (n: number) => {
    if (p + n > netlist.length) throw new Tap02Error(`truncated record at byte ${p}`);
    const s = netlist.subarray(p, p + n);
    p += n;
    return s;
  };
  const rd24 = () => {
    const b = take(3);
    return (b[0] << 16) | (b[1] << 8) | b[2];
  };
  while (p < netlist.length) {
    const op = take(1)[0];
    let e: Tap02Element;
    if (op === TAP02_NAND) e = { op, ins: [rd24(), rd24()], nOut: 1, firstOut: next };
    else if (op === TAP02_LATCH) e = { op, ins: [rd24()], nOut: 1, firstOut: next };
    else if (op === TAP02_REF) {
      const cpu = bytesToHex(take(20));
      const cid = BigInt(bytesToHex(take(8)));
      const ni = take(1)[0];
      const no = take(1)[0];
      const ins = Array.from({ length: ni }, rd24);
      e = { op, ins, cpu, cid, nOut: no, firstOut: next };
    } else throw new Tap02Error(`unknown opcode 0x${op.toString(16).padStart(2, '0')} at byte ${p - 1}`);
    next += e.nOut;
    els.push(e);
  }
  const nSig = next;
  if (nSig > TAP02_MAX_SIGNALS) throw new Tap02Error('more than 2^24 signals');
  if (nSig - 2 - nIn < nOut) throw new Tap02Error('too few signals for outputs');
  for (const e of els) {
    const limit = e.op === TAP02_LATCH ? nSig : e.firstOut;
    for (const s of e.ins) if (s >= limit) throw new Tap02Error(`signal ${s} referenced before it exists`);
  }
  return els;
}

export function unpackBits(data: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i >> 3) < data.length ? (data[i >> 3] >> (i & 7)) & 1 : 0;
  return out;
}

export function packBits(bits: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 1 << (i & 7);
  return out;
}

/** One beat of a combinational TAP-02 circuit (no LATCH, no REF). Returns the packed outputs, like `eval`. */
export function evalTap02(netlist: Uint8Array | Tap02Element[], nIn: number, nOut: number, inputs: Uint8Array): Uint8Array {
  const els = netlist instanceof Uint8Array ? decodeTap02(netlist, nIn, nOut) : netlist;
  const a: number[] = [0, 1, ...unpackBits(inputs, nIn)];
  for (const e of els) {
    if (e.op === TAP02_NAND) a.push(1 - (a[e.ins[0]] & a[e.ins[1]]));
    else if (e.op === TAP02_LATCH) throw new Tap02Error('has latch: use step');
    else throw new Tap02Error('REF records need the referenced circuit: evaluate on-chain');
  }
  return packBits(a.slice(a.length - nOut));
}

/** The Clause verdict is output 0: bit 0 of byte 0. */
export function tap02Verdict(outputs: Uint8Array): 0 | 1 {
  return outputs.length > 0 && (outputs[0] & 1) === 1 ? 1 : 0;
}
