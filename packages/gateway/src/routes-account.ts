/**
 * Customer-facing API: accounts, sign-in (API key or wallet), balance, history, and the protected call.
 *
 *   POST /v1/accounts                     {name}                 → new account + API key (+ test credit on test deployments)
 *   POST /v1/auth/wallet/challenge        {address}              → message to sign (no transaction, no gas)
 *   POST /v1/auth/wallet/verify           {address, signature}   → session (+ API key on first sign-in)
 *   POST /v1/auth/signin                  {apiKey}               → session
 *   POST /v1/auth/signout
 *   GET  /v1/me                                                   → account, balance, totals
 *   GET  /v1/me/calls                                             → this account's calls, in plain language
 *   POST /v1/me/credits                                           → add test credit (test-token deployments only)
 *   POST /v1/me/key/rotate                                        → new API key (old one stops working)
 *   POST /v1/me/settings                  {name?, maxPrice?}
 *   GET  /v1/protected/:serviceId?…       Authorization: Bearer ck_…   → the API's data, paid only if it was right
 */
import type { Express, Request, Response } from 'express';
import { getAddress, isAddress } from 'ethers';
import { ClauseClient } from '@clause/core';
import type { AppContext } from './bootstrap.js';
import { HttpError } from './gateway.js';
import { publicAccount } from './accounts.js';
import { rateLimit } from './ratelimit.js';
import type { AccountRow, CallRow } from './db.js';

type Outcome = 'paid' | 'refunded' | 'pending' | 'not-charged';

/** Plain-language result of one call, for the dashboard. */
export function describeCall(c: CallRow, price: string) {
  const r = c.resolution;
  let outcome: Outcome;
  let summary: string;
  if (c.state === 'paid') {
    outcome = 'paid';
    summary = r === 'dispute-rejected' ? 'Disputed, but the data matched the promise — paid' : r === 'window-elapsed' ? 'Delivered — paid' : 'Delivered as promised — paid';
  } else if (c.state === 'refunded' || c.state === 'reclaimed') {
    outcome = 'refunded';
    summary =
      r === 'dispute-refunded'
        ? 'The data broke the promise — refunded'
        : r === 'seller-failed'
          ? 'The API reported a failure — refunded'
          : r === 'gateway-failed'
            ? 'The API did not respond — refunded'
            : 'Nothing was delivered in time — refunded';
  } else if (c.state === 'error') {
    outcome = 'not-charged';
    summary = 'The payment could not be started — not charged';
  } else {
    outcome = 'pending';
    summary = c.state === 'claimed' ? 'Delivered — checking' : 'In progress';
  }
  return {
    callId: c.callId,
    serviceId: c.serviceId,
    outcome,
    summary,
    charged: outcome === 'paid' ? price : '0',
    price,
    reason: c.failureReason,
    createdAt: c.createdAt,
    settledAt: c.settledAt,
  };
}

const SIMULATE: Record<string, (template: 'E' | 'B') => string> = {
  outage: () => 'kill',
  'bad-data': (t) => (t === 'E' ? 'tamper' : 'drift'),
  late: () => 'late',
  error: () => 'error',
};

export function mountAccountRoutes(app: Express, ctx: AppContext) {
  const { cfg, store, accounts, settlement } = ctx;
  const signupLimiter = rateLimit('signup', 10, 60_000);
  const authLimiter = rateLimit('auth', 30, 60_000);
  const creditLimiter = rateLimit('credits', Number(process.env.DEMO_FUND_PER_MINUTE ?? 10), 60_000);
  const protectedLimiter = rateLimit('protected', 300, 60_000);

  const session = (req: Request) => accounts.authenticate(req.get('authorization'), req.get('x-api-key') ?? undefined, true);
  const originOf = (req: Request) => req.get('origin') ?? cfg.webUrl;

  async function balanceOf(a: AccountRow) {
    const [balance, reserved] = [await settlement.balanceOf(a.walletAddress, cfg.token.address), store.exposure(a.walletAddress, cfg.token.address)];
    return { balance: balance.toString(), available: (balance - reserved).toString() };
  }

  async function welcomeCredit(a: AccountRow): Promise<{ amount: string; txHash: string | null } | null> {
    if (!cfg.testToken) return null;
    try {
      const { txHash } = await settlement.fund(a.walletAddress, cfg.demo.fundAmount);
      return { amount: cfg.demo.fundAmount.toString(), txHash };
    } catch (e: any) {
      ctx.log(`welcome credit failed for ${a.id}: ${e?.message ?? e}`);
      return null;
    }
  }

  // ── sign up / sign in ──
  app.post('/v1/accounts', signupLimiter, async (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (name.length > 60) throw new HttpError(400, 'Please use a name of 60 characters or fewer.');
    const { account, apiKey } = accounts.create(name || 'My workspace');
    const credit = await welcomeCredit(account);
    res.status(201).json({ account: publicAccount(account), apiKey, session: accounts.startSession(account), welcomeCredit: credit });
  });

  app.post('/v1/auth/wallet/challenge', authLimiter, (req, res) => {
    const address = req.body?.address;
    if (!isAddress(address)) throw new HttpError(400, 'That is not a valid wallet address.');
    res.json({ message: accounts.walletChallenge(getAddress(address), originOf(req)) });
  });

  app.post('/v1/auth/wallet/verify', authLimiter, async (req, res) => {
    const { address, signature } = req.body ?? {};
    if (!isAddress(address) || typeof signature !== 'string') throw new HttpError(400, 'Address and signature are required.');
    const { account, apiKey } = accounts.walletSignIn(getAddress(address), signature, originOf(req));
    const credit = apiKey ? await welcomeCredit(account) : null;
    res.json({ account: publicAccount(account), session: accounts.startSession(account), apiKey: apiKey ?? null, welcomeCredit: credit });
  });

  app.post('/v1/auth/signin', authLimiter, (req, res) => {
    const account = accounts.authenticate(undefined, String(req.body?.apiKey ?? '').trim());
    res.json({ account: publicAccount(account), session: accounts.startSession(account) });
  });

  app.post('/v1/auth/signout', (req, res) => {
    const m = req.get('authorization')?.match(/^Bearer\s+(cs_[0-9a-f]{48})$/i);
    if (m) accounts.endSession(m[1]);
    res.json({ ok: true });
  });

  // ── account ──
  app.get('/v1/me', async (req, res) => {
    const a = session(req);
    const st = store.stats(undefined, a.walletAddress);
    res.json({
      account: publicAccount(a),
      ...(await balanceOf(a)),
      token: cfg.token,
      testCredits: cfg.testToken,
      network: { chainId: cfg.chainId, name: cfg.chainId === 31337 ? 'Local test network' : cfg.chainId === 1952 ? 'X Layer testnet' : cfg.chainId === 196 ? 'X Layer' : `chain ${cfg.chainId}`, escrow: cfg.escrowAddress, rpcUrl: cfg.publicRpcUrl },
      totals: {
        calls: st.calls,
        paid: st.paid,
        refunded: st.refunded,
        pending: st.pending,
        spent: st.paidVolume,
        refundedAmount: st.refundVolume,
      },
    });
  });

  app.get('/v1/me/calls', (req, res) => {
    const a = session(req);
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    const names = new Map(store.listServices().map((s) => [s.id, s]));
    const calls = store.listCalls({ buyer: a.walletAddress, limit }).map((c) => ({
      ...describeCall(c, names.get(c.serviceId)?.price ?? '0'),
      service: names.get(c.serviceId)?.name ?? `API #${c.serviceId}`,
    }));
    res.json({ calls });
  });

  app.post('/v1/me/credits', creditLimiter, async (req, res) => {
    const a = session(req);
    if (!cfg.testToken) throw new HttpError(403, 'Test credit is only available on test networks. Add funds from your wallet instead.');
    const bal = await settlement.balanceOf(a.walletAddress, cfg.token.address);
    if (bal >= cfg.demo.fundAmount * 5n) throw new HttpError(429, 'You already have plenty of test credit.');
    const { txHash } = await settlement.fund(a.walletAddress, cfg.demo.fundAmount);
    res.json({ added: cfg.demo.fundAmount.toString(), txHash, ...(await balanceOf(a)) });
  });

  app.post('/v1/me/key/rotate', authLimiter, (req, res) => {
    const a = session(req);
    res.json({ apiKey: accounts.rotate(a), account: publicAccount(store.getAccount(a.id)!) });
  });

  app.post('/v1/me/settings', (req, res) => {
    const a = session(req);
    const { name, maxPrice } = req.body ?? {};
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 60)) throw new HttpError(400, 'Name must be 1–60 characters.');
    if (maxPrice !== undefined && (typeof maxPrice !== 'string' || !/^\d{1,28}$/.test(maxPrice) || BigInt(maxPrice) === 0n)) {
      throw new HttpError(400, 'The per-call limit must be a positive amount.');
    }
    store.updateAccountSettings(a.id, { name: name?.trim(), maxPrice });
    res.json({ account: publicAccount(store.getAccount(a.id)!) });
  });

  // ── the protected call ──
  app.get('/v1/protected/:serviceId', protectedLimiter, async (req: Request, res: Response) => {
    const a = session(req);
    const service = store.getService(String(req.params.serviceId));
    if (!service) throw new HttpError(404, `There is no API with id ${req.params.serviceId}. See GET /v1/services.`);

    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) if (typeof v === 'string' && k.length <= 64 && v.length <= 256) query.set(k, v);

    // Test deployments: try the protection without breaking a real API (scoped to this account only).
    const simulate = req.get('x-pennyhound-simulate');
    const demoSession = `acct-${a.id.slice(4)}`;
    let fault: string | null = null;
    if (simulate) {
      if (!cfg.testToken) throw new HttpError(400, 'Simulated failures are only available on test networks.');
      const f = SIMULATE[simulate];
      if (!f) throw new HttpError(400, `X-PennyHound-Simulate must be one of: ${Object.keys(SIMULATE).join(', ')}`);
      if (!ctx.gateway.isDemoUpstream(service)) throw new HttpError(400, 'Simulated failures only work on the built-in demo APIs.');
      fault = f(service.template);
    }

    // The account's managed wallet pays through Clause's own x402 endpoint (loopback), exactly like any agent would.
    const internal = `http://127.0.0.1:${req.socket.localPort}`;
    const toInternal = (u: string) => (u.startsWith(cfg.publicUrl) ? internal + u.slice(cfg.publicUrl.length) : u);
    const client = new ClauseClient({
      signer: accounts.wallet(a),
      maxPrice: BigInt(a.maxPrice),
      decide: 'auto',
      extraHeaders: { 'X-Clause-Demo-Session': demoSession },
      fetchImpl: ((u: any, init: any) => fetch(toInternal(String(u)), init)) as typeof fetch,
    });

    const admin = (path: string, body: unknown) =>
      fetch(`${cfg.demo.sellerAdminUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (fault) await admin('/fault', { session: demoSession, fault });
    let r;
    try {
      r = await client.fetch(`${internal}/v1/call/${service.id}${query.size ? `?${query}` : ''}`);
    } finally {
      if (fault) await admin('/revive', { session: demoSession });
    }

    const callId = r.payment?.callId;
    const receipt = callId ? `${cfg.webUrl}/#/receipt/${callId}` : null;
    if (callId) {
      res.setHeader('X-PennyHound-Call-Id', callId);
      res.setHeader('X-PennyHound-Receipt', receipt!);
    }

    // Not charged at all: quote refused, limit, balance, API down before a quote…
    if (!r.payment) {
      let msg = r.error ?? 'The call could not be made.';
      try {
        msg = JSON.parse(r.text)?.error ?? msg;
      } catch {
        /* keep */
      }
      const friendly = /insufficient escrow balance/.test(msg)
        ? 'Not enough balance. Add credit in your dashboard, then try again.'
        : /price above maxPrice/.test(msg)
          ? `This API costs more than your per-call limit. Raise the limit in Settings if that is expected.`
          : /seller unavailable/.test(msg)
            ? 'The API is unavailable right now. You were not charged.'
            : msg;
      res.setHeader('X-PennyHound-Outcome', 'not-charged');
      res.setHeader('X-PennyHound-Charged', '0');
      return res.status(r.status === 402 ? 402 : r.status >= 400 ? r.status : 502).json({ error: friendly, outcome: 'not-charged', charged: '0' });
    }

    const resolution = r.decision?.payment?.resolution ?? r.payment.resolution;
    const paid = resolution === 'buyer-confirmed' || resolution === 'window-elapsed' || resolution === 'dispute-rejected';
    const refunded = resolution === 'seller-failed' || resolution === 'gateway-failed' || resolution === 'dispute-refunded' || resolution === 'unreported';
    const outcome: Outcome = paid ? 'paid' : refunded ? 'refunded' : 'pending';
    res.setHeader('X-PennyHound-Outcome', outcome);
    res.setHeader('X-PennyHound-Charged', paid ? service.price : '0');

    if (paid) {
      res.status(200).setHeader('Content-Type', 'application/json');
      return res.send(Buffer.from(r.body));
    }
    if (refunded) {
      const why =
        resolution === 'dispute-refunded'
          ? `The API returned data that broke its promise (${r.decision?.check.problems[0] ?? 'did not match the quote'}).`
          : resolution === 'seller-failed'
            ? 'The API reported that it failed.'
            : 'The API did not respond.';
      return res.status(502).json({ error: `${why} You were refunded automatically.`, outcome: 'refunded', charged: '0', callId, receipt });
    }
    return res.status(202).json({ error: 'The call is still being settled. Check the receipt in a moment.', outcome: 'pending', callId, receipt });
  });
}
