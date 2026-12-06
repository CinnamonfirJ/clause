import { plainPromise } from '../../lib/format';
import { useState } from 'react';
import type { Me } from '../../lib/session';
import { useApi, useConfig } from '../../lib/hooks';
import type { Service } from '../../lib/api';
import { callProtected, type CallResult, type Simulate } from '../../lib/call';
import { CallResultView } from '../../ui/CallResultView';
import { money, Code, snippets } from './shared';
import { usePending } from '../../lib/motion';

type Svc = Service & { protectedEndpoint: string; exampleQuery?: string };

export function Apis({ me, onCall, initial }: { me: Me; onCall: () => void; initial: string | null }) {
  const { data } = useApi<{ services: Svc[] }>('/v1/services');
  const [sel, setSel] = useState<string | null>(initial);
  const services = data?.services ?? [];
  const current = services.find((s) => s.id === sel);
  return (
    <>
      <div className="app-head">
        <div>
          <h1>APIs</h1>
          <p>Every API here is protected: if it fails or sends bad data, you get your money back.</p>
        </div>
      </div>
      {current ? (
        <TryIt me={me} s={current} onBack={() => setSel(null)} onCall={onCall} />
      ) : (
        <div className="api-grid">
          {services.map((s) => (
            <div className="api-card" key={s.id} data-testid="api-card">
              <div className="spread">
                <h3>{s.name}</h3>
                {s.source === 'demo' ? <span className="badge-test">Demo</span> : <span className="badge-live">Live</span>}
              </div>
              <div className="small muted">{s.description}</div>
              <div className="promise">{plainPromise(s)}</div>
              <div className="meta">
                <span>
                  <b>{money(me, s.price)}</b> per call
                </span>
                <span>
                  <b>{Math.round((1 - s.refundRate) * 100)}%</b> success
                </span>
                <span>answer within {s.slaSeconds}s</span>
              </div>
              {s.trust && <TrustLine me={me} s={s} />}
              <button className="btn" onClick={() => setSel(s.id)}>
                Try it
              </button>
            </div>
          ))}
          {!services.length && <div className="empty-state">No APIs yet.</div>}
        </div>
      )}
    </>
  );
}

/** The seller's stake and on-chain record: read from the escrow, not from PennyHound's database. */
function TrustLine({ me, s }: { me: Me; s: Svc }) {
  const t = s.trust!;
  const bonded = BigInt(t.bond) > 0n;
  return (
    <div className="trust" data-testid="api-trust">
      <span className={bonded ? 'trust-bond' : 'trust-bond none'} title="If this API fails you, the seller's bond pays you the call's price on top of your refund.">
        {bonded ? <>Seller bond <b>{money(me, t.bond)}</b></> : 'No seller bond'}
      </span>
      <span title="Settled on-chain by the escrow">
        <b>{t.paid}</b> paid · <b>{t.refunded}</b> refunded
        {t.disputesWon + t.disputesLost > 0 && (
          <>
            {' '}· disputes <b>{t.disputesLost}</b> lost / <b>{t.disputesWon}</b> won
          </>
        )}
      </span>
      {BigInt(t.slashed) > 0n && (
        <span>
          <b>{money(me, t.slashed)}</b> paid to buyers from the bond
        </span>
      )}
    </div>
  );
}

function TryIt({ me, s, onBack, onCall }: { me: Me; s: Svc; onBack: () => void; onCall: () => void }) {
  const config = useConfig().data;
  const [query, setQuery] = useState(s.exampleQuery ?? '');
  const [sim, setSim] = useState<'' | Simulate>('');
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<CallResult | null>(null);
  const pending = usePending(busy);
  const canSim = !!config?.testToken && s.source === 'demo';
  const endpoint = `${s.protectedEndpoint}${query ? `?${query}` : ''}`;
  const sn = snippets(endpoint, `${me.account.keyPrefix}…`);

  async function send() {
    setBusy(true);
    try {
      setR(await callProtected(s.id, query, sim || undefined));
      onCall();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="split">
      <section className="panel-card">
        <div className="hd">
          <h2>{s.name}</h2>
          <button className="btn sm ghost" onClick={onBack}>
            ← All APIs
          </button>
        </div>
        <div className="bd stack">
          <div className="promise small">{plainPromise(s)}</div>
          <label className="field">
            <span>Parameters</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="key=value&other=value" spellCheck={false} />
          </label>
          {canSim && (
            <label className="field">
              <span>Test what happens if…</span>
              <select value={sim} onChange={(e) => setSim(e.target.value as any)}>
                <option value="">Everything works</option>
                <option value="outage">The API is down</option>
                <option value="bad-data">The API returns wrong data</option>
                <option value="late">The API answers too late</option>
                <option value="error">The API reports an error</option>
              </select>
            </label>
          )}
          <button className="btn big block accent" onClick={send} disabled={busy}>
            {pending ? 'Calling…' : `Send — ${money(me, s.price)}`}
          </button>
          {r && <CallResultView key={r.callId ?? r.message} r={r} decimals={me.token.decimals} symbol={me.token.symbol} />}
        </div>
      </section>
      <section className="stack">
        <Code title="curl" code={sn.curl} />
        <Code title="Python" code={sn.python} />
        <p className="tiny muted">
          Replace <code>{me.account.keyPrefix}…</code> with your full API key. <a href="#/app/integrate">Key & setup</a>
        </p>
      </section>
    </div>
  );
}
