/**
 * Terminal buyer agent — pays for live FX data through Clause and decides on every delivery itself.
 *
 *   npm run agent -- --calls 10 --pair USDNGN [--fault drift --fault-at 6] [--kill-at 4] [--silent] [--service 2]
 *
 * Each call: 402 quote → check + sign voucher → the price is locked in an escrow pot → the seller delivers
 * → the agent checks the data against the terms → Confirm (paid now) or Dispute (the on-chain circuit decides).
 * --silent leaves every delivery alone, so the seller is paid when the dispute window ends.
 * --fault <error|kill|drift|tamper|late|skew> at call --fault-at makes the seller misbehave from then on (this agent only).
 * Without --key it generates a throwaway key and funds it from the test-token faucet.
 * --verbose prints each call's evidence (hash, value, arrival, the 41-byte input, verdict, tx hashes).
 * At the end every call's final state and the amount moved are read back from the chain itself.
 */
import { Contract, JsonRpcProvider, Wallet } from 'ethers';
import { CALL_STATUS, CLAUSE_ESCROW_ABI, ClauseClient } from '@clause/core';

const args = process.argv.slice(2);
const opt = (name: string, d?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (name: string) => args.includes(`--${name}`);

const gateway = (opt('gateway', process.env.GATEWAY_URL ?? 'http://localhost:8787') as string).replace(/\/$/, '');
const calls = Number(opt('calls', '10'));
const killAt = Number(opt('kill-at', '0'));
const fault = opt('fault');
const faultAt = Number(opt('fault-at', fault ? '1' : '0'));
const pair = opt('pair', 'USDNGN')!;
const service = opt('service');
const silent = flag('silent');
const wallet = opt('key') ? new Wallet(opt('key')!) : Wallet.createRandom();
const session = `agent-${wallet.address.slice(2, 10).toLowerCase()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(path: string, body: unknown) {
  const r = await fetch(gateway + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

const c = { dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', bold: '\x1b[1m', reset: '\x1b[0m' };
const RES: Record<string, string> = {
  'seller-failed': 'seller admitted failure → refunded',
  'gateway-failed': 'seller never answered → refunded',
  'buyer-confirmed': 'confirmed → paid',
  'dispute-refunded': 'disputed → circuit verdict 0 → refunded',
  'dispute-rejected': 'disputed → circuit verdict 1 → paid',
  'window-elapsed': 'silent → window ended → paid',
  unreported: 'no receipt before expiry → refunded',
};
const paint = (res: string | null | undefined) => {
  if (!res) return `${c.cyan}waiting${c.reset}`;
  const paid = res === 'buyer-confirmed' || res === 'window-elapsed' || res === 'dispute-rejected';
  return `${paid ? c.green : c.yellow}${RES[res] ?? res}${c.reset}`;
};

console.log(`${c.bold}Clause agent${c.reset} ${c.dim}${wallet.address} → ${gateway}${c.reset}`);
if (!opt('key')) {
  const f = await post('/demo/fund', { address: wallet.address });
  console.log(f.status === 200 ? `funded the escrow with ${Number(f.json.amount) / 1e6} test USD (tx ${f.json.txHash})` : `fund failed: ${JSON.stringify(f.json)}`);
}

const verbose = flag('verbose');
const callIds = new Set<string>();

/** --verbose: the evidence for one call, as the receipt records it. */
async function printDetail(callId: string) {
  const r = await fetch(`${gateway}/v1/receipts/${callId}`).then((x) => x.json());
  const line = (k: string, v: unknown) => console.log(`     ${c.dim}${k.padEnd(14)}${c.reset}${v}`);
  line('call', r.callId);
  line('service', `#${r.service.id} ${r.service.name} · Template ${r.service.template} · circuit ${r.service.circuitId}`);
  line('price', `${Number(r.price) / 1e6} ${r.token.symbol}`);
  line('delivery', r.delivery.status === 200 ? 'delivered, seller-signed' : `failed: ${r.delivery.failureReason ?? '—'}`);
  if (r.attestation) line('evidence', `responseHash ${r.attestation.responseHash} · value ${r.attestation.deliveredValue} · arrival ${r.attestation.arrival} · statusOK ${r.attestation.statusOK}`);
  if (r.input) line('input (41 B)', r.input.hex);
  line('circuit', r.pot.disputed ? `ran on-chain → verdict ${r.pot.circuitVerdict}` : 'not needed (no dispute)');
  line('settlement', `${r.state}${r.pot.resolution ? ` · ${r.pot.resolution}` : ''}`);
  for (const [k, t] of [['open tx', r.pot.open], ['claim tx', r.pot.claim], ['final tx', r.pot.resolve]] as const) if (t) line(k, t.url ?? t.hash);
}

const client = new ClauseClient({ signer: wallet, maxPrice: 1_000_000n, decide: silent ? 'silent' : 'auto', extraHeaders: { 'X-Clause-Demo-Session': session } });
const url = service ? `${gateway}/v1/call/${service}?pair=${pair}` : `${gateway}/v1/rate?pair=${pair}`;
const waiting: string[] = [];

for (let i = 1; i <= calls; i++) {
  if (killAt && i === killAt) {
    const k = await post('/demo/seller/kill', flag('global') ? {} : { session });
    console.log(`${c.red}${c.bold}✖ seller killed (${k.json.scope})${c.reset}`);
  }
  if (fault && i === faultAt) {
    await post('/demo/seller/fault', { session, fault });
    console.log(`${c.red}${c.bold}✖ seller now misbehaves: ${fault}${c.reset}`);
  }
  const r = await client.fetch(url);
  const id = r.payment?.callId ?? '—';
  if (r.payment?.callId) callIds.add(r.payment.callId);
  let data = '';
  try {
    const j = JSON.parse(r.text);
    data = j.rate ? `${j.pair} ${j.rate}` : '';
  } catch {
    /* not JSON */
  }
  const head = `#${String(i).padStart(2)} ${c.dim}${id.slice(0, 10)}…${c.reset} ${r.status === 200 ? c.green : c.red}${r.status}${c.reset} ${data.padEnd(18)}`;
  if (r.decision) {
    const why = r.decision.check.ok ? '' : ` ${c.dim}(${r.decision.check.problems[0]})${c.reset}`;
    console.log(`${head} ${paint(r.decision.payment?.resolution ?? (r.decision.error ? `error: ${r.decision.error}` : null))}${why}`);
  } else if (r.payment?.pot === 'claimed') {
    console.log(`${head} ${c.cyan}claimed — silent; seller paid after ${new Date(r.payment.disputeUntil! * 1000).toLocaleTimeString()}${c.reset}`);
    waiting.push(id);
  } else {
    console.log(`${head} ${paint(r.payment?.resolution)} ${c.dim}${r.payment?.failureReason ?? r.error ?? ''}${c.reset}`);
  }
  if (verbose && r.payment?.callId) await printDetail(r.payment.callId);
}

if (waiting.length) {
  console.log(`${c.dim}waiting for the dispute window to end (the keeper pays the seller)…${c.reset}`);
  const done = new Set<string>();
  for (let t = 0; t < 400 && done.size < waiting.length; t++) {
    await sleep(3000);
    for (const id of waiting) {
      if (done.has(id)) continue;
      const p = (await fetch(`${gateway}/v1/calls/${id}`).then((x) => x.json())).payment;
      if (p.resolution) {
        done.add(id);
        console.log(`   ${id.slice(0, 10)}… ${paint(p.resolution)} ${c.dim}${p.txHash ?? ''}${c.reset}`);
      }
    }
  }
}
if (killAt || fault) await post('/demo/seller/revive', flag('global') ? {} : { session });

// ── Independent check: read every call's final state straight from the chain, not from the gateway ──
const cfg = await fetch(`${gateway}/v1/config`).then((x) => x.json());
const ids = [...callIds];
if (cfg.chain?.rpcUrl && ids.length) {
  const provider = new JsonRpcProvider(cfg.chain.rpcUrl, cfg.chainId, { staticNetwork: true });
  const escrow = new Contract(cfg.escrow, CLAUSE_ESCROW_ABI as unknown as string[], provider);
  const iface = escrow.interface;
  let agree = 0;
  let refunded = 0n;
  let paid = 0n;
  // A call's events, from a log search, or (RPCs that cap log ranges, e.g. X Layer testnet) from its own transactions on-chain.
  const logsFor = async (id: string) => {
    try {
      return await provider.getLogs({ address: cfg.escrow, topics: [null, id], fromBlock: cfg.chain.deployBlock ?? 0 });
    } catch {
      const r = await fetch(`${gateway}/v1/receipts/${id}`).then((x) => x.json()).catch(() => null);
      const hashes = [...new Set([r?.pot?.open?.hash, r?.pot?.claim?.hash, r?.pot?.resolve?.hash].filter(Boolean))] as string[];
      const out = [];
      for (const h of hashes) {
        const rc = await provider.getTransactionReceipt(h).catch(() => null);
        for (const l of rc?.logs ?? []) if (l.address.toLowerCase() === cfg.escrow.toLowerCase() && l.topics[1]?.toLowerCase() === id.toLowerCase()) out.push(l);
      }
      return out;
    }
  };
  console.log(`\n${c.bold}verify on-chain${c.reset} ${c.dim}${cfg.chain.name} · escrow ${cfg.escrow}${c.reset}`);
  for (const id of ids) {
    const status = CALL_STATUS[Number(await escrow.callStatus(id))];
    const gw = (await fetch(`${gateway}/v1/calls/${id}`).then((x) => x.json())).payment;
    const logs = await logsFor(id);
    let moved = '';
    for (const l of logs) {
      const p = iface.parseLog(l);
      if (p?.name === 'Refunded') {
        refunded += p.args.amount;
        moved = `refunded ${Number(p.args.amount) / 1e6} → buyer`;
      }
      if (p?.name === 'Paid') {
        paid += p.args.amount + p.args.fee;
        moved = `paid ${Number(p.args.amount) / 1e6} → seller (+${Number(p.args.fee) / 1e6} fee)`;
      }
    }
    const ok = status === gw.pot;
    if (ok) agree++;
    console.log(`   ${id.slice(0, 10)}… chain ${status.padEnd(9)} gateway ${String(gw.pot).padEnd(9)} ${ok ? `${c.green}✓${c.reset}` : `${c.red}✗ MISMATCH${c.reset}`} ${c.dim}${moved}${c.reset}`);
  }
  console.log(`   ${agree}/${ids.length} calls agree with the chain · refunded ${Number(refunded) / 1e6} · paid ${Number(paid) / 1e6} test USD`);
}
const acct = await fetch(`${gateway}/v1/accounts/${wallet.address}`).then((x) => x.json());
console.log(`${c.bold}escrow balance${c.reset} ${Number(acct.balance) / 1e6} test USD ${c.dim}(gas is paid by the gateway in the native token, not from this balance)${c.reset}`);
