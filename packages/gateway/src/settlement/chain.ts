/**
 * The deployed ClauseEscrow (X Layer, or a local hardhat node). Dispute verdicts come from each service's
 * processor: NetlistProcessor (the Clause NAND circuits, evaluated gate by gate on-chain) or a TapeOut processor.
 *
 * All transactions from one key go through one queue that assigns nonces itself: they never collide,
 * and a call that reverts at gas estimation consumes none (the next send re-reads the chain's count).
 */
import { Contract, JsonRpcProvider, Wallet, type TransactionReceipt, type TypedDataDomain } from 'ethers';
import { CLAUSE_ESCROW_ABI, clauseDomain, RESOLUTIONS, type AttestationData, type SignedVoucher } from '@clause/core';
import type { ServiceRow } from '../db.js';
import { ChainError, type PotView, type ResolvedEvent, type Settlement } from './types.js';

const ERC20_ABI = [
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
];

export interface ChainOptions {
  rpcUrl: string;
  chainId: number;
  escrow: string;
  token: string;
  crankKey: string;
  funderKey?: string;
  explorerUrl: string;
  verdictSource: string;
}

function voucherTuple(v: SignedVoucher) {
  return {
    callId: v.callId,
    buyer: v.buyer,
    serviceId: BigInt(v.serviceId),
    nonce: BigInt(v.nonce),
    maxAmount: BigInt(v.maxAmount),
    sealedHash: v.sealedHash,
    quotedValue: v.quotedValue,
    tolerance: v.tolerance,
    issuedAt: v.issuedAt,
    deadline: v.deadline,
    expiry: v.expiry,
    sig: v.sig,
  };
}

function attestationTuple(a: AttestationData) {
  return {
    callId: a.callId,
    responseHash: a.responseHash,
    deliveredValue: a.deliveredValue,
    sentAt: a.sentAt ?? 0,
    arrival: a.arrival,
    statusOK: a.statusOK,
    sellerSig: a.sellerSig || '0x',
    gatewaySig: a.gatewaySig,
  };
}

/** Runs async jobs one at a time, in order. */
class Queue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.tail.then(job, job);
    this.tail = p.catch(() => {});
    return p;
  }
}

/** A readable reason for a failed call: the escrow's custom error when there is one. */
export function revertReason(e: any): string {
  const name = e?.revert?.name;
  if (name) return e.revert.args?.length ? `${name}(${e.revert.args.join(', ')})` : name;
  return e?.shortMessage ?? e?.message ?? String(e);
}

export class ChainSettlement implements Settlement {
  readonly mode = 'chain' as const;
  readonly verdictSource: string;
  readonly provider: JsonRpcProvider;
  readonly escrow: Contract;
  private readonly crank: Wallet;
  private readonly funder?: Wallet;
  private readonly queues = new Map<string, Queue>();
  private readonly nonces = new Map<string, number>();
  private approved = false;

  constructor(private readonly o: ChainOptions) {
    this.verdictSource = o.verdictSource;
    // cacheTimeout -1: ethers otherwise answers repeated identical calls (e.g. the nonce) from a 250 ms cache.
    this.provider = new JsonRpcProvider(o.rpcUrl, o.chainId, { staticNetwork: true, pollingInterval: 1000, cacheTimeout: -1 });
    this.crank = new Wallet(o.crankKey, this.provider);
    this.escrow = new Contract(o.escrow, CLAUSE_ESCROW_ABI as unknown as string[], this.crank);
    if (o.funderKey) this.funder = new Wallet(o.funderKey, this.provider);
  }

  async assertReady() {
    const net = await this.provider.getNetwork();
    if (Number(net.chainId) !== this.o.chainId) throw new Error(`RPC chainId ${net.chainId} ≠ configured ${this.o.chainId}`);
    const code = await this.provider.getCode(this.o.escrow);
    if (code === '0x') throw new Error(`no ClauseEscrow at ${this.o.escrow} — deploy first (npm run dev deploys locally)`);
  }

  domain(): TypedDataDomain {
    return clauseDomain(this.o.chainId, this.o.escrow);
  }

  /** Run `submit(nonce)` in `signer`'s queue with the next nonce; returns the broadcast transaction. */
  private submit<T>(signer: Wallet, submit: (nonce: number) => Promise<T>): Promise<T> {
    const key = signer.address;
    if (!this.queues.has(key)) this.queues.set(key, new Queue());
    return this.queues.get(key)!.run(async () => {
      const nonce = this.nonces.get(key) ?? (await this.provider.getTransactionCount(key, 'pending'));
      try {
        const tx = await submit(nonce);
        this.nonces.set(key, nonce + 1);
        return tx;
      } catch (e) {
        this.nonces.delete(key); // re-read from the chain next time
        throw e;
      }
    });
  }

  /** Send from `signer` through its queue, then wait for the receipt outside the queue. */
  private async send(fn: string, args: unknown[], signer: Wallet = this.crank): Promise<TransactionReceipt> {
    const contract = signer === this.crank ? this.escrow : (this.escrow.connect(signer) as Contract);
    let tx;
    try {
      tx = await this.submit(signer, (nonce) => contract[fn](...args, { nonce }));
    } catch (e) {
      throw new ChainError(`${fn} failed: ${revertReason(e)}`, revertReason(e));
    }
    const rc = await tx.wait();
    if (!rc || rc.status !== 1) throw new ChainError(`${fn} reverted`, 'reverted');
    return rc;
  }

  private parse(rc: TransactionReceipt) {
    const resolved = new Map<string, ResolvedEvent>();
    const claimed = new Map<string, number>();
    for (const log of rc.logs) {
      let p;
      try {
        p = this.escrow.interface.parseLog(log);
      } catch {
        continue;
      }
      if (!p) continue;
      const id = String(p.args.callId).toLowerCase();
      if (p.name === 'Resolved') {
        const prev = resolved.get(id);
        resolved.set(id, { ...prev, callId: id, resolution: RESOLUTIONS[Number(p.args.resolution)] ?? 'none', txHash: rc.hash });
      } else if (p.name === 'Adjudicated') {
        const prev = resolved.get(id) ?? ({ callId: id, resolution: 'none', txHash: rc.hash } as ResolvedEvent);
        resolved.set(id, { ...prev, verdict: Number(p.args.verdict) === 1 ? 1 : 0, inputHex: p.args.input });
      } else if (p.name === 'Claimed') {
        claimed.set(id, Number(p.args.disputeUntil));
      }
    }
    return { resolved, claimed };
  }

  private one(rc: TransactionReceipt, callId: string): ResolvedEvent {
    const ev = this.parse(rc).resolved.get(callId.toLowerCase());
    if (!ev) throw new ChainError('no Resolved event in the receipt', 'no-event');
    return ev;
  }

  async balanceOf(account: string, token: string) {
    return BigInt(await this.escrow.balanceOf(account, token));
  }

  async pendingWithdrawal(account: string, token: string) {
    const [amount, requestedAt] = await this.escrow.pendingWithdrawal(account, token);
    return { amount: BigInt(amount), requestedAt: Number(requestedAt) };
  }

  async open(v: SignedVoucher) {
    const rc = await this.send('open', [voucherTuple(v)]);
    return { txHash: rc.hash };
  }

  async claim(a: AttestationData) {
    const rc = await this.send('claim', [attestationTuple(a)]);
    const until = this.parse(rc).claimed.get(a.callId.toLowerCase());
    if (until === undefined) throw new ChainError('no Claimed event in the receipt', 'no-event');
    return { txHash: rc.hash, disputeUntil: until };
  }

  async reportFailure(callId: string, sig: string) {
    return this.one(await this.send('reportFailure', [callId, sig]), callId);
  }

  async confirm(callId: string, sig: string) {
    return this.one(await this.send('confirm', [callId, sig]), callId);
  }

  async dispute(callId: string, sig: string) {
    return this.one(await this.send('dispute', [callId, sig]), callId);
  }

  async finalizeMany(callIds: string[]) {
    if (!callIds.length) return [];
    const rc = await this.send('finalizeMany', [callIds]);
    return [...this.parse(rc).resolved.values()];
  }

  async resolvedSince(fromBlock: number) {
    const toBlock = await this.provider.getBlockNumber();
    if (toBlock <= fromBlock) return { events: [], toBlock: fromBlock };
    const from = Math.max(fromBlock + 1, toBlock - 5000); // RPCs cap log ranges
    const logs = await this.provider.getLogs({ address: this.o.escrow, fromBlock: from, toBlock });
    const events: ResolvedEvent[] = [];
    for (const log of logs) {
      let p;
      try {
        p = this.escrow.interface.parseLog(log);
      } catch {
        continue;
      }
      if (!p) continue;
      const id = String(p.args.callId ?? '').toLowerCase();
      if (p.name === 'Resolved') {
        const ev: ResolvedEvent = { callId: id, resolution: RESOLUTIONS[Number(p.args.resolution)] ?? 'none', txHash: log.transactionHash };
        events.push(ev);
      } else if (p.name === 'Adjudicated') {
        const target = events.find((e) => e.callId === id && e.txHash === log.transactionHash);
        if (target) Object.assign(target, { verdict: Number(p.args.verdict) === 1 ? 1 : 0, inputHex: p.args.input });
      }
    }
    return { events, toBlock };
  }

  async pot(callId: string): Promise<PotView> {
    const [status, p] = await Promise.all([this.escrow.callStatus(callId), this.escrow.getPot(callId)]);
    return { status: Number(status), buyer: p.buyer, amount: BigInt(p.amount), disputeUntil: Number(p.disputeUntil), expiry: Number(p.expiry) };
  }

  async preview(service: ServiceRow, input: Uint8Array): Promise<0 | 1> {
    const v = Number(await this.escrow.previewVerdict(BigInt(service.id), input));
    return v === 1 ? 1 : 0;
  }

  blockNumber() {
    return this.provider.getBlockNumber();
  }

  async chainTime() {
    const b = await this.provider.getBlock('latest');
    return b ? b.timestamp : Math.floor(Date.now() / 1000);
  }

  async fund(account: string, amount: bigint) {
    if (!this.funder) throw new Error('DEMO_FUNDER_PRIVATE_KEY not configured — faucet disabled');
    const funder = this.funder;
    if (!this.approved) {
      const token = new Contract(this.o.token, ERC20_ABI, funder);
      const allowance: bigint = await token.allowance(funder.address, this.o.escrow);
      if (allowance < amount * 1000n) {
        const tx = await this.submit(funder, (nonce) => token.approve(this.o.escrow, 2n ** 255n, { nonce }));
        await tx.wait();
      }
      this.approved = true;
    }
    const rc = await this.send('depositFor', [account, this.o.token, amount], funder);
    return { txHash: rc.hash };
  }

  txUrl(hash: string | null) {
    if (!hash) return null;
    return this.o.explorerUrl ? `${this.o.explorerUrl}/tx/${hash}` : null;
  }
}
