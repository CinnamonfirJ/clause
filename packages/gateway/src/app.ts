import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Contract, getAddress, isAddress } from 'ethers';
import {
  CLAUSE_ESCROW_ABI,
  encodeHeader,
  evaluate,
  FIELD_LAYOUT,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  hexToBytes,
  INPUT_LENGTH,
  mandatoryVectors,
  netlistFor,
  simulate,
  sameAddress,
  TEMPLATES,
  X402_DEVIATION_NOTE,
  type TemplateId,
} from '@clause/core';
import type { AppContext } from './bootstrap.js';
import { REPO_ROOT } from './config.js';
import { nowSec, type ServiceRow } from './db.js';
import { HttpError } from './gateway.js';
import { rateLimit } from './ratelimit.js';
import { mountAccountRoutes } from './routes-account.js';
import { mountErc8183Routes } from './routes-erc8183.js';
import { assertUpstreamAllowed } from './net-guard.js';

const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;

function demoSession(req: Request): string | null {
  const s = req.get('X-Clause-Demo-Session');
  return s && SESSION_RE.test(s) ? s : null;
}

/** A service's bond and track record, read from the escrow (the chain is the source, not the gateway's DB). */
export interface Trust {
  bond: string;
  paid: number;
  refunded: number;
  disputesWon: number;
  disputesLost: number;
  slashed: string;
  readAt: number;
}
const trustCache = new Map<string, Trust>();
const TRUST_TTL_MS = 10_000;

async function refreshTrust(ctx: AppContext, ids: string[]) {
  const stale = ids.filter((id) => Date.now() - (trustCache.get(id)?.readAt ?? 0) > TRUST_TTL_MS);
  if (!stale.length) return;
  const escrow = new Contract(ctx.cfg.escrowAddress, CLAUSE_ESCROW_ABI as unknown as string[], ctx.settlement.provider);
  await Promise.all(
    stale.map(async (id) => {
      try {
        const [bond, r] = await Promise.all([escrow.bondOf(BigInt(id)), escrow.reputation(BigInt(id))]);
        trustCache.set(id, {
          bond: bond.toString(),
          paid: Number(r.paid),
          refunded: Number(r.refunded),
          disputesWon: Number(r.disputesWon),
          disputesLost: Number(r.disputesLost),
          slashed: r.slashed.toString(),
          readAt: Date.now(),
        });
      } catch {
        // An escrow without bonds (older deployment) or an RPC hiccup: leave the last reading, if any.
      }
    }),
  );
}

function serviceView(ctx: AppContext, s: ServiceRow) {
  const stats = ctx.store.stats(s.id);
  const circuit = ctx.cfg.circuits[s.template];
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    template: s.template,
    templateName: TEMPLATES[s.template].name,
    rule: TEMPLATES[s.template].rule,
    circuitId: s.circuitId,
    processor: s.processor,
    circuitStatus: circuit.status,
    tapeoutUrl: circuit.tapeoutUrl || null,
    price: s.price,
    token: { address: s.token, symbol: ctx.cfg.token.symbol, decimals: ctx.cfg.token.decimals },
    grace: s.grace,
    slaSeconds: s.slaSeconds,
    toleranceBps: s.toleranceBps,
    valueDecimals: s.valueDecimals,
    feeBps: s.feeBps,
    payee: s.payee,
    signer: s.signer,
    gateway: s.gateway,
    source: s.source,
    ...(s.source === 'demo' ? { upstreamUrl: s.upstreamUrl } : {}),
    endpoint: `${ctx.cfg.publicUrl}/v1/call/${s.id}`,
    /** What a customer's tool calls with its API key (Clause pays, checks, refunds). */
    protectedEndpoint: `${ctx.cfg.publicUrl}/v1/protected/${s.id}`,
    exampleQuery: s.source === 'demo' ? 'pair=USDNGN' : '',
    refundRate: stats.refundRate,
    stats,
    /** On-chain bond and reputation; null until first read (or on an escrow without bonds). */
    trust: trustCache.get(s.id) ?? null,
    createdAt: s.createdAt,
  };
}

function badgeSvg(label: string, value: string) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const lw = 92;
  const vw = Math.max(120, value.length * 6.6 + 16);
  const w = lw + vw;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="22" role="img" aria-label="${esc(label)}: ${esc(value)}">
<title>${esc(label)}: ${esc(value)}</title>
<rect width="${w}" height="22" rx="3" fill="#111B2B"/>
<rect x="${lw}" width="${vw}" height="22" rx="3" fill="#FFB86B"/>
<rect x="${lw}" width="4" height="22" fill="#FFB86B"/>
<g font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="11">
<text x="9" y="15" fill="#FFB86B" font-weight="700" letter-spacing="1">${esc(label)}</text>
<text x="${lw + 8}" y="15" fill="#0A0B12">${esc(value)}</text>
</g></svg>`;
}

export function createApp(ctx: AppContext) {
  const { cfg, store, gateway, settlement, crank } = ctx;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');

  // CORS — the frontend may be served from DeWEB / TapeKit on a different origin.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', `Content-Type, ${HEADER_PAYMENT_SIGNATURE}, X-Clause-Demo-Session, X-PennyHound-Simulate, X-Api-Key, Authorization`);
    res.setHeader('Access-Control-Expose-Headers', `${HEADER_PAYMENT_RESPONSE}, ${HEADER_PAYMENT_REQUIRED}, X-Clause-Call-Id, X-PennyHound-Call-Id, X-PennyHound-Outcome, X-PennyHound-Charged, X-PennyHound-Receipt`);
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  // ─── Meta ─────────────────────────────────────────────────────────────────
  app.get('/v1/health', (_req, res) => {
    res.json({ ok: true, mode: cfg.mode, time: nowSec() });
  });

  app.get('/v1/config', (_req, res) => {
    res.json({
      mode: cfg.mode,
      chainId: cfg.chainId,
      network: `eip155:${cfg.chainId}`,
      escrow: cfg.escrowAddress,
      token: cfg.token,
      gatewayAddress: ctx.attester.address,
      explorerUrl: cfg.explorerUrl || null,
      // What a browser needs to verify a call against the chain itself, without trusting this gateway.
      chain: {
        name: cfg.chainId === 31337 ? 'Local Hardhat chain' : cfg.chainId === 1952 ? 'X Layer testnet' : cfg.chainId === 196 ? 'X Layer mainnet' : `chain ${cfg.chainId}`,
        local: cfg.chainId === 31337,
        rpcUrl: cfg.publicRpcUrl,
        explorerUrl: cfg.explorerUrl || null,
        deployBlock: cfg.deployBlock,
        processorKind: cfg.processorKind,
      },
      verdictSource: settlement.verdictSource,
      disputeWindow: cfg.disputeWindow,
      testToken: cfg.testToken,
      circuits: {
        E: { ...cfg.circuits.E, ...TEMPLATES.E },
        B: { ...cfg.circuits.B, ...TEMPLATES.B },
      },
      x402: { version: 2, deviation: X402_DEVIATION_NOTE },
      demo: {
        walletFreeRegistration: cfg.testToken && cfg.chainId !== 196,
        sellerEmbedded: cfg.demo.sellerEmbedded,
        fundAmount: cfg.demo.fundAmount.toString(),
        services: ctx.demoServiceIds,
        faucet: cfg.testToken && (!!cfg.demo.funderPrivateKey || cfg.chainId === 31337),
      },
      crankIntervalMs: cfg.crankIntervalMs,
      voucherTtlSeconds: cfg.voucherTtlSeconds,
      inputLength: INPUT_LENGTH,
      layout: FIELD_LAYOUT,
    });
  });

  app.get('/v1/stats', (_req, res) => {
    res.json({ ...store.stats(), mode: cfg.mode, services: store.listServices().length, crank: { last: crank.last, ticks: crank.totalTicks } });
  });

  // ─── Customer accounts + the protected call (routes-account.ts) ──────────
  mountAccountRoutes(app, ctx);
  mountErc8183Routes(app, ctx);

  // ─── Services (catalog + seller console) ─────────────────────────────────
  app.get('/v1/services', async (_req, res) => {
    const list = store.listServices();
    await refreshTrust(ctx, list.map((s) => s.id));
    res.json({ services: list.map((s) => serviceView(ctx, s)) });
  });

  app.get('/v1/services/:id', async (req, res) => {
    const s = store.getService(req.params.id);
    if (!s) throw new HttpError(404, 'unknown service');
    await refreshTrust(ctx, [s.id]);
    res.json(serviceView(ctx, s));
  });

  app.get('/v1/services/:id/badge.svg', (req, res) => {
    const s = store.getService(req.params.id);
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=60');
    if (!s) return res.status(404).send(badgeSvg('PENNYHOUND', 'unknown service'));
    const st = store.stats(s.id);
    const rate = st.paid + st.refunded ? `${(st.refundRate * 100).toFixed(1)}% refunded` : 'no calls yet';
    res.send(badgeSvg('PENNYHOUND', `provably refundable · ${s.template} · ${rate}`));
  });

  app.post('/v1/services', rateLimit('register', 20, 60_000), async (req, res) => {
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const template = b.template as TemplateId;
    if (!name || name.length > 80) throw new HttpError(400, 'name is required (≤ 80 chars)');
    if (template !== 'E' && template !== 'B') throw new HttpError(400, 'template must be E or B');
    const upstream = String(b.upstreamUrl ?? '').trim();
    try {
      await assertUpstreamAllowed(upstream, cfg.allowPrivateUpstreams);
    } catch (e: any) {
      throw new HttpError(400, e.message);
    }
    const toleranceBps = template === 'B' ? Number(b.toleranceBps ?? 0) : 0;
    const slaSeconds = Number(b.slaSeconds ?? 10);
    const valueDecimals = Number(b.valueDecimals ?? 0);
    if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps > 10_000) throw new HttpError(400, 'toleranceBps must be 0–10000');
    if (!Number.isInteger(slaSeconds) || slaSeconds < 1 || slaSeconds > 300) throw new HttpError(400, 'slaSeconds must be 1–300');
    if (!Number.isInteger(valueDecimals) || valueDecimals < 0 || valueDecimals > 9) throw new HttpError(400, 'valueDecimals must be 0–9');
    const description = String(b.description ?? '').slice(0, 280);

    let row: ServiceRow;
    {
      // Normally the seller registers on-chain with their own wallet and we index it after verifying.
      // Test-token deployments (local chain / testnet demo) may instead ask the demo funder to submit the same
      // permissionless registerService transaction, so the console works without a browser wallet. Never on mainnet.
      let id = String(b.serviceId ?? '');
      let registerTx: string | null = typeof b.txHash === 'string' ? b.txHash : null;
      if (!id && b.registerVia === 'demo-funder') {
        if (!cfg.testToken || cfg.chainId === 196) throw new HttpError(403, 'wallet-free registration is only available on test-token deployments');
        const tpl = template;
        const price = String(b.price ?? '');
        const grace = Number(b.grace ?? 5);
        if (!/^\d{1,28}$/.test(price) || BigInt(price) === 0n) throw new HttpError(400, 'price must be a positive integer in token base units');
        if (!Number.isInteger(grace) || grace < 0 || grace > 3600) throw new HttpError(400, 'grace must be 0–3600 seconds');
        if (!isAddress(b.payee) || !isAddress(b.signer)) throw new HttpError(400, 'payee and signer must be addresses');
        const c = cfg.circuits[tpl];
        if (!c.processor || !c.circuitId) throw new HttpError(503, 'no circuit configured for this template');
        try {
          const r = await settlement.registerServiceAsFunder({ processor: c.processor, circuitId: BigInt(c.circuitId), payee: getAddress(b.payee), signer: getAddress(b.signer), gateway: ctx.attester.address, price: BigInt(price), grace });
          id = r.serviceId;
          registerTx = r.txHash;
        } catch (e: any) {
          throw new HttpError(502, 'registration transaction failed', { reason: e?.reason ?? e?.message });
        }
      }
      if (!/^\d+$/.test(id)) throw new HttpError(400, 'serviceId (from the ServiceRegistered event) is required');
      if (store.getService(id)) throw new HttpError(409, 'service already indexed');
      const escrow = new Contract(cfg.escrowAddress, CLAUSE_ESCROW_ABI as unknown as string[], settlement.provider);
      let s: any;
      try {
        s = await escrow.getService(BigInt(id));
      } catch {
        throw new HttpError(404, 'service not found on-chain');
      }
      if (!sameAddress(s.gateway, ctx.attester.address)) throw new HttpError(400, `service gateway ${s.gateway} is not this gateway (${ctx.attester.address})`);
      const circuitId = s.circuitId.toString();
      const tpl: TemplateId | null = circuitId === cfg.circuits.E.circuitId ? 'E' : circuitId === cfg.circuits.B.circuitId ? 'B' : null;
      if (!tpl) throw new HttpError(400, `circuit ${circuitId} is not a known Clause template`);
      // Circuit ids are only meaningful per processor (TAP-02: ids start at 1 in every processor contract). Without this
      // check a seller could register "circuit 1" on a processor of its own that always answers "pay".
      if (!sameAddress(s.processor, cfg.circuits[tpl].processor)) {
        throw new HttpError(400, `service processor ${s.processor} is not the configured Clause processor (${cfg.circuits[tpl].processor})`);
      }
      row = {
        id,
        name,
        template: tpl,
        circuitId,
        processor: getAddress(s.processor),
        payee: getAddress(s.payee),
        signer: getAddress(s.signer),
        gateway: getAddress(s.gateway),
        token: getAddress(s.token),
        price: s.price.toString(),
        grace: Number(s.grace),
        feeBps: Number(s.feeBps),
        toleranceBps: tpl === 'B' ? toleranceBps : 0,
        slaSeconds,
        valueDecimals,
        upstreamUrl: upstream,
        description,
        source: 'seller',
        registerTx,
        createdAt: nowSec(),
      };
    }
    store.insertService(row);
    res.status(201).json(serviceView(ctx, row));
  });

  // ─── x402 paid endpoints ──────────────────────────────────────────────────
  async function x402(req: Request, res: Response, serviceId: string | undefined) {
    if (!serviceId) throw new HttpError(404, 'no service configured for this route');
    const service = store.getService(serviceId);
    if (!service) throw new HttpError(404, 'unknown service');
    const session = demoSession(req);
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) {
      if (k === 'service' || typeof v !== 'string') continue;
      if (k.length > 64 || v.length > 256) throw new HttpError(400, 'query parameter too long');
      query.set(k, v);
    }
    const resource = `${cfg.publicUrl}${req.originalUrl.split('?')[0]}`;
    const sig = req.get(HEADER_PAYMENT_SIGNATURE);
    if (!sig) {
      const body = await gateway.quote(service, query, resource, session);
      res.status(402).setHeader(HEADER_PAYMENT_REQUIRED, encodeHeader(body));
      return res.json(body);
    }
    const r = await gateway.pay(service, query, sig, session);
    res.status(r.status).setHeader(HEADER_PAYMENT_RESPONSE, encodeHeader(r.payment));
    res.setHeader('Content-Type', r.contentType);
    res.send(Buffer.from(r.body));
  }

  app.get('/v1/rate', (req, res) => x402(req, res, (req.query.service as string) || ctx.demoServiceIds.fxLive));
  app.get('/v1/call/:serviceId', (req, res) => x402(req, res, req.params.serviceId));

  // ─── Receipts & calls ─────────────────────────────────────────────────────
  // The seller's bond that compensated the buyer, read from the settlement transaction itself (cached once final).
  const slashCache = new Map<string, { amount: string; bondLeft: string } | null>();
  const slashFor = async (callId: string, txHash: string | undefined) => {
    if (!txHash) return null;
    if (slashCache.has(callId)) return slashCache.get(callId)!;
    const rc = await ctx.settlement.provider.getTransactionReceipt(txHash).catch(() => null);
    if (!rc) return null;
    const iface = new Contract(cfg.escrowAddress, CLAUSE_ESCROW_ABI as unknown as string[]).interface;
    let found: { amount: string; bondLeft: string } | null = null;
    for (const l of rc.logs) {
      if (l.address.toLowerCase() !== cfg.escrowAddress.toLowerCase()) continue;
      const p = (() => {
        try {
          return iface.parseLog(l);
        } catch {
          return null;
        }
      })();
      if (p?.name === 'Slashed' && String(p.args.callId).toLowerCase() === callId) found = { amount: p.args.amount.toString(), bondLeft: p.args.bondLeft.toString() };
    }
    slashCache.set(callId, found);
    return found;
  };

  app.get('/v1/receipts/:callId', async (req, res) => {
    if (!/^0x[0-9a-fA-F]{64}$/.test(req.params.callId)) throw new HttpError(400, 'callId must be bytes32 hex');
    const id = req.params.callId.toLowerCase();
    const r: any = gateway.receipt(id);
    const slash = r?.pot?.resolution && r?.pot?.resolve?.hash ? await slashFor(id, r.pot.resolve.hash) : null;
    res.json({ ...r, slash });
  });

  // The buyer's decision on a delivery: POST {sig} with an EIP-712 Confirm / Dispute {callId} signed by the buyer.
  const decideLimiter = rateLimit('decide', 120, 60_000);
  const callIdParam = (req: Request) => {
    const id = String(req.params.callId ?? '');
    if (!/^0x[0-9a-fA-F]{64}$/.test(id)) throw new HttpError(400, 'callId must be bytes32 hex');
    return id.toLowerCase();
  };
  app.post('/v1/calls/:callId/confirm', decideLimiter, async (req, res) => {
    res.json({ payment: await gateway.decide(callIdParam(req), 'Confirm', req.body?.sig) });
  });
  app.post('/v1/calls/:callId/dispute', decideLimiter, async (req, res) => {
    res.json({ payment: await gateway.decide(callIdParam(req), 'Dispute', req.body?.sig) });
  });
  app.get('/v1/calls/:callId', (req, res) => {
    const call = store.getCall(callIdParam(req));
    if (!call) throw new HttpError(404, 'unknown callId');
    res.json({ payment: gateway.paymentFor(call) });
  });

  app.get('/v1/calls', (req, res) => {
    const buyer = typeof req.query.buyer === 'string' && isAddress(req.query.buyer) ? req.query.buyer : undefined;
    const session = typeof req.query.session === 'string' && SESSION_RE.test(req.query.session) ? req.query.session : undefined;
    const serviceId = typeof req.query.service === 'string' ? req.query.service : undefined;
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    const calls = store.listCalls({ buyer, session, serviceId, limit }).map((c) => ({
      callId: c.callId,
      serviceId: c.serviceId,
      buyer: c.buyer,
      state: c.state,
      pot: gateway.potState(c),
      resolution: c.resolution,
      disputed: c.disputed,
      disputeUntil: c.disputeUntil,
      verdict: c.verdict,
      expectedVerdict: c.expectedVerdict,
      failureReason: c.failureReason,
      skipReason: c.skipReason,
      deliveredValue: c.attestation?.statusOK ? c.attestation.deliveredValue : null,
      settleTx: c.settleTx,
      settleTxUrl: settlement.txUrl(c.settleTx),
      createdAt: c.createdAt,
      settledAt: c.settledAt,
    }));
    res.json({ calls });
  });

  // ─── Accounts ─────────────────────────────────────────────────────────────
  app.get('/v1/accounts/:address', async (req, res) => {
    if (!isAddress(req.params.address)) throw new HttpError(400, 'invalid address');
    const addr = getAddress(req.params.address);
    const [balance, pw] = await Promise.all([settlement.balanceOf(addr, cfg.token.address), settlement.pendingWithdrawal(addr, cfg.token.address)]);
    const reserved = store.exposure(addr, cfg.token.address);
    res.json({
      address: addr,
      token: cfg.token,
      balance: balance.toString(),
      reserved: reserved.toString(),
      available: (balance - reserved).toString(),
      pendingWithdrawal: { amount: pw.amount.toString(), requestedAt: pw.requestedAt },
      mode: cfg.mode,
    });
  });

  // ─── Rule tester (gas-free) ───────────────────────────────────────────────
  async function ruleTest(req: Request, res: Response) {
    const s = store.getService(req.params.serviceId as string);
    if (!s) throw new HttpError(404, 'unknown service');
    const src = { ...(req.query as Record<string, unknown>), ...(req.body ?? {}) };
    let inputHex = typeof src.input === 'string' ? src.input : undefined;
    if (!inputHex && typeof src.callId === 'string') inputHex = store.getCall(src.callId)?.inputHex ?? undefined;
    if (!inputHex) inputHex = mandatoryVectors().find((v) => v.template === s.template)!.input;
    let bytes: Uint8Array;
    try {
      bytes = hexToBytes(inputHex);
    } catch {
      throw new HttpError(400, 'input must be hex');
    }
    if (bytes.length !== INPUT_LENGTH) throw new HttpError(400, `input must be exactly ${INPUT_LENGTH} bytes (got ${bytes.length})`);
    const e = evaluate(s.template, bytes);
    // Verdict through real gates (reference NAND netlist); the behavioural model explains it clause by clause.
    const net = netlistFor(s.template);
    const gateVerdict = simulate(net, bytes);
    let onchain: Record<string, unknown> | null = null;
    if (src.onchain === '1' || src.onchain === true || src.onchain === 'true') {
      try {
        const verdict = await settlement.preview(s, bytes);
        onchain = { available: true, verdict, agrees: verdict === gateVerdict, via: `ClauseEscrow.previewVerdict(${s.id}) → ${s.processor}`, circuitStatus: cfg.circuits[s.template].status };
      } catch (err: any) {
        onchain = { available: false, reason: err?.shortMessage ?? err?.message ?? String(err) };
      }
    }
    res.json({
      serviceId: s.id,
      template: s.template,
      rule: TEMPLATES[s.template].rule,
      ignored: TEMPLATES[s.template].ignored,
      circuitId: s.circuitId,
      input: inputHex.toLowerCase(),
      verdict: gateVerdict,
      clauses: e.clauses,
      fields: e.fields,
      engine: {
        id: 'clause-nand-netlist-sim',
        kind: 'netlist-sim',
        gates: net.stats.nand,
        depth: net.stats.depth,
        referenceVerdict: e.verdict,
        agreesWithReference: gateVerdict === e.verdict,
        note: `Simulated gate by gate on the Clause NAND netlist (${net.stats.nand} NAND2) — the same gates the escrow's processor evaluates on-chain when a buyer disputes.`,
      },
      onchain,
    });
  }
  app.get('/v1/rule/:serviceId/test', ruleTest);
  app.post('/v1/rule/:serviceId/test', ruleTest);

  // ─── Crank ────────────────────────────────────────────────────────────────
  app.post('/internal/crank', rateLimit('crank', 30, 60_000), async (req, res) => {
    if (cfg.crankToken && req.get('Authorization') !== `Bearer ${cfg.crankToken}`) throw new HttpError(401, 'crank token required');
    res.json(await crank.tick());
  });

  // ─── Demo ─────────────────────────────────────────────────────────────────
  const fundLimiter = rateLimit('fund', Number(process.env.DEMO_FUND_PER_MINUTE ?? 10), 60_000);
  app.post('/demo/fund', fundLimiter, async (req, res) => {
    const addr = req.body?.address;
    if (!isAddress(addr)) throw new HttpError(400, 'address required');
    if (!cfg.testToken) throw new HttpError(503, 'this gateway uses a real stablecoin — deposit into the escrow from your wallet');
    const amount = cfg.demo.fundAmount;
    const bal = await settlement.balanceOf(addr, cfg.token.address);
    if (bal >= amount * 3n) throw new HttpError(429, 'this demo agent already has enough demo funds');
    const { txHash } = await settlement.fund(getAddress(addr), amount);
    res.json({ address: getAddress(addr), amount: amount.toString(), txHash, txUrl: settlement.txUrl(txHash), testToken: true });
  });

  async function sellerAdmin(path: string, body: unknown) {
    try {
      const r = await fetch(`${cfg.demo.sellerAdminUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(4000),
      });
      return { status: r.status, json: await r.json() };
    } catch {
      throw new HttpError(503, 'demo seller admin is unreachable');
    }
  }
  const allowGlobalKill = (process.env.DEMO_ALLOW_GLOBAL_KILL ?? 'true') === 'true';
  const demoLimiter = rateLimit('demo-seller', 60, 60_000);
  app.post('/demo/seller/kill', demoLimiter, async (req, res) => {
    const session = typeof req.body?.session === 'string' && SESSION_RE.test(req.body.session) ? req.body.session : null;
    if (!session && !allowGlobalKill) throw new HttpError(403, 'global kill disabled on this gateway; pass a session');
    const r = await sellerAdmin('/kill', { session });
    res.status(r.status).json({ scope: session ? 'session' : 'global', ...r.json });
  });
  app.post('/demo/seller/revive', demoLimiter, async (req, res) => {
    const session = typeof req.body?.session === 'string' && SESSION_RE.test(req.body.session) ? req.body.session : null;
    const r = await sellerAdmin('/revive', { session });
    res.status(r.status).json({ scope: session ? 'session' : 'global', ...r.json });
  });
  app.post('/demo/seller/fault', demoLimiter, async (req, res) => {
    const session = typeof req.body?.session === 'string' && SESSION_RE.test(req.body.session) ? req.body.session : null;
    if (!session && !allowGlobalKill) throw new HttpError(403, 'global faults disabled on this gateway; pass a session');
    const r = await sellerAdmin('/fault', { session, fault: req.body?.fault });
    res.status(r.status).json(r.json);
  });
  app.get('/demo/seller/status', async (req, res) => {
    const session = typeof req.query.session === 'string' && SESSION_RE.test(req.query.session) ? req.query.session : '';
    const r = await sellerAdmin(`/status${session ? `?session=${session}` : ''}`, undefined);
    res.status(r.status).json(r.json);
  });

  // ─── Frontend (single-process deploy) ────────────────────────────────────
  const dist = join(REPO_ROOT, 'packages', 'web', 'dist');
  if (cfg.serveWebDist && existsSync(dist)) {
    // Hashed assets can be cached; index.html must not be, or browsers keep running an old build after a deploy.
    app.use(
      express.static(dist, {
        index: 'index.html',
        setHeaders: (res, file) => res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
      }),
    );
    app.get(/^\/(?!v1\/|demo\/|internal\/).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
  }

  app.use((_req, _res, next) => next(new HttpError(404, 'not found')));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.details });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON body' });
    ctx.log(`unhandled: ${err?.stack ?? err}`);
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
