import { Fragment, useState, type CSSProperties, type ReactNode } from 'react';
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
  ['Gateway', 'arrival time, statusOK', 'Partly — arrival must sit within ±3 s of the seller-signed send time; it can still claim a failure before the seller claims success (refund only). Roadmap: TLS attestation'],
  ['Buyer voucher', 'commitment terms', 'No — gateway cannot swap terms'],
  ['Buyer decision', 'confirm or dispute', 'No — a dispute goes to the circuit, and a false dispute of good data pays the seller'],
];

const HOW: [string, string][] = [
  ['The quote is sealed', "The gateway answers 402 with the seller's exact quoted bytes in plaintext and their hash. The agent reads the value before it signs."],
  ['The payment is locked', 'An EIP-712 voucher commits hash, value, tolerance and deadline, and locks the price in an on-chain escrow pot for this one call.'],
  ['The seller signs the outcome', 'Delivered: the seller signs the hash and value it sent. Failed or silent: a signed failure refunds the buyer at once.'],
  ['Disputes go to the circuit', 'The buyer confirms (seller paid) or disputes. A dispute feeds 41 bytes to a public NAND circuit: 1 pays, 0 refunds. Anyone can replay it.'],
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
            When an AI agent pays an API and the API dies, returns garbage, or answers late, nobody gives the money back. PennyHound locks each payment in an
            on-chain escrow pot, and rules fixed before the payment decide where it goes: <b>delivered as promised → seller paid; not → buyer refunded.</b>{' '}
            Disputes are settled by a public NAND circuit, not a support desk.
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

      <Economics />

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
          Each template is a fixed NAND circuit in TapeOut’s TAP-02 netlist format. Sellers pick one at registration; the rule can't drift after a buyer
          has paid.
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
        <SectionHead idx="04" label="Who it's for" title="Built for the APIs agents will pay for">
          Small and medium API businesses that sell per call, starting where a failed call is expensive and trust is thin. These are the use cases PennyHound is
          designed for, not customers.
        </SectionHead>
        <div className="audience">
          {AUDIENCE.map(([t, p], i) => (
            <Reveal key={t} delay={i * 0.06}>
              <div className="card card-pad">
                <b>{t}</b>
                <p className="small muted" style={{ marginTop: 6 }}>{p}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="section">
        <SectionHead idx="05" label="Business" title="How PennyHound makes money">
          What is in the contracts today, and what is a proposal. Nothing on this page is revenue or traction data.
        </SectionHead>
        <div className="grid-2 even">
          <div className="card card-pad">
            <span className="pill pay">implemented</span>
            <h3 style={{ marginTop: 10 }}>Protocol fee on paid calls</h3>
            <p className="small muted" style={{ marginTop: 6 }}>
              The escrow sends a fixed fee (1% in this deployment, set immutably at deployment, max 10%) of every <i>paid</i> call to a treasury. Refunded calls pay no fee, so PennyHound only earns when sellers deliver.
            </p>
          </div>
          <div className="card card-pad">
            <span className="pill pending">proposed</span>
            <h3 style={{ marginTop: 10 }}>“Provably Refundable” listings</h3>
            <p className="small muted" style={{ marginTop: 6 }}>
              Sellers pay a flat monthly fee (for example $9) for a verified listing and the badge, so agents can pick refund-backed APIs first. The badge
              and its on-chain check work today; there is no billing in this build.
            </p>
          </div>
        </div>
        <Reveal as="p" className="small muted" y={12}>
          Beyond refunds: the same pattern (sealed terms, signed evidence, a public circuit) is a deterministic SLA layer for any machine-to-machine
          service: uptime, latency, data freshness, delivery windows.
        </Reveal>
      </section>

      <section className="section">
        <SectionHead idx="06" label="Disclosure" title="Honest about x402" />
        <Reveal className="notice" y={16}>
          PennyHound uses the standard x402 flow (402 → signed payload → response) with an <code>exact</code>-shaped payment requirement and a{' '}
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

const AUDIENCE: [string, string][] = [
  ['FX & financial data', 'Live rates such as USD/NGN, where a stale or drifted number costs the agent real money. Template B: within tolerance, on time.'],
  ['KYC & identity checks', 'Per-lookup verification APIs. If the check never comes back, the agent should not pay for it. Signed failure → instant refund.'],
  ['Airtime & telecom', 'Top-up and messaging APIs sold per request across African networks, where retries and timeouts are routine.'],
  ['Sealed lookups & files', 'Fixed answers committed at quote time. Template E: exactly the sealed bytes, or a refund.'],
  ['Agent marketplaces', 'Platforms reselling third-party APIs to agents can offer refund guarantees without holding customer funds themselves.'],
  ['Any per-call API', 'Seller console: pick a template, set price, deadline and tolerance, embed the badge.'],
];

/** Illustrative only — the user's own numbers, not measured data. */
function Economics() {
  const [calls, setCalls] = useState(1_000_000);
  const [failPct, setFailPct] = useState(1);
  const [price, setPrice] = useState(0.01);
  const failed = Math.round((calls * failPct) / 100);
  const lost = failed * price;
  const num = (v: string, d: number) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return (
    <section className="section">
      <SectionHead idx="00" label="The problem in numbers" title="What failed calls cost an agent">
        An illustrative scenario, not customer data. Change the numbers to your own.
      </SectionHead>
      <div className="econ card">
        <div>
          <label className="k" htmlFor="econ-calls">Paid calls / month</label>
          <input id="econ-calls" inputMode="numeric" value={calls} onChange={(e) => setCalls(Math.floor(num(e.target.value, calls)))} />
        </div>
        <div>
          <label className="k" htmlFor="econ-fail">Failure rate (%)</label>
          <input id="econ-fail" inputMode="decimal" value={failPct} onChange={(e) => setFailPct(Math.min(100, num(e.target.value, failPct)))} />
        </div>
        <div>
          <label className="k" htmlFor="econ-price">Price per call ($)</label>
          <input id="econ-price" inputMode="decimal" value={price} onChange={(e) => setPrice(num(e.target.value, price))} />
        </div>
        <div aria-live="polite">
          <div className="k">Lost without refunds</div>
          <div className="v" style={{ color: 'var(--refund)' }}>${lost.toLocaleString('en-US', { maximumFractionDigits: 2 })}/mo</div>
          <div className="tiny muted">{failed.toLocaleString('en-US')} failed calls, paid for and never refunded</div>
        </div>
      </div>
    </section>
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
  ['quoted', 'USDNGN 1,358.94 ± 5 bps'],
  ['price locked', '0.01 in escrow pot'],
  ['seller', 'connection dropped', true],
  ['outcome', 'gateway-signed failure', true],
  ['human action', 'none'],
];
const NODES = ['Buyer', 'Seller', 'Gateway', 'Circuit'];

/** Hero panel: a scripted adjudication that replays every 11 s — Conduit's live "agent run" card, PennyHound edition. */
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
            refunding pot<span className="caret" />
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
