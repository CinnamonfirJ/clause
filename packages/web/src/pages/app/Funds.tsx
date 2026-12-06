import { useState } from 'react';
import { fetchAuthed, type Me } from '../../lib/session';
import { depositFromWallet, hasWallet } from '../../lib/wallet';
import { short } from '../../lib/format';
import { CopyButton } from '../../components';
import { money } from './shared';

export function Funds({ me, onChange }: { me: Me; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [amount, setAmount] = useState('5');

  async function credit() {
    setBusy('credit');
    setMsg(null);
    try {
      const r = await fetchAuthed<{ added: string }>('/v1/me/credits', { method: 'POST' });
      setMsg({ ok: true, text: `Added ${money(me, r.added)} of test credit.` });
      onChange();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(null);
    }
  }

  async function deposit() {
    setBusy('deposit');
    setMsg(null);
    try {
      await depositFromWallet({
        chainId: me.network.chainId,
        escrow: me.network.escrow,
        token: me.token.address,
        decimals: me.token.decimals,
        agentWallet: me.account.wallet,
        amount,
        onStep: (s) => setMsg({ ok: true, text: s }),
      });
      setMsg({ ok: true, text: `Deposited ${amount} ${me.token.symbol}.` });
      onChange();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="app-head">
        <div>
          <h1>Funds</h1>
          <p>Your balance pays for calls. Refunds go straight back into it.</p>
        </div>
      </div>
      <div className="kpis" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        <div className="kpi">
          <div className="k">Available</div>
          <div className="v">{money(me, me.available)}</div>
        </div>
        <div className="kpi">
          <div className="k">Held for calls in progress</div>
          <div className="v">{money(me, (BigInt(me.balance) - BigInt(me.available)).toString())}</div>
        </div>
      </div>
      <div className="grid-2" style={{ marginTop: 16 }}>
        {me.testCredits && (
          <section className="panel-card">
            <div className="hd">
              <h2>Test credit</h2>
              <span className="badge-test">Test network</span>
            </div>
            <div className="bd stack">
              <p className="small muted">Free credit for trying PennyHound. It has no real-world value.</p>
              <button className="btn" onClick={credit} disabled={!!busy}>
                {busy === 'credit' ? 'Adding…' : 'Add test credit'}
              </button>
            </div>
          </section>
        )}
        <section className="panel-card">
          <div className="hd">
            <h2>Deposit from your wallet</h2>
          </div>
          <div className="bd stack">
            <p className="small muted">
              Send {me.token.symbol} on {me.network.name} from MetaMask or OKX Wallet. Your wallet asks you to approve, then to deposit.
            </p>
            <label className="field">
              <span>Amount ({me.token.symbol})</span>
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
            </label>
            <button className="btn ghost" onClick={deposit} disabled={!!busy || !hasWallet()}>
              {busy === 'deposit' ? 'Waiting for wallet…' : hasWallet() ? 'Deposit' : 'No browser wallet found'}
            </button>
          </div>
        </section>
      </div>
      {msg && (
        <div className={`notice${msg.ok ? '' : ' err'}`} style={{ marginTop: 14 }} role="status">
          {msg.text}
        </div>
      )}
      <section className="panel-card" style={{ marginTop: 16 }}>
        <div className="hd">
          <h2>Your PennyHound wallet</h2>
        </div>
        <div className="bd small">
          <p style={{ marginTop: 0 }}>
            We created this wallet for you and pay for calls from it. You never need to manage it. To fund it from an exchange, send{' '}
            {me.token.symbol} on {me.network.name} to the escrow on its behalf (Deposit above does this for you).
          </p>
          <div className="row" style={{ gap: 8 }}>
            <span className="mono">{short(me.account.wallet, 10, 8)}</span>
            <CopyButton text={me.account.wallet} />
          </div>
          {me.account.ownerAddress && (
            <p className="muted tiny">
              Signed in with wallet <span className="mono">{short(me.account.ownerAddress)}</span>
            </p>
          )}
        </div>
      </section>
    </>
  );
}
