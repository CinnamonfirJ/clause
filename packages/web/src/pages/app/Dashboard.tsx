import type { Me } from '../../lib/session';
import { CallList, Money, useMyCalls } from './shared';
import { Rolling } from '../../lib/motion';

export function Dashboard({ me }: { me: Me }) {
  const { calls } = useMyCalls();
  const t = me.totals;
  const steps = [
    { done: true, label: 'Create your account' },
    { done: BigInt(me.balance) > 0n, label: 'Add credit', href: '#/app/funds' },
    { done: t.calls > 0, label: 'Make your first protected call', href: '#/app/apis' },
    { done: false, label: 'Connect your own tool with your API key', href: '#/app/integrate' },
  ];
  return (
    <>
      <div className="app-head">
        <div>
          <h1>Hi, {me.account.name}</h1>
          <p>You only pay for calls that deliver. Everything else comes back automatically.</p>
        </div>
        <a className="btn" href="#/app/apis">
          Make a call
        </a>
      </div>
      <div className="kpis" data-testid="kpis">
        <div className="kpi">
          <div className="k">Balance</div>
          <div className="v" data-testid="kpi-balance"><Money me={me} v={me.available} /></div>
          <div className="s">{me.network.name}</div>
        </div>
        <div className="kpi">
          <div className="k">Spent on good data</div>
          <div className="v"><Money me={me} v={t.spent} /></div>
          <div className="s">{t.paid} paid calls</div>
        </div>
        <div className="kpi good">
          <div className="k">Saved by refunds</div>
          <div className="v" data-testid="kpi-refunded"><Money me={me} v={t.refundedAmount} /></div>
          <div className="s">{t.refunded} failed calls refunded</div>
        </div>
        <div className="kpi">
          <div className="k">Calls</div>
          <div className="v"><Rolling value={t.calls} text={String(t.calls)} /></div>
          <div className="s">{t.pending ? `${t.pending} still checking` : 'all settled'}</div>
        </div>
      </div>
      <div className="split" style={{ marginTop: 16 }}>
        <section className="panel-card">
          <div className="hd">
            <h2>Recent calls</h2>
            <a className="small" href="#/app/calls">
              See all
            </a>
          </div>
          {calls ? <CallList me={me} calls={calls} limit={6} /> : <div className="bd muted">Loading…</div>}
        </section>
        <section className="panel-card">
          <div className="hd">
            <h2>Getting started</h2>
          </div>
          <div className="bd">
            <ul className="checklist">
              {steps.map((s) => (
                <li key={s.label} className={s.done ? 'done' : ''}>
                  <span className="box">{s.done ? '✓' : ''}</span>
                  {s.href && !s.done ? <a href={s.href}>{s.label}</a> : <span>{s.label}</span>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </>
  );
}
