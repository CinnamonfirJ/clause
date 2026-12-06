/**
 * Deployment preflight. READ-ONLY: only eth_call / eth_getBalance / eth_getCode. Never sends a transaction,
 * never prints a private key (only the address derived from it).
 *
 *   node scripts/preflight.mjs deploy    before `hardhat run scripts/deploy.cjs --network xlayer`
 *   node scripts/preflight.mjs gateway   after deploy, before starting the gateway in chain mode
 *
 * Reads the environment (and the repo-root .env, real env wins). Exit code 1 if any check fails.
 * Flags: --expect-chain <id> (default 196, X Layer) · --allow-dev-mock (local rehearsal only)
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Contract, JsonRpcProvider, Wallet, formatEther, formatUnits, getAddress, isAddress } from 'ethers';
import { ROOT } from './lib.mjs';

const args = process.argv.slice(2);
const phase = args[0];
const flag = (name) => args.includes(name);
const opt = (name, d) => (args.includes(name) ? args[args.indexOf(name) + 1] : d);
if (phase !== 'deploy' && phase !== 'gateway') {
  console.error('usage: node scripts/preflight.mjs <deploy|gateway> [--expect-chain 196] [--allow-dev-mock]');
  process.exit(2);
}

// Same .env semantics as the gateway (packages/gateway/src/config.ts): real environment variables win.
const envFile = join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;

let failures = 0;
let warnings = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg) => (failures++, console.log(`  ✗ ${msg}`));
const warn = (msg) => (warnings++, console.log(`  ! ${msg}`));
const section = (t) => console.log(`\n${t}`);

const MIN_GAS = 10n ** 16n; // 0.01 native token
const VECTORS = JSON.parse(readFileSync(join(ROOT, 'packages/core/vectors/vectors.json'), 'utf8')).vectors.filter((v) => v.mandatory);
// TAP-02 §6 (confirmed against the live X Layer processor): eval returns packed outputs; the verdict is bit 0 of byte 0.
const PROCESSOR_ABI = ['function eval(uint256 circuitId, bytes input) view returns (bytes)', 'function NOTICE() view returns (string)'];
const verdictOf = (outputsHex) => (outputsHex.length >= 4 ? parseInt(outputsHex.slice(2, 4), 16) & 1 : 0);
const TOKEN_ABI = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)'];
const ESCROW_ABI = [
  'function MAX_TRANSIT_SKEW() view returns (uint32)',
  'function feeBps() view returns (uint16)',
  'function treasury() view returns (address)',
  'function serviceCount() view returns (uint256)',
  'function previewVerdict(uint256 serviceId, bytes input) view returns (uint8)',
  'function getService(uint256 serviceId) view returns (tuple(address processor, uint256 circuitId, address payee, address signer, address gateway, address token, uint96 price, uint32 grace, uint16 feeBps))',
];

function wallet(name) {
  const k = env[name];
  if (!k) return null;
  try {
    return new Wallet(k);
  } catch {
    bad(`${name} is not a valid private key`);
    return null;
  }
}

function address(name, required = true) {
  const v = env[name];
  if (!v) {
    if (required) bad(`${name} is not set`);
    return null;
  }
  if (!isAddress(v) || /^0x0{40}$/i.test(v)) {
    bad(`${name} is not a valid non-zero address (bad format or checksum)`);
    return null;
  }
  return getAddress(v);
}

async function connect(url, expectChain) {
  if (!url) {
    bad('no RPC URL set');
    return null;
  }
  const provider = new JsonRpcProvider(url, undefined, { staticNetwork: true });
  try {
    const { chainId } = await provider.getNetwork();
    if (chainId === BigInt(expectChain)) ok(`RPC reachable, chainId ${chainId}`);
    else bad(`RPC chainId is ${chainId}, expected ${expectChain}`);
    return provider;
  } catch (e) {
    bad(`RPC unreachable (${e.shortMessage ?? e.message})`);
    return null;
  }
}

async function hasCode(provider, addr, label) {
  const code = await provider.getCode(addr);
  if (code === '0x') bad(`${label} ${addr} has no contract code`);
  else ok(`${label} ${addr} is a contract`);
  return code !== '0x';
}

async function gas(provider, addr, label) {
  const bal = await provider.getBalance(addr);
  if (bal === 0n) bad(`${label} ${addr} has no native token for gas`);
  else if (bal < MIN_GAS) warn(`${label} ${addr} has only ${formatEther(bal)} native token for gas`);
  else ok(`${label} ${addr} gas balance ${formatEther(bal)}`);
}

async function processorChecks(provider, processor, circuits) {
  if (!(await hasCode(provider, processor, 'processor'))) return;
  const p = new Contract(processor, PROCESSOR_ABI, provider);
  try {
    const notice = await p.NOTICE();
    if (/DEV MOCK/.test(notice)) (flag('--allow-dev-mock') ? warn : bad)(`processor is a DEV MOCK ("${notice}") — not the taped-out circuit`);
  } catch {
    ok('processor exposes no DEV MOCK notice');
  }
  let agree = 0;
  for (const v of VECTORS) {
    try {
      const got = verdictOf(await p.eval(circuits[v.template], v.input));
      if (got === v.expect) agree++;
      else bad(`processor disagrees on "${v.name}": got ${got}, expected ${v.expect}`);
    } catch (e) {
      bad(`processor eval failed on "${v.name}" (${e.shortMessage ?? e.message}) — check the eval ABI (TAPE-X-INTEGRATION §3.1)`);
    }
  }
  if (agree === VECTORS.length) ok(`processor matches all ${VECTORS.length} mandatory vectors (run verify-processor.cjs for all 10,008)`);
}

const expectChain = Number(opt('--expect-chain', env.CHAIN_ID || 196));

if (phase === 'deploy') {
  section('Network');
  const provider = await connect(env.XLAYER_RPC_URL || env.RPC_URL || 'https://rpc.xlayer.tech', expectChain);

  section('Deployer');
  const deployer = wallet('DEPLOYER_PRIVATE_KEY');
  if (!env.DEPLOYER_PRIVATE_KEY) bad('DEPLOYER_PRIVATE_KEY is not set');
  if (provider && deployer) await gas(provider, deployer.address, 'deployer');

  section('TapeOut circuit (partner)');
  const processor = address('PROCESSOR_ADDRESS');
  const circuits = { E: env.CIRCUIT_ID_E, B: env.CIRCUIT_ID_B };
  for (const t of ['E', 'B']) {
    if (!circuits[t]) bad(`CIRCUIT_ID_${t} is not set`);
    else if (!/^\d+$/.test(circuits[t])) bad(`CIRCUIT_ID_${t} must be a decimal uint256 (format is [VERIFY] with the partner)`);
  }
  if (circuits.E && circuits.E === circuits.B) bad('CIRCUIT_ID_E and CIRCUIT_ID_B are the same');
  if (provider && processor && /^\d+$/.test(circuits.E ?? '') && /^\d+$/.test(circuits.B ?? '')) await processorChecks(provider, processor, circuits);
  for (const t of ['E', 'B']) if (!env[`TAPEOUT_URL_${t}`]) warn(`TAPEOUT_URL_${t} not set — receipts will show no tape-out link`);

  section('Money');
  const token = address('TOKEN_ADDRESS');
  if (provider && token && (await hasCode(provider, token, 'token'))) {
    try {
      const t = new Contract(token, TOKEN_ABI, provider);
      const [symbol, decimals] = await Promise.all([t.symbol(), t.decimals()]);
      const want = Number(env.TOKEN_DECIMALS || 6);
      if (Number(decimals) === want) ok(`token ${symbol}, ${decimals} decimals`);
      else bad(`token has ${decimals} decimals but TOKEN_DECIMALS is ${want}`);
    } catch {
      bad('token does not answer symbol()/decimals() — is it an ERC-20?');
    }
  }
  address('TREASURY_ADDRESS');
  const fee = Number(env.FEE_BPS ?? 100);
  if (Number.isInteger(fee) && fee >= 0 && fee <= 1000) ok(`FEE_BPS ${fee} (max 1000)`);
  else bad(`FEE_BPS must be 0…1000 (got ${env.FEE_BPS})`);

  if (env.REGISTER_DEMO_SERVICES === 'true') {
    section('Demo services');
    const g = address('GATEWAY_ADDRESS');
    const s = address('SELLER_SIGNER');
    address('SELLER_PAYEE');
    if (g && s && g === s) warn('GATEWAY_ADDRESS equals SELLER_SIGNER — one key could then sign both sides of the timing check');
  } else {
    warn('REGISTER_DEMO_SERVICES is not "true" — the sandbox needs the two demo services');
  }
} else {
  section('Deployment');
  if (env.SETTLEMENT_MODE && env.SETTLEMENT_MODE !== 'chain') bad(`SETTLEMENT_MODE=${env.SETTLEMENT_MODE} is no longer supported; remove it`);
  let dep = null;
  if (!env.DEPLOYMENT_FILE) bad('DEPLOYMENT_FILE is not set');
  else {
    const p = isAbsolute(env.DEPLOYMENT_FILE) ? env.DEPLOYMENT_FILE : join(ROOT, env.DEPLOYMENT_FILE);
    if (!existsSync(p)) bad(`DEPLOYMENT_FILE not found: ${p}`);
    else {
      dep = JSON.parse(readFileSync(p, 'utf8'));
      ok(`deployment file ${env.DEPLOYMENT_FILE}: escrow ${dep.escrow}, chain ${dep.chainId}`);
      if (dep.devMocks || dep.processorIsDevMock) (flag('--allow-dev-mock') ? warn : bad)('deployment uses DEV MOCKS (processor/token)');
      if (!dep.services?.fxSealed || !dep.services?.fxLive) bad('deployment registered no demo services');
    }
  }
  const provider = dep ? await connect(env.RPC_URL || env.XLAYER_RPC_URL || 'https://rpc.xlayer.tech', expectChain) : null;

  if (provider && dep) {
    section('Escrow');
    if (await hasCode(provider, dep.escrow, 'ClauseEscrow')) {
      const escrow = new Contract(dep.escrow, ESCROW_ABI, provider);
      try {
        ok(`escrow has the seller send-time check (MAX_TRANSIT_SKEW ${await escrow.MAX_TRANSIT_SKEW()} s)`);
      } catch {
        bad('escrow has no MAX_TRANSIT_SKEW() — it is an older build; redeploy from this repo');
      }

      section('Keys vs on-chain registration');
      const gw = wallet('GATEWAY_PRIVATE_KEY');
      const seller = wallet('SELLER_PRIVATE_KEY');
      const funder = wallet('DEMO_FUNDER_PRIVATE_KEY');
      if (!gw) bad('GATEWAY_PRIVATE_KEY is not set');
      if (!seller) warn('SELLER_PRIVATE_KEY not set — the embedded demo seller cannot sign deliveries');
      if (!funder) warn('DEMO_FUNDER_PRIVATE_KEY not set — the wallet-free sandbox cannot fund demo agents');
      for (const [label, id] of [['Template E service', dep.services?.fxSealed?.id], ['Template B service', dep.services?.fxLive?.id]]) {
        if (!id) continue;
        const s = await escrow.getService(id);
        if (gw) (s.gateway === gw.address ? ok : bad)(`${label} #${id}: gateway ${s.gateway} ${s.gateway === gw.address ? 'matches' : `≠ GATEWAY_PRIVATE_KEY (${gw.address})`}`);
        if (seller) (s.signer === seller.address ? ok : bad)(`${label} #${id}: seller signer ${s.signer} ${s.signer === seller.address ? 'matches' : `≠ SELLER_PRIVATE_KEY (${seller.address})`}`);
        if (s.processor !== getAddress(dep.processor)) bad(`${label} #${id}: processor ${s.processor} ≠ deployment file ${dep.processor}`);
        const v = VECTORS.find((x) => x.template === (label.includes(' E ') ? 'E' : 'B') && x.expect === 1);
        try {
          const verdict = Number(await escrow.previewVerdict(id, v.input));
          (verdict === 1 ? ok : bad)(`${label} #${id}: previewVerdict on a paying vector → ${verdict}`);
        } catch (e) {
          bad(`${label} #${id}: previewVerdict failed (${e.shortMessage ?? e.message})`);
        }
      }
      if (gw && seller && gw.address === seller.address) warn('gateway and seller use the same key — the send-time check then binds nothing');

      section('Balances');
      if (gw) await gas(provider, gw.address, 'gateway / crank');
      const crank = wallet('CRANK_PRIVATE_KEY');
      if (crank && (!gw || crank.address !== gw.address)) await gas(provider, crank.address, 'crank');
      if (funder) {
        await gas(provider, funder.address, 'demo funder');
        const t = new Contract(dep.token, TOKEN_ABI, provider);
        const [bal, dec] = await Promise.all([t.balanceOf(funder.address), t.decimals()]);
        const per = BigInt(env.DEMO_FUND_AMOUNT || '1000000');
        const visitors = per > 0n ? bal / per : 0n;
        (visitors >= 20n ? ok : visitors > 0n ? warn : bad)(`demo funder holds ${formatUnits(bal, dec)} tokens → ${visitors} sandbox visitors`);
      }
    }
  }

  section('Production settings');
  const pub = env.PUBLIC_URL ?? '';
  (pub.startsWith('https://') ? ok : warn)(`PUBLIC_URL ${pub || '(unset)'}${pub.startsWith('https://') ? '' : ' — use https behind TLS'}`);
  (env.NODE_ENV === 'production' ? ok : warn)(`NODE_ENV ${env.NODE_ENV ?? '(unset)'}${env.NODE_ENV === 'production' ? '' : ' — set production (blocks private upstreams)'}`);
  (env.CRANK_TOKEN ? ok : warn)(env.CRANK_TOKEN ? 'CRANK_TOKEN set (POST /internal/crank is protected)' : 'CRANK_TOKEN not set — anyone can POST /internal/crank');
  if (env.DEMO_ALLOW_GLOBAL_KILL === 'true') warn('DEMO_ALLOW_GLOBAL_KILL=true — any visitor can kill the demo seller for everyone');
  if (!existsSync(join(ROOT, 'packages/web/dist/index.html'))) warn('packages/web/dist missing — run `npm run build` (or host the web build separately)');
  else ok('web build present (packages/web/dist)');
}

console.log(`\n${failures ? `✗ ${failures} failed` : '✓ all checks passed'}${warnings ? `, ${warnings} warning(s)` : ''}\n`);
process.exit(failures ? 1 : 0);
