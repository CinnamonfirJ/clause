/**
 * ERC-8183 (Agentic Commerce) with PennyHound as the evaluator + hook, on the real TAP-02 circuits.
 *   - the job escrow follows the draft's state machine and role rules
 *   - the evaluator is code: the circuit's verdict completes or rejects; nobody else can
 *   - a rejected or expired job slashes the provider's bond to the client
 */
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { deployFixture } = require('./helpers.cjs');

const BUDGET = 1_000_000n; // 1.00 at 6 decimals
const FEE_BP = 100;
const BOND = 5_000_000n;
const ST = { Open: 0, Funded: 1, Submitted: 2, Completed: 3, Rejected: 4, Expired: 5 };

async function now() {
  return (await ethers.provider.getBlock('latest')).timestamp;
}
async function warp(seconds) {
  await network.provider.send('evm_increaseTime', [seconds]);
  await network.provider.send('evm_mine');
}
const hash8 = (s) => ethers.keccak256(ethers.toUtf8Bytes(s)).slice(0, 18);
const commit = (responseHash, value) => ethers.solidityPackedKeccak256(['bytes8', 'uint32'], [responseHash, value]);

describe('ERC-8183 job escrow with the PennyHound evaluator', function () {
  let f, acp, ev, usd, client, provider, treasury, other;

  beforeEach(async () => {
    f = await deployFixture({ tap02: true });
    ({ usd, treasury, other } = f);
    client = f.buyer;
    provider = f.payee;
    acp = await (await ethers.getContractFactory('AgenticCommerce')).deploy(usd, treasury.address, FEE_BP);
    ev = await (await ethers.getContractFactory('PennyHoundEvaluator')).deploy(acp);
    await usd.connect(client).approve(acp, ethers.MaxUint256);
    await usd.mint(provider.address, BOND);
    await usd.connect(provider).approve(ev, ethers.MaxUint256);
    await ev.connect(provider).postBond(provider.address, BOND);
  });

  /** createJob → setTerms → setBudget (provider) → fund. Template E by default: the delivery must hash to `promised`. */
  async function fundedJob({ template = 'E', promised = hash8('the promised answer'), quoted = 108320, tolerance = 50, deadlineIn = 30 } = {}) {
    const t = await now();
    await acp.connect(client).createJob(provider.address, ev, t + 3600, 'FX rate for USDNGN', ev);
    const jobId = await acp.jobCounter();
    await ev.connect(client).setTerms(jobId, {
      processor: f.proc,
      circuitId: template === 'E' ? f.circuits.E : f.circuits.B,
      sealedHash: promised,
      quotedValue: quoted,
      tolerance,
      deadline: t + deadlineIn,
      grace: 5,
    });
    await acp.connect(provider).setBudget(jobId, BUDGET, '0x');
    await acp.connect(client).fund(jobId, BUDGET, '0x');
    return { jobId, promised };
  }

  it('happy path: delivery matches the terms → the circuit completes the job and pays the provider', async () => {
    const { jobId, promised } = await fundedJob();
    expect((await acp.getJob(jobId)).status).to.equal(ST.Funded);
    await expect(acp.connect(provider).submit(jobId, commit(promised, 0), '0x')).to.emit(ev, 'Delivered');
    const before = await usd.balanceOf(provider.address);
    await expect(ev.connect(other).evaluate(jobId, promised, 0)) // anyone can trigger it
      .to.emit(ev, 'Evaluated')
      .and.to.emit(acp, 'JobCompleted')
      .and.to.emit(acp, 'PaymentReleased')
      .withArgs(jobId, provider.address, BUDGET - BUDGET / 100n);
    expect((await acp.getJob(jobId)).status).to.equal(ST.Completed);
    expect(await usd.balanceOf(provider.address)).to.equal(before + BUDGET - BUDGET / 100n);
    expect(await usd.balanceOf(treasury.address)).to.equal(BUDGET / 100n);
    expect((await ev.reputation(provider.address)).completed).to.equal(1n);
    expect(await ev.bondOf(provider.address)).to.equal(BOND);
  });

  it('wrong data (template E: bytes ≠ promise) → rejected, client refunded and paid from the bond', async () => {
    const { jobId } = await fundedJob();
    const wrong = hash8('something else');
    await acp.connect(provider).submit(jobId, commit(wrong, 0), '0x');
    const before = await usd.balanceOf(client.address);
    await expect(ev.evaluate(jobId, wrong, 0))
      .to.emit(acp, 'Refunded')
      .withArgs(jobId, client.address, BUDGET)
      .and.to.emit(ev, 'Slashed')
      .withArgs(jobId, provider.address, client.address, BUDGET, BOND - BUDGET);
    expect((await acp.getJob(jobId)).status).to.equal(ST.Rejected);
    expect(await usd.balanceOf(client.address)).to.equal(before + BUDGET + BUDGET);
    const r = await ev.reputation(provider.address);
    expect([r.completed, r.rejected, r.slashed]).to.deep.equal([0n, 1n, BUDGET]);
  });

  it('template B: a value inside the tolerance completes, outside it rejects', async () => {
    const a = await fundedJob({ template: 'B' });
    await acp.connect(provider).submit(a.jobId, commit('0x0000000000000000', 108320 + 50), '0x');
    await ev.evaluate(a.jobId, '0x0000000000000000', 108320 + 50);
    expect((await acp.getJob(a.jobId)).status).to.equal(ST.Completed);

    const b = await fundedJob({ template: 'B' });
    await acp.connect(provider).submit(b.jobId, commit('0x0000000000000000', 108320 + 51), '0x');
    await ev.evaluate(b.jobId, '0x0000000000000000', 108320 + 51);
    expect((await acp.getJob(b.jobId)).status).to.equal(ST.Rejected);
  });

  it('a delivery after deadline + grace is rejected (arrival is the on-chain submit time)', async () => {
    const { jobId, promised } = await fundedJob();
    await warp(40);
    await acp.connect(provider).submit(jobId, commit(promised, 0), '0x');
    await ev.evaluate(jobId, promised, 0);
    expect((await acp.getJob(jobId)).status).to.equal(ST.Rejected);
  });

  it('the revealed delivery must match the committed deliverable, and a job is evaluated once', async () => {
    const { jobId, promised } = await fundedJob();
    await acp.connect(provider).submit(jobId, commit(promised, 0), '0x');
    await expect(ev.evaluate(jobId, hash8('lie'), 0)).to.be.revertedWithCustomError(ev, 'DeliverableMismatch');
    await ev.evaluate(jobId, promised, 0);
    await expect(ev.evaluate(jobId, promised, 0)).to.be.revertedWithCustomError(ev, 'WrongStatus');
  });

  it('no terms, no funding; terms freeze once funded', async () => {
    const t = await now();
    await acp.connect(client).createJob(provider.address, ev, t + 3600, 'x', ev);
    const jobId = await acp.jobCounter();
    await acp.connect(provider).setBudget(jobId, BUDGET, '0x');
    await expect(acp.connect(client).fund(jobId, BUDGET, '0x')).to.be.revertedWithCustomError(ev, 'TermsMissing');
    const funded = await fundedJob();
    const terms = [...(await ev.terms(funded.jobId))];
    await expect(ev.connect(client).setTerms(funded.jobId, terms)).to.be.revertedWithCustomError(ev, 'WrongStatus');
  });

  it('only the client sets terms; only the escrow may call the hook', async () => {
    const t = await now();
    await acp.connect(client).createJob(provider.address, ev, t + 3600, 'x', ev);
    const jobId = await acp.jobCounter();
    const terms = { processor: f.proc, circuitId: f.circuits.E, sealedHash: hash8('a'), quotedValue: 0, tolerance: 0, deadline: t + 30, grace: 5 };
    await expect(ev.connect(provider).setTerms(jobId, terms)).to.be.revertedWithCustomError(ev, 'Unauthorized');
    await expect(ev.connect(other).afterAction(jobId, '0x00000000', '0x')).to.be.revertedWithCustomError(ev, 'OnlyACP');
    await expect(ev.connect(other).beforeAction(jobId, '0x00000000', '0x')).to.be.revertedWithCustomError(ev, 'OnlyACP');
  });

  it('fund needs the expected budget (no last-moment change) and a provider', async () => {
    const t = await now();
    await acp.connect(client).createJob(ethers.ZeroAddress, ev, t + 3600, 'x', ev);
    const jobId = await acp.jobCounter();
    await ev.connect(client).setTerms(jobId, { processor: f.proc, circuitId: f.circuits.E, sealedHash: hash8('a'), quotedValue: 0, tolerance: 0, deadline: t + 30, grace: 5 });
    await acp.connect(client).setBudget(jobId, BUDGET, '0x');
    await expect(acp.connect(client).fund(jobId, BUDGET, '0x')).to.be.revertedWithCustomError(acp, 'ProviderNotSet');
    await acp.connect(client).setProvider(jobId, provider.address, '0x');
    await expect(acp.connect(client).fund(jobId, BUDGET + 1n, '0x')).to.be.revertedWithCustomError(acp, 'BudgetMismatch');
    await expect(acp.connect(client).fund(jobId, BUDGET, '0x')).to.emit(acp, 'JobFunded').withArgs(jobId, client.address, BUDGET);
  });

  it('only the evaluator completes or rejects a funded job; the client may cancel only while open', async () => {
    const { jobId, promised } = await fundedJob();
    await acp.connect(provider).submit(jobId, commit(promised, 0), '0x');
    await expect(acp.connect(client).complete(jobId, ethers.ZeroHash, '0x')).to.be.revertedWithCustomError(acp, 'Unauthorized');
    await expect(acp.connect(client).reject(jobId, ethers.ZeroHash, '0x')).to.be.revertedWithCustomError(acp, 'Unauthorized');
    await expect(acp.connect(provider).complete(jobId, ethers.ZeroHash, '0x')).to.be.revertedWithCustomError(acp, 'Unauthorized');

    const t = await now();
    await acp.connect(client).createJob(provider.address, ev, t + 3600, 'x', ev);
    const open = await acp.jobCounter();
    await expect(acp.connect(client).reject(open, ethers.ZeroHash, '0x')).to.emit(acp, 'JobRejected');
  });

  it('no delivery before expiry: anyone refunds the client (no hook can block it), then the bond is slashed', async () => {
    const { jobId } = await fundedJob();
    await expect(acp.connect(other).claimRefund(jobId)).to.be.revertedWithCustomError(acp, 'WrongStatus');
    await warp(3601);
    const before = await usd.balanceOf(client.address);
    await expect(acp.connect(other).claimRefund(jobId)).to.emit(acp, 'JobExpired');
    expect(await usd.balanceOf(client.address)).to.equal(before + BUDGET);
    await expect(ev.connect(other).slashExpired(jobId)).to.emit(ev, 'Slashed').withArgs(jobId, provider.address, client.address, BUDGET, BOND - BUDGET);
    await expect(ev.slashExpired(jobId)).to.be.revertedWithCustomError(ev, 'AlreadySettled');
    expect((await ev.reputation(provider.address)).expired).to.equal(1n);
  });

  it('a hook without ERC-165 support is refused at createJob', async () => {
    const t = await now();
    await expect(acp.connect(client).createJob(provider.address, ev, t + 3600, 'x', usd)).to.be.revertedWithCustomError(acp, 'InvalidJob');
    expect(await ev.supportsInterface('0x01ffc9a7')).to.equal(true);
  });

  it('the provider withdraws its bond only after the delay', async () => {
    await ev.connect(provider).requestBondWithdraw(BOND);
    await expect(ev.connect(provider).executeBondWithdraw()).to.be.revertedWithCustomError(ev, 'WithdrawLocked');
    await warp(15 * 60 + 1);
    await expect(ev.connect(provider).executeBondWithdraw()).to.emit(ev, 'BondWithdrawn').withArgs(provider.address, BOND, 0n);
  });
});
