/**
 * npm run doctor — read-only health check of a local Clause setup. Changes nothing.
 *   Node version · dependencies installed · netlists present · ports · chain RPC · gateway · web · seller · config
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

let bad = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m) => (bad++, console.log(`  ✗ ${m}`));
const info = (m) => console.log(`  · ${m}`);

async function get(url, init) {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(3000) });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: String(e?.cause?.code ?? e?.message ?? e) };
  }
}

console.log('\nEnvironment');
const [maj, min] = process.versions.node.split('.').map(Number);
maj > 22 || (maj === 22 && min >= 13) ? ok(`Node ${process.versions.node}`) : fail(`Node ${process.versions.node} — need ≥ 22.13 (node:sqlite)`);
// npm hoists most packages to the root; a pinned version (e.g. @openzeppelin/contracts 5.0.2) may live in a workspace.
const roots = ['', 'packages/contracts', 'packages/web', 'packages/gateway', 'packages/core'];
for (const dep of ['ethers', 'hardhat', 'vite', 'express', '@fontsource-variable/geist', '@openzeppelin/contracts', '@playwright/test']) {
  roots.some((r) => existsSync(join(ROOT, r, 'node_modules', dep))) ? ok(`dependency ${dep}`) : fail(`dependency ${dep} missing — run npm install`);
}
for (const f of ['template-e.tap02.hex', 'template-b.tap02.hex', 'template-e.json', 'template-b.json']) {
  existsSync(join(ROOT, 'packages/core/netlists', f)) ? ok(`netlist ${f}`) : fail(`netlist ${f} missing — run npm run netlists`);
}

console.log('\nRunning services (start them with npm run dev)');
const rpc = await get('http://127.0.0.1:8545', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' });
rpc.status === 200 ? ok(`local chain on :8545 (chainId ${parseInt(JSON.parse(rpc.body).result, 16)})`) : info('local chain on :8545 not running');
const health = await get('http://127.0.0.1:8787/v1/health');
health.status === 200 ? ok('gateway on :8787') : info(`gateway on :8787 not reachable (${health.body})`);
const web = await get('http://localhost:5173/');
web.status === 200 ? ok('web app on :5173') : info('web app on :5173 not reachable');
const seller = await get('http://127.0.0.1:4101/status');
seller.status === 200 ? ok(`FX seller admin on :4101 (${JSON.parse(seller.body).running ? 'API up' : 'API killed'})`) : info('FX seller admin on :4101 not reachable');

if (health.status === 200) {
  console.log('\nGateway configuration');
  const cfg = JSON.parse((await get('http://127.0.0.1:8787/v1/config')).body);
  info(`network: ${cfg.chain?.name ?? cfg.chainId} · escrow ${cfg.escrow}`);
  info(`disputes decided by: ${cfg.verdictSource}`);
  for (const t of ['E', 'B']) info(`Template ${t}: circuit ${cfg.circuits[t].circuitId} · ${cfg.circuits[t].status}`);
  cfg.chain?.rpcUrl ? ok(`browser verification RPC published (${cfg.chain.rpcUrl})`) : fail('no public RPC published — the Verify page cannot work');
  if (cfg.circuits.E.status !== 'configured') info('real TapeOut evaluation: not configured (see docs/TAPE-X-INTEGRATION.md)');
}

console.log(bad ? `\n${bad} problem(s) found.` : '\nNo problems found.');
process.exitCode = bad ? 1 : 0;
