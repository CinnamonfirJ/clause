import { useState } from 'react';
import type { Me } from '../../lib/session';
import { CallList, useMyCalls } from './shared';

const FILTERS = [
  ['all', 'All'],
  ['paid', 'Paid'],
  ['refunded', 'Refunded'],
  ['pending', 'Checking'],
] as const;

export function Calls({ me }: { me: Me }) {
  const { calls } = useMyCalls();
  const [f, setF] = useState<(typeof FILTERS)[number][0]>('all');
  const rows = calls?.filter((c) => f === 'all' || c.outcome === f) ?? null;
  return (
    <>
      <div className="app-head">
        <div>
          <h1>Calls</h1>
          <p>Every call your tool made, what you paid, and what came back. "Proof" opens the receipt.</p>
        </div>
        <div className="tabs" role="group" aria-label="Filter">
          {FILTERS.map(([k, l]) => (
            <button key={k} aria-pressed={f === k} onClick={() => setF(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <section className="panel-card">{rows ? <CallList me={me} calls={rows} /> : <div className="bd muted">Loading…</div>}</section>
    </>
  );
}
