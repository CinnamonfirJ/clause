import { Fragment, useState, type CSSProperties } from 'react';
import { Arrive, Rolling, useSineLoop } from '../lib/motion';
import { useSignedIn } from '../lib/session';
import { useApi, useConfig } from '../lib/hooks';
import type { Stats } from '../lib/api';
import { formatAmount } from '../lib/format';
import { Hound } from '../ui/Brand';

// Decided once per page load (React's dev double-render must not read the flag twice).
let heroDecision: boolean | null = null;
function heroShouldPlay(): boolean {
  if (heroDecision !== null) return heroDecision;
  try {
    heroDecision = !sessionStorage.getItem('ph.hero');
    sessionStorage.setItem('ph.hero', '1');
  } catch {
    heroDecision = false;
  }
  return heroDecision;
}

const HEADLINE = ['Pay', 'for', 'answers.', 'Get', 'failures', 'back.'];

/** Product homepage. Colour roles: violet = PennyHound, apricot = your money, cyan = data delivered. */
export function Home() {
  const signedIn = useSignedIn();
  const start = signedIn ? '#/app' : '#/get-started';
  const cfg = useConfig().data;
  const stats = useApi<Stats>('/v1/stats', { pollMs: 8000 }).data;
  const sym = cfg?.token.symbol ?? '';
  const dec = cfg?.token.decimals ?? 6;
  const num = (n: number | undefined) => (n === undefined ? '—' : n.toLocaleString('en-US'));
  const houndRef = useSineLoop<HTMLImageElement>();
  // The headline entrance is a first-visit moment: it plays once per session, never on refresh or back navigation.
  const [play] = useState(heroShouldPlay);

  return (
    <div className="home">
      {/* ── hero ── */}
      <section className={`hero2 hero-anim${play ? ' play' : ''}`}>
        <div className="hero2-grid" aria-hidden />
        <div className="hero2-copy">
          <span className="chip h-in" style={{ '--o': 0 } as CSSProperties}>
            <i className="live" /> Refund protection for the API calls your AI makes
          </span>
          <h1 aria-label="Pay for answers. Get failures back.">
            {HEADLINE.map((w, i) => (
              <Fragment key={i}>
                <span aria-hidden className={`w${w === 'back.' ? ' money' : ''}`} style={{ '--w': i } as CSSProperties}>
                  {w}
                </span>
                {w === 'answers.' ? <br /> : ' '}
              </Fragment>
            ))}
          </h1>
          <p className="sub h-in" style={{ '--o': 1 } as CSSProperties}>
            PennyHound stands between your AI tool and the paid APIs it calls. When an API is down, late, or sends bad data, your money comes back on
            its own. No disputes, no tickets, no crypto know-how.
          </p>
          <div className="cta h-in" style={{ '--o': 2 } as CSSProperties}>
            <a className="btn big accent" href={start}>
              {signedIn ? 'Open dashboard' : 'Get started — free'} <span className="arrow">→</span>
            </a>
            <a className="btn big ghost" href="#/how-it-works">
              See how it works
            </a>
          </div>
        </div>

        <div className="stage h-in" style={{ '--o': 3 } as CSSProperties}>
          <div className="orbit o1" aria-hidden />
          <div className="orbit o2" aria-hidden />
          <div className="stage-glow" aria-hidden />
          <div className="stage-hound-pos" aria-hidden>
            <img ref={houndRef} className="stage-hound-img" src="/brand/hound-leap.webp" alt="" draggable={false} />
          </div>
          <div className="float f1">
            <span className="k">Refunded automatically</span>
            <span className="v" data-testid="hero-refunded">
              {stats ? <Rolling value={Number(stats.refundVolume)} text={formatAmount(stats.refundVolume, dec, 2)} /> : '—'} <small>{sym}</small>
            </span>
          </div>
          <div className="float f2">
            <span className="k">Calls protected</span>
            <span className="v">{stats ? <Rolling value={stats.calls} text={num(stats.calls)} /> : '—'}</span>
          </div>
          <div className="float f3">
            <span className="k">Delivered as promised</span>
            <span className="v">{stats ? <Rolling value={stats.paid} text={num(stats.paid)} /> : '—'}</span>
          </div>
          <div className="float f4">
            <span className="k">Crypto wallet needed</span>
            <span className="v">None</span>
          </div>
        </div>
        <p className="live-note">Live numbers from this network</p>
      </section>

      <div className="works-with" aria-label="Works with">
        <span>Works with</span>
        {['curl', 'Python', 'JavaScript', 'Any HTTP client', 'x402 APIs', 'X Layer'].map((w) => (
          <b key={w}>{w}</b>
        ))}
      </div>

      {/* ── how it works ── */}
      <section className="hblock">
        <Arrive className="block-head">
          <span className="kicker">How it works</span>
          <h2>A watchdog for every paid call.</h2>
          <p>Three things happen on every request. You only ever see the result.</p>
        </Arrive>
        <Arrive className="bento" step={60}>
          <article className="tile tall">
            <Hound pose="shield" size={200} />
            <span className="step">01</span>
            <h3>Your tool calls through PennyHound</h3>
            <p>Swap the API's address for your PennyHound link and add your key. The price is held safely — not paid yet.</p>
          </article>
          <article className="tile">
            <Hound pose="monitor" size={140} />
            <span className="step">02</span>
            <h3>We sniff every response</h3>
            <p>Did it arrive on time? Is the data what the API promised? Checked automatically, in about a second.</p>
          </article>
          <article className="tile">
            <Hound pose="refund" size={140} />
            <span className="step">03</span>
            <h3>Failures get fetched back</h3>
            <p>Good data pays the API. Anything else returns to your balance — with a receipt anyone can check.</p>
          </article>
        </Arrive>
      </section>

      {/* ── code + result ── */}
      <Demo />

      {/* ── big numbers ── */}
      <section className="hblock">
        <Arrive className="bignums" step={60}>
          <div className="bignum">
            <b>1</b>
            <span>header to add to your tool</span>
          </div>
          <div className="bignum">
            <b>0</b>
            <span>wallets, seed phrases or gas to manage</span>
          </div>
          <div className="bignum">
            <b>
              1<small>%</small>
            </b>
            <span>fee — charged only on calls that work</span>
          </div>
        </Arrive>
      </section>

      {/* ── outcomes ── */}
      <section className="hblock">
        <Arrive className="block-head">
          <span className="kicker">Every call ends one of two ways</span>
          <h2>You never pay for nothing.</h2>
        </Arrive>
        <Arrive className="duo" step={70}>
          <article className="end end-paid">
            <Hound pose="paid" size={150} />
            <div>
              <span className="tag">200 · Paid</span>
              <h3>It worked</h3>
              <p>The API answered on time with the data it promised. It gets paid; your tool gets the data.</p>
            </div>
          </article>
          <article className="end end-refund">
            <Hound pose="warning" size={150} />
            <div>
              <span className="tag">502 · Refunded</span>
              <h3>It didn't</h3>
              <p>Outage, timeout or wrong data. The money is back in your balance before your tool even retries.</p>
            </div>
          </article>
        </Arrive>
      </section>

      {/* ── closing ── */}
      <Arrive as="section" className="closer2">
        <Hound pose="sleep" size={220} className="closer-hound" />
        <h2>Let your budget sleep easy.</h2>
        <p>Create an account in under a minute. Test credit included.</p>
        <a className="btn big accent" href={start}>
          {signedIn ? 'Open dashboard' : 'Create free account'} <span className="arrow">→</span>
        </a>
      </Arrive>
    </div>
  );
}

function Demo() {
  const [mode, setMode] = useState<'paid' | 'refunded'>('paid');
  return (
    <section className="hblock">
      <Arrive className="block-head">
        <span className="kicker">For your tool</span>
        <h2>Change one line. Keep everything else.</h2>
      </Arrive>
      <Arrive className="demo" step={90}>
        <div className="demo-code">
          <div className="demo-bar">
            <i />
            <i />
            <i />
            <span>terminal</span>
          </div>
          <pre>
            <span className="dim">$</span> curl $PENNYHOUND/v1/protected/<span className="data">fx-rate</span>?pair=USDNGN \{'\n'}
            {'    '}-H <span className="str">"Authorization: Bearer </span>
            <span className="money">ck_live_…</span>
            <span className="str">"</span>
          </pre>
        </div>
        <div className="demo-out">
          <div className="seg demo-seg" role="group" aria-label="Example outcome">
            <button aria-pressed={mode === 'paid'} onClick={() => setMode('paid')}>
              API works
            </button>
            <button aria-pressed={mode === 'refunded'} onClick={() => setMode('refunded')}>
              API fails
            </button>
          </div>
          {mode === 'paid' ? (
            <pre className="resp">
              <span className="data">HTTP/1.1 200 OK</span>
              {'\n'}X-PennyHound-Outcome: <span className="data">paid</span>
              {'\n\n'}
              {'{ "pair": "USDNGN", "rate": 1537.42 }'}
            </pre>
          ) : (
            <pre className="resp">
              <span className="money">HTTP/1.1 502 Bad Gateway</span>
              {'\n'}X-PennyHound-Outcome: <span className="money">refunded</span>
              {'\n\n'}
              {'{ "error": "The API did not respond.\n   You were refunded automatically." }'}
            </pre>
          )}
          <p className="tiny muted">Example responses. Your dashboard shows each call and its receipt.</p>
        </div>
      </Arrive>
    </section>
  );
}
