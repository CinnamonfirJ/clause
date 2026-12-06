import { useState } from 'react';
import { fetchAuthed, type Me } from '../../lib/session';
import { useConfig } from '../../lib/hooks';
import { CopyButton } from '../../components';
import { Code, snippets } from './shared';
import { GATEWAY } from '../../lib/api';

export function Integrate({ me }: { me: Me }) {
  const config = useConfig().data;
  const [newKey, setNewKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<'curl' | 'python' | 'js'>('curl');
  const base = GATEWAY || window.location.origin;
  const apiId = config?.demo.services.fxLive ?? '<api-id>';
  const key = newKey ?? `${me.account.keyPrefix}…`;
  const sn = snippets(`${base}/v1/protected/${apiId}?pair=USDNGN`, key);

  async function rotate() {
    if (!confirm('Create a new key? The old key stops working immediately.')) return;
    setBusy(true);
    try {
      const r = await fetchAuthed<{ apiKey: string }>('/v1/me/key/rotate', { method: 'POST' });
      setNewKey(r.apiKey);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="app-head">
        <div>
          <h1>API key & setup</h1>
          <p>Give your tool one key. Call any API through PennyHound instead of calling it directly.</p>
        </div>
      </div>
      <div className="stack">
        <section className="panel-card">
          <div className="hd">
            <h2>Your API key</h2>
            <button className="btn sm ghost" onClick={rotate} disabled={busy}>
              {busy ? 'Creating…' : 'Create new key'}
            </button>
          </div>
          <div className="bd">
            {newKey ? (
              <>
                <div className="key-box">
                  <code data-testid="api-key">{newKey}</code>
                  <CopyButton text={newKey} className="btn sm" />
                </div>
                <p className="tiny muted" style={{ marginTop: 8 }}>
                  Copy it now — this is the only time we show it. Your old key no longer works.
                </p>
              </>
            ) : (
              <p className="small">
                Your key starts with <code>{me.account.keyPrefix}</code>. We only show full keys once. Lost it? Create a new one.
              </p>
            )}
          </div>
        </section>
        <section className="panel-card">
          <div className="hd">
            <h2>Call an API</h2>
            <div className="tabs" role="group">
              {(['curl', 'python', 'js'] as const).map((l) => (
                <button key={l} aria-pressed={lang === l} onClick={() => setLang(l)}>
                  {l === 'js' ? 'JavaScript' : l === 'python' ? 'Python' : 'curl'}
                </button>
              ))}
            </div>
          </div>
          <div className="bd stack">
            <Code title={lang} code={sn[lang]} />
            <table className="table">
              <tbody>
                <tr>
                  <td><b>200</b></td>
                  <td>Paid. The body is the API's data, already checked against its promise.</td>
                </tr>
                <tr>
                  <td><b>502</b></td>
                  <td>The API failed or sent bad data. You were refunded; the body says why.</td>
                </tr>
                <tr>
                  <td><b>402</b></td>
                  <td>Not charged: not enough balance, or the price is above your per-call limit.</td>
                </tr>
                <tr>
                  <td className="mono tiny">X-PennyHound-Outcome</td>
                  <td>paid · refunded · pending · not-charged</td>
                </tr>
                <tr>
                  <td className="mono tiny">X-PennyHound-Receipt</td>
                  <td>A link to the public proof for this call.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
