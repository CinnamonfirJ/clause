import { useRef, useState } from 'react';
import { shake, usePending } from '../lib/motion';
import { signInWithKey } from '../lib/session';
import { connectAndSignIn } from '../lib/wallet';
import { navigate } from '../lib/router';
import { Hound } from '../ui/Brand';

export function SignIn() {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const pending = usePending(!!busy);

  async function go(kind: 'key' | 'wallet') {
    setBusy(kind);
    setErr(null);
    try {
      if (kind === 'key') await signInWithKey(key.trim());
      else await connectAndSignIn();
      navigate('/app');
    } catch (e: any) {
      setErr(e.message);
      if (kind === 'key') shake(keyRef.current);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <Hound pose="alert" size={120} className="auth-hound" />
        <h1>Welcome back</h1>
        <p className="sub">Sign in with the wallet you used, or with your API key.</p>
        <button className="btn big block" onClick={() => go('wallet')} disabled={!!busy}>
          {busy === 'wallet' && pending ? 'Check your wallet…' : 'Sign in with wallet'}
        </button>
        <div className="or">or use your API key</div>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (key.trim()) void go('key');
          }}
        >
          <label className="field">
            <span>API key</span>
            <input ref={keyRef} value={key} onChange={(e) => setKey(e.target.value)} placeholder="ck_test_…" autoComplete="off" spellCheck={false} />
          </label>
          <button className="btn big block ghost" disabled={!!busy || !key.trim()}>
            {busy === 'key' && pending ? 'Signing in…' : 'Sign in with key'}
          </button>
        </form>
        {err && (
          <div className="notice err" style={{ marginTop: 14 }}>
            {err}
          </div>
        )}
        <p className="small muted" style={{ marginTop: 18, textAlign: 'center' }}>
          New here? <a href="#/get-started">Create a free account</a>
        </p>
      </div>
    </div>
  );
}
