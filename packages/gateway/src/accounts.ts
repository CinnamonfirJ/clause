/**
 * Customer accounts — the product surface for people who don't want to touch keys or chains.
 *
 * An account is an API key plus a managed agent wallet. The customer's tool calls
 *   GET /v1/protected/:serviceId?…   Authorization: Bearer ck_…
 * like any HTTP API; Clause pays from the account's escrow balance, checks the delivery against the quote,
 * confirms or disputes, and returns the data — or a refund notice. The wallet's key is encrypted at rest
 * (AES-256-GCM, key from ACCOUNT_SECRET) and never leaves the gateway.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { getAddress, verifyMessage, Wallet } from 'ethers';
import type { Config } from './config.js';
import { nowSec, type AccountRow, type Store } from './db.js';
import { HttpError } from './gateway.js';

export interface PublicAccount {
  id: string;
  name: string;
  keyPrefix: string;
  /** The managed agent wallet that signs payments for this account's tool. */
  wallet: string;
  /** The customer's own connected wallet, if any. */
  ownerAddress: string | null;
  maxPrice: string;
  createdAt: number;
}

export function publicAccount(a: AccountRow): PublicAccount {
  return { id: a.id, name: a.name, keyPrefix: a.keyPrefix, wallet: a.walletAddress, ownerAddress: a.ownerAddress, maxPrice: a.maxPrice, createdAt: a.createdAt };
}

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export class Accounts {
  private readonly secret: Buffer;
  private readonly wallets = new Map<string, Wallet>();

  constructor(
    private readonly store: Store,
    private readonly cfg: Config,
    log: (m: string) => void,
  ) {
    let s = process.env.ACCOUNT_SECRET;
    if (!s) {
      if (process.env.NODE_ENV === 'production' || cfg.chainId === 196) {
        throw new Error('ACCOUNT_SECRET is required in production (encrypts the managed agent wallets)');
      }
      // Local / test deployments: one random secret per database, kept with it.
      s = store.getKv('account.secret');
      if (!s) {
        s = randomBytes(32).toString('hex');
        store.setKv('account.secret', s);
        log('accounts: generated a local ACCOUNT_SECRET for this test deployment');
      }
    }
    this.secret = createHash('sha256').update(s).digest();
  }

  private keyPrefix() {
    return this.cfg.testToken ? 'ck_test_' : 'ck_live_';
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.secret, iv);
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
  }

  private decrypt(blob: string): string {
    const [iv, tag, enc] = blob.split('.').map((p) => Buffer.from(p, 'base64'));
    const d = createDecipheriv('aes-256-gcm', this.secret, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  }

  // ── browser sessions (dashboard sign-in) ──
  startSession(a: AccountRow): string {
    const token = 'cs_' + randomBytes(24).toString('hex');
    this.store.insertSession(hashKey(token), a.id, nowSec() + 30 * 24 * 3600);
    return token;
  }

  endSession(token: string) {
    this.store.deleteSession(hashKey(token));
  }

  // ── wallet sign-in: sign a one-time message, no transaction, no gas ──
  walletChallenge(address: string, origin: string): string {
    const nonce = randomBytes(16).toString('hex');
    const issued = nowSec();
    this.store.setChallenge(address, nonce, issued);
    return this.challengeText(address, origin, nonce, issued);
  }

  private challengeText(address: string, origin: string, nonce: string, issued: number) {
    return [
      `${origin} wants you to sign in to PennyHound with your wallet:`,
      getAddress(address),
      '',
      'Signing proves you own this wallet. It is not a transaction and costs nothing.',
      '',
      `Chain ID: ${this.cfg.chainId}`,
      `Nonce: ${nonce}`,
      `Issued At: ${new Date(issued * 1000).toISOString()}`,
    ].join('\n');
  }

  /** Verify the signed challenge; returns the wallet's account, creating one (with a managed agent wallet) on first sign-in. */
  walletSignIn(address: string, signature: string, origin: string): { account: AccountRow; apiKey?: string } {
    const ch = this.store.takeChallenge(address);
    if (!ch || nowSec() - ch.issuedAt > 600) throw new HttpError(401, 'The sign-in request expired. Please try again.');
    let signer: string;
    try {
      signer = verifyMessage(this.challengeText(address, origin, ch.nonce, ch.issuedAt), signature);
    } catch {
      throw new HttpError(401, 'That signature is not valid.');
    }
    if (getAddress(signer) !== getAddress(address)) throw new HttpError(401, 'The signature does not match this wallet.');
    const existing = this.store.accountByOwner(address);
    if (existing) return { account: existing };
    const created = this.create(`${getAddress(address).slice(0, 6)}…${address.slice(-4)}`, address);
    return created;
  }

  create(name: string, ownerAddress?: string): { account: AccountRow; apiKey: string } {
    const clean = name.trim().slice(0, 60) || 'My workspace';
    const wallet = Wallet.createRandom();
    const apiKey = this.keyPrefix() + randomBytes(24).toString('hex');
    const account: AccountRow = {
      id: 'acc_' + randomBytes(8).toString('hex'),
      name: clean,
      keyHash: hashKey(apiKey),
      keyPrefix: apiKey.slice(0, this.keyPrefix().length + 6),
      walletAddress: wallet.address,
      walletKeyEnc: this.encrypt(wallet.privateKey),
      maxPrice: '1000000', // 1.00 per call by default
      ownerAddress: ownerAddress ? ownerAddress.toLowerCase() : null,
      createdAt: nowSec(),
    };
    this.store.insertAccount(account);
    return { account, apiKey };
  }

  rotate(a: AccountRow): string {
    const apiKey = this.keyPrefix() + randomBytes(24).toString('hex');
    this.store.updateAccountKey(a.id, hashKey(apiKey), apiKey.slice(0, this.keyPrefix().length + 6));
    return apiKey;
  }

  /**
   * Resolve `Authorization: Bearer <credential>` (or `X-Api-Key`) to an account, or throw 401.
   * Accepts an API key (ck_…, what the customer's tool uses) or, when `allowSession`, a dashboard session (cs_…).
   */
  authenticate(header: string | undefined, alt?: string, allowSession = false): AccountRow {
    const m = header?.match(/^Bearer\s+(\S+)$/i);
    const cred = m?.[1] ?? alt;
    if (allowSession && cred && /^cs_[0-9a-f]{48}$/.test(cred)) {
      const a = this.store.sessionAccount(hashKey(cred), nowSec());
      if (!a) throw new HttpError(401, 'Your session expired. Please sign in again.');
      return a;
    }
    if (!cred || !/^ck_(test|live)_[0-9a-f]{48}$/.test(cred)) {
      throw new HttpError(401, 'Missing or invalid API key. Send it as "Authorization: Bearer ck_…".');
    }
    const a = this.store.accountByKeyHash(hashKey(cred));
    if (!a) throw new HttpError(401, 'This API key is not valid (it may have been rotated).');
    return a;
  }

  wallet(a: AccountRow): Wallet {
    let w = this.wallets.get(a.id);
    if (!w) {
      w = new Wallet(this.decrypt(a.walletKeyEnc));
      this.wallets.set(a.id, w);
    }
    return w;
  }
}
