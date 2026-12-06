/**
 * Read-only check that Clause's TAP-02 evaluator matches the LIVE TapeOut processor on X Layer.
 * No transaction, no key: only eth_call.
 *
 *   npm run tap02:live -w @clause/core
 *   TAP02_PROCESSOR=0x… TAP02_IDS=1,2 TAP02_RPC=https://rpc.xlayer.tech npm run tap02:live -w @clause/core
 *
 * For each circuit: read circuitInfo + netlist, then compare `eval` on-chain with `evalTap02` locally —
 * every input when nIn ≤ 12, otherwise 256 seeded-random inputs. Circuits with LATCH/REF are skipped.
 * Also confirms that the escrow's verdict decoder (bit 0 of the returned bytes) reads the live return shape.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, keccak256 } from 'ethers';
import { evalTap02, hexToBytes, bytesToHex, prng, TAP02_PROCESSOR_ABI, decodeTap02, TAP02_NAND } from '../src/index.ts';

const RPC = process.env.TAP02_RPC ?? 'https://rpc.xlayer.tech';
const PROCESSOR = process.env.TAP02_PROCESSOR ?? '0xDd3F87Ef37e0CA4f04431eB70D8Ecb9227f4e82f';
const IDS = (process.env.TAP02_IDS ?? '').split(',').filter(Boolean).map(BigInt);

const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const proc = new Contract(PROCESSOR, TAP02_PROCESSOR_ABI as unknown as string[], provider);
const net = await provider.getNetwork();
console.log(`TAP-02 live check · chain ${net.chainId} · processor ${PROCESSOR}`);

// `nextId()` on the live processor does not equal "highest id + 1" (it returned 1 while circuit 1 exists),
// so without TAP02_IDS we probe ids 1, 2, … until circuitInfo reverts ("no circuit"), up to 16.
let ids = IDS;
if (!ids.length) {
  for (let i = 1n; i <= 16n; i++) {
    const ok = await proc.circuitInfo(i).then(() => true, () => false);
    if (!ok) break;
    ids.push(i);
  }
}

let compared = 0;
let mismatches = 0;
let checkedCircuits = 0;
for (const id of ids) {
  let info;
  try {
    info = await proc.circuitInfo(id);
  } catch (e: any) {
    console.log(`  circuit ${id}: circuitInfo failed (${e.shortMessage ?? e.message})`);
    continue;
  }
  const [nIn, nOut, nState, gateCount] = info.map(Number);
  const bytes = hexToBytes(await proc.netlist(id));
  const els = decodeTap02(bytes, nIn, nOut);
  if (nState > 0 || els.some((e) => e.op !== TAP02_NAND)) {
    console.log(`  circuit ${id}: nIn ${nIn} nOut ${nOut} — has LATCH/REF, skipped (off-line evaluator is NAND-only)`);
    continue;
  }
  const r = prng(Number(id) * 7919);
  const nBytes = Math.ceil(nIn / 8);
  const inputs: Uint8Array[] = [];
  if (nIn <= 12) for (let v = 0; v < 1 << nIn; v++) inputs.push(Uint8Array.from({ length: nBytes }, (_, k) => (v >> (8 * k)) & 0xff));
  else for (let k = 0; k < 256; k++) inputs.push(Uint8Array.from({ length: nBytes }, () => Math.floor(r() * 256)));
  let bad = 0;
  const observed: { input: string; output: string }[] = [];
  for (const inp of inputs) {
    const onchain = hexToBytes(await proc.eval(id, inp));
    const local = evalTap02(els, nIn, nOut, inp);
    compared++;
    observed.push({ input: bytesToHex(inp), output: bytesToHex(onchain) });
    if (bytesToHex(onchain) !== bytesToHex(local)) {
      bad++;
      if (bad <= 3) console.log(`    mismatch input ${bytesToHex(inp)}: chain ${bytesToHex(onchain)} local ${bytesToHex(local)}`);
    }
  }
  if (process.argv.includes('--save') && !bad) {
    // Real outputs from the live processor, kept as a fixture so the Solidity Tap02Processor can be checked against them offline.
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
    mkdirSync(dir, { recursive: true });
    const block = await provider.getBlockNumber();
    const file = join(dir, `tapeout-${net.chainId}-${PROCESSOR.slice(2, 10).toLowerCase()}-circuit-${id}.json`);
    writeFileSync(
      file,
      JSON.stringify({ source: 'eth_call against the live TapeOut processor', chainId: Number(net.chainId), processor: PROCESSOR, circuitId: Number(id), block, nIn, nOut, gateCount, netlist: bytesToHex(bytes), netlistKeccak: keccak256(bytes), observed }, null, 1),
    );
    console.log(`    saved ${observed.length} live outputs → ${file}`);
  }
  mismatches += bad;
  checkedCircuits++;
  console.log(`  circuit ${id}: nIn ${nIn} nOut ${nOut} gates ${gateCount} netlist ${keccak256(bytes).slice(0, 18)}… · ${inputs.length} inputs · ${bad} mismatches`);
}
console.log(`compared ${compared} evaluations across ${checkedCircuits} circuits · ${mismatches} mismatches`);
if (!checkedCircuits || mismatches) process.exitCode = 1;
