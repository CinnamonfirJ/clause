/**
 * Independent on-chain verification of one PennyHound call, run in the browser against the chain's RPC.
 * It does not trust the gateway: every fact below is read from the chain (events, receipts, contract state)
 * and the circuit verdict is replayed three ways (on-chain processor, reference model, TAP-02 netlist).
 *
 * Four separate guarantees are reported separately, because they are not the same thing:
 *   1. transaction   — the transactions exist, succeeded, and called this escrow
 *   2. settlement    — the escrow's final state and the exact amount that moved, and to whom
 *   3. circuit       — when a circuit decided, its emitted verdict replays identically
 *   4. TapeOut       — whether that circuit ran on a TapeOut processor (vs. PennyHound's local TAP-02 processor)
 */
import { Contract, Interface, JsonRpcProvider, keccak256, type Log } from 'ethers';
import {
  CALL_STATUS,
  CLAUSE_ESCROW_ABI,
  RESOLUTIONS,
  hexToBytes,
  netlistFor,
  toTap02,
  evalTap02,
  tap02Verdict,
  verdictOf,
  type TemplateId,
} from '@clause/core';
import type { GatewayConfig, Receipt } from './api';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'info';
export interface Check {
  group: 'transaction' | 'settlement' | 'circuit' | 'tapeout';
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface ChainEvent {
  name: string;
  txHash: string;
  blockNumber: number;
  args: Record<string, string>;
}

export interface TxInfo {
  hash: string;
  status: number | null;
  blockNumber: number;
  confirmations: number;
  gasUsed: string;
  to: string | null;
  url: string | null;
}

export interface Verification {
  callId: string;
  chain: { chainId: number; name: string; rpcUrl: string; head: number };
  escrow: string;
  status: string;
  resolution: string | null;
  events: ChainEvent[];
  txs: TxInfo[];
  movement: { kind: 'refund' | 'payment'; amount: bigint; fee: bigint; to: string } | null;
  circuit: { ran: boolean; input?: string; verdict?: number; template?: TemplateId; circuitId?: string; processor?: string; processorKind?: string };
  checks: Check[];
}

const IFACE = new Interface(CLAUSE_ESCROW_ABI as unknown as string[]);
const PROCESSOR_PROBE = ['function NOTICE() view returns (string)', 'function netlist(uint256 id) view returns (bytes)', 'function circuitInfo(uint256 id) view returns (uint32,uint32,uint32,uint32)'];

function argsOf(parsed: ReturnType<Interface['parseLog']>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!parsed) return out;
  parsed.fragment.inputs.forEach((inp, i) => {
    const v = parsed.args[i];
    out[inp.name] = typeof v === 'bigint' ? v.toString() : String(v);
  });
  return out;
}

/** Find the callId(s) a transaction touched (so a pasted tx hash works too). */
export async function callIdsInTx(rpcUrl: string, chainId: number, escrow: string, txHash: string): Promise<string[]> {
  const provider = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true });
  const rc = await provider.getTransactionReceipt(txHash);
  if (!rc) throw new Error('transaction not found on this chain');
  const ids = new Set<string>();
  for (const l of rc.logs) {
    if (l.address.toLowerCase() !== escrow.toLowerCase()) continue;
    const p = safeParse(l);
    if (p && p.fragment.inputs[0]?.name === 'callId') ids.add(String(p.args[0]).toLowerCase());
  }
  return [...ids];
}

function safeParse(l: Log | { topics: readonly string[]; data: string }) {
  try {
    return IFACE.parseLog({ topics: [...l.topics], data: l.data });
  } catch {
    return null;
  }
}

export async function verifyCall(cfg: GatewayConfig, callId: string, receipt?: Receipt | null): Promise<Verification> {
  const rpcUrl = cfg.chain?.rpcUrl;
  if (!rpcUrl) throw new Error('This deployment publishes no public RPC URL, so the browser cannot verify on its own.');
  const provider = new JsonRpcProvider(rpcUrl, cfg.chainId, { staticNetwork: true });
  const checks: Check[] = [];
  const add = (group: Check['group'], label: string, status: CheckStatus, detail: string) => checks.push({ group, label, status, detail });

  // ── chain + escrow ──
  let head: number;
  try {
    const net = await new JsonRpcProvider(rpcUrl).getNetwork();
    head = await provider.getBlockNumber();
    add('transaction', 'Connected to the right chain', Number(net.chainId) === cfg.chainId ? 'pass' : 'fail', `RPC reports chain ${net.chainId}; this deployment is chain ${cfg.chainId} (${cfg.chain.name}).`);
  } catch (e: any) {
    throw new Error(`Cannot reach the chain RPC at ${rpcUrl}: ${e?.shortMessage ?? e?.message ?? e}`);
  }
  const code = await provider.getCode(cfg.escrow);
  add('transaction', 'Escrow contract exists', code !== '0x' ? 'pass' : 'fail', `${cfg.escrow} ${code !== '0x' ? `has ${(code.length - 2) / 2} bytes of code` : 'has no code'}.`);
  const escrow = new Contract(cfg.escrow, CLAUSE_ESCROW_ABI as unknown as string[], provider);

  // ── events for this call (read from the chain, not from the gateway) ──
  const events: ChainEvent[] = [];
  const seen = new Set<string>();
  const pushLogs = (logs: readonly Log[]) => {
    for (const l of logs) {
      if (l.address.toLowerCase() !== cfg.escrow.toLowerCase()) continue;
      const p = safeParse(l);
      if (!p || p.fragment.inputs[0]?.name !== 'callId' || String(p.args[0]).toLowerCase() !== callId.toLowerCase()) continue;
      const key = `${l.transactionHash}:${l.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ name: p.name, txHash: l.transactionHash, blockNumber: l.blockNumber, args: argsOf(p) });
    }
  };
  let logQuery = true;
  try {
    const from = cfg.chain.deployBlock || 0;
    const span = cfg.chain.local ? head - from + 1 : 50_000;
    for (let start = Math.max(from, head - (cfg.chain.local ? head : 500_000)); start <= head; start += span) {
      pushLogs(await provider.getLogs({ address: cfg.escrow, topics: [null, callId], fromBlock: start, toBlock: Math.min(head, start + span - 1) }));
    }
  } catch {
    logQuery = false;
  }
  // Transactions the gateway reported are fetched from the chain too (and their logs parsed), in case the RPC limits log queries.
  const hinted = [receipt?.pot?.open?.hash, receipt?.pot?.claim?.hash, receipt?.pot?.resolve?.hash, receipt?.tx?.hash].filter(Boolean) as string[];
  const rcs = new Map<string, Awaited<ReturnType<JsonRpcProvider['getTransactionReceipt']>>>();
  for (const h of hinted) {
    const rc = await provider.getTransactionReceipt(h).catch(() => null);
    rcs.set(h, rc);
    if (rc) pushLogs(rc.logs);
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber);
  if (!logQuery) {
    if (events.length) add('transaction', 'Events read from the chain', 'pass', "This RPC limits log searches, so the call's events were read from its own transactions on-chain.");
    else add('transaction', 'Event log search', 'warn', 'The RPC refused a log query and no reported transaction carried events for this call.');
  }

  // ── transactions ──
  const txHashes = [...new Set(events.map((e) => e.txHash))];
  const txs: TxInfo[] = [];
  for (const h of txHashes) {
    const rc = rcs.get(h) ?? (await provider.getTransactionReceipt(h).catch(() => null));
    if (!rc) {
      txs.push({ hash: h, status: null, blockNumber: 0, confirmations: 0, gasUsed: '0', to: null, url: null });
      continue;
    }
    txs.push({
      hash: h,
      status: rc.status,
      blockNumber: rc.blockNumber,
      confirmations: head - rc.blockNumber + 1,
      gasUsed: rc.gasUsed.toString(),
      to: rc.to,
      url: cfg.chain.explorerUrl ? `${cfg.chain.explorerUrl}/tx/${h}` : null,
    });
  }
  if (!txs.length) add('transaction', 'Transactions found', 'fail', 'No escrow transaction mentions this call ID on this chain.');
  for (const t of txs) {
    const ok = t.status === 1 && t.to?.toLowerCase() === cfg.escrow.toLowerCase();
    add('transaction', `Tx ${t.hash.slice(0, 10)}…`, ok ? 'pass' : 'fail', `${t.status === 1 ? 'succeeded' : 'FAILED or missing'} in block ${t.blockNumber}, ${t.confirmations} confirmation${t.confirmations === 1 ? '' : 's'}, sent to ${t.to ?? '—'}, ${t.gasUsed} gas.`);
  }

  // ── settlement ──
  const statusIdx = Number(await escrow.callStatus(callId));
  const status = CALL_STATUS[statusIdx] ?? `status-${statusIdx}`;
  const resolvedEv = events.find((e) => e.name === 'Resolved');
  const resolution = resolvedEv ? RESOLUTIONS[Number(resolvedEv.args.resolution)] ?? resolvedEv.args.resolution : null;
  const terminal = status === 'paid' || status === 'refunded' || status === 'reclaimed';
  add('settlement', 'Final state on-chain', terminal ? 'pass' : 'info', `ClauseEscrow.callStatus = ${status}${resolution ? ` (resolution: ${resolution})` : ''}.`);
  if (receipt) {
    const gw = receipt.state;
    add('settlement', 'Gateway report matches the chain', gw === status || (gw === 'refunded' && status === 'refunded') ? 'pass' : terminal ? 'fail' : 'info', `Gateway says "${gw}", chain says "${status}".`);
  }
  const pot = await escrow.getPot(callId).catch(() => null);
  const paid = events.find((e) => e.name === 'Paid');
  const refunded = events.find((e) => e.name === 'Refunded');
  let movement: Verification['movement'] = null;
  if (paid) movement = { kind: 'payment', amount: BigInt(paid.args.amount), fee: BigInt(paid.args.fee), to: paid.args.payee };
  if (refunded) movement = { kind: 'refund', amount: BigInt(refunded.args.amount), fee: 0n, to: refunded.args.buyer };
  if (paid && refunded) add('settlement', 'Paid exactly once', 'fail', 'Both a Paid and a Refunded event exist for this call.');
  if (movement && pot) {
    const total = movement.amount + movement.fee;
    add('settlement', movement.kind === 'refund' ? 'Refund amount' : 'Payment amount', total === BigInt(pot.amount) ? 'pass' : 'fail',
      `${movement.kind === 'refund' ? 'Refunded' : 'Paid'} ${movement.amount} base units${movement.fee ? ` + ${movement.fee} fee` : ''} to ${movement.to}; the pot locked ${pot.amount}.`);
    if (movement.kind === 'refund') add('settlement', 'Refund went to the buyer', movement.to.toLowerCase() === String(pot.buyer).toLowerCase() ? 'pass' : 'fail', `Pot buyer ${pot.buyer}.`);
    if (movement.kind === 'refund') add('settlement', 'Seller was not paid', paid ? 'fail' : 'pass', paid ? 'A Paid event exists.' : 'No Paid event for this call.');
    if (movement.kind === 'refund') {
      const slash = events.find((e) => e.name === 'Slashed');
      if (slash) {
        const amt = BigInt(slash.args.amount);
        const ok = String(slash.args.buyer).toLowerCase() === String(pot.buyer).toLowerCase() && amt <= BigInt(pot.amount);
        add('settlement', "Seller's bond compensated the buyer", ok ? 'pass' : 'fail',
          `Slashed ${amt} base units from the seller's bond to ${slash.args.buyer}, on top of the refund (at most the call's price). Bond left: ${slash.args.bondLeft}.`);
      } else {
        add('settlement', "Seller's bond", 'info', 'No Slashed event: this service had no bond left (or none was posted), so the buyer got the refund only.');
      }
    }
  } else if (terminal && !movement && status !== 'reclaimed') {
    add('settlement', 'Funds movement', 'fail', 'Terminal state but no Paid/Refunded event found.');
  }
  add('settlement', 'Gas is separate from the refund', 'info', 'Transaction gas was paid by the gateway/keeper in the native token; the buyer’s escrow balance moves only by the service price.');

  // ── circuit ──
  const service = pot && BigInt(pot.serviceId) > 0n ? await escrow.getService(pot.serviceId).catch(() => null) : null;
  const circuitId = service ? service.circuitId.toString() : undefined;
  const template: TemplateId | undefined = receipt?.service.template ?? (circuitId === cfg.circuits.E.circuitId ? 'E' : circuitId === cfg.circuits.B.circuitId ? 'B' : undefined);
  const adj = events.find((e) => e.name === 'Adjudicated');
  const circuit: Verification['circuit'] = { ran: !!adj, template, circuitId, processor: service?.processor };
  if (!adj) {
    add('circuit', 'Circuit evaluation', 'info',
      resolution === 'seller-failed' || resolution === 'gateway-failed'
        ? 'Not needed: the failure was signed (by the seller, or by the gateway because the seller never answered), which can only refund.'
        : resolution === 'buyer-confirmed' || resolution === 'window-elapsed'
          ? 'Not needed: the buyer accepted the delivery (confirmed, or did not dispute in time).'
          : 'No circuit has run for this call (yet).');
  } else {
    circuit.input = adj.args.input;
    circuit.verdict = Number(adj.args.verdict);
    add('circuit', 'Circuit ran on-chain', 'pass', `Adjudicated(verdict ${adj.args.verdict}) on circuit ${adj.args.circuitId} with 41 input bytes ${adj.args.input.slice(0, 18)}…`);
    if (receipt?.input?.hex) add('circuit', 'Input matches the receipt', receipt.input.hex.toLowerCase() === adj.args.input.toLowerCase() ? 'pass' : 'warn', 'The emitted 41 bytes vs. the bytes shown on the receipt.');
    try {
      const replay = Number(await escrow.previewVerdict(pot!.serviceId, adj.args.input));
      add('circuit', 'Replay through the escrow now', replay === circuit.verdict ? 'pass' : 'fail', `ClauseEscrow.previewVerdict(input) = ${replay}.`);
    } catch (e: any) {
      add('circuit', 'Replay through the escrow now', 'warn', `previewVerdict failed: ${e?.shortMessage ?? e?.message}`);
    }
    if (template) {
      const bytes = hexToBytes(adj.args.input);
      const ref = verdictOf(template, bytes);
      const tap = toTap02(netlistFor(template));
      const local = tap02Verdict(evalTap02(tap.netlist, tap.nIn, tap.nOut, bytes));
      add('circuit', 'Reference model agrees', ref === circuit.verdict ? 'pass' : 'fail', `Template ${template} rule in your browser → ${ref}.`);
      add('circuit', 'TAP-02 netlist agrees (in your browser)', local === circuit.verdict ? 'pass' : 'fail', `${tap.gateCount} NAND gates evaluated locally → ${local}.`);
    }
  }

  // ── which processor (TapeOut or not) ──
  if (service) {
    const probe = new Contract(service.processor, PROCESSOR_PROBE, provider);
    const notice: string = await probe.NOTICE().catch(() => '');
    circuit.processorKind = /Clause local TAP-02/.test(notice) ? 'Clause Tap02Processor (local TAP-02 implementation)' : /DEV MOCK/.test(notice) ? 'DEV MOCK' : notice ? notice : cfg.chain.processorKind === 'tapeout' ? 'TapeOut processor (configured)' : 'unidentified processor';
    const onchain = await probe.netlist(service.circuitId).catch(() => null);
    if (onchain && template) {
      const published = toTap02(netlistFor(template)).netlistHash;
      add('tapeout', 'On-chain netlist = published PennyHound netlist', keccak256(onchain) === published ? 'pass' : 'fail', `keccak256(netlist(${circuitId})) = ${keccak256(onchain).slice(0, 18)}…; PennyHound Template ${template} = ${published.slice(0, 18)}…`);
    } else {
      add('tapeout', 'On-chain netlist', 'info', 'The processor does not expose netlist(id), so the gate list could not be compared.');
    }
    const isTapeOut = !/Clause local TAP-02|DEV MOCK/.test(notice) && cfg.chain.processorKind === 'tapeout';
    add('tapeout', 'Evaluated by a TapeOut processor', isTapeOut ? 'pass' : 'info',
      isTapeOut
        ? `Processor ${service.processor} is the TapeOut processor configured for this deployment.`
        : `No. Processor ${service.processor} is ${circuit.processorKind}. It runs the same TAP-02 netlist bytes and ABI as TapeOut, but it is not TapeOut’s contract. Real TapeOut execution needs the netlists taped out on X Layer (scripts/tapeout.cjs).`);
  }

  return { callId, chain: { chainId: cfg.chainId, name: cfg.chain.name, rpcUrl, head }, escrow: cfg.escrow, status, resolution, events, txs, movement, circuit, checks };
}
