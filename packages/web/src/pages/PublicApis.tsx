import { plainPromise } from '../lib/format';
import { useApi, useConfig } from '../lib/hooks';
import type { Service } from '../lib/api';
import { formatAmount } from '../lib/format';
import { useSignedIn } from '../lib/session';

export function PublicApis() {
  const { data } = useApi<{ services: Service[] }>('/v1/services');
  const cfg = useConfig().data;
  const signedIn = useSignedIn();
  return (
    <div>
      <section className="p-hero" style={{ paddingBottom: 8 }}>
        <h1 style={{ fontSize: 'clamp(30px, 5vw, 48px)' }}>Protected APIs</h1>
        <p className="sub">Every API here comes with a promise. If the API breaks it, you're refunded automatically.</p>
      </section>
      <div className="api-grid" style={{ marginTop: 24 }}>
        {(data?.services ?? []).map((s) => (
          <div className="api-card" key={s.id} data-testid="api-card">
            <div className="spread">
              <h3>{s.name}</h3>
              {s.source === 'demo' ? <span className="badge-test">Demo</span> : <span className="badge-live">Live</span>}
            </div>
            <div className="small muted">{s.description}</div>
            <div className="promise">{plainPromise(s)}</div>
            <div className="meta">
              <span>
                <b>
                  {formatAmount(s.price, s.token.decimals)} {s.token.symbol}
                </b>{' '}
                per call
              </span>
              <span>answer within {s.slaSeconds}s</span>
            </div>
            <a className="btn" href={signedIn ? `#/app/apis?api=${s.id}` : '#/get-started'}>
              {signedIn ? 'Try it' : 'Sign up to try it'}
            </a>
          </div>
        ))}
      </div>
      {cfg && (
        <p className="tiny muted" style={{ textAlign: 'center', marginTop: 24 }}>
          Want to list your own API? <a href="#/sellers">Open the seller console</a>.
        </p>
      )}
    </div>
  );
}
