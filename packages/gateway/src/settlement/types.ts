import type { TypedDataDomain } from 'ethers';
import type { AttestationData, Resolution, SignedVoucher } from '@clause/core';
import type { ServiceRow } from '../db.js';

export interface TxResult {
  txHash: string;
}

export interface ResolvedEvent {
  callId: string;
  resolution: Resolution;
  txHash: string;
  /** Present when the circuit decided (a dispute). */
  verdict?: 0 | 1;
  inputHex?: string;
}

export interface PotView {
  status: number;
  buyer: string;
  amount: bigint;
  disputeUntil: number;
  expiry: number;
}

/**
 * The escrow the gateway drives. Each paid call is a pot:
 *   open (lock) → claim (seller Success) | reportFailure (seller/gateway Failed → refund)
 *   → confirm (buyer → pay) | dispute (buyer → circuit) | finalize (window over → pay; never reported → refund)
 */
export interface Settlement {
  readonly mode: 'chain';
  /** What produces dispute verdicts. */
  readonly verdictSource: string;
  domain(): TypedDataDomain;
  balanceOf(account: string, token: string): Promise<bigint>;
  pendingWithdrawal(account: string, token: string): Promise<{ amount: bigint; requestedAt: number }>;
  open(v: SignedVoucher): Promise<TxResult>;
  claim(a: AttestationData): Promise<TxResult & { disputeUntil: number }>;
  reportFailure(callId: string, sig: string): Promise<ResolvedEvent>;
  confirm(callId: string, sig: string): Promise<ResolvedEvent>;
  dispute(callId: string, sig: string): Promise<ResolvedEvent>;
  finalizeMany(callIds: string[]): Promise<ResolvedEvent[]>;
  /** Resolutions recorded on-chain in (fromBlock, latest] — catches anyone acting on the escrow directly. */
  resolvedSince(fromBlock: number): Promise<{ events: ResolvedEvent[]; toBlock: number }>;
  pot(callId: string): Promise<PotView>;
  preview(service: ServiceRow, input: Uint8Array): Promise<0 | 1>;
  /** Demo faucet: credit `account` with test funds in the escrow. */
  fund(account: string, amount: bigint): Promise<{ txHash: string | null }>;
  blockNumber(): Promise<number>;
  /** Current chain time (block timestamp). */
  chainTime(): Promise<number>;
  txUrl(hash: string | null): string | null;
}

export class ChainError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
  }
}
