import { useEffect, useRef, useState } from 'react';
import { Rolling } from '../../lib/motion';
import type { Me } from '../../lib/session';
import { fetchAuthed } from '../../lib/session';
import { formatAmount, ago } from '../../lib/format';
import { Hound } from '../../ui/Brand';

export interface MyCall {
  callId: string;
  serviceId: string;
  service: string;
  outcome: 'paid' | 'refunded' | 'pending' | 'not-charged';
  summary: string;
  charged: string;
  price: string;
  createdAt: number;
  settledAt: number | null;
}

export function money(me: Me, v: string) {
  return `${formatAmount(v, me.token.decimals)} ${me.token.symbol}`;
}

/** A money amount whose digits roll when it changes (only the changed digits move). */
export function Money({ me, v }: { me: Me; v: string }) {
  return (
    <>
      <Rolling value={Number(v) / 10 ** me.token.decimals} text={formatAmount(v, me.token.decimals)} /> {me.token.symbol}
    </>
  );
}

export function useMyCalls(pollMs = 4000) {
  const [calls, setCalls] = useState<MyCall[] | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let stop = false;
    let t: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        const r = await fetchAuthed<{ calls: MyCall[] }>('/v1/me/calls');
        if (!stop) setCalls(r.calls);
      } catch {
        /* the shell shows connection errors */
      }
      if (!stop) t = setTimeout(run, pollMs);
    };
    void run();
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [pollMs, nonce]);
  return { calls, reload: () => setNonce((n) => n + 1) };
}

const PILL: Record<MyCall['outcome'], [string, string]> = {
  paid: ['pay', 'Paid'],
  refunded: ['refund', 'Refunded'],
  pending: ['pending', 'Checking'],
  'not-charged': ['neutral', 'Not charged'],
};

export function CallList({ me, calls, limit }: { me: Me; calls: MyCall[]; limit?: number }) {
  const rows = limit ? calls.slice(0, limit) : calls;
  // Rows already on screen at first paint hold still; only calls that arrive later slide in.
  const seen = useRef<Set<string> | null>(null);
  const fresh = new Set<string>();
  if (seen.current === null) seen.current = new Set(calls.map((c) => c.callId));
  else for (const c of rows) if (!seen.current.has(c.callId)) fresh.add(c.callId);
  useEffect(() => {
    for (const c of calls) seen.current!.add(c.callId);
  });
  if (!rows.length)
    return (
      <div className="empty-state">
        <Hound pose="sleep" size={140} className="auth-hound" />
        <h3>No calls yet</h3>
        <p>
          Make your first call from <a href="#/app/apis">APIs</a> or with your key.
        </p>
      </div>
    );
  return (
    <ul className="list" data-testid="call-list">
      {rows.map((c) => (
        <li key={c.callId} data-outcome={c.outcome} className={fresh.has(c.callId) ? 'row-new' : undefined}>
          <div style={{ minWidth: 0 }}>
            <div className="t1">
              {c.service} <span className={`pill ${PILL[c.outcome][0]}`}>{PILL[c.outcome][1]}</span>
            </div>
            <div className="t2">
              {c.summary} · {ago(c.createdAt)} · <a href={`#/receipt/${c.callId}`}>Proof</a>
            </div>
          </div>
          <span className={`amount${c.outcome === 'paid' ? '' : ' zero'}`}>{c.outcome === 'paid' ? `−${money(me, c.charged)}` : money(me, '0')}</span>
        </li>
      ))}
    </ul>
  );
}

export function Code({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <div className="code-bar">
        <span>{title}</span>
        <button
          className="btn sm ghost"
          onClick={async () => {
            await navigator.clipboard.writeText(code).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{code}</pre>
    </div>
  );
}

export function snippets(endpoint: string, key: string) {
  return {
    curl: `curl "${endpoint}" \\\n  -H "Authorization: Bearer ${key}"`,
    python: `import requests\n\nr = requests.get(\n    "${endpoint}",\n    headers={"Authorization": "Bearer ${key}"},\n)\nif r.ok:\n    print(r.json())          # paid: good data\nelse:\n    print(r.json()["error"])  # refunded or not charged`,
    js: `const r = await fetch("${endpoint}", {\n  headers: { Authorization: "Bearer ${key}" },\n});\nconst body = await r.json();\nconsole.log(r.headers.get("x-pennyhound-outcome"), body);`,
  };
}
