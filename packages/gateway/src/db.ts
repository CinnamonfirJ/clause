import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TemplateId, SignedVoucher, AttestationData, Resolution } from '@clause/core';

/**
 * in_flight  voucher accepted, pot being opened (reserved off-chain only)
 * open       price locked in the escrow pot, seller delivering
 * claimed    seller signed Success; buyer may confirm or dispute until dispute_until
 * paid / refunded  resolved on-chain (see resolution)
 * error      the pot never opened — nothing was locked or charged
 */
export type CallState = 'in_flight' | 'open' | 'claimed' | 'paid' | 'refunded' | 'reclaimed' | 'error';

export interface ServiceRow {
  id: string;
  name: string;
  template: TemplateId;
  circuitId: string;
  processor: string;
  payee: string;
  signer: string;
  gateway: string;
  token: string;
  price: string;
  grace: number;
  feeBps: number;
  toleranceBps: number;
  slaSeconds: number;
  valueDecimals: number;
  upstreamUrl: string;
  description: string;
  source: 'demo' | 'seller';
  registerTx: string | null;
  createdAt: number;
}

export interface QuoteRow {
  callId: string;
  serviceId: string;
  query: string;
  quoteRef: string | null;
  plaintext: Uint8Array;
  sealedHash: string;
  quotedValue: number;
  tolerance: number;
  issuedAt: number;
  deadline: number;
  expiry: number;
  price: string;
  demoSession: string | null;
  createdAt: number;
}

export interface CallRow {
  callId: string;
  serviceId: string;
  buyer: string;
  voucher: SignedVoucher;
  state: CallState;
  attestation: AttestationData | null;
  responseBody: Uint8Array | null;
  responseStatus: number | null;
  responseType: string | null;
  failureReason: string | null;
  expectedVerdict: number | null;
  verdict: number | null;
  inputHex: string | null;
  /** Last error talking to the escrow, if any. */
  skipReason: string | null;
  /** The transaction that resolved the pot. */
  settleTx: string | null;
  settleAttempts: number;
  demoSession: string | null;
  createdAt: number;
  attestedAt: number | null;
  settledAt: number | null;
  openTx: string | null;
  claimTx: string | null;
  disputeUntil: number | null;
  resolution: Resolution | null;
  disputed: boolean;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  template TEXT NOT NULL CHECK (template IN ('E','B')),
  circuit_id TEXT NOT NULL,
  processor TEXT NOT NULL,
  payee TEXT NOT NULL,
  signer TEXT NOT NULL,
  gateway TEXT NOT NULL,
  token TEXT NOT NULL,
  price TEXT NOT NULL,
  grace INTEGER NOT NULL CHECK (grace >= 0),
  fee_bps INTEGER NOT NULL,
  tolerance_bps INTEGER NOT NULL DEFAULT 0 CHECK (tolerance_bps BETWEEN 0 AND 10000),
  sla_seconds INTEGER NOT NULL DEFAULT 10 CHECK (sla_seconds > 0),
  value_decimals INTEGER NOT NULL DEFAULT 0,
  upstream_url TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('demo','seller')),
  register_tx TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS quotes (
  call_id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL REFERENCES services(id),
  query TEXT NOT NULL,
  quote_ref TEXT,
  plaintext BLOB NOT NULL,
  sealed_hash TEXT NOT NULL,
  quoted_value INTEGER NOT NULL,
  tolerance INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  expiry INTEGER NOT NULL,
  price TEXT NOT NULL,
  demo_session TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS quotes_created ON quotes(created_at);
CREATE TABLE IF NOT EXISTS calls (
  call_id TEXT PRIMARY KEY REFERENCES quotes(call_id),
  service_id TEXT NOT NULL REFERENCES services(id),
  buyer TEXT NOT NULL,
  voucher TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('in_flight','open','claimed','paid','refunded','reclaimed','error')),
  attestation TEXT,
  response_body BLOB,
  response_status INTEGER,
  response_type TEXT,
  failure_reason TEXT,
  expected_verdict INTEGER,
  verdict INTEGER,
  input_hex TEXT,
  skip_reason TEXT,
  settle_tx TEXT,
  settle_attempts INTEGER NOT NULL DEFAULT 0,
  demo_session TEXT,
  created_at INTEGER NOT NULL,
  attested_at INTEGER,
  settled_at INTEGER,
  open_tx TEXT,
  claim_tx TEXT,
  dispute_until INTEGER,
  resolution TEXT,
  disputed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calls_state ON calls(state);
CREATE INDEX IF NOT EXISTS calls_buyer ON calls(buyer);
CREATE INDEX IF NOT EXISTS calls_service ON calls(service_id, state);
CREATE INDEX IF NOT EXISTS calls_session ON calls(demo_session);
-- Customer accounts: an API key and a managed agent wallet, so a customer never handles keys or chains.
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  wallet_address TEXT NOT NULL UNIQUE,
  wallet_key_enc TEXT NOT NULL,
  max_price TEXT NOT NULL,
  owner_address TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
-- Browser sessions (dashboard sign-in) — separate from the API key the customer's tool uses.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  expires_at INTEGER NOT NULL
);
-- One-time wallet sign-in challenges.
CREATE TABLE IF NOT EXISTS wallet_challenges (
  address TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  issued_at INTEGER NOT NULL
);
`;

export interface AccountRow {
  id: string;
  name: string;
  keyHash: string;
  keyPrefix: string;
  walletAddress: string;
  walletKeyEnc: string;
  maxPrice: string;
  /** The customer's own wallet, if they signed in with one (lower-case). */
  ownerAddress: string | null;
  createdAt: number;
}

function toAccount(r: any): AccountRow {
  return {
    id: r.id,
    name: r.name,
    keyHash: r.key_hash,
    keyPrefix: r.key_prefix,
    walletAddress: r.wallet_address,
    walletKeyEnc: r.wallet_key_enc,
    maxPrice: r.max_price,
    ownerAddress: r.owner_address ?? null,
    createdAt: r.created_at,
  };
}

function toCall(r: any): CallRow {
  return {
    callId: r.call_id,
    serviceId: r.service_id,
    buyer: r.buyer,
    voucher: JSON.parse(r.voucher),
    state: r.state,
    attestation: r.attestation ? JSON.parse(r.attestation) : null,
    responseBody: r.response_body ? new Uint8Array(r.response_body) : null,
    responseStatus: r.response_status,
    responseType: r.response_type,
    failureReason: r.failure_reason,
    expectedVerdict: r.expected_verdict,
    verdict: r.verdict,
    inputHex: r.input_hex,
    skipReason: r.skip_reason,
    settleTx: r.settle_tx,
    settleAttempts: r.settle_attempts,
    demoSession: r.demo_session,
    createdAt: r.created_at,
    attestedAt: r.attested_at,
    settledAt: r.settled_at,
    openTx: r.open_tx,
    claimTx: r.claim_tx,
    disputeUntil: r.dispute_until,
    resolution: r.resolution,
    disputed: !!r.disputed,
  };
}

function toService(r: any): ServiceRow {
  return {
    id: r.id,
    name: r.name,
    template: r.template,
    circuitId: r.circuit_id,
    processor: r.processor,
    payee: r.payee,
    signer: r.signer,
    gateway: r.gateway,
    token: r.token,
    price: r.price,
    grace: r.grace,
    feeBps: r.fee_bps,
    toleranceBps: r.tolerance_bps,
    slaSeconds: r.sla_seconds,
    valueDecimals: r.value_decimals,
    upstreamUrl: r.upstream_url,
    description: r.description,
    source: r.source,
    registerTx: r.register_tx,
    createdAt: r.created_at,
  };
}

function toQuote(r: any): QuoteRow {
  return {
    callId: r.call_id,
    serviceId: r.service_id,
    query: r.query,
    quoteRef: r.quote_ref,
    plaintext: new Uint8Array(r.plaintext),
    sealedHash: r.sealed_hash,
    quotedValue: r.quoted_value,
    tolerance: r.tolerance,
    issuedAt: r.issued_at,
    deadline: r.deadline,
    expiry: r.expiry,
    price: r.price,
    demoSession: r.demo_session,
    createdAt: r.created_at,
  };
}

export const nowSec = () => Math.floor(Date.now() / 1000);

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ── kv ──
  getKv(k: string): string | undefined {
    const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any;
    return r?.v;
  }
  setKv(k: string, v: string) {
    this.db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
  }

  // ── services ──
  insertService(s: ServiceRow) {
    this.db
      .prepare(
        `INSERT INTO services (id,name,template,circuit_id,processor,payee,signer,gateway,token,price,grace,fee_bps,tolerance_bps,sla_seconds,value_decimals,upstream_url,description,source,register_tx,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        s.id, s.name, s.template, s.circuitId, s.processor, s.payee, s.signer, s.gateway, s.token, s.price, s.grace, s.feeBps,
        s.toleranceBps, s.slaSeconds, s.valueDecimals, s.upstreamUrl, s.description, s.source, s.registerTx, s.createdAt,
      );
  }
  getService(id: string): ServiceRow | undefined {
    const r = this.db.prepare('SELECT * FROM services WHERE id = ?').get(id);
    return r ? toService(r) : undefined;
  }
  listServices(): ServiceRow[] {
    return this.db.prepare('SELECT * FROM services ORDER BY CAST(id AS INTEGER)').all().map(toService);
  }

  // ── quotes ──
  insertQuote(q: QuoteRow) {
    this.db
      .prepare(
        `INSERT INTO quotes (call_id,service_id,query,quote_ref,plaintext,sealed_hash,quoted_value,tolerance,issued_at,deadline,expiry,price,demo_session,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(q.callId, q.serviceId, q.query, q.quoteRef, q.plaintext, q.sealedHash, q.quotedValue, q.tolerance, q.issuedAt, q.deadline, q.expiry, q.price, q.demoSession, q.createdAt);
  }
  getQuote(callId: string): QuoteRow | undefined {
    const r = this.db.prepare('SELECT * FROM quotes WHERE call_id = ?').get(callId);
    return r ? toQuote(r) : undefined;
  }
  pruneQuotes(olderThan: number) {
    this.db.prepare('DELETE FROM quotes WHERE created_at < ? AND call_id NOT IN (SELECT call_id FROM calls)').run(olderThan);
  }

  // ── calls ──
  insertCall(c: Pick<CallRow, 'callId' | 'serviceId' | 'buyer' | 'voucher' | 'demoSession'>) {
    this.db
      .prepare(`INSERT INTO calls (call_id, service_id, buyer, voucher, state, demo_session, created_at) VALUES (?,?,?,?, 'in_flight', ?, ?)`)
      .run(c.callId, c.serviceId, c.buyer.toLowerCase(), JSON.stringify(c.voucher), c.demoSession, nowSec());
  }
  getCall(callId: string): CallRow | undefined {
    const r = this.db.prepare('SELECT * FROM calls WHERE call_id = ?').get(callId);
    return r ? toCall(r) : undefined;
  }
  markOpen(callId: string, tx: string) {
    this.db.prepare(`UPDATE calls SET state='open', open_tx=? WHERE call_id=? AND state='in_flight'`).run(tx, callId);
  }
  /** The pot never opened: nothing locked, nothing charged. */
  markError(callId: string, reason: string) {
    this.db.prepare(`UPDATE calls SET state='error', skip_reason=?, settled_at=? WHERE call_id=? AND state='in_flight'`).run(reason, nowSec(), callId);
  }
  recordDelivery(callId: string, a: {
    attestation: AttestationData;
    responseBody: Uint8Array | null;
    responseStatus: number;
    responseType: string | null;
    failureReason: string | null;
    expectedVerdict: number;
    inputHex: string;
  }) {
    this.db
      .prepare(
        `UPDATE calls SET attestation=?, response_body=?, response_status=?, response_type=?, failure_reason=?, expected_verdict=?, input_hex=?, attested_at=? WHERE call_id=?`,
      )
      .run(JSON.stringify(a.attestation), a.responseBody, a.responseStatus, a.responseType, a.failureReason, a.expectedVerdict, a.inputHex, nowSec(), callId);
  }
  markClaimed(callId: string, tx: string, disputeUntil: number) {
    this.db.prepare(`UPDATE calls SET state='claimed', claim_tx=?, dispute_until=? WHERE call_id=? AND state='open'`).run(tx, disputeUntil, callId);
  }
  /** Idempotent: a pot resolves once; later reports of the same resolution change nothing. */
  markResolved(callId: string, r: { resolution: Resolution; txHash: string | null; verdict?: number; inputHex?: string }) {
    const paid = r.resolution === 'buyer-confirmed' || r.resolution === 'dispute-rejected' || r.resolution === 'window-elapsed';
    const disputed = r.resolution === 'dispute-refunded' || r.resolution === 'dispute-rejected';
    this.db
      .prepare(
        `UPDATE calls SET state=?, resolution=?, settle_tx=COALESCE(?, settle_tx), verdict=COALESCE(?, verdict), input_hex=COALESCE(?, input_hex),
           disputed=?, settled_at=?, skip_reason=NULL
         WHERE call_id=? AND state IN ('in_flight','open','claimed')`,
      )
      .run(paid ? 'paid' : 'refunded', r.resolution, r.txHash, r.verdict ?? null, r.inputHex ?? null, disputed ? 1 : 0, nowSec(), callId);
  }
  noteError(callId: string, reason: string) {
    this.db.prepare(`UPDATE calls SET settle_attempts=settle_attempts+1, skip_reason=? WHERE call_id=?`).run(reason.slice(0, 300), callId);
  }
  /** Claimed pots whose window ended, and open pots past their voucher expiry. */
  callsDue(now: number, limit: number): CallRow[] {
    return this.db
      .prepare(
        `SELECT * FROM calls WHERE (state='claimed' AND dispute_until < ?) OR (state='open' AND json_extract(voucher,'$.expiry') < ?)
         ORDER BY created_at LIMIT ?`,
      )
      .all(now, now, limit)
      .map(toCall);
  }
  /** Σ price of this buyer's calls accepted but not yet locked on-chain (locked pots are already off its balance). */
  exposure(buyer: string, token: string): bigint {
    const rows = this.db
      .prepare(
        `SELECT s.price AS price FROM calls c JOIN services s ON s.id = c.service_id
         WHERE c.buyer = ? AND lower(s.token) = lower(?) AND c.state = 'in_flight'`,
      )
      .all(buyer.toLowerCase(), token) as any[];
    return rows.reduce((acc, r) => acc + BigInt(r.price), 0n);
  }
  listCalls(filter: { buyer?: string; session?: string; serviceId?: string; limit: number }): CallRow[] {
    const where: string[] = [];
    const args: any[] = [];
    if (filter.buyer) {
      where.push('buyer = ?');
      args.push(filter.buyer.toLowerCase());
    }
    if (filter.session) {
      where.push('demo_session = ?');
      args.push(filter.session);
    }
    if (filter.serviceId) {
      where.push('service_id = ?');
      args.push(filter.serviceId);
    }
    args.push(filter.limit);
    return this.db
      .prepare(`SELECT * FROM calls ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...args)
      .map(toCall);
  }

  // ── accounts ──
  insertAccount(a: AccountRow) {
    this.db
      .prepare(`INSERT INTO accounts (id,name,key_hash,key_prefix,wallet_address,wallet_key_enc,max_price,owner_address,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(a.id, a.name, a.keyHash, a.keyPrefix, a.walletAddress.toLowerCase(), a.walletKeyEnc, a.maxPrice, a.ownerAddress?.toLowerCase() ?? null, a.createdAt);
  }
  accountByOwner(address: string): AccountRow | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE owner_address = ?').get(address.toLowerCase());
    return r ? toAccount(r) : undefined;
  }
  setOwner(id: string, address: string) {
    this.db.prepare('UPDATE accounts SET owner_address = ? WHERE id = ?').run(address.toLowerCase(), id);
  }
  insertSession(tokenHash: string, accountId: string, expiresAt: number) {
    this.db.prepare('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?,?,?)').run(tokenHash, accountId, expiresAt);
  }
  sessionAccount(tokenHash: string, now: number): AccountRow | undefined {
    const r = this.db
      .prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ?')
      .get(tokenHash, now);
    return r ? toAccount(r) : undefined;
  }
  deleteSession(tokenHash: string) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }
  setChallenge(address: string, nonce: string, issuedAt: number) {
    this.db
      .prepare('INSERT INTO wallet_challenges (address, nonce, issued_at) VALUES (?,?,?) ON CONFLICT(address) DO UPDATE SET nonce = excluded.nonce, issued_at = excluded.issued_at')
      .run(address.toLowerCase(), nonce, issuedAt);
  }
  takeChallenge(address: string): { nonce: string; issuedAt: number } | undefined {
    const r = this.db.prepare('SELECT nonce, issued_at FROM wallet_challenges WHERE address = ?').get(address.toLowerCase()) as any;
    if (r) this.db.prepare('DELETE FROM wallet_challenges WHERE address = ?').run(address.toLowerCase());
    return r ? { nonce: r.nonce, issuedAt: r.issued_at } : undefined;
  }
  accountByKeyHash(hash: string): AccountRow | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE key_hash = ?').get(hash);
    return r ? toAccount(r) : undefined;
  }
  updateAccountKey(id: string, hash: string, prefix: string) {
    this.db.prepare('UPDATE accounts SET key_hash = ?, key_prefix = ? WHERE id = ?').run(hash, prefix, id);
  }
  updateAccountSettings(id: string, s: { name?: string; maxPrice?: string }) {
    if (s.name !== undefined) this.db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(s.name, id);
    if (s.maxPrice !== undefined) this.db.prepare('UPDATE accounts SET max_price = ? WHERE id = ?').run(s.maxPrice, id);
  }
  getAccount(id: string): AccountRow | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
    return r ? toAccount(r) : undefined;
  }

  // ── stats ──
  stats(serviceId?: string, buyer?: string) {
    const conds: string[] = [];
    const args: string[] = [];
    if (serviceId) {
      conds.push('c.service_id = ?');
      args.push(serviceId);
    }
    if (buyer) {
      conds.push('c.buyer = ?');
      args.push(buyer.toLowerCase());
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT c.state AS state, COUNT(*) AS n, s.price AS price, s.fee_bps AS fee FROM calls c JOIN services s ON s.id = c.service_id ${where} GROUP BY c.state, s.id`,
      )
      .all(...args) as any[];
    let calls = 0, paid = 0, refunded = 0, reclaimed = 0, pending = 0;
    let paidVolume = 0n, refundVolume = 0n, earnings = 0n;
    for (const r of rows) {
      const n = Number(r.n);
      const price = BigInt(r.price);
      calls += n;
      if (r.state === 'paid') {
        paid += n;
        paidVolume += price * BigInt(n);
        earnings += (price - (price * BigInt(r.fee)) / 10_000n) * BigInt(n);
      } else if (r.state === 'refunded') {
        refunded += n;
        refundVolume += price * BigInt(n);
      } else if (r.state === 'reclaimed') {
        reclaimed += n;
        refundVolume += price * BigInt(n);
      } else if (r.state === 'error') {
        calls -= n; // never locked, never charged
      } else pending += n;
    }
    const resolved = paid + refunded + reclaimed;
    const buyers = (this.db.prepare(`SELECT COUNT(DISTINCT buyer) AS n FROM calls c ${where}`).get(...args) as any).n;
    const lastRefund = this.db
      .prepare(`SELECT c.call_id AS callId, c.settled_at AS at FROM calls c ${where ? where + ' AND' : 'WHERE'} c.state IN ('refunded','reclaimed') ORDER BY c.settled_at DESC LIMIT 1`)
      .get(...args) as any;
    return {
      calls,
      paid,
      refunded: refunded + reclaimed,
      reclaimed,
      pending,
      refundRate: resolved ? (refunded + reclaimed) / resolved : 0,
      paidVolume: paidVolume.toString(),
      refundVolume: refundVolume.toString(),
      sellerEarnings: earnings.toString(),
      buyers: Number(buyers),
      lastRefund: lastRefund ? { callId: lastRefund.callId, at: lastRefund.at } : null,
    };
  }
}
