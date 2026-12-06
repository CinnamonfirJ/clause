import { useEffect } from 'react';
import { useRoute } from './lib/router';
import { useConfig } from './lib/hooks';
import { short } from './lib/format';
import { Landing } from './pages/Landing';
import { Home } from './pages/Home';
import { GetStarted } from './pages/GetStarted';
import { SignIn } from './pages/SignIn';
import { Developers } from './pages/Developers';
import { PublicApis } from './pages/PublicApis';
import { AppShell } from './pages/app/AppShell';
import { useSignedIn } from './lib/session';
import { Brand } from './ui/Brand';
import { Sandbox } from './pages/Sandbox';
import { RuleTester } from './pages/RuleTester';
import { ReceiptPage } from './pages/Receipt';
import { SellerConsole } from './pages/SellerConsole';
import { VerifyPage } from './pages/Verify';
import { BadgePage } from './pages/Badge';
import { AgentJobs } from './pages/AgentJobs';
import { GATEWAY } from './lib/api';

const NAV = [
  { path: '/apis', label: 'APIs' },
  { path: '/how-it-works', label: 'How it works' },
  { path: '/agent-jobs', label: 'Agent jobs' },
  { path: '/developers', label: 'Developers' },
];

const TITLES: Record<string, string> = {
  '/': 'PennyHound — stop paying for API calls that fail',
  '/how-it-works': 'How it works · PennyHound',
  '/sandbox': 'Live demo · PennyHound',
  '/apis': 'APIs · PennyHound',
  '/developers': 'Developers · PennyHound',
  '/get-started': 'Get started · PennyHound',
  '/signin': 'Sign in · PennyHound',
  '/app': 'Dashboard · PennyHound',
  '/rules': 'Rule tester · PennyHound',
  '/verify': 'Verify on-chain · PennyHound',
  '/sellers': 'Seller console · PennyHound',
  '/badge': 'Provably Refundable · PennyHound',
  '/agent-jobs': 'Agent jobs (ERC-8183) · PennyHound',
};

export function App() {
  const route = useRoute();
  const config = useConfig();
  const signedIn = useSignedIn();
  const section = route.path.startsWith('/receipt/') ? '/receipt' : route.path.startsWith('/badge/') ? '/badge' : route.path;

  const inApp = route.path === '/app' || route.path.startsWith('/app/');
  useEffect(() => {
    document.title = inApp ? TITLES['/app'] : TITLES[section] ?? 'Receipt · PennyHound';
  }, [section, inApp]);
  useEffect(() => {
    if (inApp && !signedIn) window.location.hash = '/signin';
  }, [inApp, signedIn]);

  if (inApp) return signedIn ? <AppShell path={route.path} params={route.params} /> : null;

  let page;
  if (route.path === '/') page = <Home />;
  else if (route.path === '/how-it-works') page = <Landing />;
  else if (route.path === '/get-started') page = <GetStarted />;
  else if (route.path === '/signin') page = <SignIn />;
  else if (route.path === '/developers') page = <Developers />;
  else if (route.path === '/apis') page = <PublicApis />;
  else if (route.path === '/sandbox') page = <Sandbox />;
  else if (route.path === '/rules') page = <RuleTester params={route.params} />;
  else if (route.path === '/sellers') page = <SellerConsole />;
  else if (route.path === '/agent-jobs') page = <AgentJobs />;
  else if (route.path === '/verify') page = <VerifyPage params={route.params} />;
  else if (route.path.startsWith('/badge/')) page = <BadgePage serviceId={route.path.slice('/badge/'.length)} />;
  else if (route.path.startsWith('/receipt/')) page = <ReceiptPage callId={route.path.slice('/receipt/'.length)} />;
  else
    page = (
      <div className="empty">
        <h1>Not found</h1>
        <p style={{ marginTop: 12 }}>
          <a href="#/">Back to home</a>
        </p>
      </div>
    );

  const cfg = config.data;
  return (
    <>
      <a className="sr-only" href="#main">Skip to content</a>
      <header className="topbar">
        <div className="shell">
          <Brand />
          <nav className="nav" aria-label="Primary">
            {NAV.map((n) => (
              <a key={n.path} href={`#${n.path}`} aria-current={section === n.path ? 'page' : undefined}>
                {n.label}
              </a>
            ))}
          </nav>
          <div className="nav-actions">
            {signedIn ? (
              <a className="btn" href="#/app">
                Dashboard
              </a>
            ) : (
              <>
                <a className="btn ghost hide-sm" href="#/signin">
                  Sign in
                </a>
                <a className="btn accent" href="#/get-started">
                  Get started
                </a>
              </>
            )}
          </div>
          {cfg && (
            <span className={`mode-chip ${cfg.mode}`} title={`${cfg.chain?.name ?? `chain ${cfg.chainId}`} — ${cfg.verdictSource}`}>
              {cfg.chain?.local ? 'Local chain · test token' : cfg.chain?.name ?? `Chain ${cfg.chainId}`}
            </span>
          )}
        </div>
      </header>
      {config.error && (
        <div className="shell" style={{ marginTop: 16 }}>
          <div className="notice err">
            Can't reach the PennyHound gateway{GATEWAY ? ` at ${GATEWAY}` : ''}. Start it with <code>npm run dev</code>, then reload.
          </div>
        </div>
      )}
      <main id="main">
        <div className={`shell${section === '/' ? '' : ' page-enter'}`} key={section}>
          {page}
        </div>
      </main>
      <footer className="footer">
        <div className="shell">
          <div className="foot-cols">
            <div>
              <Brand />
              <p className="small muted" style={{ marginTop: 10, maxWidth: 320 }}>
                Refund protection for the paid API calls your AI makes. Pay for data that arrives as promised. Everything else comes back.
              </p>
            </div>
            <nav className="foot-links" aria-label="Footer">
              <b>Product</b>
              <a href="#/apis">APIs</a>
              <a href="#/get-started">Get started</a>
              <a href="#/signin">Sign in</a>
            </nav>
            <nav className="foot-links" aria-label="Developers">
              <b>Developers</b>
              <a href="#/how-it-works">How it works</a>
              <a href="#/sandbox">Live demo</a>
              <a href="#/verify">Verify on-chain</a>
              <a href="#/agent-jobs">Agent jobs (ERC-8183)</a>
              <a href="#/sellers">Sell your API</a>
            </nav>
            <div className="foot-links">
              <b>Network</b>
              <span className={`status${config.error ? ' down' : ''}`}>
                <span className="dot" /> {config.error ? 'Gateway unreachable' : cfg ? 'Gateway online' : 'Connecting…'}
              </span>
              {cfg && (
                <span className="tiny">
                  escrow <span className="mono">{short(cfg.escrow)}</span>
                </span>
              )}
            </div>
          </div>
          <div className="footer-word" aria-hidden>
            PennyHound
          </div>
        </div>
      </footer>
    </>
  );
}
