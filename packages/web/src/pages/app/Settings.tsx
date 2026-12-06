import { useState } from 'react';
import { fetchAuthed, clearSession, type Me } from '../../lib/session';
import { formatAmount, parseAmount } from '../../lib/format';
import { navigate } from '../../lib/router';

export function Settings({ me, onChange }: { me: Me; onChange: () => void }) {
  const [name, setName] = useState(me.account.name);
  const [limit, setLimit] = useState(formatAmount(me.account.maxPrice, me.token.decimals, me.token.decimals).replace(/,/g, ''));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const base = parseAmount(limit, me.token.decimals);
    if (base === null || base === 0n) return setMsg({ ok: false, text: 'Enter a positive per-call limit.' });
    setBusy(true);
    try {
      await fetchAuthed('/v1/me/settings', { json: { name, maxPrice: base.toString() } });
      setMsg({ ok: true, text: 'Saved.' });
      onChange();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="app-head">
        <div>
          <h1>Settings</h1>
        </div>
      </div>
      <section className="panel-card" style={{ maxWidth: 560 }}>
        <form className="bd stack" onSubmit={save}>
          <label className="field">
            <span>Account name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </label>
          <label className="field">
            <span>Per-call spending limit ({me.token.symbol})</span>
            <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" />
            <small>PennyHound refuses any API that costs more than this per call. You are not charged.</small>
          </label>
          <button className="btn" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          {msg && <div className={`notice${msg.ok ? '' : ' err'}`}>{msg.text}</div>}
        </form>
      </section>
      <button
        className="btn ghost"
        style={{ marginTop: 16 }}
        onClick={() => {
          clearSession();
          navigate('/');
        }}
      >
        Sign out
      </button>
    </>
  );
}
