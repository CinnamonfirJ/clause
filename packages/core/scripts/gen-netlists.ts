/**
 * Writes netlists/template-{e,b}.json and .v: REFERENCE gate-level netlists (NAND2 only) for TapeOut.
 * Proven equal to the reference model on every vector in vectors/vectors.json (see test/netlist.test.ts).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNetlist, toVerilog } from '../src/netlist.ts';
import { toTap02 } from '../src/tap02.ts';
import { bytesToHex } from '../src/input.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'netlists');
mkdirSync(out, { recursive: true });
const manifest: Record<string, unknown> = {};
for (const t of ['E', 'B'] as const) {
  const net = buildNetlist(t);
  const json = JSON.stringify(net);
  const sha256 = createHash('sha256').update(json).digest('hex');
  writeFileSync(join(out, `template-${t.toLowerCase()}.json`), json);
  writeFileSync(join(out, `template-${t.toLowerCase()}.v`), toVerilog(net));
  // TAP-02 netlist bytes: exactly what `tapeout(netlist, nIn, nOut)` takes on the TapeOut processor.
  const tap = toTap02(net);
  writeFileSync(join(out, `template-${t.toLowerCase()}.tap02.hex`), bytesToHex(tap.netlist) + '\n');
  manifest[t] = { rule: net.rule, nIn: tap.nIn, nOut: tap.nOut, records: tap.gateCount, bytes: tap.netlist.length, keccak256: tap.netlistHash };
  console.log(`Template ${t}: ${net.stats.nand} NAND2, depth ${net.stats.depth}, sha256 ${sha256} · TAP-02 ${tap.gateCount} records, keccak ${tap.netlistHash}`);
}
writeFileSync(join(out, 'tap02-manifest.json'), JSON.stringify({ format: 'TAP-02 netlist (TapeOutProtocol/TAPs)', templates: manifest }, null, 2) + '\n');
