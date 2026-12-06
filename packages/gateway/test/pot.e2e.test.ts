/**
 * End-to-end on a real chain: a hardhat node, the deployed ClauseEscrow + NetlistProcessor (the Clause NAND
 * circuits, evaluated gate by gate on-chain), the real gateway HTTP server, the real FX seller HTTP server and
 * the x402 buyer client with real EIP-712 signatures. Rates come from a fixed table so the test is deterministic.
 *
 * Every pot rule, through HTTP:
 *   seller admits failure → instant refund · seller dies → gateway attests → refund
 *   buyer confirms → instant pay · buyer silent → paid when the window ends
 *   seller claims success with bad data → buyer disputes → circuit refunds · false dispute → circuit pays
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Contract, JsonRpcProvider, Wallet } from 'ethers';
import { CLAUSE_ESCROW_ABI, ClauseClient, clauseDomain, signCallAction, type ClauseFetchResult } from '@clause/core';
import { loadConfig, REPO_ROOT } from '../src/config.ts';
import { createContext, type AppContext } from '../src/bootstrap.ts';
import { createApp } from '../src/app.ts';
import { RateFeed } from '../src/demo-seller/rates.ts';

const CONTRACTS = join(REPO_ROOT, 'packages/contracts');
const RPC_PORT = 47000 + Math.floor(Math.random() * 1000);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const DEPLOYMENT = join(mkdtempSync(join(tmpdir(), 'clause-e2e-')), 'deployment.json');
const KEYS = {
  gateway: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  seller: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  funder: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
};
const STATUS = { paid: 1n, refunded: 2n, open: 4n, claimed: 5n };

let node: ChildProcess;
let ctx: AppContext;
let server: Server;
let base: string;
let escrow: Contract;
let provider: JsonRpcProvider;

// This suite funds more throwaway agents per minute than the public faucet limit allows.
process.env.DEMO_FUND_PER_MINUTE ??= '100';

// `npx` is `npx.cmd` on Windows, which Node can only start through a shell.
const SHELL = process.platform === 'win32';

function killTree(c: ChildProcess | undefined) {
  if (!c || c.exitCode !== null || !c.pid) return;
  if (SHELL) spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
  else c.kill('SIGTERM');
}

function exec(cmd: string, args: string[], env: Record<string, string>) {
  return new Promise<void>((res, rej) => {
    const c = spawn(cmd, args, { cwd: CONTRACTS, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], shell: SHELL });
    let out = '';
    c.stdout!.on('data', (d) => (out += d));
    c.stderr!.on('data', (d) => (out += d));
    c.on('exit', (code) => (code === 0 ? res() : rej(new Error(`${cmd} ${args.join(' ')} → ${code}\n${out}`))));
  });
}

async function api(path: string, json?: unknown) {
  const res = await fetch(base + path, {
    method: json !== undefined ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function funded(session: string, decide: 'auto' | 'silent' = 'auto') {
  const wallet = Wallet.createRandom();
  const f = await api('/demo/fund', { address: wallet.address });
  assert.equal(f.status, 200, JSON.stringify(f.json));
  const client = new ClauseClient({ signer: wallet, maxPrice: 1_000_000n, decide, extraHeaders: { 'X-Clause-Demo-Session': session } });
  return { wallet, client };
}

const live = () => ctx.demoServiceIds.fxLive!;
const sealed = () => ctx.demoServiceIds.fxSealed!;
const status = (r: ClauseFetchResult) => escrow.callStatus(r.payment!.callId) as Promise<bigint>;
const fault = (session: string, f: string) => api('/demo/seller/fault', { session, fault: f });

describe('pot flow e2e (hardhat + ClauseEscrow + NetlistProcessor + gateway + seller)', () => {
  before(async () => {
    node = spawn('npx', ['hardhat', 'node', '--port', String(RPC_PORT)], { cwd: CONTRACTS, stdio: ['ignore', 'pipe', 'pipe'], shell: SHELL });
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('hardhat node did not start')), 60_000);
      node.stdout!.on('data', (d) => /Started HTTP/.test(String(d)) && (clearTimeout(t), res()));
      node.on('exit', (c) => rej(new Error(`hardhat node exited ${c}`)));
    });
    await exec('npx', ['hardhat', 'run', 'scripts/deploy.cjs', '--network', 'localhost'], { LOCAL_RPC_URL: RPC, DEPLOYMENT_OUT: DEPLOYMENT, DISPUTE_WINDOW: '60' });

    const sellerPort = 46000 + Math.floor(Math.random() * 900);
    const cfg = loadConfig({
      DEPLOYMENT_FILE: DEPLOYMENT,
      RPC_URL: RPC,
      GATEWAY_PRIVATE_KEY: KEYS.gateway,
      SELLER_PRIVATE_KEY: KEYS.seller,
      DEMO_FUNDER_PRIVATE_KEY: KEYS.funder,
      DB_PATH: ':memory:',
      DEMO_SELLER_PORT: String(sellerPort),
      DEMO_SELLER_ADMIN_PORT: String(sellerPort + 1),
      CRANK_INTERVAL_MS: '100000',
      DEMO_SLA_SECONDS: '3',
    } as any);
    cfg.dbPath = ':memory:';
    const feed = RateFeed.fixed({ USD: 1, NGN: 1358.94, EUR: 0.9214, GBP: 0.7881, JPY: 161.16 });
    ctx = await createContext(cfg, process.env.E2E_LOG ? console.log : () => {}, { feed });
    if (ctx.seller) (ctx.seller.o as any).lateMs = 9_000; // past SLA 3 s + grace 5 s
    server = createApp(ctx).listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    ctx.cfg.publicUrl = base;
    provider = new JsonRpcProvider(RPC);
    escrow = new Contract(cfg.escrowAddress, CLAUSE_ESCROW_ABI as unknown as string[], provider);
  });

  after(async () => {
    server?.close();
    await ctx?.close();
    killTree(node);
  });

  test('402 offers an escrow pot on a real chain with real circuits', async () => {
    const r = await fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 402);
    const body: any = await r.json();
    assert.equal(body.accepts[0].extra.settlement, 'escrow-pot');
    assert.equal(body.accepts[0].extra.disputeWindow, 60);
    assert.equal(body.extensions.clause.chainId, 31337);
    assert.equal(JSON.parse(body.extensions.clause.plaintextQuote).pair, 'USDNGN');
    assert.equal(JSON.parse(body.extensions.clause.plaintextQuote).value, 135894000);
    const config = (await api('/v1/config')).json;
    assert.equal(config.circuits.E.status, 'tap02-local');
    assert.match(config.verdictSource, /Tap02Processor/);
    assert.equal(config.circuits.E.circuitId, '1', 'TAP-02 ids are sequential per processor, like TapeOut');
  });

  test('rule 2 — good data: the buyer checks it and confirms → paid in the same request', async () => {
    const { wallet, client } = await funded('confirm');
    const token = ctx.cfg.token.address;
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 200, r.text);
    assert.equal(JSON.parse(r.text).value, 135894000);
    assert.equal(r.payment!.pot, 'claimed');
    assert.ok(r.payment!.disputeUntil! > 0);
    assert.equal(r.decision?.action, 'Confirm', JSON.stringify(r.decision));
    assert.equal(r.decision?.payment?.resolution, 'buyer-confirmed');
    assert.equal(await status(r), STATUS.paid);
    assert.equal(await escrow.balanceOf(wallet.address, token), 1_000_000n - 10_000n);
    assert.equal(await escrow.locked(token), 0n);
  });

  test('rule 1 — the seller admits failure (signed) → refunded at once', async () => {
    const session = 'admit';
    const { wallet, client } = await funded(session);
    await fault(session, 'error');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 502);
    assert.equal(r.payment!.pot, 'refunded');
    assert.equal(r.payment!.resolution, 'seller-failed');
    assert.equal(await status(r), STATUS.refunded);
    // refunded, plus the price again from the seller's bond (the deploy posts one on each demo service)
    assert.equal(await escrow.balanceOf(wallet.address, ctx.cfg.token.address), 1_000_000n + 10_000n);
  });

  test('rule 1 — the seller dies mid-request → the gateway attests it → refunded at once', async () => {
    const session = 'dead';
    const { client } = await funded(session);
    await fault(session, 'kill');
    const r = await client.fetch(`${base}/v1/call/${sealed()}?pair=EURUSD`);
    assert.equal(r.status, 502);
    assert.equal(r.payment!.resolution, 'gateway-failed');
    assert.equal(await status(r), STATUS.refunded);
  });

  test('rule 3 — seller claims success with a drifted rate → buyer disputes → the circuit refunds', async () => {
    const session = 'drift';
    const { wallet, client } = await funded(session);
    await fault(session, 'drift');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 200, 'the seller delivered and claimed success');
    assert.equal(r.payment!.pot, 'claimed');
    assert.equal(r.decision?.action, 'Dispute');
    assert.match(r.decision!.check.problems.join(), /outside/);
    assert.equal(r.decision?.payment?.resolution, 'dispute-refunded', JSON.stringify(r.decision));
    assert.equal(await status(r), STATUS.refunded);
    // refunded, plus the price again from the seller's bond (the deploy posts one on each demo service)
    assert.equal(await escrow.balanceOf(wallet.address, ctx.cfg.token.address), 1_000_000n + 10_000n);
    const receipt = (await api(`/v1/receipts/${r.payment!.callId}`)).json;
    assert.equal(receipt.pot.disputed, true);
    assert.equal(receipt.pot.circuitVerdict, 0, 'verdict from the on-chain gates');
    assert.equal(receipt.slash?.amount, '10000', 'the seller bond compensated the buyer');
    assert.match(receipt.pot.resolve.hash, /^0x[0-9a-f]{64}$/);
    assert.equal(receipt.input.hex.length, 84);
  });

  test('rule 3 — Template E: bytes that differ from the sealed quote → dispute → refund', async () => {
    const session = 'tamper';
    const { client } = await funded(session);
    await fault(session, 'tamper');
    const r = await client.fetch(`${base}/v1/call/${sealed()}?pair=GBPUSD`);
    assert.equal(r.status, 200);
    assert.equal(r.decision?.action, 'Dispute');
    assert.equal(r.decision?.payment?.resolution, 'dispute-refunded');
  });

  test('rule 3 — a late delivery → dispute → refund', async () => {
    const session = 'late';
    const { client } = await funded(session);
    await fault(session, 'late');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 200);
    assert.equal(r.decision?.action, 'Dispute');
    assert.match(r.decision!.check.problems.join(), /after deadline/);
    assert.equal(r.decision?.payment?.resolution, 'dispute-refunded');
  });

  test('a false dispute of good data loses: the circuit pays the seller', async () => {
    const { client } = await funded('false-dispute', 'silent');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.payment!.pot, 'claimed');
    const out = await client.act(r.quote!, r.payment!, 'Dispute');
    assert.equal(out.payment?.resolution, 'dispute-rejected', JSON.stringify(out));
    assert.equal(await status(r), STATUS.paid);
  });

  test('rule 4 — the buyer stays silent → the keeper pays the seller once the window ends', async () => {
    const { client } = await funded('silent', 'silent');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.payment!.pot, 'claimed');
    assert.equal(r.decision, undefined);
    let tick = await ctx.crank.tick();
    assert.equal(await status(r), STATUS.claimed, 'not before the window ends');
    await provider.send('evm_increaseTime', [61]);
    await provider.send('evm_mine', []);
    tick = await ctx.crank.tick();
    assert.equal(tick.errors.length, 0, tick.errors.join('\n'));
    assert.ok(tick.paid >= 1);
    assert.equal(await status(r), STATUS.paid);
    assert.equal((await api(`/v1/calls/${r.payment!.callId}`)).json.payment.resolution, 'window-elapsed');
  });

  test('only the buyer can decide; a resolved pot cannot be decided again', async () => {
    const { client } = await funded('auth', 'silent');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    const domain = clauseDomain(ctx.cfg.chainId, ctx.cfg.escrowAddress);
    const stranger = await signCallAction(Wallet.createRandom(), domain, 'Dispute', r.payment!.callId);
    assert.equal((await api(`/v1/calls/${r.payment!.callId}/dispute`, { sig: stranger })).status, 403);
    assert.equal((await client.act(r.quote!, r.payment!, 'Confirm')).payment?.resolution, 'buyer-confirmed');
    assert.match((await client.act(r.quote!, r.payment!, 'Dispute')).error ?? '', /already resolved/);
  });

  test('a confirm sent straight to the escrow by the buyer is picked up by the keeper', async () => {
    const { wallet, client } = await funded('direct', 'silent');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    const sig = await signCallAction(wallet, clauseDomain(ctx.cfg.chainId, ctx.cfg.escrowAddress), 'Confirm', r.payment!.callId);
    const relayer = new Wallet(KEYS.funder, provider);
    await (await (escrow.connect(relayer) as Contract).confirm(r.payment!.callId, sig)).wait();
    await ctx.crank.tick();
    const c = (await api(`/v1/calls/${r.payment!.callId}`)).json.payment;
    assert.equal(c.pot, 'paid');
    assert.equal(c.resolution, 'buyer-confirmed');
  });

  test('an unfunded buyer is refused before anything is locked or delivered', async () => {
    const client = new ClauseClient({ signer: Wallet.createRandom(), maxPrice: 1_000_000n });
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 402);
    assert.match(r.text, /insufficient escrow balance/);
  });

  test('regression: a chain clock running ahead of the wall clock does not expire fresh vouchers', async () => {
    // A burst of automined blocks can put block.timestamp minutes ahead of real time. The escrow checks
    // issuedAt/expiry against block.timestamp, so the gateway must quote them in chain time.
    await provider.send('evm_increaseTime', [300]);
    await provider.send('evm_mine', []);
    const { client } = await funded('clock-ahead');
    const r = await client.fetch(`${base}/v1/call/${live()}?pair=USDNGN`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.decision?.payment?.resolution, 'buyer-confirmed', JSON.stringify(r.decision ?? r.payment));
  });

  test('accounts: sign up, call a protected API with an API key, get refunds automatically', async () => {
    const signup = await api('/v1/accounts', { name: 'Acme agent' });
    assert.equal(signup.status, 201, JSON.stringify(signup.json));
    const key: string = signup.json.apiKey;
    assert.match(key, /^ck_test_[0-9a-f]{48}$/);
    assert.equal(signup.json.welcomeCredit.amount, '1000000', 'test deployments add credit on sign-up');
    const auth = { authorization: `Bearer ${key}` };
    const me = async () => (await fetch(`${base}/v1/me`, { headers: auth }).then((r) => r.json())) as any;
    assert.equal((await me()).balance, '1000000');

    // Healthy call: data returned, charged once.
    const ok = await fetch(`${base}/v1/protected/${live()}?pair=USDNGN`, { headers: auth });
    assert.equal(ok.status, 200, await ok.clone().text());
    assert.equal(JSON.parse(await ok.text()).pair, 'USDNGN');
    assert.equal(ok.headers.get('x-pennyhound-outcome'), 'paid');
    assert.equal(ok.headers.get('x-pennyhound-charged'), '10000');
    assert.equal(await escrow.callStatus(ok.headers.get('x-pennyhound-call-id')), STATUS.paid);

    // The API dies: refunded, not charged.
    const dead = await fetch(`${base}/v1/protected/${live()}?pair=USDNGN`, { headers: { ...auth, 'x-pennyhound-simulate': 'outage' } });
    assert.equal(dead.status, 502);
    assert.equal(dead.headers.get('x-pennyhound-outcome'), 'refunded');
    assert.match(((await dead.json()) as any).error, /refunded automatically/);

    // Bad data: the managed agent disputes, the circuit refunds.
    const bad = await fetch(`${base}/v1/protected/${live()}?pair=USDNGN`, { headers: { ...auth, 'x-pennyhound-simulate': 'bad-data' } });
    assert.equal(bad.status, 502);
    assert.equal(bad.headers.get('x-pennyhound-outcome'), 'refunded');
    assert.equal(await escrow.callStatus(bad.headers.get('x-pennyhound-call-id')), STATUS.refunded);

    const after = await me();
    // only the good call was charged; each of the two failures also paid the price back from the seller's bond
    assert.equal(after.balance, String(1_000_000 - 10_000 + 2 * 10_000), 'only the good call was charged, failures compensated');
    assert.equal(after.totals.paid, 1);
    assert.equal(after.totals.refunded, 2);
    const calls = (await fetch(`${base}/v1/me/calls`, { headers: auth }).then((r) => r.json())) as any;
    assert.deepEqual(calls.calls.map((c: any) => c.outcome), ['refunded', 'refunded', 'paid']);

    // Limits and auth.
    assert.equal((await fetch(`${base}/v1/protected/${live()}?pair=USDNGN`)).status, 401);
    assert.equal((await fetch(`${base}/v1/protected/${live()}?pair=USDNGN`, { headers: { authorization: 'Bearer ck_test_' + '0'.repeat(48) } })).status, 401);
    const low = await api('/v1/me/settings', undefined);
    void low;
    await fetch(`${base}/v1/me/settings`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ maxPrice: '1' }) });
    const capped = await fetch(`${base}/v1/protected/${live()}?pair=USDNGN`, { headers: auth });
    assert.equal(capped.status, 402);
    assert.match(((await capped.json()) as any).error, /per-call limit/);

    // Rotating the key: the old one stops working.
    const rotated = await fetch(`${base}/v1/me/key/rotate`, { method: 'POST', headers: auth }).then((r) => r.json() as any);
    assert.notEqual(rotated.apiKey, key);
    assert.equal((await fetch(`${base}/v1/me`, { headers: auth })).status, 401);
  });

  test('wallet sign-in: sign a message (no transaction), same account every time', async () => {
    const owner = Wallet.createRandom();
    const signIn = async () => {
      const { message } = (await api('/v1/auth/wallet/challenge', { address: owner.address })).json;
      assert.match(message, /not a transaction/);
      return api('/v1/auth/wallet/verify', { address: owner.address, signature: await owner.signMessage(message) });
    };
    const first = await signIn();
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.match(first.json.apiKey, /^ck_test_/, 'first sign-in creates the account and its API key');
    assert.equal(first.json.account.ownerAddress, owner.address.toLowerCase());
    const second = await signIn();
    assert.equal(second.json.account.id, first.json.account.id);
    assert.equal(second.json.apiKey, null, 'the key is only shown once');
    const me = await fetch(`${base}/v1/me`, { headers: { authorization: `Bearer ${second.json.session}` } });
    assert.equal(me.status, 200);
    // A signature for another wallet is refused.
    const { message } = (await api('/v1/auth/wallet/challenge', { address: owner.address })).json;
    const forged = await api('/v1/auth/wallet/verify', { address: owner.address, signature: await Wallet.createRandom().signMessage(message) });
    assert.equal(forged.status, 401);
  });

  test('rule tester: the gateway netlist sim agrees with the on-chain gates', async () => {
    const rule = (await api(`/v1/rule/${live()}/test?onchain=1`)).json;
    assert.equal(rule.onchain.available, true, JSON.stringify(rule.onchain));
    assert.equal(rule.onchain.agrees, true);
  });
});
