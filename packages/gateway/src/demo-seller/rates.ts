/**
 * Live FX rates. Primary: Coinbase exchange rates (USD base, refreshed about every minute, no key).
 * Fallback: open.er-api.com (daily). A pair XXXYYY is computed from the USD-based table as rate(YYY) / rate(XXX).
 * Answers are cached for `ttlMs` so a quote and its delivery a moment later see the same market.
 */
export interface LiveRate {
  rate: number;
  source: string;
  asOf: number;
}

interface Table {
  rates: Record<string, number>;
  source: string;
  asOf: number;
  fetchedAt: number;
}

type Fetcher = () => Promise<Omit<Table, 'fetchedAt'>>;

const coinbase: Fetcher = async () => {
  const r = await fetch('https://api.coinbase.com/v2/exchange-rates?currency=USD', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`coinbase HTTP ${r.status}`);
  const j: any = await r.json();
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(j?.data?.rates ?? {})) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) rates[k] = n;
  }
  if (!rates.EUR) throw new Error('coinbase returned no fiat rates');
  return { rates, source: 'coinbase.com exchange rates', asOf: Math.floor(Date.now() / 1000) };
};

const erApi: Fetcher = async () => {
  const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`open.er-api HTTP ${r.status}`);
  const j: any = await r.json();
  if (j?.result !== 'success' || !j.rates) throw new Error('open.er-api returned no rates');
  return { rates: j.rates, source: 'open.er-api.com (daily)', asOf: Number(j.time_last_update_unix) || Math.floor(Date.now() / 1000) };
};

export class RateFeed {
  private table: Table | null = null;
  private inflight: Promise<Table> | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly fetchers: Fetcher[] = [coinbase, erApi],
    private readonly ttlMs = 20_000,
  ) {}

  /** A fixed table, for tests and offline runs. */
  static fixed(rates: Record<string, number>, source = 'fixed test table') {
    return new RateFeed([async () => ({ rates, source, asOf: Math.floor(Date.now() / 1000) })], 3_600_000);
  }

  private async load(): Promise<Table> {
    if (this.table && Date.now() - this.table.fetchedAt < this.ttlMs) return this.table;
    if (!this.inflight) {
      this.inflight = (async () => {
        const errors: string[] = [];
        for (const f of this.fetchers) {
          try {
            const got = await f();
            this.table = { ...got, rates: { USD: 1, ...got.rates }, fetchedAt: Date.now() };
            this.lastError = null;
            return this.table;
          } catch (e: any) {
            errors.push(String(e?.message ?? e));
          }
        }
        this.lastError = errors.join('; ');
        // A stale table (≤ 10 min) beats none; older than that, admit failure.
        if (this.table && Date.now() - this.table.fetchedAt < 600_000) return this.table;
        throw new Error(this.lastError || 'no rate source reachable');
      })().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  /**
   * Refresh the table in the background so a quote never waits on a cold upstream fetch (two sources at
   * 4 s each could otherwise outlast the gateway's quote timeout). Returns a stop function.
   */
  keepWarm(intervalMs = Math.max(5_000, this.ttlMs / 2)): () => void {
    const tick = () => void this.load().catch(() => {});
    tick();
    const t = setInterval(tick, intervalMs);
    t.unref?.();
    return () => clearInterval(t);
  }

  async rate(pair: string): Promise<LiveRate> {
    if (!/^[A-Z]{6}$/.test(pair)) throw new Error('pair must be like USDNGN');
    // Stale-while-revalidate: with a table in hand (≤ 10 min old), answer from it now and refresh in the background,
    // so a quote never waits on an upstream fetch that could outlast the gateway's 4 s quote timeout.
    let t: Table;
    if (this.table && Date.now() - this.table.fetchedAt < 600_000) {
      t = this.table;
      if (Date.now() - t.fetchedAt >= this.ttlMs) void this.load().catch(() => {});
    } else {
      t = await this.load();
    }
    const base = t.rates[pair.slice(0, 3)];
    const quote = t.rates[pair.slice(3)];
    if (!base || !quote) throw new Error(`${pair} not quoted by ${t.source}`);
    return { rate: quote / base, source: t.source, asOf: t.asOf };
  }

  status() {
    return { source: this.table?.source ?? null, asOf: this.table?.asOf ?? null, lastError: this.lastError };
  }
}
