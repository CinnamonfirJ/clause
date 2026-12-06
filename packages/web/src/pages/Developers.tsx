const TOOLS = [
  { href: '#/how-it-works', title: 'How it works', body: 'The full technical picture: x402, the escrow, the TAP-02 verdict chip, and the economics.' },
  { href: '#/sandbox', title: 'Live demo', body: 'Turn the seller off, send bad data, and watch the refund land on-chain step by step.' },
  { href: '#/rules', title: 'Rule tester', body: 'Feed any input into a refund rule and see the exact bits the chip evaluates.' },
  { href: '#/verify', title: 'Verify on-chain', body: 'Check any receipt against the chain yourself — no trust in PennyHound required.' },
  { href: '#/sellers', title: 'Seller console', body: 'Register an API, pick a refund promise, and get a Provably Refundable badge.' },
];

export function Developers() {
  return (
    <div>
      <section className="p-hero" style={{ paddingBottom: 8 }}>
        <h1 style={{ fontSize: 'clamp(30px, 5vw, 48px)' }}>Developers</h1>
        <p className="sub">Under the hood: tools to inspect, test, and verify every part of PennyHound.</p>
      </section>
      <div className="api-grid" style={{ marginTop: 24 }}>
        {TOOLS.map((t) => (
          <a className="api-card" key={t.href} href={t.href} style={{ textDecoration: 'none', color: 'inherit' }}>
            <h3>{t.title} →</h3>
            <div className="small muted">{t.body}</div>
          </a>
        ))}
      </div>
    </div>
  );
}
