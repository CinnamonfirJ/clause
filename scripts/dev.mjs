/**
 * npm run dev — everything real, nothing to configure:
 *   hardhat node :8545 → deploy MockUSD (test token) + NetlistProcessor (the Clause NAND circuits) + ClauseEscrow
 *   → gateway :8787 (live FX seller :4100, keeper) → web :5173
 *
 * Against X Layer instead: set DEPLOYMENT_FILE (and keys) in .env — see docs/DEPLOY.md — and this skips the local chain.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HARDHAT_KEYS, ROOT, kill, run, runToEnd, startHardhatNode, waitForOutput } from './lib.mjs';

const PORT = Number(process.env.LOCAL_RPC_PORT ?? 8545);
const RPC = `http://127.0.0.1:${PORT}`;
const children = [];
const stop = () => {
  children.reverse().forEach(kill);
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

function dotenv(name) {
  const f = join(ROOT, '.env');
  if (process.env[name] || !existsSync(f)) return process.env[name];
  const m = readFileSync(f, 'utf8').match(new RegExp(`^\\s*${name}\\s*=\\s*(.+)$`, 'm'));
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : undefined;
}

async function rpcUp() {
  try {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}', signal: AbortSignal.timeout(1500) });
    return (await r.json()).result === '0x7a69';
  } catch {
    return false;
  }
}

let env = {};
if (dotenv('DEPLOYMENT_FILE')) {
  console.log(`\n  using ${dotenv('DEPLOYMENT_FILE')} from .env (no local chain)\n`);
} else {
  if (await rpcUp()) {
    console.log(`  a local chain is already running on ${RPC} — deploying a fresh Clause onto it`);
  } else {
    const node = startHardhatNode(PORT);
    children.push(node);
    await waitForOutput(node, /Started HTTP and WebSocket JSON-RPC server/);
    console.log(`  hardhat node up on ${RPC}`);
  }
  await runToEnd('npx', ['hardhat', 'run', 'scripts/deploy.cjs', '--network', 'localhost'], { cwd: join(ROOT, 'packages/contracts'), env: { LOCAL_RPC_URL: RPC } });
  env = {
    DEPLOYMENT_FILE: 'packages/contracts/deployments/localhost.json',
    RPC_URL: RPC,
    GATEWAY_PRIVATE_KEY: HARDHAT_KEYS.gateway,
    SELLER_PRIVATE_KEY: HARDHAT_KEYS.seller,
    DEMO_FUNDER_PRIVATE_KEY: HARDHAT_KEYS.funder,
  };
}

// Pin the gateway to its own port: an inherited PORT (e.g. set by a preview tool for the web app) would otherwise
// make the gateway take the web port and serve a stale build.
const GATEWAY_PORT = process.env.GATEWAY_PORT ?? '8787';
env = { ...env, PORT: GATEWAY_PORT, PUBLIC_URL: process.env.PUBLIC_URL ?? `http://localhost:${GATEWAY_PORT}`, SERVE_WEB_DIST: 'false' };
const gateway = run('npm', ['run', 'dev', '-w', '@clause/gateway'], { env });
children.push(gateway);
children.push(run('npm', ['run', 'dev', '-w', '@clause/web']));
gateway.on('exit', (c) => c && stop());
console.log('\n  Clause → web http://localhost:5173 · gateway http://localhost:8787\n');
