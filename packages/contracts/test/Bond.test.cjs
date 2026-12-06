/**
 * Seller bond, slashing and on-chain reputation.
 *   - a refund the seller caused takes up to the call's price from its bond and credits the buyer
 *   - a paid call never touches the bond
 *   - only the payee can withdraw the bond, after the delay, and it stays slashable meanwhile
 *   - reputation counts paid, refunded, disputes won/lost and the total slashed
 */
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { deployFixture, makeVoucher, makeAttestation, signCall, PRICE } = require('./helpers.cjs');

const BOND = PRICE * 3n;

async function warp(seconds) {
  await network.provider.send('evm_increaseTime', [seconds]);
  await network.provider.send('evm_mine');
}

async function opened(ctx, overrides = {}) {
  const { voucher } = await makeVoucher(ctx, overrides);
  await ctx.escrow.connect(ctx.other).open(voucher);
  return voucher;
}

async function claimed(ctx, voucherOverrides = {}, attOverrides = {}) {
  const voucher = await opened(ctx, voucherOverrides);
  await ctx.escrow.connect(ctx.other).claim(await makeAttestation(ctx, voucher, attOverrides));
  return voucher;
}

/** Σ balances + locked == totalBalance, and totalBalance + bonded ≤ tokens held. */
async function conserved(ctx) {
  const { escrow, usd, buyer, payee, treasury } = ctx;
  let sum = 0n;
  for (const a of [buyer, payee, treasury]) sum += await escrow.balanceOf(a, usd);
  expect(sum + (await escrow.locked(usd))).to.equal(await escrow.totalBalance(usd));
  expect((await escrow.totalBalance(usd)) + (await escrow.bonded(usd))).to.be.lte(await usd.balanceOf(escrow));
}

describe('Seller bond, slashing and reputation', function () {
  let ctx;
  beforeEach(async () => {
    ctx = await deployFixture({ netlist: true });
    const { usd, payee, escrow } = ctx;
    await usd.mint(payee.address, 1_000_000n);
    await usd.connect(payee).approve(escrow, ethers.MaxUint256);
  });

  it('anyone can post a bond; it is kept apart from balances', async () => {
    const { escrow, usd, payee } = ctx;
    await expect(escrow.connect(payee).postBond(2, BOND)).to.emit(escrow, 'BondPosted').withArgs(2n, payee.address, BOND, BOND);
    expect(await escrow.bondOf(2)).to.equal(BOND);
    expect(await escrow.bonded(usd)).to.equal(BOND);
    await conserved(ctx);
    await expect(escrow.connect(payee).postBond(99, BOND)).to.be.revertedWithCustomError(escrow, 'UnknownService');
    await expect(escrow.connect(payee).postBond(2, 0)).to.be.revertedWithCustomError(escrow, 'InvalidParam');
  });

  it('a lost dispute refunds the buyer and slashes the price from the bond to the buyer', async () => {
    const { escrow, usd, buyer, payee } = ctx;
    await escrow.connect(payee).postBond(2, BOND);
    const before = await escrow.balanceOf(buyer, usd);
    const v = await claimed(ctx, { serviceId: 2n }, { deliveredValue: 108320 + 51 }); // outside tolerance 50
    await expect(escrow.dispute(v.callId, await signCall(ctx, buyer, 'Dispute', v.callId)))
      .to.emit(escrow, 'Slashed')
      .withArgs(v.callId, 2n, buyer.address, PRICE, BOND - PRICE);
    expect(await escrow.balanceOf(buyer, usd)).to.equal(before + PRICE); // refund + compensation
    expect(await escrow.bondOf(2)).to.equal(BOND - PRICE);
    const r = await escrow.reputation(2);
    expect([r.paid, r.refunded, r.disputesWon, r.disputesLost, r.slashed]).to.deep.equal([0n, 1n, 0n, 1n, PRICE]);
    await conserved(ctx);
  });

  it('a seller that never answers (gateway-attested failure) is slashed', async () => {
    const { escrow, usd, buyer, payee, gateway } = ctx;
    await escrow.connect(payee).postBond(1, BOND);
    const v = await opened(ctx);
    await expect(escrow.reportFailure(v.callId, await signCall(ctx, gateway, 'Failure', v.callId))).to.emit(escrow, 'Slashed');
    expect(await escrow.bondOf(1)).to.equal(BOND - PRICE);
    expect((await escrow.reputation(1)).refunded).to.equal(1n);
    await conserved(ctx);
  });

  it('an unreported call that expires is slashed', async () => {
    const { escrow, payee } = ctx;
    await escrow.connect(payee).postBond(1, BOND);
    const v = await opened(ctx);
    await warp(700);
    await expect(escrow.finalize(v.callId)).to.emit(escrow, 'Slashed');
    expect(await escrow.bondOf(1)).to.equal(BOND - PRICE);
  });

  it('a paid call never touches the bond and counts as paid', async () => {
    const { escrow, buyer, payee } = ctx;
    await escrow.connect(payee).postBond(1, BOND);
    const v = await claimed(ctx);
    await expect(escrow.confirm(v.callId, await signCall(ctx, buyer, 'Confirm', v.callId))).to.not.emit(escrow, 'Slashed');
    expect(await escrow.bondOf(1)).to.equal(BOND);
    expect((await escrow.reputation(1)).paid).to.equal(1n);
  });

  it('a false dispute counts as a dispute the seller won', async () => {
    const { escrow, buyer, payee } = ctx;
    await escrow.connect(payee).postBond(2, BOND);
    const v = await claimed(ctx, { serviceId: 2n }, { deliveredValue: 108320 + 50 }); // exactly at tolerance
    await expect(escrow.dispute(v.callId, await signCall(ctx, buyer, 'Dispute', v.callId))).to.not.emit(escrow, 'Slashed');
    const r = await escrow.reputation(2);
    expect([r.paid, r.disputesWon, r.disputesLost]).to.deep.equal([1n, 1n, 0n]);
    expect(await escrow.bondOf(2)).to.equal(BOND);
  });

  it('a slash takes only what is left of the bond; with no bond the refund still happens', async () => {
    const { escrow, usd, buyer, payee, seller } = ctx;
    await escrow.connect(payee).postBond(1, PRICE / 2n);
    const a = await opened(ctx);
    await expect(escrow.reportFailure(a.callId, await signCall(ctx, seller, 'Failure', a.callId)))
      .to.emit(escrow, 'Slashed')
      .withArgs(a.callId, 1n, buyer.address, PRICE / 2n, 0n);
    const before = await escrow.balanceOf(buyer, usd);
    const b = await opened(ctx);
    await expect(escrow.reportFailure(b.callId, await signCall(ctx, seller, 'Failure', b.callId))).to.not.emit(escrow, 'Slashed');
    expect(await escrow.balanceOf(buyer, usd)).to.equal(before); // refunded, nothing extra
    const r = await escrow.reputation(1);
    expect([r.refunded, r.slashed]).to.deep.equal([2n, PRICE / 2n]);
    await conserved(ctx);
  });

  it('only the payee withdraws, only after the delay, and the bond stays slashable meanwhile', async () => {
    const { escrow, usd, payee, other, seller } = ctx;
    await escrow.connect(payee).postBond(1, BOND);
    await expect(escrow.connect(other).requestBondWithdraw(1, BOND)).to.be.revertedWithCustomError(escrow, 'NotPayee');
    await expect(escrow.connect(payee).requestBondWithdraw(1, BOND + 1n)).to.be.revertedWithCustomError(escrow, 'InvalidParam');
    await escrow.connect(payee).requestBondWithdraw(1, BOND);
    await expect(escrow.connect(payee).executeBondWithdraw(1)).to.be.revertedWithCustomError(escrow, 'WithdrawLocked');

    const v = await opened(ctx);
    await escrow.reportFailure(v.callId, await signCall(ctx, seller, 'Failure', v.callId)); // slashed during the delay

    await warp(15 * 60 + 1);
    await expect(escrow.connect(other).executeBondWithdraw(1)).to.be.revertedWithCustomError(escrow, 'NotPayee');
    const before = await usd.balanceOf(payee);
    await expect(escrow.connect(payee).executeBondWithdraw(1))
      .to.emit(escrow, 'BondWithdrawn')
      .withArgs(1n, payee.address, BOND - PRICE, 0n);
    expect(await usd.balanceOf(payee)).to.equal(before + BOND - PRICE);
    expect(await escrow.bonded(usd)).to.equal(0n);
    await expect(escrow.connect(payee).executeBondWithdraw(1)).to.be.revertedWithCustomError(escrow, 'NothingPending');
    await conserved(ctx);
  });
});
