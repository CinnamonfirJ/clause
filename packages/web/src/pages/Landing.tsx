import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { TEMPLATES } from '@clause/core';
import { useApi, useConfig } from '../lib/hooks';
import type { Stats } from '../lib/api';
import { formatAmount, pct } from '../lib/format';
import { Stopwatch } from '../components';
import { CountUp, Reveal, Ticker, useCycle } from '../lib/motion';

const TRUST = [
  ['Circuit', 'the verdict', 'No — sealed, public, replayable'],
  ['Escrow', 'custody, routing', 'No — no owner, no admin path'],
  ['Seller signature', 'response hash + delivered value', 'No — gateway cannot forge'],
  ['Gateway', 'arrival time, statusOK', 'Partly — arrival must sit within ±3 s of the seller-signed send time; it can still claim a failure (refund only). Roadmap: TLS attestation'],
  ['Buyer voucher', 'commitment terms', 'No — gateway cannot swap terms'],
];

const HOW: [string, string][] = [
  ['The quote is sealed', "The gateway answers 402 with the seller's exact quoted bytes in plaintext and their hash. The agent reads the value before it signs."],
  ['The buyer signs the terms', "An EIP-712 voucher commits hash, value, tolerance and deadline. The gateway can't change them afterwards."],
  ['The seller signs the delivery', 'The seller signs the hash and value of what it actually sent. The gateway stamps arrival time and status.'],
  ['The circuit decides', '41 bytes go into an immutable TapeOut circuit. 1 pays the seller. 0 refunds the buyer. Anyone can replay it.'],
];

export function Landing() {
  const cfg = useConfig().data;
  const stats = useApi<Stats & { mode: string }>('/v1/stats', { pollMs: 4000 });
  const s = stats.data;
  const dec = cfg?.token.decimals ?? 6;
  const sym = cfg?.token.symbol ?? '';

  return (
    <>
      <section className="hero">
        <div>
          <div className="badge reveal d0">
            <span className="tag">x402</span>
            Refunds for machine payments on X Layer
          </div>
          <h1 className="reveal d1">
            An agent's money is gone <em>the instant it's sent.</em>
          </h1>
          <p className="lede reveal d2">
            When an AI agent pays an API and the API dies, returns garbage, or answers late, nobody gives the money back. Clause holds each payment in
            escrow until a public, taped-out circuit decides: <b>delivered as promised → seller paid; not → buyer refunded.</b> No support ticket. No
            company in the loop.
          </p>
          <div className="cta reveal d3">
            <a className="btn big" href="#/sandbox">
              Try it in 60 seconds <span className="arrow">→</span>
            </a>
            <a className="btn big ghost" href="#/rules">
              Test the rule yourself
            </a>
          </div>
          <div className="meta reveal d3">
            <Stopwatch /> <span className="tiny muted">· no wallet needed</span>
          </div>
        </div>
        <LiveVerdict />
      </section>

      <Reveal className="built" y={12}>
        <span className="built-label">Built from open, verifiable parts</span>
        <Ticker items={STACK} />
      </Reveal>

      <Reveal as="section" aria-label="Live stats" y={16}>
        <div className="spread" style={{ marginBottom: 14 }}>
          <span className="eyebrow" style={{ margin: 0 }}>
            <span className="dot pulse" style={{ color: 'var(--pay)' }} /> Live from the gateway
          </span>
          {cfg && <span className="tiny muted">{cfg.verdictSource}</span>}
        </div>
        <div className="stats">
          <div className="stat">
            <div className="k"><span className="i">01</span>Calls adjudicated</div>
            <div className="v">{s ? <CountUp value={s.paid + s.refunded} format={int} /> : '—'}</div>
          </div>
          <div className="stat">
            <div className="k"><span className="i">02</span>Refunds landed</div>
            <div className="v" style={{ color: 'var(--refund)' }}>{s ? <CountUp value={s.refunded} format={int} /> : '—'}</div>
          </div>
          <div className="stat">
            <div className="k"><span className="i">03</span>Refunded</div>
            <div className="v">{s ? <CountUp value={Number(BigInt(s.refundVolume)) / 10 ** dec} format={money} final={formatAmount(s.refundVolume, dec, 2)} /> : '—'} <span className="small muted">{sym}</span></div>
          </div>
          <div className="stat">
            <div className="k"><span className="i">04</span>Refund rate</div>
            <div className="v">{s ? <CountUp value={s.refundRate} format={(n) => `${Math.round(n * 100)}%`} final={pct(s.refundRate)} /> : '—'}</div>
          </div>
        </div>
        {stats.error && <p className="small muted" style={{ marginTop: 8 }}>Stats unavailable: {stats.error.message}</p>}
      </Reveal>

      <section className="section">
        <SectionHead idx="01" label="Process" title="How a call is judged">
          Four signatures, one sealed circuit. Every step is committed before the next party can act, so nobody can rewrite the terms after the fact.
        </SectionHead>
        <div className="how">
          {HOW.map(([t, p], i) => (
            <Reveal key={t} delay={i * 0.08}>
              <div className="step">
                <span className="section-mark">§{i + 1}</span>
                <h3>{t}</h3>
                <p>{p}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="section">
        <SectionHead idx="02" label="Rules" title="Two rule templates">
          Each template is a fixed, taped-out circuit. Sellers pick one at registration; the rule can't drift after a buyer has paid.
        </SectionHead>
        <div className="template-cards">
          {(['E', 'B'] as const).map((t, i) => (
            <Reveal key={t} delay={i * 0.1}>
            <div className="card tpl">
              <div className="spread">
                <span className="letter">{t}</span>
                <span className="pill neutral">{TEMPLATES[t].gateBudget}</span>
              </div>
              <h3>{TEMPLATES[t].name}</h3>
              <p className="rule-code">{TEMPLATES[t].rule}</p>
              <p className="small muted">{TEMPLATES[t].useCase}</p>
              {cfg && (
                <p className="tiny muted">
                  circuit ID <span className="mono">{cfg.circuits[t].circuitId}</span>
                </p>
              )}
            </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="section">
        <SectionHead idx="03" label="Security" title="Trust boundary">
          What each component is trusted for, and whether it could cheat. One gap remains, narrowed by the seller's signed send time, and TLS attestation closes it.
        </SectionHead>
        <Reveal className="card table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Trusted for</th>
                <th>Can cheat?</th>
              </tr>
            </thead>
            <tbody>
              {TRUST.map(([c, t, x]) => (
                <tr key={c}>
                  <td><b>{c}</b></td>
                  <td>{t}</td>
                  <td>
                    {x.startsWith('Partly') ? (
                      <span className="pill pending">Partly</span>
                    ) : x.startsWith('Yes') ? (
                      <span className="pill refund">Yes</span>
                    ) : (
                      <span className="pill pay">No</span>
                    )}{' '}
                    <span className="small">{x.replace(/^(Yes|No|Partly) — /, '')}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Reveal>
        <Reveal as="p" className="quote-claim" y={16}>The contract routes on the chip's output; it holds no rules of its own.</Reveal>
      </section>

      <section className="section">
        <SectionHead idx="04" label="Disclosure" title="Honest about x402" />
        <Reveal className="notice" y={16}>
          Clause uses the standard x402 flow (402 → signed payload → response) with an <code>exact</code>-shaped payment requirement and a{' '}
          <code>clause</code> extension. Settlement is deferred to batch adjudication by the escrow, so this is a disclosed deviation, not a claim of full
          x402 spec compliance.
        </Reveal>
      </section>

      <Reveal as="section" className="closer" y={40}>
        <h2>Refunds without a support desk.</h2>
        <p>Kill a seller mid-call in the sandbox and watch the refund land, with zero human action.</p>
        <div className="cta">
          <a className="btn big" href="#/sandbox">
            Open the sandbox <span className="arrow">→</span>
          </a>
          <a className="btn big ghost" href="#/sellers">
            Seller console
          </a>
        </div>
      </Reveal>
    </>
  );
}

function SectionHead({ idx, label, title, children }: { idx: string; label: string; title: string; children?: ReactNode }) {
  return (
    <Reveal className="section-head" y={16}>
      <div>
        <div className="idx"><b>[{idx}]</b>{label}</div>
        <h2>{title}</h2>
      </div>
      {children && <p>{children}</p>}
    </Reveal>
  );
}

const int = (n: number) => Math.round(n).toLocaleString('en-US');
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STACK = ['x402', 'X Layer', 'EIP-712 vouchers', 'TapeOut circuits', '41-byte input', 'Template E · Exact', 'Template B · Band', 'Permissionless crank', 'No owner · no admin path', 'Replayable verdicts'];

const LOG: [string, string, boolean?][] = [
  ['call', '0x9f3c…a1e2'],
  ['service', 'FX live rate · Template B'],
  ['quoted', 'EURUSD 1.08320 ± 5 bps'],
  ['seller', 'connection dropped', true],
  ['statusOK', '0', true],
  ['circuit verdict', '0', true],
  ['human action', 'none'],
];
const NODES = ['Buyer', 'Seller', 'Gateway', 'Circuit'];

/** Hero panel: a scripted adjudication that replays every 11 s — Conduit's live "agent run" card, Clause edition. */
function LiveVerdict() {
  const run = useCycle(11000);
  return (
    <div className="panel live reveal d3" aria-label="Example refund receipt: the seller dropped the connection, the circuit returned 0, the buyer was refunded">
      <div className="panel-bar">
        <span className="lights" aria-hidden><i /><i /><i /></span>
        <span className="title">verdict · call 0x9f3c</span>
        <span className="status-swap" key={`s${run}`} aria-hidden>
          <span className="pill pending st-run"><span className="dot" /> running</span>
          <span className="pill refund st-done"><span className="dot" /> settled</span>
        </span>
      </div>
      <div className="panel-body receipt-art" key={run}>
        <div className="flow" aria-hidden>
          {NODES.map((n, i) => (
            <Fragment key={n}>
              {i > 0 && (
                <svg className="flow-line" viewBox="0 0 100 2" preserveAspectRatio="none" style={{ '--i': i } as CSSProperties}>
                  <line x1="0" y1="1" x2="100" y2="1" />
                </svg>
              )}
              <span className={`node${n === 'Seller' ? ' fail' : ''}${n === 'Circuit' ? ' last' : ''}`} style={{ '--i': i } as CSSProperties}>
                {n}
              </span>
            </Fragment>
          ))}
        </div>
        {LOG.map(([k, v, hit], i) => (
          <div key={k} className={`r row-in${hit ? ' hit' : ''}`} style={{ '--i': i } as CSSProperties}>
            <span>{k}</span>
            <span>{v}</span>
          </div>
        ))}
        <div className="evalbar" aria-hidden>
          <span className="lbl">
            evaluating 41 bytes<span className="caret" />
          </span>
          <span className="track"><i /></span>
        </div>
        <div className="panel-foot">
          <span className="stamp">↩ REFUNDED</span>
          <span className="t">replayable · on-chain</span>
        </div>
      </div>
    </div>
  );
}
