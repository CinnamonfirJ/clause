/**
 * npm run demo:reset — forget LOCAL demo state so the next `npm run dev` starts clean.
 *
 * Deletes only files that belong to the local Hardhat chain (chain id 31337):
 *   packages/gateway/data/clause-31337-*.db (+ -wal / -shm)
 *   packages/contracts/deployments/localhost.json
 * It never touches a testnet/mainnet database or deployment file. Pass --dry-run to only list what it would delete.
 * Browser state (the sandbox's throwaway agent key) lives in your browser: click "New demo agent" or clear site data.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const dry = process.argv.includes('--dry-run');
const targets = [];
const data = join(ROOT, 'packages/gateway/data');
if (existsSync(data)) for (const f of readdirSync(data)) if (/^clause-31337-.*\.db(-wal|-shm)?$/.test(f)) targets.push(join(data, f));
const dep = join(ROOT, 'packages/contracts/deployments/localhost.json');
if (existsSync(dep)) targets.push(dep);

if (!targets.length) console.log('nothing to reset');
for (const t of targets) {
  console.log(`${dry ? 'would delete' : 'deleted'} ${t.slice(ROOT.length + 1)}`);
  if (!dry) rmSync(t, { force: true });
}
if (!dry && targets.length) console.log('\nLocal demo state cleared. Stop `npm run dev` first if it is running, then start it again.');
