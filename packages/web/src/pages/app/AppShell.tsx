import { useState, type ReactNode } from 'react';
import { clearSession, useMe, type Me } from '../../lib/session';
import { navigate } from '../../lib/router';
import { Loading } from '../../components';
import { money, Money } from './shared';
import { Dashboard } from './Dashboard';
import { Apis } from './Apis';
import { Calls } from './Calls';
import { Integrate } from './Integrate';
import { Funds } from './Funds';
import { Settings } from './Settings';
import { SellerConsole } from '../SellerConsole';
import { Brand } from '../../ui/Brand';

const ITEMS: { path: string; label: string; ico: string }[] = [
  { path: '/app', label: 'Dashboard', ico: '◧' },
  { path: '/app/apis', label: 'APIs', ico: '⌁' },
  { path: '/app/calls', label: 'Calls', ico: '≡' },
  { path: '/app/integrate', label: 'API key & setup', ico: '⚿' },
  { path: '/app/funds', label: 'Funds', ico: '◎' },
  { path: '/app/settings', label: 'Settings', ico: '⚙' },
];

export function AppShell({ path, params }: { path: string; params: URLSearchParams }) {
  const { me, error, reload } = useMe(5000);
  const [open, setOpen] = useState(false);

  let page: ReactNode;
  if (!me) page = error ? <div className="notice err">{error.message}</div> : <Loading lines={4} />;
  else page = route(path, params, me, reload);

  const side = (
    <aside className={`side${open ? ' open' : ''}`} aria-label="App">
      <Brand size={28} />
      {ITEMS.map((i) => (
        <a key={i.path} className="item" href={`#${i.path}`} aria-current={path === i.path ? 'page' : undefined} onClick={() => setOpen(false)}>
          <span className="ico" aria-hidden>
            {i.ico}
          </span>
          {i.label}
        </a>
      ))}
      <div className="group">Earn</div>
      <a className="item" href="#/app/sell" aria-current={path === '/app/sell' ? 'page' : undefined} onClick={() => setOpen(false)}>
        <span className="ico" aria-hidden>
          ↗
        </span>
        Sell your API
      </a>
      <a className="item" href="#/developers">
        <span className="ico" aria-hidden>
          {'</>'}
        </span>
        Developers
      </a>
      <div className="foot">
        <div className="muted tiny">Balance</div>
        <div className="bal" data-testid="side-balance">
          {me ? <Money me={me} v={me.available} /> : '—'}
        </div>
        <div className="tiny muted" style={{ marginTop: 2 }}>
          {me ? me.account.name : ''}
        </div>
        <button
          className="item tiny"
          style={{ marginTop: 8, padding: '6px 0' }}
          onClick={() => {
            clearSession();
            navigate('/');
          }}
        >
          Sign out
        </button>
      </div>
    </aside>
  );

  return (
    <div className="app">
      {side}
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <div style={{ minWidth: 0 }}>
        <div className="app-top">
          <button className="btn sm ghost" onClick={() => setOpen(true)} aria-label="Open menu">
            ☰
          </button>
          <Brand size={24} />
          <span className="small">{me ? money(me, me.available) : ''}</span>
        </div>
        <main id="main" className="app-main" key={path}>
          {page}
        </main>
      </div>
    </div>
  );
}

function route(path: string, params: URLSearchParams, me: Me, reload: () => void): ReactNode {
  switch (path) {
    case '/app/apis':
      return <Apis me={me} onCall={reload} initial={params.get('api')} />;
    case '/app/calls':
      return <Calls me={me} />;
    case '/app/integrate':
      return <Integrate me={me} />;
    case '/app/funds':
      return <Funds me={me} onChange={reload} />;
    case '/app/settings':
      return <Settings me={me} onChange={reload} />;
    case '/app/sell':
      return <SellerConsole />;
    default:
      return <Dashboard me={me} />;
  }
}
