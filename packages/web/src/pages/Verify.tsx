import { useEffect, useState } from 'react';
import { api, type Receipt } from '../lib/api';
import { useConfig } from '../lib/hooks';
import { formatAmount, short } from '../lib/format';
import { href, navigate } from '../lib/router';
import { callIdsInTx, verifyCall, type Check, type Verification } from '../lib/verify';
import { CopyButton, ErrorBox, Loading } from '../components';

const GROUPS: [Check['group'], string, string][] = [
  ['transaction', '§1 Blockchain transactions', 'The transactions exist on this chain, succeeded, and were sent to the escrow.'],
  ['settlement', '§2 Contract settlement', 'The escrow’s own state and the exact amount it moved, and to whom.'],
  ['circuit', '§3 Circuit verdict', 'If a circuit decided this call, its verdict is replayed independently.'],
  ['tapeout', '§4 TapeOut execution', 'Whether that circuit ran on a TapeOut processor — a separate claim from §1–§3.'],
];

const ICON: Record<Check['status'], [string, string]> = {
  pass: ['✓', 'pass'],
  fail: ['✗', 'fail'],
  warn: ['!', 'warning'],
  info: ['i', 'note'],
};

export function VerifyPage({ params }: { params: URLSearchParams }) {
  const cfg = useConfig().data;
  const initial = params.get('call') ?? params.get('tx') ?? '';
  const [query, setQuery] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [result, setResult] = useState<Verification | null>(null);
  const [candidates, setCandidates] = useState<string[]>([]);

  async function run(value = query) {
    if (!cfg) return;
    const v = value.trim();
    setError(null);
    setResult(null);
    setCandidates([]);
    if (!/^0x[0-9a-fA-F]{64}$/.test(v)) {
      setError(new Error('Paste a call ID or a transaction hash: 0x followed by 64 hex characters.'));
      return;
    }
    setBusy(true);
    try {
      // A call ID first; if the escrow has never seen it, treat the value as a transaction hash.
      let callId = v.toLowerCase();
      const receipt = await api<Receipt>(`/v1/receipts/${callId}`).catch(() => null);
      if (!receipt) {
        const ids = await callIdsInTx(cfg.chain.rpcUrl ?? '', cfg.chainId, cfg.escrow, v).catch(() => []);
        if (ids.length > 1) {
          setCandidates(ids);
          setBusy(false);
          return;
        }
        if (ids.length === 1) callId = ids[0];
      }
      const rec = receipt ?? (await api<Receipt>(`/v1/receipts/${callId}`).catch(() => null));
      setResult(await verifyCall(cfg, callId, rec));
      if (callId !== v.toLowerCase() || params.get('call') !== callId) navigate('/verify', { call: callId });
    } catch (e: any) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (initial && cfg) void run(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg?.escrow]);

  const fails = result?.checks.filter((c) => c.status === 'fail').length ?? 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">§ Verify on-chain · no wallet</div>
          <h1>Check a call against the chain yourself.</h1>
          <p className="lede">
            Paste a call ID (or a transaction hash). Your browser reads the escrow’s events, transaction receipts and contract state straight from the
            chain’s RPC, and replays the circuit locally. Nothing here takes the gateway’s word for it.
          </p>
        </div>
      </div>

      {!cfg ? (
        <Loading />
      ) : (
        <section className="card card-pad stack">
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <label className="field" style={{ flex: 1, minWidth: 260 }}>
              <span>Call ID or transaction hash</span>
              <input className="mono" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
            </label>
            <button className="btn" type="submit" disabled={busy} style={{ alignSelf: 'flex-end' }}>
              {busy ? 'Verifying…' : 'Verify on-chain'}
            </button>
          </form>
          <dl className="kv small">
            <dt>Network</dt>
            <dd>
              {cfg.chain.name} · chain ID <span className="mono">{cfg.chainId}</span>
            </dd>
            <dt>RPC</dt>
            <dd className="mono">{cfg.chain.rpcUrl ?? 'not published by this deployment'}</dd>
            <dt>Escrow</dt>
            <dd className="addr">
              {cfg.escrow}
              {cfg.chain.explorerUrl ? (
                <>
                  {' '}
                  <a href={`${cfg.chain.explorerUrl}/address/${cfg.escrow}`} target="_blank" rel="noreferrer">
                    explorer ↗
                  </a>
                </>
              ) : (
                <span className="muted"> · local chain: no public explorer, verified over RPC</span>
              )}
            </dd>
          </dl>
        </section>
      )}

      <div style={{ marginTop: 16 }}>
        <ErrorBox error={error} />
      </div>

      {candidates.length > 1 && (
        <section className="card card-pad" style={{ marginTop: 16 }}>
          <b>That transaction touched {candidates.length} calls. Pick one:</b>
          <ul>
            {candidates.map((c) => (
              <li key={c}>
                <button className="btn sm ghost" onClick={() => void run(c)}>
                  {c}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {busy && (
        <div style={{ marginTop: 16 }}>
          <Loading lines={5} />
        </div>
      )}

      {result && (
        <div className="stack" style={{ marginTop: 16 }}>
          <div className={`verdict ${fails ? 'refund' : 'pay'}`} role="status">
            <div className="big" aria-hidden>
              {fails ? '✗' : '✓'}
            </div>
            <div>
              <h2>{fails ? `${fails} check${fails === 1 ? '' : 's'} failed` : `On-chain state: ${result.status}${result.resolution ? ` · ${result.resolution}` : ''}`}</h2>
              <p>
                {result.movement
                  ? `${result.movement.kind === 'refund' ? 'Refunded' : 'Paid'} ${formatAmount(result.movement.amount, cfg?.token.decimals ?? 6)} ${cfg?.token.symbol ?? ''} to ${short(result.movement.to)}${result.movement.fee ? ` (+ ${formatAmount(result.movement.fee, cfg?.token.decimals ?? 6)} fee)` : ''}. `
                  : ''}
                Read from {result.chain.name} at block {result.chain.head}.
              </p>
            </div>
          </div>

          <div className="row">
            <a className="btn sm ghost" href={href(`/receipt/${result.callId}`)}>
              Open the receipt
            </a>
            {result.circuit.input && (
              <a className="btn sm ghost" href={href('/rules', { input: result.circuit.input, callId: result.callId })}>
                Replay these 41 bytes in the rule tester
              </a>
            )}
            <CopyButton text={result.callId} label="Copy call ID" />
          </div>

          {GROUPS.map(([g, title, blurb]) => {
            const cs = result.checks.filter((c) => c.group === g);
            if (!cs.length) return null;
            return (
              <section key={g} className="card">
                <div className="card-head">
                  <h2>{title}</h2>
                  <span className="tiny muted">{blurb}</span>
                </div>
                <ul className="checks">
                  {cs.map((c, i) => (
                    <li key={i} className={`check ${c.status}`}>
                      <span className="check-mark" aria-hidden>
                        {ICON[c.status][0]}
                      </span>
                      <div>
                        <div>
                          <b>{c.label}</b> <span className={`check-word ${c.status}`}>{ICON[c.status][1]}</span>
                        </div>
                        <div className="small muted" style={{ overflowWrap: 'anywhere' }}>
                          {c.detail}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}

          <section className="card">
            <div className="card-head">
              <h2>Escrow events for this call</h2>
              <span className="tiny muted">decoded from the chain logs</span>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Block</th>
                    <th>Event</th>
                    <th>Arguments</th>
                    <th>Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {result.events.map((e, i) => (
                    <tr key={i}>
                      <td className="mono">{e.blockNumber}</td>
                      <td>
                        <b>{e.name}</b>
                      </td>
                      <td className="mono tiny" style={{ wordBreak: 'break-all' }}>
                        {Object.entries(e.args)
                          .filter(([k]) => k !== 'callId')
                          .map(([k, v]) => `${k}=${v.length > 22 ? short(v, 8, 6) : v}`)
                          .join(' · ')}
                      </td>
                      <td className="mono tiny">
                        {(() => {
                          const t = result.txs.find((x) => x.hash === e.txHash);
                          return t?.url ? (
                            <a href={t.url} target="_blank" rel="noreferrer">
                              {short(e.txHash, 8, 6)} ↗
                            </a>
                          ) : (
                            short(e.txHash, 8, 6)
                          );
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
