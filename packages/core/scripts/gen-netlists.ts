/**
 * Writes netlists/template-{e,b}.json and .v: REFERENCE gate-level netlists (NAND2 only) for TapeOut.
 * Proven equal to the reference model on every vector in vectors/vectors.json (see test/netlist.test.ts).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNetlist, toVerilog } from '../src/netlist.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'netlists');
mkdirSync(out, { recursive: true });
for (const t of ['E', 'B'] as const) {
  const net = buildNetlist(t);
  const json = JSON.stringify(net);
  const sha256 = createHash('sha256').update(json).digest('hex');
  writeFileSync(join(out, `template-${t.toLowerCase()}.json`), json);
  writeFileSync(join(out, `template-${t.toLowerCase()}.v`), toVerilog(net));
  console.log(`Template ${t}: ${net.stats.nand} NAND2, depth ${net.stats.depth}, sha256 ${sha256}`);
}
