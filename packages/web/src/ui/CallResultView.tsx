import type { CallResult } from '../lib/call';
import { formatAmount } from '../lib/format';

const TITLE: Record<CallResult['outcome'], string> = {
  paid: '✓ Paid — data delivered',
  refunded: '↺ Refunded — you were not charged',
  pending: '… Settling',
  'not-charged': 'Not charged',
};

export function CallResultView({ r, decimals, symbol }: { r: CallResult; decimals: number; symbol: string }) {
  const cls = r.outcome === 'paid' ? 'good' : r.outcome === 'refunded' ? 'bad' : '';
  return (
    <div className={`result ${cls}`} data-outcome={r.outcome} role="status">
      <div className="title">{TITLE[r.outcome]}</div>
      <div className="small" style={{ marginTop: 6 }}>
        {r.message}
        {r.outcome === 'paid' && ` Charged ${formatAmount(r.charged, decimals)} ${symbol}.`}
      </div>
      {r.receipt && (
        <div className="tiny" style={{ marginTop: 8 }}>
          <a href={r.receipt}>View proof →</a>
        </div>
      )}
      {r.outcome === 'paid' && r.body != null && <pre>{typeof r.body === 'string' ? r.body : JSON.stringify(r.body, null, 2)}</pre>}
    </div>
  );
}
