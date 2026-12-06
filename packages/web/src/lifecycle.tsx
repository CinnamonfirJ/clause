import type { Receipt } from './lib/api';
import { short, time } from './lib/format';

type StepState = 'done' | 'fail' | 'pending' | 'skip';
interface Step {
  title: string;
  state: StepState;
  detail: string;
  tx?: { hash: string; url: string | null } | null;
}

const MARK: Record<StepState, [string, string]> = {
  done: ['✓', 'done'],
  fail: ['✗', 'failed'],
  pending: ['…', 'waiting'],
  skip: ['–', 'not needed'],
};

const RESOLUTION_TEXT: Record<string, string> = {
  'seller-failed': 'The seller signed a failure → refunded at once',
  'gateway-failed': 'The seller never answered; the gateway signed the failure → refunded at once',
  'buyer-confirmed': 'The buyer confirmed the delivery → seller paid',
  'dispute-refunded': 'The buyer disputed; the circuit returned 0 → refunded',
  'dispute-rejected': 'The buyer disputed; the circuit returned 1 → seller paid',
  'window-elapsed': 'The buyer stayed silent until the dispute window closed → seller paid',
  unreported: 'No receipt before the voucher expired → refunded',
};

/** The ten stages of one paid call, derived from the receipt (which the Verify page then checks against the chain). */
export function lifecycleSteps(r: Receipt): Step[] {
  const p = r.pot;
  const delivered = r.delivery.status === 200;
  const failed = r.delivery.status !== null && !delivered;
  const res = p?.resolution ?? null;
  const resolved = r.state === 'paid' || r.state === 'refunded' || r.state === 'reclaimed';
  const notCharged = r.outcome === 'not-charged';
  const disputed = !!p?.disputed;
  const buyerStep: Step =
    res === 'buyer-confirmed'
      ? { title: 'Buyer decision', state: 'done', detail: 'Confirmed: the data matched the terms.' }
      : disputed
        ? { title: 'Buyer decision', state: 'done', detail: 'Disputed: the buyer says the delivery broke the terms.' }
        : res === 'window-elapsed'
          ? { title: 'Buyer decision', state: 'done', detail: 'Silent: no dispute before the window closed.' }
          : failed || res === 'seller-failed' || res === 'gateway-failed' || res === 'unreported'
            ? { title: 'Buyer decision', state: 'skip', detail: 'Not needed: the call already failed.' }
            : { title: 'Buyer decision', state: 'pending', detail: p?.disputeUntil ? `Confirm or dispute until ${time(p.disputeUntil)}.` : 'Waiting for the delivery.' };

  return [
    { title: 'Quote sealed', state: r.quote ? 'done' : 'pending', detail: r.quote ? `Plaintext quote + sealed hash ${short(r.quote.sealedHash, 6, 4)}; the agent read the value before paying.` : '—' },
    { title: 'Voucher signed', state: r.signatures.voucher.valid ? 'done' : 'fail', detail: `EIP-712 voucher signed by the buyer ${short(r.buyer)} (terms can't change after this).` },
    {
      title: 'Payment locked in escrow',
      state: notCharged ? 'fail' : p?.open ? 'done' : 'pending',
      detail: notCharged ? 'Not locked — nothing was charged.' : `${r.price} base units moved from the buyer's escrow balance into a pot for this call.`,
      tx: p?.open,
    },
    {
      title: 'Seller delivery',
      state: delivered ? 'done' : failed ? 'fail' : 'pending',
      detail: delivered ? 'Delivered and signed by the seller.' : failed ? r.delivery.failureReason ?? 'No usable delivery.' : 'Waiting for the seller.',
    },
    {
      title: 'Evidence on-chain',
      state: p?.claim ? 'done' : failed && (res === 'seller-failed' || res === 'gateway-failed') ? 'done' : resolved ? 'skip' : 'pending',
      detail: p?.claim
        ? 'Seller-signed receipt + gateway arrival attestation recorded (claim); the dispute window opened.'
        : res === 'seller-failed'
          ? 'Seller-signed failure submitted.'
          : res === 'gateway-failed'
            ? 'Gateway-signed failure submitted (the seller could not sign anything).'
            : '—',
      tx: p?.claim,
    },
    buyerStep,
    {
      title: 'Circuit verdict',
      state: disputed ? (p?.circuitVerdict === null || p?.circuitVerdict === undefined ? 'pending' : 'done') : resolved ? 'skip' : 'pending',
      detail: disputed
        ? p?.circuitVerdict !== null && p?.circuitVerdict !== undefined
          ? `The on-chain circuit evaluated the 41 bytes → ${p.circuitVerdict} (${p.circuitVerdict === 1 ? 'pay' : 'refund'}).`
          : 'Evaluating on-chain…'
        : 'Only a disputed success claim goes to the circuit.',
    },
    {
      title: r.state === 'refunded' || r.state === 'reclaimed' ? 'Refund confirmed' : r.state === 'paid' ? 'Seller payment confirmed' : 'Settlement',
      state: resolved ? 'done' : notCharged ? 'skip' : 'pending',
      detail: resolved ? RESOLUTION_TEXT[res ?? ''] ?? `Final state: ${r.state}.` : notCharged ? 'Nothing to settle.' : 'Not settled yet.',
      tx: p?.resolve,
    },
  ];
}

export function Lifecycle({ receipt }: { receipt: Receipt }) {
  const steps = lifecycleSteps(receipt);
  return (
    <ol className="lifecycle" aria-label="Call lifecycle">
      {steps.map((s, i) => (
        <li key={s.title} className={`lc ${s.state}`}>
          <span className="lc-mark" aria-hidden>
            {MARK[s.state][0]}
          </span>
          <div className="lc-body">
            <div className="lc-title">
              <span className="lc-n">{String(i + 1).padStart(2, '0')}</span> {s.title} <span className="sr-only">({MARK[s.state][1]})</span>
              <span className={`lc-state ${s.state}`}>{MARK[s.state][1]}</span>
            </div>
            <div className="lc-detail">{s.detail}</div>
            {s.tx && (
              <div className="lc-tx mono">
                tx{' '}
                {s.tx.url ? (
                  <a href={s.tx.url} target="_blank" rel="noreferrer">
                    {short(s.tx.hash, 10, 6)} ↗
                  </a>
                ) : (
                  short(s.tx.hash, 10, 6)
                )}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
