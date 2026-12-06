/**
 * FX seller — a real HTTP API that implements the Clause seller protocol and signs every delivery
 * with its own key. Rates are LIVE market rates (Coinbase exchange rates, falling back to
 * open.er-api.com); every body says which source and when. If no live rate can be had, the seller
 * admits failure with a signed Failure{callId} — the escrow refunds the buyer at once.
 *
 *   API   :4100  /sealed/{quote,deliver}  → Template E service (delivers the exact sealed bytes)
 *                /live/{quote,deliver}    → Template B service (delivers a fresh rate)
 *   Admin :4101  POST /kill | /revive | /fault, GET /status
 *
 * Faults (to exercise every pot rule on demand):
 *   error   seller admits failure (signed)            → instant refund
 *   kill    seller dies mid-request (no signature)    → gateway attests failure → instant refund
 *   drift   live rate +30 bps, still signed Success   → buyer disputes → circuit refunds
 *   tamper  sealed bytes swapped, signed Success      → buyer disputes → circuit refunds
 *   late    answers after deadline + grace            → buyer disputes → circuit refunds
 *   skew    signs a send time 30 s in the past        → gateway refuses the receipt → refund
 *
 * Kill switch (PRD §6 "POST /demo/seller/kill — demo spine"):
 *   - global: the API listener is actually closed → connections are refused.
 *   - session-scoped (X-Clause-Demo-Session): the seller drops the socket for that session's
 *     requests only, so concurrent public demos don't break each other.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { Wallet } from 'ethers';
import { clauseDomain, hash8, signCallAction, signSellerReceipt, utf8 } from '@clause/core';
import { RateFeed } from './rates.js';

export type Fault = 'none' | 'kill' | 'late' | 'drift' | 'tamper' | 'error' | 'skew';
export const FAULTS: Fault[] = ['none', 'kill', 'late', 'drift', 'tamper', 'error', 'skew'];

export interface DemoSellerOptions {
  port: number;
  adminPort: number;
  host?: string;
  signerKey: string;
  chainId: number;
  escrow: string;
  /** How long the "late" fault waits before answering (must exceed SLA + grace). */
  lateMs?: number;
  /** Auto-revive after a global kill so a public demo heals itself. 0 = never. */
  autoReviveMs?: number;
  /** Rate source (tests inject a fixed one). */
  feed?: RateFeed;
}

const DECIMALS = 5;
export const PAIRS = ['USDNGN', 'EURUSD', 'GBPUSD', 'USDJPY', 'EURNGN', 'GBPNGN', 'USDKES', 'USDGHS', 'USDZAR', 'USDCAD'];

interface SessionState {
  fault: Fault;
  touched: number;
}

export class DemoSeller {
  readonly wallet: Wallet;
  private api?: Server;
  private admin?: Server;
  private sockets = new Set<Socket>();
  readonly feed: RateFeed;
  private sealed = new Map<string, { bytes: Uint8Array; value: number; at: number }>();
  private sessions = new Map<string, SessionState>();
  private globalFault: Fault = 'none';
  private killedAt: number | null = null;
  private reviveTimer?: NodeJS.Timeout;
  private counter = 0;
  stats = { quotes: 0, deliveries: 0, dropped: 0, failures: 0 };

  constructor(readonly o: DemoSellerOptions) {
    this.wallet = new Wallet(o.signerKey);
    this.feed = o.feed ?? new RateFeed();
  }

  get address() {
    return this.wallet.address;
  }

  get running() {
    return this.killedAt === null;
  }

  private stopWarm?: () => void;

  async start() {
    this.stopWarm = this.feed.keepWarm();
    await this.listenApi();
    this.admin = createServer((req, res) => this.handleAdmin(req, res).catch((e) => json(res, 500, { error: String(e?.message ?? e) })));
    await new Promise<void>((r) => this.admin!.listen(this.o.adminPort, this.o.host ?? '127.0.0.1', r));
  }

  async stop() {
    clearTimeout(this.reviveTimer);
    this.stopWarm?.();
    await this.closeApi();
    await new Promise<void>((r) => (this.admin ? this.admin.close(() => r()) : r()));
  }

  private async listenApi() {
    this.api = createServer((req, res) => this.handleApi(req, res).catch((e) => json(res, 500, { error: String(e?.message ?? e) })));
    this.api.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
    await new Promise<void>((r) => this.api!.listen(this.o.port, this.o.host ?? '127.0.0.1', r));
    this.killedAt = null;
  }

  private async closeApi() {
    if (!this.api) return;
    const api = this.api;
    this.api = undefined;
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => api.close(() => r()));
  }

  /** Global hard kill: the API process stops listening. */
  async kill() {
    if (!this.running) return;
    await this.closeApi();
    this.killedAt = Date.now();
    if (this.o.autoReviveMs) this.reviveTimer = setTimeout(() => void this.revive(), this.o.autoReviveMs);
  }

  async revive() {
    clearTimeout(this.reviveTimer);
    if (this.running) return;
    await this.listenApi();
  }

  setFault(session: string | null, fault: Fault) {
    if (!session) {
      this.globalFault = fault;
      return;
    }
    if (fault === 'none') this.sessions.delete(session);
    else this.sessions.set(session, { fault, touched: Date.now() });
    // keep the map bounded
    if (this.sessions.size > 5000) {
      const cutoff = Date.now() - 3600_000;
      for (const [k, v] of this.sessions) if (v.touched < cutoff) this.sessions.delete(k);
    }
  }

  faultFor(session: string | null): Fault {
    if (session) {
      const s = this.sessions.get(session);
      if (s && s.fault !== 'none') return s.fault;
    }
    return this.globalFault;
  }

  status(session: string | null) {
    return {
      seller: 'clause-fx (live market rates)',
      feed: this.feed.status(),
      signer: this.address,
      running: this.running,
      killedAt: this.killedAt,
      autoReviveMs: this.o.autoReviveMs ?? 0,
      globalFault: this.globalFault,
      sessionFault: session ? this.sessions.get(session)?.fault ?? 'none' : null,
      pairs: PAIRS,
      stats: this.stats,
    };
  }

  private body(pair: string, rate: { rate: number; source: string; asOf: number }, extra: Record<string, unknown> = {}) {
    const value = Math.round(rate.rate * 10 ** DECIMALS);
    const text = JSON.stringify({
      pair,
      rate: (value / 10 ** DECIMALS).toFixed(DECIMALS),
      value,
      decimals: DECIMALS,
      asOf: rate.asOf,
      source: rate.source,
      ...extra,
    });
    return { bytes: utf8(text), value };
  }

  private async sign(callId: string, bytes: Uint8Array, value: number, sentAt: number) {
    const domain = clauseDomain(this.o.chainId, this.o.escrow);
    return signSellerReceipt(this.wallet, domain, { callId, responseHash: hash8(bytes), deliveredValue: value, sentAt });
  }

  private async handleApi(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://seller');
    const session = (req.headers['x-clause-demo-session'] as string | undefined) ?? null;
    if (url.pathname === '/health') return json(res, 200, { ok: true });

    const m = url.pathname.match(/^\/(sealed|live)\/(quote|deliver)$/);
    if (!m || req.method !== 'GET') return json(res, 404, { error: 'not found' });
    const [, kind, op] = m;
    const pair = (url.searchParams.get('pair') ?? '').toUpperCase();
    if (!PAIRS.includes(pair)) return json(res, 400, { error: `unknown pair; supported: ${PAIRS.join(', ')}` });

    if (op === 'quote') {
      this.stats.quotes++;
      let live;
      try {
        live = await this.feed.rate(pair);
      } catch (e: any) {
        return json(res, 503, { error: `no live rate for ${pair}: ${e?.message ?? e}` });
      }
      const { bytes, value } = this.body(pair, live, kind === 'sealed' ? { quoteRef: `q${++this.counter}` } : {});
      const ref = `q${kind === 'sealed' ? this.counter : ++this.counter}`;
      if (kind === 'sealed') this.sealed.set(ref, { bytes, value, at: Date.now() });
      this.gcSealed();
      res.writeHead(200, { 'content-type': 'application/json', 'x-clause-value': String(value), 'x-clause-quote-ref': ref });
      return res.end(bytes);
    }

    // deliver
    const fault = this.faultFor(session);
    const callId = req.headers['x-clause-call-id'] as string | undefined;
    if (!callId || !/^0x[0-9a-fA-F]{64}$/.test(callId)) return json(res, 400, { error: 'missing X-Clause-Call-Id' });
    if (fault === 'kill') {
      this.stats.dropped++;
      req.socket.destroy(); // the seller "dies" mid-request: no response, no signature
      return;
    }
    if (fault === 'error') return this.admitFailure(res, callId, 'rate engine unavailable (injected fault)');
    if (fault === 'late') await sleep(this.o.lateMs ?? 10_000);

    let bytes: Uint8Array;
    let value: number;
    if (kind === 'sealed') {
      const ref = url.searchParams.get('quoteRef') ?? '';
      const q = this.sealed.get(ref);
      if (!q) return json(res, 404, { error: 'unknown quoteRef' });
      ({ bytes, value } = q);
      if (fault === 'tamper') {
        // Different bytes than the sealed quote, still signed as a success.
        const fake = { rate: (value / 10 ** DECIMALS) * 1.01, source: 'tampered', asOf: Math.floor(Date.now() / 1000) };
        ({ bytes, value } = this.body(pair, fake, { quoteRef: ref }));
      }
    } else {
      let live;
      try {
        live = await this.feed.rate(pair);
      } catch (e: any) {
        // No live rate: the seller says so, signed, and the buyer is refunded at once.
        return this.admitFailure(res, callId, `no live rate for ${pair}: ${e?.message ?? e}`);
      }
      if (fault === 'drift') live = { ...live, rate: live.rate * 1.003 }; // +30 bps, still signed as a success
      ({ bytes, value } = this.body(pair, live));
    }
    // 'skew': the seller signs a send time 30 s in the past (a bad clock, or an attempt to look on time).
    const sentAt = Math.floor(Date.now() / 1000) - (fault === 'skew' ? 30 : 0);
    const signature = await this.sign(callId, bytes, value, sentAt);
    this.stats.deliveries++;
    res.writeHead(200, {
      'content-type': 'application/json',
      'x-clause-value': String(value),
      'x-clause-sent-at': String(sentAt),
      'x-clause-signature': signature,
    });
    res.end(bytes);
  }

  /** Seller-signed Failure{callId}: an admission the escrow turns into an instant refund. */
  private async admitFailure(res: ServerResponse, callId: string, reason: string) {
    const sig = await signCallAction(this.wallet, clauseDomain(this.o.chainId, this.o.escrow), 'Failure', callId);
    this.stats.failures++;
    res.writeHead(503, { 'content-type': 'application/json', 'x-clause-failure-signature': sig });
    res.end(JSON.stringify({ error: reason, failure: 'signed — refund the buyer' }));
  }

  private gcSealed() {
    if (this.sealed.size < 2000) return;
    const cutoff = Date.now() - 15 * 60_000;
    for (const [k, v] of this.sealed) if (v.at < cutoff) this.sealed.delete(k);
  }

  private async handleAdmin(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://admin');
    const body = req.method === 'POST' ? await readJson(req) : {};
    const session = typeof body.session === 'string' && body.session ? body.session.slice(0, 100) : url.searchParams.get('session');
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /status':
        return json(res, 200, this.status(session));
      case 'POST /kill':
        if (session) this.setFault(session, 'kill');
        else await this.kill();
        return json(res, 200, this.status(session));
      case 'POST /revive':
        if (session) this.setFault(session, 'none');
        else {
          this.globalFault = 'none';
          await this.revive();
        }
        return json(res, 200, this.status(session));
      case 'POST /fault': {
        const fault = body.fault as Fault;
        if (!FAULTS.includes(fault)) return json(res, 400, { error: `fault must be one of ${FAULTS.join(', ')}` });
        this.setFault(session, fault);
        return json(res, 200, this.status(session));
      }
      default:
        return json(res, 404, { error: 'not found' });
    }
  }
}

function json(res: ServerResponse, status: number, obj: unknown) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 16_384) throw new Error('body too large');
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
