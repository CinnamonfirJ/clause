import { useState } from 'react';
import { Contract, JsonRpcProvider, keccak256 } from 'ethers';
import { CLAUSE_ESCROW_ABI, netlistFor, toTap02 } from '@clause/core';
import { GATEWAY, type Service } from '../lib/api';
import { useApi, useConfig } from '../lib/hooks';
import { fixed, formatAmount, pct, short } from '../lib/format';
import { href } from '../lib/router';
import { CircuitChip, ErrorBox, Loading, Snippet } from '../components';

interface ChainCheck {
  label: string;
  ok: boolean;
  detail: string;
}

/** Public page behind the "Provably Refundable" badge: what the seller promised, checked against the chain. */
export function BadgePage({ serviceId }: { serviceId: string }) {
  const cfg = useConfig().data;
  const svc = useApi<Service>(/^\d+$/.test(serviceId) ? `/v1/services/${serviceId}` : null);
  const [checks, setChecks] = useState<ChainCheck[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<Error | null>(null);
  const s = svc.data;

  async function verify() {
    if (!cfg?.chain.rpcUrl || !s) return;
    setChecking(true);
    setErr(null);
    try {
      const provider = new JsonRpcProvider(cfg.chain.rpcUrl, cfg.chainId, { staticNetwork: true });
      const escrow = new Contract(cfg.escrow, CLAUSE_ESCROW_ABI as unknown as string[], provider);
      const on = await escrow.getService(BigInt(s.id));
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const out: ChainCheck[] = [
        { label: 'Registered in the escrow', ok: true, detail: `ClauseEscrow.getService(${s.id}) on ${cfg.chain.name}` },
        { label: 'Price', ok: on.price.toString() === s.price, detail: `${on.price} base units on-chain` },
        { label: 'Rule circuit', ok: on.circuitId.toString() === s.circuitId && same(on.processor, s.processor), detail: `circuit ${on.circuitId} on processor ${short(on.processor)}` },
        { label: 'Grace (immutable)', ok: Number(on.grace) === s.grace, detail: `${on.grace} s` },
        { label: 'Seller signing key', ok: same(on.signer, s.signer), detail: on.signer },
        { label: 'Payee', ok: same(on.payee, s.payee), detail: on.payee },
      ];
      const proc = new Contract(on.processor, ['function netlist(uint256) view returns (bytes)'], provider);
      const bytes = await proc.netlist(on.circuitId).catch(() => null);
      if (bytes) {
        const published = toTap02(netlistFor(s.template)).netlistHash;
        out.push({ label: `Circuit is PennyHound Template ${s.template}`, ok: keccak256(bytes) === published, detail: `netlist keccak ${keccak256(bytes).slice(0, 18)}…` });
      }
      setChecks(out);
    } catch (e: any) {
      setErr(new Error(e?.shortMessage ?? e?.message ?? String(e)));
    } finally {
      setChecking(false);
    }
  }

  if (!/^\d+$/.test(serviceId)) return <div className="notice err">Unknown service.</div>;
  if (svc.loading && !s) return <Loading lines={5} />;
  if (svc.error || !s) return <ErrorBox error={svc.error ?? new Error('Unknown service')} onRetry={svc.reload} />;

  const dec = s.token.decimals;
  const st = s.stats;
  const origin = GATEWAY || window.location.origin;
  const page = `${window.location.origin}${window.location.pathname}#/badge/${s.id}`;
  const promise =
    s.template === 'E'
      ? `You receive exactly the bytes you were quoted, within ${s.slaSeconds} s (+ ${s.grace} s grace). Otherwise you can dispute and the circuit refunds you.`
      : `You receive a value within ±${s.toleranceBps} bps of the quote, within ${s.slaSeconds} s (+ ${s.grace} s grace). Otherwise you can dispute and the circuit refunds you.`;

  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 4 }}>
        <div>
          <div className="eyebrow">§ Provably Refundable · service #{s.id}</div>
          <h1>{s.name}</h1>
          <p className="lede">{s.description || 'A paid API whose refunds are enforced by a public circuit, not by a support desk.'}</p>
        </div>
        <img src={`${origin}/v1/services/${s.id}/badge.svg`} alt={`Provably Refundable by PennyHound: ${s.name}`} height={22} />
      </div>

      <div className="grid-2 even">
        <section className="card card-pad stack">
          <b>What the badge promises</b>
          <p>{promise}</p>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            <li>If the seller fails or never answers, the payment is refunded at once (signed failure).</li>
            <li>A refund never needs the seller’s or PennyHound’s permission: the escrow has no owner and no admin path.</li>
            <li>The rule is the fixed circuit below; the seller cannot change it after you pay.</li>
          </ul>
          <dl className="kv small">
            <dt>Price</dt>
            <dd>
              {formatAmount(s.price, dec)} {s.token.symbol} per call
            </dd>
            <dt>Rule</dt>
            <dd className="mono">{s.rule}</dd>
            <dt>Circuit</dt>
            <dd className="row">
              <span className="mono">#{s.circuitId}</span> <CircuitChip status={s.circuitStatus} />
            </dd>
            {s.template === 'B' && (
              <>
                <dt>Tolerance</dt>
                <dd>
                  ±{s.toleranceBps} bps (at a quote of {fixed(108320, 5)} that is ±{fixed(Math.floor((108320 * s.toleranceBps) / 10000), 5)})
                </dd>
              </>
            )}
            <dt>Endpoint</dt>
            <dd className="mono">{s.endpoint}</dd>
          </dl>
        </section>

        <section className="card card-pad stack">
          <b>Track record on this deployment</b>
          <div className="stats" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
            <div className="stat">
              <div className="k">Calls</div>
              <div className="v" style={{ fontSize: 20 }}>{st.calls}</div>
            </div>
            <div className="stat">
              <div className="k">Refunded</div>
              <div className="v" style={{ fontSize: 20 }}>{st.refunded}</div>
            </div>
            <div className="stat">
              <div className="k">Refund rate</div>
              <div className="v" style={{ fontSize: 20 }}>{st.paid + st.refunded ? pct(s.refundRate) : '—'}</div>
            </div>
          </div>
          <p className="tiny muted">
            Counted by this gateway from its own calls{cfg?.testToken ? ', paid in a test token on ' + cfg.chain.name : ''}. Every call can be checked on the{' '}
            <a href={href('/verify')}>Verify</a> page.
          </p>
          <div className="row">
            <button className="btn" onClick={verify} disabled={checking || !cfg?.chain.rpcUrl}>
              {checking ? 'Reading the chain…' : 'Check the badge against the chain'}
            </button>
          </div>
          <ErrorBox error={err} />
          {checks && (
            <ul className="checks">
              {checks.map((c) => (
                <li key={c.label} className={`check ${c.ok ? 'pass' : 'fail'}`}>
                  <span className="check-mark" aria-hidden>
                    {c.ok ? '✓' : '✗'}
                  </span>
                  <div>
                    <b>{c.label}</b> <span className={`check-word ${c.ok ? 'pass' : 'fail'}`}>{c.ok ? 'matches' : 'MISMATCH'}</span>
                    <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{c.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card card-pad stack">
        <b>Embed this badge</b>
        <Snippet code={`<a href="${page}">\n  <img src="${origin}/v1/services/${s.id}/badge.svg"\n       alt="Provably Refundable by PennyHound" height="22">\n</a>`} />
        <p className="tiny muted">
          What the badge means: this seller registered the service in the PennyHound escrow with the rule above, so refunds are enforced by code. It is not an
          audit, a certification, or an endorsement of the seller or its data. Paid “Provably Refundable” listings for sellers are a proposed commercial
          model; there is no billing in this build.
        </p>
      </section>
    </div>
  );
}
