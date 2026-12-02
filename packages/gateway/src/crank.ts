/**
 * The keeper. Each tick:
 *   1. timer: finalizeMany() every claimed pot whose dispute window ended (buyer silent → seller paid)
 *      and every open pot whose voucher expired with no receipt (→ refund)
 *   2. sync: read Resolved events since the last tick, so a confirm/dispute/finalize sent to the escrow
 *      directly (by the buyer's own wallet, or anyone) shows up here too
 *
 * `finalize` is permissionless — this keeper is a convenience, not a trusted party.
 */
import { nowSec, type Store } from './db.js';
import type { Settlement } from './settlement/types.js';

const BATCH = 25;

export interface CrankSummary {
  at: number;
  paid: number;
  refunded: number;
  synced: number;
  errors: string[];
  txHashes: string[];
}

export class Crank {
  private timer?: NodeJS.Timeout;
  private busy: Promise<CrankSummary> | null = null;
  private lastBlock: number | null = null;
  last: CrankSummary | null = null;
  totalTicks = 0;

  constructor(
    private readonly store: Store,
    private readonly settlement: Settlement,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  start(intervalMs: number) {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch((e) => this.log(`crank error: ${e?.message ?? e}`)), intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Concurrent callers share the in-progress tick instead of double-submitting. */
  tick(): Promise<CrankSummary> {
    if (!this.busy) {
      this.busy = this.run().finally(() => {
        this.busy = null;
      });
    }
    return this.busy;
  }

  private async run(): Promise<CrankSummary> {
    const s: CrankSummary = { at: nowSec(), paid: 0, refunded: 0, synced: 0, errors: [], txHashes: [] };
    this.totalTicks++;

    // 1. timer
    const chainNow = await this.settlement.chainTime().catch(() => nowSec());
    const due = this.store.callsDue(chainNow, BATCH);
    if (due.length) {
      try {
        const events = await this.settlement.finalizeMany(due.map((c) => c.callId));
        for (const ev of events) {
          this.store.markResolved(ev.callId, ev);
          ev.resolution === 'window-elapsed' ? s.paid++ : s.refunded++;
          if (!s.txHashes.includes(ev.txHash)) s.txHashes.push(ev.txHash);
        }
      } catch (e: any) {
        const msg = e?.reason ?? e?.shortMessage ?? e?.message ?? String(e);
        s.errors.push(`finalizeMany: ${msg}`);
        for (const c of due) this.store.noteError(c.callId, `finalize failed: ${msg}`);
      }
    }

    // 2. sync resolutions made outside this gateway
    try {
      if (this.lastBlock === null) this.lastBlock = Math.max(0, (await this.settlement.blockNumber()) - 50);
      const { events, toBlock } = await this.settlement.resolvedSince(this.lastBlock);
      for (const ev of events) {
        const call = this.store.getCall(ev.callId);
        if (call && (call.state === 'open' || call.state === 'claimed' || call.state === 'in_flight')) {
          this.store.markResolved(ev.callId, ev);
          s.synced++;
        }
      }
      this.lastBlock = toBlock;
    } catch (e: any) {
      s.errors.push(`sync: ${e?.shortMessage ?? e?.message ?? e}`);
    }

    if (s.paid || s.refunded || s.synced || s.errors.length) {
      this.log(`crank: ${s.paid} paid (window elapsed) · ${s.refunded} refunded (unreported) · ${s.synced} synced${s.errors.length ? ` · errors: ${s.errors.join('; ')}` : ''}`);
    }
    this.store.pruneQuotes(nowSec() - 24 * 3600);
    this.last = s;
    return s;
  }
}
