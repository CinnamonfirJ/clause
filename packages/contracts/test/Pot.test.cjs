/**
 * The pot flow — Clause's four decision rules, on the real NAND circuit (NetlistProcessor):
 *   1. seller admits failure            → instant refund
 *   2. buyer confirms                   → instant pay
 *   3. seller claims success, buyer disputes and the circuit finds the data broke the terms → refund
 *   4. buyer silent                     → seller paid after the dispute window
 */
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { deployFixture, makeVoucher, makeAttestation, signCall, expectedInput, PRICE, FEE_BPS, DISPUTE_WINDOW, SKIP } = require('./helpers.cjs');

const STATUS = { Unused: 0, Paid: 1, Refunded: 2, Reclaimed: 3, Open: 4, Claimed: 5 };
const RES = { SellerFailed: 1, GatewayFailed: 2, BuyerConfirmed: 3, DisputeRefunded: 4, DisputeRejected: 5, WindowElapsed: 6, Unreported: 7 };
const FEE = (PRICE * BigInt(FEE_BPS)) / 10_000n;

async function warp(seconds) {
  await network.provider.send('evm_increaseTime', [seconds]);
  await network.provider.send('evm_mine');
}

async function opened(ctx, overrides = {}) {
  const { voucher, body } = await makeVoucher(ctx, overrides);
  await ctx.escrow.connect(ctx.other).open(voucher);
  return { voucher, body };
}

async function claimed(ctx, voucherOverrides = {}, attOverrides = {}) {
  const { voucher } = await opened(ctx, voucherOverrides);
  const att = await makeAttestation(ctx, voucher, attOverrides);
  await ctx.escrow.connect(ctx.other).claim(att);
  return { voucher, att };
}

async function conserved(ctx) {
  const { escrow, usd, buyer, payee, treasury } = ctx;
  let sum = 0n;
  for (const a of [buyer, payee, treasury]) sum += await escrow.balanceOf(a, usd);
  expect(sum + (await escrow.locked(usd))).to.equal(await escrow.totalBalance(usd));
  expect(await escrow.totalBalance(usd)).to.be.lte(await usd.balanceOf(escrow));
}

describe('ClauseEscrow pot flow (real circuit)', function () {
  let ctx;
  beforeEach(async () => {
    ctx = await deployFixture({ netlist: true });
  });

  describe('1 · open: the buyer pays into the pot', () => {
    it('locks exactly the price and records the terms', async () => {
      const { escrow, usd, buyer } = ctx;
      const before = await escrow.balanceOf(buyer, usd);
      const { voucher } = await makeVoucher(ctx);
      await expect(escrow.connect(ctx.other).open(voucher))
        .to.emit(escrow, 'PotOpened')
        .withArgs(voucher.callId, 1n, buyer.address, PRICE, voucher.expiry);
      expect(await escrow.balanceOf(buyer, usd)).to.equal(before - PRICE);
      expect(await escrow.locked(usd)).to.equal(PRICE);
      expect(await escrow.callStatus(voucher.callId)).to.equal(STATUS.Open);
      const p = await escrow.getPot(voucher.callId);
      expect(p.buyer).to.equal(buyer.address);
      expect(p.sealedHash).to.equal(voucher.sealedHash);
      expect(p.deadline).to.equal(voucher.deadline);
      await conserved(ctx);
    });

    it('rejects a forged voucher, a reused callId, an expired voucher and an unfunded buyer', async () => {
      const { escrow, other } = ctx;
      const { voucher: forged } = await makeVoucher(ctx, { signer: other });
      await expect(escrow.open(forged)).to.be.revertedWithCustomError(escrow, 'BadVoucherSig');

      const { voucher } = await opened(ctx);
      await expect(escrow.open(voucher)).to.be.revertedWithCustomError(escrow, 'AlreadyResolved');

      const { voucher: old } = await makeVoucher(ctx);
      await warp(200);
      await expect(escrow.open(old)).to.be.revertedWithCustomError(escrow, 'VoucherExpired');

      const { voucher: poor } = await makeVoucher(ctx, { buyer: other.address, signer: other });
      await expect(escrow.open(poor)).to.be.revertedWithCustomError(escrow, 'InsufficientBalance');
    });

    it('locked funds cannot be withdrawn, and settleBatch/reclaim cannot touch a pot', async () => {
      const { escrow, usd, buyer } = ctx;
      const { voucher } = await opened(ctx);
      const free = await escrow.balanceOf(buyer, usd);
      await expect(escrow.connect(buyer).requestWithdraw(usd, free + 1n)).to.be.revertedWithCustomError(escrow, 'InsufficientBalance');
      const att = await makeAttestation(ctx, voucher);
      await expect(escrow.settleBatch([voucher], [att])).to.emit(escrow, 'Skipped').withArgs(voucher.callId, SKIP.CallAlreadyResolved);
      await warp(200);
      await expect(escrow.reclaim(voucher.callId, voucher)).to.be.revertedWithCustomError(escrow, 'AlreadyResolved');
    });
  });

  describe('rule 1 · seller admits failure → instant refund', () => {
    it('a seller-signed Failure refunds in the same transaction', async () => {
      const { escrow, usd, buyer, seller, other } = ctx;
      const before = await escrow.balanceOf(buyer, usd);
      const { voucher } = await opened(ctx);
      const sig = await signCall(ctx, seller, 'Failure', voucher.callId);
      await expect(escrow.connect(other).reportFailure(voucher.callId, sig))
        .to.emit(escrow, 'Refunded')
        .withArgs(voucher.callId, 1n, buyer.address, PRICE)
        .and.to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.SellerFailed);
      expect(await escrow.balanceOf(buyer, usd)).to.equal(before);
      expect(await escrow.callStatus(voucher.callId)).to.equal(STATUS.Refunded);
      await conserved(ctx);
    });

    it('the seller can still admit failure after claiming success', async () => {
      const { escrow, seller } = ctx;
      const { voucher } = await claimed(ctx);
      await expect(escrow.reportFailure(voucher.callId, await signCall(ctx, seller, 'Failure', voucher.callId)))
        .to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.SellerFailed);
    });

    it('the gateway may attest failure only before a claim (seller never answered); nobody else may', async () => {
      const { escrow, gateway, other } = ctx;
      const a = await opened(ctx);
      await expect(escrow.reportFailure(a.voucher.callId, await signCall(ctx, gateway, 'Failure', a.voucher.callId)))
        .to.emit(escrow, 'Resolved')
        .withArgs(a.voucher.callId, RES.GatewayFailed);

      const b = await claimed(ctx);
      await expect(escrow.reportFailure(b.voucher.callId, await signCall(ctx, gateway, 'Failure', b.voucher.callId))).to.be.revertedWithCustomError(escrow, 'BadSig');
      const c = await opened(ctx);
      await expect(escrow.reportFailure(c.voucher.callId, await signCall(ctx, other, 'Failure', c.voucher.callId))).to.be.revertedWithCustomError(escrow, 'BadSig');
    });
  });

  describe('rule 2 · buyer confirms → instant pay', () => {
    it('a buyer-signed Confirm, relayed by anyone, pays the seller minus the fee', async () => {
      const { escrow, usd, payee, treasury, buyer, other } = ctx;
      const { voucher } = await claimed(ctx);
      await expect(escrow.connect(other).confirm(voucher.callId, await signCall(ctx, buyer, 'Confirm', voucher.callId)))
        .to.emit(escrow, 'Paid')
        .withArgs(voucher.callId, 1n, payee.address, PRICE - FEE, FEE)
        .and.to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.BuyerConfirmed);
      expect(await escrow.balanceOf(payee, usd)).to.equal(PRICE - FEE);
      expect(await escrow.balanceOf(treasury, usd)).to.equal(FEE);
      expect(await escrow.locked(usd)).to.equal(0n);
      await conserved(ctx);
    });

    it('the buyer can confirm with its own transaction and no signature', async () => {
      const { escrow, buyer } = ctx;
      const { voucher } = await claimed(ctx);
      await expect(escrow.connect(buyer).confirm(voucher.callId, '0x')).to.emit(escrow, 'Resolved').withArgs(voucher.callId, RES.BuyerConfirmed);
    });

    it('only the buyer can confirm', async () => {
      const { escrow, seller, other } = ctx;
      const { voucher } = await claimed(ctx);
      await expect(escrow.connect(other).confirm(voucher.callId, '0x')).to.be.revertedWithCustomError(escrow, 'BadSig');
      await expect(escrow.confirm(voucher.callId, await signCall(ctx, seller, 'Confirm', voucher.callId))).to.be.revertedWithCustomError(escrow, 'BadSig');
    });
  });

  describe('rule 3 · seller claims success, buyer proves the data broke the terms → refund', () => {
    it('Template B: a delivered value outside the tolerance is refunded by the circuit', async () => {
      const { escrow, usd, buyer } = ctx;
      const before = await escrow.balanceOf(buyer, usd);
      const { voucher, att } = await claimed(ctx, { serviceId: 2n }, { deliveredValue: 108320 + 51 }); // tolerance 50
      const sig = await signCall(ctx, buyer, 'Dispute', voucher.callId);
      const input = expectedInput(voucher, att);
      await expect(escrow.connect(ctx.other).dispute(voucher.callId, sig))
        .to.emit(escrow, 'Disputed')
        .and.to.emit(escrow, 'Adjudicated')
        .withArgs(voucher.callId, ctx.circuits.B, 0, input)
        .and.to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.DisputeRefunded);
      expect(await escrow.balanceOf(buyer, usd)).to.equal(before);
      await conserved(ctx);
    });

    it('Template E: bytes that differ from the sealed quote are refunded', async () => {
      const { escrow, buyer } = ctx;
      const { voucher } = await claimed(ctx, {}, { responseHash: '0x1111111111111111' });
      await expect(escrow.dispute(voucher.callId, await signCall(ctx, buyer, 'Dispute', voucher.callId)))
        .to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.DisputeRefunded);
    });

    it('a delivery after deadline + grace is refunded', async () => {
      const { escrow, buyer } = ctx;
      const { voucher } = await opened(ctx);
      await warp(40); // deadline is +30, grace 5
      const att = await makeAttestation(ctx, voucher);
      await escrow.claim(att);
      await expect(escrow.dispute(voucher.callId, await signCall(ctx, buyer, 'Dispute', voucher.callId)))
        .to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.DisputeRefunded);
    });

    it('a false dispute of good data loses: the circuit pays the seller', async () => {
      const { escrow, buyer, payee, usd } = ctx;
      const { voucher, att } = await claimed(ctx, { serviceId: 2n }, { deliveredValue: 108320 + 50 }); // exactly at tolerance
      await expect(escrow.dispute(voucher.callId, await signCall(ctx, buyer, 'Dispute', voucher.callId)))
        .to.emit(escrow, 'Adjudicated')
        .withArgs(voucher.callId, ctx.circuits.B, 1, expectedInput(voucher, att))
        .and.to.emit(escrow, 'Resolved')
        .withArgs(voucher.callId, RES.DisputeRejected);
      expect(await escrow.callStatus(voucher.callId)).to.equal(STATUS.Paid);
      expect(await escrow.balanceOf(payee, usd)).to.equal(PRICE - FEE);
    });

    it('only the buyer may dispute, only a claimed pot, only inside the window', async () => {
      const { escrow, buyer, other } = ctx;
      const a = await opened(ctx);
      await expect(escrow.dispute(a.voucher.callId, await signCall(ctx, buyer, 'Dispute', a.voucher.callId))).to.be.revertedWithCustomError(escrow, 'NotClaimed');
      const b = await claimed(ctx);
      await expect(escrow.dispute(b.voucher.callId, await signCall(ctx, other, 'Dispute', b.voucher.callId))).to.be.revertedWithCustomError(escrow, 'BadSig');
      await warp(DISPUTE_WINDOW + 1);
      await expect(escrow.dispute(b.voucher.callId, await signCall(ctx, buyer, 'Dispute', b.voucher.callId))).to.be.revertedWithCustomError(escrow, 'DisputeWindowClosed');
    });
  });

  describe('rule 4 · buyer silent → seller paid after the timer', () => {
    it('finalize pays only once the dispute window has passed; anyone can call it', async () => {
      const { escrow, payee, usd, other } = ctx;
      const { voucher } = await claimed(ctx);
      expect((await escrow.getPot(voucher.callId)).disputeUntil).to.be.gt(0);
      await expect(escrow.connect(other).finalize(voucher.callId)).to.be.revertedWithCustomError(escrow, 'NotFinalizable');
      await warp(DISPUTE_WINDOW + 1);
      await expect(escrow.connect(other).finalize(voucher.callId)).to.emit(escrow, 'Resolved').withArgs(voucher.callId, RES.WindowElapsed);
      expect(await escrow.balanceOf(payee, usd)).to.equal(PRICE - FEE);
      await expect(escrow.finalize(voucher.callId)).to.be.revertedWithCustomError(escrow, 'NotFinalizable');
      await conserved(ctx);
    });

    it('a pot nobody reported on refunds after the voucher expiry', async () => {
      const { escrow, usd, buyer } = ctx;
      const before = await escrow.balanceOf(buyer, usd);
      const { voucher } = await opened(ctx);
      await expect(escrow.finalize(voucher.callId)).to.be.revertedWithCustomError(escrow, 'NotFinalizable');
      await warp(121);
      await expect(escrow.finalize(voucher.callId)).to.emit(escrow, 'Resolved').withArgs(voucher.callId, RES.Unreported);
      expect(await escrow.balanceOf(buyer, usd)).to.equal(before);
    });

    it('finalizeMany resolves what is due and skips the rest', async () => {
      const { escrow } = ctx;
      const due = await claimed(ctx);
      await warp(DISPUTE_WINDOW + 1);
      const fresh = await claimed(ctx);
      const n = await escrow.finalizeMany.staticCall([due.voucher.callId, fresh.voucher.callId]);
      expect(n).to.equal(1n);
      await escrow.finalizeMany([due.voucher.callId, fresh.voucher.callId]);
      expect(await escrow.callStatus(due.voucher.callId)).to.equal(STATUS.Paid);
      expect(await escrow.callStatus(fresh.voucher.callId)).to.equal(STATUS.Claimed);
    });
  });

  describe('claim: the seller receipt must be real', () => {
    it('rejects a wrong seller, a wrong gateway, statusOK = false, a skewed send time and a second claim', async () => {
      const { escrow, other } = ctx;
      const { voucher } = await opened(ctx);
      await expect(escrow.claim(await makeAttestation(ctx, voucher, { sellerSigner: other }))).to.be.revertedWithCustomError(escrow, 'BadReceipt').withArgs(SKIP.BadSellerSig);
      await expect(escrow.claim(await makeAttestation(ctx, voucher, { gatewaySigner: other }))).to.be.revertedWithCustomError(escrow, 'BadReceipt').withArgs(SKIP.BadGatewaySig);
      await expect(escrow.claim(await makeAttestation(ctx, voucher, { statusOK: false }))).to.be.revertedWithCustomError(escrow, 'BadReceipt').withArgs(SKIP.BadFailureAttestation);
      const t = (await ethers.provider.getBlock('latest')).timestamp;
      await expect(escrow.claim(await makeAttestation(ctx, voucher, { arrival: t, sentAt: t - 30 }))).to.be.revertedWithCustomError(escrow, 'BadReceipt').withArgs(SKIP.ArrivalOutOfBounds);
      await escrow.claim(await makeAttestation(ctx, voucher));
      await expect(escrow.claim(await makeAttestation(ctx, voucher))).to.be.revertedWithCustomError(escrow, 'NotOpen');
    });

    it('rejects a claim after the voucher expired', async () => {
      const { escrow } = ctx;
      const { voucher } = await opened(ctx);
      await warp(121);
      await expect(escrow.claim(await makeAttestation(ctx, voucher))).to.be.revertedWithCustomError(escrow, 'VoucherExpired');
    });
  });
});
