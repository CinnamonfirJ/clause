import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const GATEWAY_ROOT = resolve(here, '..');
export const REPO_ROOT = resolve(GATEWAY_ROOT, '..', '..');

/** Minimal .env loader (no dependency). Real environment variables win. */
export function loadDotEnv(file = join(REPO_ROOT, '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const [, k, raw] = m;
    if (process.env[k] !== undefined) continue;
    process.env[k] = raw.replace(/^["']|["']$/g, '');
  }
}

export type SettlementMode = 'chain';

export interface CircuitConfig {
  circuitId: string;
  processor: string;
  /** Link to the taped-out circuit (partner-provided). Empty until tape-out. */
  tapeoutUrl: string;
  /**
   * tap02-local = the Clause TAP-02 netlist on Clause's own Tap02Processor (same bytes + ABI as TapeOut, not TapeOut);
   * netlist     = Clause netlist on NetlistProcessor (Clause's own gate format);
   * configured  = a TapeOut processor (PROCESSOR_ADDRESS + CIRCUIT_ID_E/B, e.g. after scripts/tapeout.cjs);
   * pending-partner = no processor configured.
   */
  status: 'tap02-local' | 'netlist' | 'configured' | 'pending-partner';
}

export interface Config {
  port: number;
  publicUrl: string;
  webUrl: string;
  mode: SettlementMode;
  dbPath: string;
  gatewayPrivateKey?: string;
  crankPrivateKey?: string;
  chainId: number;
  rpcUrl: string;
  /** RPC the browser may use for independent verification. Never a keyed/private URL unless PUBLIC_RPC_URL says so. */
  publicRpcUrl: string | null;
  /** Block the escrow was deployed at (log queries start here). */
  deployBlock: number;
  processorKind: string;
  escrowAddress: string;
  token: { address: string; symbol: string; decimals: number };
  explorerUrl: string;
  /** ERC-8183 job escrow + PennyHound evaluator next to this deployment (deploy-erc8183.cjs), if any. */
  erc8183: { acp: string; evaluator: string; feeBps: number; demo?: { jobs: { jobId: string; label: string; txs: Record<string, string> }[] } } | null;
  /** Seconds the buyer has to confirm or dispute after the seller claims success (from the escrow). */
  disputeWindow: number;
  testToken: boolean;
  circuits: { E: CircuitConfig; B: CircuitConfig };
  demo: {
    sellerEmbedded: boolean;
    sellerPort: number;
    sellerAdminPort: number;
    sellerUrl: string;
    sellerAdminUrl: string;
    sellerPrivateKey?: string;
    sellerPayee?: string;
    funderPrivateKey?: string;
    fundAmount: bigint;
    servicePrice: bigint;
    serviceGrace: number;
    serviceSla: number;
    toleranceBps: number;
    deploymentServices?: { fxSealed?: string; fxLive?: string };
  };
  crankIntervalMs: number;
  voucherTtlSeconds: number;
  allowPrivateUpstreams: boolean;
  serveWebDist: boolean;
  crankToken?: string;
}

const RPC: Record<number, string> = { 31337: 'http://127.0.0.1:8545', 1952: 'https://testrpc.xlayer.tech/terigon', 196: 'https://rpc.xlayer.tech' };
const EXPLORER: Record<number, string> = { 31337: '', 1952: 'https://www.okx.com/web3/explorer/xlayer-test', 196: 'https://www.okx.com/web3/explorer/xlayer' };

function num(v: string | undefined, d: number) {
  return v === undefined || v === '' ? d : Number(v);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (env.SETTLEMENT_MODE && env.SETTLEMENT_MODE !== 'chain') {
    throw new Error(`SETTLEMENT_MODE=${env.SETTLEMENT_MODE} is gone: Clause always runs on a real escrow (npm run dev starts a local chain)`);
  }
  const mode: SettlementMode = 'chain';

  // Chain deployment file (written by packages/contracts/scripts/deploy.cjs)
  const depFile = env.DEPLOYMENT_FILE || 'packages/contracts/deployments/localhost.json';
  const depPath = isAbsolute(depFile) ? depFile : join(REPO_ROOT, depFile);
  let dep: any = {};
  if (existsSync(depPath)) dep = JSON.parse(readFileSync(depPath, 'utf8'));
  else if (env.DEPLOYMENT_FILE) throw new Error(`DEPLOYMENT_FILE not found: ${depPath}`);

  const port = num(env.PORT, 8787);
  const sellerPort = num(env.DEMO_SELLER_PORT, 4100);
  const sellerAdminPort = num(env.DEMO_SELLER_ADMIN_PORT, 4101);
  const chainId = num(env.CHAIN_ID, dep.chainId ?? 31337);
  const escrowAddress = env.ESCROW_ADDRESS || dep.escrow || '';

  const processor = env.PROCESSOR_ADDRESS || dep.processor || '';
  const cE = env.CIRCUIT_ID_E || dep.circuits?.E || '';
  const cB = env.CIRCUIT_ID_B || dep.circuits?.B || '';
  const circuitStatus = (id: string): CircuitConfig['status'] =>
    !id || !processor
      ? 'pending-partner'
      : env.PROCESSOR_ADDRESS
        ? 'configured'
        : dep.processorKind === 'netlist'
          ? 'netlist'
          : dep.processorKind === 'tap02-local'
            ? 'tap02-local'
            : 'configured';

  return {
    port,
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    webUrl: (env.WEB_URL || 'http://localhost:5173').replace(/\/$/, ''),
    mode,
    // One database per deployment: a fresh local chain never sees calls from an old one.
    dbPath: env.DB_PATH
      ? isAbsolute(env.DB_PATH) ? env.DB_PATH : join(REPO_ROOT, env.DB_PATH)
      : // A fresh local chain redeploys the escrow at the same deterministic address, so the address alone would
        // reuse the previous deployment's services and calls; the deployment timestamp makes the name unique.
        join(
          GATEWAY_ROOT,
          'data',
          `clause-${chainId}-${escrowAddress.slice(2, 10).toLowerCase() || 'none'}${dep.deployedAt ? `-${String(dep.deployedAt).replace(/\D/g, '').slice(0, 14)}` : ''}.db`,
        ),
    gatewayPrivateKey: env.GATEWAY_PRIVATE_KEY || undefined,
    crankPrivateKey: env.CRANK_PRIVATE_KEY || env.GATEWAY_PRIVATE_KEY || undefined,
    chainId,
    rpcUrl: env.RPC_URL || RPC[chainId] || RPC[196],
    // Only hand the browser an RPC that is known to be public (the operator's RPC_URL may carry an API key).
    publicRpcUrl: env.PUBLIC_RPC_URL || (chainId === 31337 ? env.RPC_URL || RPC[31337] : RPC[chainId]) || null,
    deployBlock: num(dep.deployBlock, 0),
    processorKind: env.PROCESSOR_ADDRESS ? 'tapeout' : dep.processorKind ?? 'unknown',
    escrowAddress,
    token: {
      address: env.TOKEN_ADDRESS || dep.token || '',
      symbol: env.TOKEN_SYMBOL || (dep.testToken ? 'cdUSD' : 'USDT'),
      decimals: num(env.TOKEN_DECIMALS, 6),
    },
    explorerUrl: (env.EXPLORER_URL || EXPLORER[chainId] || '').replace(/\/$/, ''),
    erc8183: dep.erc8183?.acp && dep.erc8183?.evaluator ? dep.erc8183 : null,
    disputeWindow: num(dep.disputeWindow, 900),
    testToken: !!dep.testToken,
    circuits: {
      E: { circuitId: cE, processor, tapeoutUrl: env.TAPEOUT_URL_E || '', status: circuitStatus(cE) },
      B: { circuitId: cB, processor, tapeoutUrl: env.TAPEOUT_URL_B || '', status: circuitStatus(cB) },
    },
    demo: {
      sellerEmbedded: (env.DEMO_SELLER_EMBEDDED ?? 'true') === 'true',
      sellerPort,
      sellerAdminPort,
      sellerUrl: (env.DEMO_SELLER_URL ?? `http://127.0.0.1:${sellerPort}`).replace(/\/$/, ''),
      sellerAdminUrl: (env.DEMO_SELLER_ADMIN_URL ?? `http://127.0.0.1:${sellerAdminPort}`).replace(/\/$/, ''),
      sellerPrivateKey: env.SELLER_PRIVATE_KEY || undefined,
      sellerPayee: env.SELLER_PAYEE || dep.payee,
      funderPrivateKey: env.DEMO_FUNDER_PRIVATE_KEY || undefined,
      fundAmount: BigInt(env.DEMO_FUND_AMOUNT ?? '1000000'), // 1.00 at 6 decimals
      servicePrice: BigInt(env.DEMO_PRICE ?? dep.price ?? '10000'), // 0.01
      serviceGrace: num(env.DEMO_GRACE, dep.grace ?? 5),
      serviceSla: num(env.DEMO_SLA_SECONDS, chainId === 31337 ? 5 : 15),
      toleranceBps: num(env.DEMO_TOLERANCE_BPS, 5),
      deploymentServices: dep.services ? { fxSealed: dep.services.fxSealed?.id, fxLive: dep.services.fxLive?.id } : undefined,
    },
    crankIntervalMs: num(env.CRANK_INTERVAL_MS, chainId === 31337 ? 2000 : 5000),
    voucherTtlSeconds: Math.min(num(env.VOUCHER_TTL_SECONDS, 120), 600),
    allowPrivateUpstreams: (env.ALLOW_PRIVATE_UPSTREAMS ?? (env.NODE_ENV === 'production' ? 'false' : 'true')) === 'true',
    serveWebDist: (env.SERVE_WEB_DIST ?? 'true') === 'true',
    crankToken: env.CRANK_TOKEN || undefined,
  };
}
