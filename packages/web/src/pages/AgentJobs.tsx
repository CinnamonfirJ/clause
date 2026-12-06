import { useApi } from '../lib/hooks';
import { formatAmount, short } from '../lib/format';

interface JobsResponse {
  deployed: boolean;
  acp?: string;
  evaluator?: string;
  feeBps?: number;
  total?: number;
  token?: { symbol: string; decimals: number };
  explorerUrl?: string | null;
  jobs?: {
    id: string;
    description: string;
    client: string;
    provider: string;
    budget: string;
    status: 'open' | 'funded' | 'submitted' | 'completed' | 'rejected' | 'expired' | 'unknown';
    judgedByPennyHound: boolean;
    circuitId: string | null;
    processor: string | null;
    txs: Record<string, string> | null;
  }[];
  providers?: { address: string; bond: string; completed: number; rejected: number; expired: number; slashed: string }[];
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  completed: { text: 'Completed: provider paid', cls: 'pay' },
  rejected: { text: 'Rejected: client refunded', cls: 'refund' },
  expired: { text: 'Expired: client refunded', cls: 'refund' },
  submitted: { text: 'Delivered, awaiting verdict', cls: 'pending' },
  funded: { text: 'Funded, awaiting delivery', cls: 'pending' },
  open: { text: 'Open', cls: 'neutral' },
  unknown: { text: 'Unknown', cls: 'neutral' },
};

/** ERC-8183 agent jobs where the PennyHound evaluator (the TAP-02 circuit) decides pay or refund. Read from the chain. */
export function AgentJobs() {
  const { data, error, loading } = useApi<JobsResponse>('/v1/erc8183/jobs', { pollMs: 15000 });
  const ex = data?.explorerUrl;
  const addr = (a: string) => (ex ? <a className="mono" href={`${ex}/address/${a}`} target="_blank" rel="noreferrer">{short(a)}</a> : <span className="mono">{short(a)}</span>);
  const amt = (v: string) => `${formatAmount(v, data?.token?.decimals ?? 6)} ${data?.token?.symbol ?? ''}`;

  return (
    <div>
      <section className="p-hero" style={{ paddingBottom: 8 }}>
        <span className="eyebrow">ERC-8183 · draft standard</span>
        <h1 style={{ fontSize: 'clamp(30px, 5vw, 48px)' }}>Agent jobs, judged by code</h1>
        <p className="sub">
          In ERC-8183 an agent escrows a budget for a job and an evaluator decides: pay the provider or refund the client. Here the evaluator is
          PennyHound's on-chain circuit, so no person can overrule it. A provider that fails also pays the client from its bond.
        </p>
      </section>

      {loading && !data && <p className="muted" style={{ marginTop: 24 }}>Reading the chain…</p>}
      {error && <div className="notice err" style={{ marginTop: 24 }}>Couldn't read the ERC-8183 contracts: {error.message}</div>}
      {data && !data.deployed && (
        <div className="notice" style={{ marginTop: 24 }} data-testid="erc8183-none">
          The ERC-8183 contracts aren't deployed on this network. Run <code>npm run deploy:erc8183:testnet -w packages/contracts</code> to add them.
        </div>
      )}

      {data?.deployed && (
        <div className="stack" style={{ marginTop: 24, gap: 24 }}>
          <div className="card">
            <dl className="kv" style={{ padding: 20 }}>
              <dt>Job escrow</dt>
              <dd>{addr(data.acp!)} · fee {(data.feeBps! / 100).toFixed(2)}% on completion only · no owner, no upgrades</dd>
              <dt>Evaluator</dt>
              <dd>{addr(data.evaluator!)} · runs the TAP-02 circuit and calls complete or reject</dd>
              <dt>Jobs</dt>
              <dd>{data.total}</dd>
            </dl>
          </div>

          <div className="card table-wrap">
            <table className="table" data-testid="erc8183-jobs">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Budget</th>
                  <th>Result</th>
                  <th>Provider</th>
                  <th>Proof</th>
                </tr>
              </thead>
              <tbody>
                {data.jobs!.map((j) => {
                  const s = STATUS_LABEL[j.status] ?? STATUS_LABEL.unknown;
                  return (
                    <tr key={j.id} data-testid="erc8183-job">
                      <td>
                        <b>#{j.id}</b> <span className="small muted">{j.description}</span>
                        {!j.judgedByPennyHound && <div className="tiny muted">other evaluator</div>}
                      </td>
                      <td className="mono">{amt(j.budget)}</td>
                      <td>
                        <span className={`pill ${s.cls}`}>{s.text}</span>
                      </td>
                      <td>{addr(j.provider)}</td>
                      <td className="small">
                        {j.txs && ex ? (
                          <>
                            <a href={`${ex}/tx/${j.txs.evaluate}`} target="_blank" rel="noreferrer">verdict tx</a>
                            {' · '}
                            <a href={`${ex}/tx/${j.txs.fund}`} target="_blank" rel="noreferrer">fund tx</a>
                          </>
                        ) : (
                          <span className="muted">see the escrow on the explorer</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {data.providers!.length > 0 && (
            <div className="card table-wrap">
              <table className="table" data-testid="erc8183-providers">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Bond</th>
                    <th>Completed</th>
                    <th>Rejected</th>
                    <th>Expired</th>
                    <th>Paid to clients from bond</th>
                  </tr>
                </thead>
                <tbody>
                  {data.providers!.map((p) => (
                    <tr key={p.address}>
                      <td>{addr(p.address)}</td>
                      <td className="mono">{amt(p.bond)}</td>
                      <td>{p.completed}</td>
                      <td>{p.rejected}</td>
                      <td>{p.expired}</td>
                      <td className="mono">{amt(p.slashed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="tiny muted">
            Everything on this page is read from the chain. ERC-8183 is a draft standard. These jobs run directly on-chain; the API calls elsewhere on
            this site use PennyHound's per-call escrow instead.
          </p>
        </div>
      )}
    </div>
  );
}
