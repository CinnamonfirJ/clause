import { useState } from 'react';
import { useConfig } from '../lib/hooks';
import { signUp } from '../lib/session';
import { connectAndSignIn, hasWallet } from '../lib/wallet';
import { navigate } from '../lib/router';
import { callProtected, type CallResult } from '../lib/call';
import { formatAmount } from '../lib/format';
import { CopyButton } from '../components';
import { CallResultView } from '../ui/CallResultView';
import { Hound } from '../ui/Brand';
import { shake, usePending } from '../lib/motion';
import { useRef } from 'react';

/** Sign-up wizard: name → API key (shown once) → first protected call + a failure that gets refunded. */
export function GetStarted() {
  const config = useConfig().data;
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [credit, setCredit] = useState<string | null>(null);
  const [good, setGood] = useState<CallResult | null>(null);
  const [bad, setBad] = useState<CallResult | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const pending = usePending(!!busy);
  const label = (kind: string, idle: string, wait: string) => (busy === kind && pending ? wait : idle);

  const dec = config?.token.decimals ?? 6;
  const sym = config?.token.symbol ?? '';
  const demoApi = config?.demo.services.fxLive;

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setErr('Enter a name for your account.');
      return shake(nameRef.current);
    }
    setBusy('create');
    setErr(null);
    try {
      const r = await signUp(name.trim());
      setApiKey(r.apiKey);
      setCredit(r.welcomeCredit?.amount ?? null);
      setStep(1);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function wallet() {
    setBusy('wallet');
    setErr(null);
    try {
      const r = await connectAndSignIn();
      if (!r.apiKey) return navigate('/app'); // returning user
      setApiKey(r.apiKey);
      setCredit(r.welcomeCredit?.amount ?? null);
      setStep(1);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function run(kind: 'good' | 'bad') {
    if (!demoApi) return;
    setBusy(kind);
    try {
      const r = await callProtected(demoApi, 'pair=USDNGN', kind === 'bad' ? 'outage' : undefined);
      kind === 'good' ? setGood(r) : setBad(r);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="dots" aria-hidden>
        {[0, 1, 2].map((i) => (
          <i key={i} className={i <= step ? 'on' : ''} />
        ))}
      </div>
      <div className="auth-card">
        {step === 0 && (
          <div className="step-body" key="s1">
            <Hound pose="alert" size={120} className="auth-hound" />
            <h1>Create your account</h1>
            <p className="sub">Free. No crypto wallet needed — we set one up for you behind the scenes.</p>
            <form onSubmit={create} className="stack">
              <label className="field">
                <span>Your name or project</span>
                <input ref={nameRef} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ada's research bot" maxLength={60} />
              </label>
              <button className="btn big block accent" disabled={!!busy}>
                {label('create', 'Create account', 'Creating…')}
              </button>
            </form>
            <div className="or">or</div>
            <button className="btn big block ghost" onClick={wallet} disabled={!!busy}>
              {label('wallet', 'Continue with a crypto wallet', 'Check your wallet…')}
            </button>
            {!hasWallet() && <p className="tiny muted" style={{ marginTop: 8 }}>No browser wallet detected — that's fine, use the button above.</p>}
            {err && (
              <div className="notice err" style={{ marginTop: 14 }}>
                {err}
              </div>
            )}
            <p className="small muted" style={{ marginTop: 18, textAlign: 'center' }}>
              Already have an account? <a href="#/signin">Sign in</a>
            </p>
          </div>
        )}

        {step === 1 && apiKey && (
          <div className="step-body" key="s2">
            <Hound pose="laptop" size={120} className="auth-hound" />
            <h1>Your API key</h1>
            <p className="sub">Your tool sends this key with every call. Copy it now — for your safety we only show it once.</p>
            <div className="key-box">
              <code data-testid="api-key">{apiKey}</code>
              <CopyButton text={apiKey} className="btn sm" />
            </div>
            {credit && (
              <div className="notice" style={{ marginTop: 14 }}>
                🎁 We added {formatAmount(credit, dec)} {sym} of test credit so you can try it right away.
              </div>
            )}
            <button className="btn big block" style={{ marginTop: 20 }} onClick={() => setStep(2)}>
              I've saved it — continue
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="step-body" key="s3">
            <Hound pose="shield" size={120} className="auth-hound" />
            <h1>Try it</h1>
            <p className="sub">Make a real paid call, then make one fail on purpose. Watch what happens to your money.</p>
            {demoApi ? (
              <div className="stack">
                <div>
                  <button className="btn block" onClick={() => run('good')} disabled={!!busy}>
                    {label('good', '1. Call the exchange-rate API', 'Calling…')}
                  </button>
                  {good && <CallResultView r={good} decimals={dec} symbol={sym} />}
                </div>
                <div>
                  <button className="btn block ghost" onClick={() => run('bad')} disabled={!!busy}>
                    {label('bad', '2. Call it while the API is down', 'Calling…')}
                  </button>
                  {bad && <CallResultView r={bad} decimals={dec} symbol={sym} />}
                </div>
              </div>
            ) : (
              <div className="notice">There's no demo API on this network. Head to your dashboard to pick an API.</div>
            )}
            <button className="btn big block" style={{ marginTop: 20 }} onClick={() => navigate('/app')}>
              Go to my dashboard
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
