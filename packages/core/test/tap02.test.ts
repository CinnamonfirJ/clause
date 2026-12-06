import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clauseWireToTap02,
  decodeTap02,
  evalTap02,
  hexToBytes,
  mandatoryVectors,
  netlistFor,
  packBits,
  prng,
  randomVectors,
  simulate,
  tap02Verdict,
  Tap02Error,
  toTap02,
  unpackBits,
  verdictOf,
  CONST0,
  CONST1,
} from '../src/index.ts';

test('TAP-02 packing is LSB-first within a byte', () => {
  assert.deepEqual([...unpackBits(Uint8Array.of(0x9f), 8)], [1, 1, 1, 1, 1, 0, 0, 1]);
  assert.deepEqual([...packBits([1, 0, 0, 0, 0, 0, 0, 0, 1])], [0x01, 0x01]);
  assert.deepEqual([...unpackBits(Uint8Array.of(), 3)], [0, 0, 0], 'short input reads as 0');
});

test('Clause wires map onto TAP-02 signals (constants, LSB-first inputs, gates unchanged)', () => {
  assert.equal(clauseWireToTap02(CONST0), 0);
  assert.equal(clauseWireToTap02(CONST1), 1);
  assert.equal(clauseWireToTap02(0), 2 + 7, 'MSB of byte 0 is TAP-02 input 7');
  assert.equal(clauseWireToTap02(7), 2 + 0, 'LSB of byte 0 is TAP-02 input 0');
  assert.equal(clauseWireToTap02(8 * 28 + 7), 2 + 8 * 28, 'statusOK LSB');
  assert.equal(clauseWireToTap02(330), 330);
});

for (const t of ['E', 'B'] as const) {
  test(`Template ${t}: TAP-02 netlist is well-formed and its output is the last signal`, () => {
    const c = toTap02(netlistFor(t));
    assert.equal(c.nIn, 328);
    assert.equal(c.nOut, 1);
    assert.equal(c.netlist.length % 7, 0, 'NAND records only');
    const els = decodeTap02(c.netlist, c.nIn, c.nOut);
    assert.equal(els.length, c.gateCount);
    assert.match(c.netlistHash, /^0x[0-9a-f]{64}$/);
  });

  test(`Template ${t}: TAP-02 evaluation == reference model on every PRD vector + 10,000 random`, () => {
    const c = toTap02(netlistFor(t));
    const els = decodeTap02(c.netlist, c.nIn, c.nOut);
    const vs = [...mandatoryVectors(), ...randomVectors(10_000)].filter((v) => v.template === t);
    let n = 0;
    for (const v of vs) {
      const bytes = hexToBytes(v.input);
      assert.equal(tap02Verdict(evalTap02(els, c.nIn, c.nOut, bytes)), v.expect, v.name);
      n++;
    }
    assert.ok(n > 4000);
  });

  test(`Template ${t}: TAP-02 evaluation == Clause gate sim == reference on 5,000 fully random 41-byte inputs`, () => {
    const c = toTap02(netlistFor(t));
    const els = decodeTap02(c.netlist, c.nIn, c.nOut);
    const r = prng(t === 'E' ? 41 : 42);
    for (let k = 0; k < 5000; k++) {
      const inp = Uint8Array.from({ length: 41 }, () => Math.floor(r() * 256));
      if (r() < 0.5) inp[28] = 1;
      if (t === 'E' && r() < 0.5) inp.copyWithin(0, 8, 16);
      const ref = verdictOf(t, inp);
      assert.equal(simulate(netlistFor(t), inp), ref);
      assert.equal(tap02Verdict(evalTap02(els, c.nIn, c.nOut, inp)), ref);
    }
  });
}

test('decodeTap02 rejects malformed netlists like the reference implementation', () => {
  assert.throws(() => decodeTap02(Uint8Array.of(0x00, 0, 0, 2, 0, 0), 1, 1), Tap02Error, 'truncated');
  assert.throws(() => decodeTap02(Uint8Array.of(0x07), 1, 1), /unknown opcode/);
  // NAND reading its own output (signal 3 with nIn = 1)
  assert.throws(() => decodeTap02(Uint8Array.of(0x00, 0, 0, 3, 0, 0, 2), 1, 1), /before it exists/);
  assert.throws(() => decodeTap02(Uint8Array.of(), 1, 1), /too few signals/);
  assert.throws(() => evalTap02(Uint8Array.of(0x01, 0, 0, 2), 1, 1, Uint8Array.of(1)), /latch/);
});

test('tap02Verdict reads output 0 only', () => {
  assert.equal(tap02Verdict(Uint8Array.of(0x01)), 1);
  assert.equal(tap02Verdict(Uint8Array.of(0xfe)), 0);
  assert.equal(tap02Verdict(Uint8Array.of()), 0);
});
