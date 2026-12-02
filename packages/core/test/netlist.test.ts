import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNetlist, hexToBytes, netlistEngine, prng, simulate, toVerilog, verdictOf, INPUT_LENGTH, mandatoryVectors } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(join(here, '..', 'vectors', 'vectors.json'), 'utf8')).vectors as { template: 'E' | 'B'; input: string; expect: 0 | 1 }[];

for (const t of ['E', 'B'] as const) {
  test(`Template ${t} netlist equals the reference model on all ${vectors.length} vectors`, () => {
    const net = buildNetlist(t);
    let checked = 0;
    for (const v of vectors) {
      const input = hexToBytes(v.input);
      assert.equal(simulate(net, input), verdictOf(t, input), v.input);
      if (v.template === t) assert.equal(simulate(net, input), v.expect);
      checked++;
    }
    assert.equal(checked, vectors.length);
  });

  test(`Template ${t} netlist equals the reference model on 20,000 fully random inputs (any statusOK byte)`, () => {
    const net = buildNetlist(t);
    const rnd = prng(t === 'E' ? 0xe : 0xb);
    for (let n = 0; n < 20_000; n++) {
      const input = new Uint8Array(INPUT_LENGTH);
      for (let i = 0; i < INPUT_LENGTH; i++) input[i] = Math.floor(rnd() * 256);
      // Bias half the cases toward the interesting region so both verdicts occur often.
      if (n % 2 === 0) {
        input[28] = 1;
        if (t === 'E') input.copyWithin(0, 8, 16);
        else input.copyWithin(33, 29, 33);
        input.set([0, 0, 0, 0], 16); // arrival = 0 → on time
      }
      assert.equal(simulate(net, input), verdictOf(t, input));
    }
  });

  test(`Template ${t} netlist is pure NAND2, topologically ordered, and exports to Verilog`, () => {
    const net = buildNetlist(t);
    net.gates.forEach(([a, b], g) => {
      assert.ok(a < 330 + g && b < 330 + g, 'inputs precede the gate');
    });
    const v = toVerilog(net);
    assert.equal(v.match(/~\(/g)!.length, net.stats.nand);
    assert.match(v, new RegExp(`module clause_template_${t.toLowerCase()}`));
    // Read the Verilog back and simulate it: the exported text must compute the same verdicts.
    const ref = (x: string, w: Map<string, number>, input: Uint8Array) =>
      x === "1'b0" ? 0 : x === "1'b1" ? 1 : x.startsWith('in[') ? (input[Number(x.slice(3, -1)) >> 3] >> (7 - (Number(x.slice(3, -1)) & 7))) & 1 : w.get(x)!;
    const assigns = [...v.matchAll(/wire (n\d+) = ~\((\S+) & (\S+)\);/g)].map((m) => [m[1], m[2], m[3]] as const);
    const out = v.match(/assign verdict = (\S+);/)![1];
    for (const vec of vectors.slice(0, 600)) {
      const input = hexToBytes(vec.input);
      const w = new Map<string, number>();
      for (const [n, a, b] of assigns) w.set(n, (ref(a, w, input) & ref(b, w, input)) ^ 1);
      assert.equal(ref(out, w, input), verdictOf(t, input));
    }
  });
}

test('netlist engine reports netlist-sim and agrees on the mandatory vectors', async () => {
  assert.equal(netlistEngine.kind, 'netlist-sim');
  for (const v of mandatoryVectors()) assert.equal(await netlistEngine.evaluate(v.template, '0', hexToBytes(v.input)), v.expect, `${v.template}`);
});
