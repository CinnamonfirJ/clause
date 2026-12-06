import { Wallet, Contract, getAddress } from 'ethers';
import { CLAUSE_ESCROW_ABI, sameAddress, type TemplateId } from '@clause/core';
import type { Config } from './config.js';
import { nowSec, Store } from './db.js';
import { Gateway } from './gateway.js';
import { Crank } from './crank.js';
import { Accounts } from './accounts.js';
import { ChainSettlement } from './settlement/chain.js';
import { DemoSeller } from './demo-seller/seller.js';
import type { RateFeed } from './demo-seller/rates.js';

export interface AppContext {
  cfg: Config;
  store: Store;
  settlement: ChainSettlement;
  gateway: Gateway;
  crank: Crank;
  accounts: Accounts;
  seller?: DemoSeller;
  attester: Wallet;
  demoServiceIds: { fxSealed?: string; fxLive?: string };
  log: (msg: string) => void;
  close(): Promise<void>;
}

/**
 * Hardhat's well-known accounts (PUBLIC test keys every install ships with). Used only on a local
 * chain (chainId 31337) when no key is configured, so `npm run dev` needs no setup. Never fund them elsewhere.
 */
const LOCAL_KEYS = {
  gateway: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', // #2
  seller: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6', // #3
  funder: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba', // #5
};

const DEMO_META = {
  fxSealed: {
    name: 'FX sealed quote',
    template: 'E' as TemplateId,
    path: '/sealed',
    toleranceBps: 0,
    description: 'A live FX quote, sealed. You get exactly the bytes you were quoted, on time — or a dispute refunds you.',
  },
  fxLive: {
    name: 'FX live rate',
    template: 'B' as TemplateId,
    path: '/live',
    toleranceBps: 5,
    description: 'A live FX rate within ±5 bps of the quote, on time — or a dispute refunds you.',
  },
};

export async function createContext(cfg: Config, log: (m: string) => void = console.log, opts: { feed?: RateFeed } = {}): Promise<AppContext> {
  const local = cfg.chainId === 31337;
  if (!cfg.escrowAddress || !cfg.token.address) {
    throw new Error('no escrow deployment found — run `npm run dev` (local chain) or set DEPLOYMENT_FILE / ESCROW_ADDRESS + TOKEN_ADDRESS');
  }
  const store = new Store(cfg.dbPath);

  const gatewayKey = cfg.gatewayPrivateKey ?? (local ? LOCAL_KEYS.gateway : undefined);
  if (!gatewayKey) throw new Error('GATEWAY_PRIVATE_KEY is required (the service gateway address, funded with gas)');
  const attester = new Wallet(gatewayKey);

  const status = cfg.circuits.E.status;
  const verdictSource =
    status === 'tap02-local'
      ? 'ClauseEscrow → Tap02Processor: the Clause TAP-02 NAND netlist, evaluated gate by gate on-chain (Clause’s TAP-02 implementation, not the TapeOut processor)'
      : status === 'netlist'
        ? 'ClauseEscrow → NetlistProcessor: the Clause NAND circuit, evaluated gate by gate on-chain'
        : 'ClauseEscrow → TapeOut processor (TAP-02 eval on X Layer)';
  const settlement = new ChainSettlement({
    rpcUrl: cfg.rpcUrl,
    chainId: cfg.chainId,
    escrow: cfg.escrowAddress,
    token: cfg.token.address,
    crankKey: cfg.crankPrivateKey ?? gatewayKey,
    funderKey: cfg.demo.funderPrivateKey ?? (local ? LOCAL_KEYS.funder : undefined),
    explorerUrl: cfg.explorerUrl,
    verdictSource,
  });
  await settlement.assertReady();

  // Demo FX seller (embedded) — a real HTTP server on its own port, serving live market rates.
  const sellerKey = cfg.demo.sellerPrivateKey ?? (local ? LOCAL_KEYS.seller : undefined);
  let seller: DemoSeller | undefined;
  if (cfg.demo.sellerEmbedded) {
    if (!sellerKey) throw new Error('SELLER_PRIVATE_KEY is required to embed the FX seller');
    seller = new DemoSeller({
      port: cfg.demo.sellerPort,
      adminPort: cfg.demo.sellerAdminPort,
      signerKey: sellerKey,
      chainId: cfg.chainId,
      escrow: cfg.escrowAddress,
      autoReviveMs: Number(process.env.DEMO_SELLER_AUTO_REVIVE_MS ?? 120_000),
      feed: opts.feed,
    });
    await seller.start();
    log(`FX seller ${seller.address} listening on :${cfg.demo.sellerPort} (admin :${cfg.demo.sellerAdminPort})`);
  }
  const sellerAddress = sellerKey ? new Wallet(sellerKey).address : undefined;

  // Services registered on-chain by the deploy script.
  const demoServiceIds: AppContext['demoServiceIds'] = {};
  if (cfg.demo.deploymentServices) {
    const escrow = new Contract(cfg.escrowAddress, CLAUSE_ESCROW_ABI as unknown as string[], settlement.provider);
    for (const key of ['fxSealed', 'fxLive'] as const) {
      const id = cfg.demo.deploymentServices[key];
      if (!id) continue;
      demoServiceIds[key] = id;
      if (store.getService(id)) continue;
      const s = await escrow.getService(BigInt(id));
      const meta = DEMO_META[key];
      const template: TemplateId = s.circuitId.toString() === cfg.circuits.B.circuitId ? 'B' : 'E';
      if (!sameAddress(s.gateway, attester.address)) log(`WARNING: service ${id} gateway ${s.gateway} ≠ this gateway's attester ${attester.address}; claims will revert`);
      if (sellerAddress && !sameAddress(s.signer, sellerAddress)) log(`WARNING: service ${id} signer ${s.signer} ≠ FX seller ${sellerAddress}`);
      store.insertService({
        id,
        name: meta.name,
        template,
        circuitId: s.circuitId.toString(),
        processor: getAddress(s.processor),
        payee: getAddress(s.payee),
        signer: getAddress(s.signer),
        gateway: getAddress(s.gateway),
        token: getAddress(s.token),
        price: s.price.toString(),
        grace: Number(s.grace),
        feeBps: Number(s.feeBps),
        toleranceBps: template === 'B' ? cfg.demo.toleranceBps : 0,
        slaSeconds: cfg.demo.serviceSla,
        valueDecimals: 5,
        upstreamUrl: cfg.demo.sellerUrl + meta.path,
        description: meta.description,
        source: 'demo',
        registerTx: null,
        createdAt: nowSec(),
      });
    }
  }

  const gateway = new Gateway(cfg, store, settlement, attester);
  const crank = new Crank(store, settlement, log);
  const accounts = new Accounts(store, cfg, log);

  return {
    cfg,
    store,
    accounts,
    settlement,
    gateway,
    crank,
    seller,
    attester,
    demoServiceIds,
    log,
    async close() {
      crank.stop();
      await seller?.stop();
      store.close();
    },
  };
}
