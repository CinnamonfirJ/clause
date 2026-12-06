/**
 * x402 wire format used by the Clause gateway, and a small buyer-agent client.
 *
 * x402 honesty (PRD §6): standard 402 → signed payload → response flow, with an
 * "exact"-shaped payment requirement plus a `clause` extension. The payment is locked in a
 * ClauseEscrow pot and released by the pot rules (seller failure → refund, buyer confirm → pay,
 * buyer dispute → circuit, silence → pay after the window) instead of moving immediately.
 * This is a disclosed deviation — Clause does not claim full x402 spec compliance.
 */
import type { TypedDataDomain } from 'ethers';
import { b64decode, b64encode, hash8, utf8 } from './hash.js';
import { CallAction, clauseDomain, SignedVoucher, signCallAction, signVoucher, VoucherData } from './eip712.js';
import type { TemplateId } from './rules.js';
import type { Resolution } from './escrow-abi.js';

export const X402_VERSION = 2;
export const HEADER_PAYMENT_REQUIRED = 'PAYMENT-REQUIRED';
export const HEADER_PAYMENT_SIGNATURE = 'PAYMENT-SIGNATURE';
export const HEADER_PAYMENT_RESPONSE = 'PAYMENT-RESPONSE';

export const X402_DEVIATION_NOTE =
  'Exact-shaped requirement + clause extension; the payment is locked in a ClauseEscrow pot and released by its rules (not transferred immediately). Not a claim of full x402 compliance.';

export interface PaymentRequirements {
  scheme: 'exact';
  network: string; // CAIP-2, e.g. eip155:196
  amount: string; // token base units
  asset: string; // token address
  payTo: string; // ClauseEscrow address
  maxTimeoutSeconds: number;
  resource: string;
  description: string;
  mimeType: string;
  extra: { settlement: 'escrow-pot'; disputeWindow: number; deviation: string };
}

export interface ClauseExtension {
  callId: string;
  serviceId: string;
  circuitId: string;
  /** The processor contract that evaluates `circuitId` (circuit ids are per processor). Buyers can pin it. */
  processor?: string;
  template: TemplateId;
  /** The exact quoted bytes as UTF-8 text (for humans / agents to read). */
  plaintextQuote: string;
  /** The exact quoted bytes, base64. sealedHash = first 8 bytes of SHA-256 of these bytes. */
  plaintextQuoteB64: string;
  sealedHash: string;
  quotedValue: number;
  valueDecimals: number;
  tolerance: number;
  toleranceBps: number;
  issuedAt: number;
  deadline: number;
  grace: number;
  expiry: number;
  price: string;
  tokenSymbol: string;
  tokenDecimals: number;
  tier: 1;
  escrow: string;
  chainId: number;
  mode: 'chain';
  /** Seconds the buyer has to confirm or dispute once the seller claims success. */
  disputeWindow: number;
}

export interface PaymentRequiredBody {
  x402Version: number;
  error: string;
  resource: string;
  accepts: PaymentRequirements[];
  extensions: { clause: ClauseExtension };
}

export interface PaymentPayload {
  x402Version: number;
  scheme: 'exact';
  network: string;
  payload: { voucher: SignedVoucher };
}

export type CallStatus = 'delivered' | 'failed';

/** Where the call's pot stands (mirrors ClauseEscrow). */
export type PotState = 'opening' | 'open' | 'claimed' | 'paid' | 'refunded' | 'reclaimed' | 'error';

export interface PaymentResponse {
  success: boolean;
  callId: string;
  receiptURL: string;
  status: CallStatus;
  pot: PotState;
  resolution: Resolution | null;
  /** Unix seconds; while the pot is claimed, the buyer may confirm or dispute until then. */
  disputeUntil: number | null;
  /** POST {sig} — buyer-signed Confirm / Dispute {callId}. The gateway relays it to the escrow. */
  confirmURL: string;
  disputeURL: string;
  /** The seller-signed receipt the escrow holds (what a dispute is judged on). */
  responseHash?: string;
  deliveredValue?: number;
  arrival?: number;
  txHash?: string | null;
  /** Verdict the circuit would return on this receipt (the gateway's own netlist run). */
  expectedVerdict: 0 | 1;
  failureReason?: string;
}

export function encodeHeader(obj: unknown): string {
  return b64encode(utf8(JSON.stringify(obj)));
}

export function decodeHeader<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(b64decode(value))) as T;
}

export interface QuoteCheck {
  ok: boolean;
  problems: string[];
  /** Value parsed from the plaintext quote, when it is JSON with a numeric `value` field. */
  plaintextValue?: number;
}

/**
 * Buyer-side checks before signing (PRD §6: "Buyer must approve the actual value before signing").
 * 1. The plaintext bytes hash to the sealedHash the voucher will commit to.
 * 2. If the plaintext is JSON with a `value`, it equals quotedValue.
 */
export function checkQuote(ext: ClauseExtension): QuoteCheck {
  const problems: string[] = [];
  let bytes: Uint8Array;
  try {
    bytes = b64decode(ext.plaintextQuoteB64);
  } catch {
    return { ok: false, problems: ['plaintextQuoteB64 is not valid base64'] };
  }
  if (hash8(bytes).toLowerCase() !== ext.sealedHash.toLowerCase()) {
    problems.push('sealedHash does not match the plaintext quote bytes');
  }
  if (new TextDecoder().decode(bytes) !== ext.plaintextQuote) {
    problems.push('plaintextQuote text differs from its base64 bytes');
  }
  let plaintextValue: number | undefined;
  try {
    const parsed = JSON.parse(ext.plaintextQuote);
    if (parsed && typeof parsed.value === 'number') {
      plaintextValue = parsed.value;
      if (parsed.value !== ext.quotedValue) problems.push(`quoted value ${ext.quotedValue} differs from plaintext value ${parsed.value}`);
    }
  } catch {
    /* non-JSON quotes are allowed; value check is then up to the approve hook */
  }
  return { ok: problems.length === 0, problems, plaintextValue };
}

export interface DeliveryCheck {
  ok: boolean;
  problems: string[];
  /** Value read from the delivered JSON, when it has a numeric `value`. */
  value?: number;
}

/**
 * Buyer-side check after delivery: does what arrived honour the terms the voucher committed to?
 * Run it before confirming (pay) or disputing (the circuit judges the seller's signed receipt).
 *   - the body hashes to the receipt's responseHash (what the seller signed is what arrived)
 *   - Template E: the body is exactly the sealed quote
 *   - Template B: the delivered value is within tolerance of the quote, and matches the signed value
 *   - it arrived by deadline + grace
 */
export function checkDelivery(quote: ClauseExtension, body: Uint8Array, payment: PaymentResponse): DeliveryCheck {
  const problems: string[] = [];
  const h = hash8(body).toLowerCase();
  if (payment.responseHash && h !== payment.responseHash.toLowerCase()) problems.push('the body does not hash to the seller-signed responseHash');
  let value: number | undefined;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body));
    if (parsed && typeof parsed.value === 'number') value = parsed.value;
  } catch {
    /* non-JSON body */
  }
  if (quote.template === 'E') {
    if (h !== quote.sealedHash.toLowerCase()) problems.push('the bytes differ from the sealed quote');
  } else {
    const v = value ?? payment.deliveredValue;
    if (v === undefined) problems.push('no delivered value to check');
    else {
      if (Math.abs(v - quote.quotedValue) > quote.tolerance) problems.push(`delivered ${v} is outside ${quote.quotedValue} ± ${quote.tolerance}`);
      if (payment.deliveredValue !== undefined && value !== undefined && value !== payment.deliveredValue) problems.push('the body value differs from the seller-signed value');
    }
  }
  if (payment.arrival !== undefined && payment.arrival > quote.deadline + quote.grace) problems.push(`arrived ${payment.arrival - quote.deadline - quote.grace} s after deadline + grace`);
  return { ok: problems.length === 0, problems, value };
}

export interface BuyerSigner {
  getAddress(): Promise<string>;
  signTypedData(domain: TypedDataDomain, types: any, value: any): Promise<string>;
}

export type ClientEvent =
  | { type: 'quote'; quote: ClauseExtension; requirements: PaymentRequirements; check: QuoteCheck }
  | { type: 'rejected'; reason: string }
  | { type: 'signed'; voucher: SignedVoucher }
  | { type: 'response'; status: number; payment?: PaymentResponse }
  | { type: 'decided'; action: 'Confirm' | 'Dispute'; check: DeliveryCheck; payment?: PaymentResponse; error?: string };

export interface ClauseFetchResult {
  status: number;
  ok: boolean;
  body: Uint8Array;
  text: string;
  quote?: ClauseExtension;
  voucher?: SignedVoucher;
  payment?: PaymentResponse;
  /** The buyer's own verdict on the delivery and what it did about it (decide: 'auto'). */
  decision?: { action: 'Confirm' | 'Dispute'; check: DeliveryCheck; payment?: PaymentResponse; error?: string };
  error?: string;
}

export interface ClauseClientOptions {
  signer: BuyerSigner;
  fetchImpl?: typeof fetch;
  /** Hard ceiling per call, token base units. */
  maxPrice: bigint;
  /** Final approval hook. Default: approve when checkQuote() passes and price ≤ maxPrice. */
  approve?: (quote: ClauseExtension, check: QuoteCheck) => boolean | Promise<boolean>;
  onEvent?: (e: ClientEvent) => void;
  extraHeaders?: Record<string, string>;
  /**
   * After a delivery: 'auto' checks it (checkDelivery) and immediately confirms (pay) or disputes (circuit);
   * 'silent' does nothing, so the seller is paid when the dispute window ends. Default 'auto'.
   */
  decide?: 'auto' | 'silent';
}

let nonceCounter = 0n;
function nextNonce(): string {
  nonceCounter += 1n;
  return (BigInt(Date.now()) * 1000n + (nonceCounter % 1000n)).toString();
}

/** x402 buyer client: GET → 402 → verify + approve quote → sign voucher → retry with PAYMENT-SIGNATURE. */
export class ClauseClient {
  constructor(private readonly opts: ClauseClientOptions) {}

  async fetch(url: string): Promise<ClauseFetchResult> {
    const f = this.opts.fetchImpl ?? fetch;
    const emit = (e: ClientEvent) => this.opts.onEvent?.(e);
    const first = await f(url, { headers: { ...(this.opts.extraHeaders ?? {}) } });
    if (first.status !== 402) {
      const body = new Uint8Array(await first.arrayBuffer());
      return { status: first.status, ok: first.ok, body, text: new TextDecoder().decode(body) };
    }
    const required = (await first.json()) as PaymentRequiredBody;
    const quote = required.extensions?.clause;
    const requirements = required.accepts?.[0];
    if (!quote || !requirements) {
      return { status: 402, ok: false, body: new Uint8Array(), text: '', error: 'gateway did not return a clause extension' };
    }
    const check = checkQuote(quote);
    emit({ type: 'quote', quote, requirements, check });

    const price = BigInt(quote.price);
    let approved = check.ok && price <= this.opts.maxPrice;
    if (this.opts.approve) approved = approved && (await this.opts.approve(quote, check));
    if (!approved) {
      const reason = !check.ok ? check.problems.join('; ') : price > this.opts.maxPrice ? 'price above maxPrice' : 'rejected by approve hook';
      emit({ type: 'rejected', reason });
      return { status: 402, ok: false, body: new Uint8Array(), text: '', quote, error: `quote not approved: ${reason}` };
    }

    const buyer = await this.opts.signer.getAddress();
    const data: VoucherData = {
      callId: quote.callId,
      buyer,
      serviceId: quote.serviceId,
      nonce: nextNonce(),
      maxAmount: quote.price,
      sealedHash: quote.sealedHash,
      quotedValue: quote.quotedValue,
      tolerance: quote.tolerance,
      issuedAt: quote.issuedAt,
      deadline: quote.deadline,
      expiry: quote.expiry,
    };
    const voucher = await signVoucher(this.opts.signer as any, clauseDomain(quote.chainId, quote.escrow), data);
    emit({ type: 'signed', voucher });

    const payload: PaymentPayload = {
      x402Version: X402_VERSION,
      scheme: 'exact',
      network: requirements.network,
      payload: { voucher },
    };
    const second = await f(url, {
      headers: { ...(this.opts.extraHeaders ?? {}), [HEADER_PAYMENT_SIGNATURE]: encodeHeader(payload) },
    });
    const body = new Uint8Array(await second.arrayBuffer());
    const prHeader = second.headers.get(HEADER_PAYMENT_RESPONSE);
    const payment = prHeader ? decodeHeader<PaymentResponse>(prHeader) : undefined;
    emit({ type: 'response', status: second.status, payment });
    const result: ClauseFetchResult = {
      status: second.status,
      ok: second.ok,
      body,
      text: new TextDecoder().decode(body),
      quote,
      voucher,
      payment,
    };
    if ((this.opts.decide ?? 'auto') === 'auto' && payment?.pot === 'claimed') {
      const check = checkDelivery(quote, body, payment);
      const action = check.ok ? 'Confirm' : 'Dispute';
      const r = await this.act(quote, payment, action);
      result.decision = { action, check, ...r };
      emit({ type: 'decided', action, check, ...r });
    }
    return result;
  }

  /** Sign Confirm or Dispute for a claimed call and hand it to the gateway, which relays it to the escrow. */
  async act(quote: Pick<ClauseExtension, 'chainId' | 'escrow'>, payment: Pick<PaymentResponse, 'callId' | 'confirmURL' | 'disputeURL'>, action: Extract<CallAction, 'Confirm' | 'Dispute'>) {
    const f = this.opts.fetchImpl ?? fetch;
    const sig = await signCallAction(this.opts.signer as any, clauseDomain(quote.chainId, quote.escrow), action, payment.callId);
    const res = await f(action === 'Confirm' ? payment.confirmURL : payment.disputeURL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.opts.extraHeaders ?? {}) },
      body: JSON.stringify({ sig }),
    });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) return { error: String(json?.error ?? `HTTP ${res.status}`) };
    return { payment: json.payment as PaymentResponse | undefined };
  }
}
