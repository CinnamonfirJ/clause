/**
 * Loads the Clause NAND netlists (packages/core/netlists/template-{e,b}.json, `npm run netlists`) in the
 * byte form NetlistProcessor.register takes: 4 bytes per gate, big-endian uint16 input wires.
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'core', 'netlists');

function loadNetlist(template) {
  const file = path.join(DIR, `template-${template.toLowerCase()}.json`);
  if (!fs.existsSync(file)) throw new Error(`missing ${file} — run \`npm run netlists\``);
  const n = JSON.parse(fs.readFileSync(file, 'utf8'));
  const buf = Buffer.alloc(n.gates.length * 4);
  n.gates.forEach(([a, b], i) => {
    buf.writeUInt16BE(a, i * 4);
    buf.writeUInt16BE(b, i * 4 + 2);
  });
  return { gates: '0x' + buf.toString('hex'), output: n.output, label: `Template ${n.template}: ${n.rule}`, count: n.gates.length };
}

/** Registers both templates on a NetlistProcessor (idempotent) and returns their circuit IDs. */
async function registerNetlists(processor) {
  const ids = {};
  for (const t of ['E', 'B']) {
    const n = loadNetlist(t);
    const id = await processor.register.staticCall(n.gates, n.output, n.label);
    const c = await processor.circuit(id).catch(() => null);
    if (!c) await (await processor.register(n.gates, n.output, n.label)).wait();
    ids[t] = id;
  }
  return ids;
}

module.exports = { loadNetlist, registerNetlists };
