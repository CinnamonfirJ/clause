/**
 * TAP-02 (TapeOut) compatibility:
 *   1. Tap02Processor runs the Clause TAP-02 netlists (packages/core/netlists/*.tap02.hex) and, through
 *      ClauseEscrow.previewVerdict, agrees with the reference model on every vector.
 *   2. Tap02Processor reproduces REAL outputs of the live TapeOut processor on X Layer for a circuit copied
 *      from chain (packages/core/fixtures/tapeout-196-*-circuit-*.json, captured by `npm run tap02:live -- --save`).
 *   3. ClauseEscrow reads the TAP-02 `bytes` return defensively: malformed / hostile answers fail closed.
 */
const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const { ethers } = require('hardhat');
const { deployFixture, makeVoucher, makeAttestation, SKIP, PRICE, GRACE } = require('./helpers.cjs');
const { loadTap02 } = require('../scripts/netlist-lib.cjs');

const VECTORS = path.join(__dirname, '..', '..', 'core', 'vectors', 'vectors.json');
const FIXTURES = path.join(__dirname, '..', '..', 'core', 'fixtures');

async function skipReasonOf(tx, escrow) {
  const rc = await tx.wait();
  for (const l of rc.logs) {
    try {
      const p = escrow.interface.parseLog(l);
      if (p && p.name === 'Skipped') return Number(p.args.reason);
    } catch {
      /* other contract */
    }
  }
  return SKIP.None;
}

describe('TAP-02 processor compatibility', function () {
  it('tapes out the Clause TAP-02 netlists with sequential ids; circuitInfo/netlist read back exactly', async () => {
    const proc = await (await ethers.getContractFactory('Tap02Processor')).deploy();
    for (const [t, expectedId] of [['E', 1n], ['B', 2n]]) {
      const n = loadTap02(t);
      const id = await proc.tapeout.staticCall(n.netlist, n.nIn, n.nOut);
      await expect(proc.tapeout(n.netlist, n.nIn, n.nOut)).to.emit(proc, 'TapedOut').withArgs(id, anyAddress(), n.nIn, n.nOut, n.records, n.keccak256);
      expect(id).to.equal(expectedId);
      const [nIn, nOut, nState, gates] = await proc.circuitInfo(id);
      expect([nIn, nOut, nState, gates].map(Number)).to.deep.equal([n.nIn, n.nOut, 0, n.records]);
      expect(await proc.netlist(id)).to.equal(n.netlist);
    }
    expect(await proc.nextId()).to.equal(3n);
  });

  it('refuses LATCH/REF records, forward references, a fee and bad pin counts', async () => {
    const proc = await (await ethers.getContractFactory('Tap02Processor')).deploy();
    await expect(proc.tapeout('0x01000002000000', 1, 1)).to.be.revertedWithCustomError(proc, 'OnlyNand');
    await expect(proc.tapeout('0x00000003000002', 1, 1)).to.be.revertedWithCustomError(proc, 'NotTopological');
    await expect(proc.tapeout('0x000000', 1, 1)).to.be.revertedWithCustomError(proc, 'BadNetlist');
    await expect(proc.tapeout('0x00000002000002', 1, 2)).to.be.revertedWithCustomError(proc, 'BadPins');
    await expect(proc.tapeout('0x00000002000002', 1, 1, { value: 1 })).to.be.revertedWithCustomError(proc, 'FeeNotAccepted');
    await expect(proc.eval(9, '0x00')).to.be.revertedWithCustomError(proc, 'NoCircuit');
  });

  it('every vector: reference model == TAP-02 gates on-chain (through the escrow)', async function () {
    if (!fs.existsSync(VECTORS)) this.skip();
    const { vectors } = JSON.parse(fs.readFileSync(VECTORS, 'utf8'));
    const { escrow, proc, circuits } = await deployFixture({ tap02: true });
    const mismatches = [];
    for (const v of vectors) {
      const got = Number(await escrow.previewVerdict(v.template === 'E' ? 1 : 2, v.input));
      if (got !== v.expect) mismatches.push({ ...v, got });
    }
    const gasE = await proc.eval.estimateGas(circuits.E, vectors[0].input);
    const gasB = await proc.eval.estimateGas(circuits.B, vectors[0].input);
    console.log(`      ${vectors.length} vectors via Tap02Processor · eval gas: E ${gasE} · B ${gasB} (incl. 21k base)`);
    expect(mismatches, JSON.stringify(mismatches.slice(0, 3))).to.have.length(0);
  });

  it('reproduces the LIVE TapeOut processor on X Layer for a circuit copied from chain', async function () {
    const files = fs.existsSync(FIXTURES) ? fs.readdirSync(FIXTURES).filter((f) => /^tapeout-.*\.json$/.test(f)) : [];
    if (!files.length) this.skip();
    const proc = await (await ethers.getContractFactory('Tap02Processor')).deploy();
    let compared = 0;
    for (const f of files) {
      const fx = JSON.parse(fs.readFileSync(path.join(FIXTURES, f), 'utf8'));
      const id = await proc.tapeout.staticCall(fx.netlist, fx.nIn, fx.nOut);
      await (await proc.tapeout(fx.netlist, fx.nIn, fx.nOut)).wait();
      expect(ethers.keccak256(await proc.netlist(id))).to.equal(fx.netlistKeccak);
      for (const o of fx.observed) {
        expect(await proc.eval(id, o.input), `${f} input ${o.input}`).to.equal(o.output);
        compared++;
      }
    }
    console.log(`      ${compared} live X Layer outputs reproduced by Tap02Processor`);
  });

  describe('ClauseEscrow reads the TAP-02 return defensively', () => {
    let ctx;
    let bad;
    beforeEach(async () => {
      ctx = await deployFixture();
      bad = await (await ethers.getContractFactory('BadProcessor')).deploy();
      for (let mode = 1; mode <= 7; mode++) {
        await ctx.escrow.registerService(bad, mode, ctx.payee, ctx.seller, ctx.gateway, ctx.usd, PRICE, GRACE); // service id 3 + mode
      }
    });
    const service = (mode) => BigInt(3 + mode);

    for (const [mode, what] of [[1, 'a revert'], [2, 'an empty return'], [3, 'a pre-TAP-02 uint8 word'], [4, 'zero-length bytes'], [5, 'an out-of-range offset']]) {
      it(`${what} → ProcessorCallFailed, no funds move`, async () => {
        const { escrow, usd, buyer } = ctx;
        const { voucher } = await makeVoucher(ctx, { serviceId: service(mode) });
        const att = await makeAttestation(ctx, voucher);
        expect(await skipReasonOf(await escrow.settleBatch([voucher], [att]), escrow)).to.equal(SKIP.ProcessorCallFailed);
        expect(await escrow.balanceOf(buyer, usd)).to.equal(1_000_000n);
        await expect(escrow.previewVerdict(service(mode), '0x' + '00'.repeat(41))).to.be.revertedWithCustomError(escrow, 'ProcessorCallFailed');
      });
    }

    it('reads output 0 from the LSB: 0x03 pays, 0xfe refunds', async () => {
      const { escrow } = ctx;
      expect(await escrow.previewVerdict(service(6), '0x' + '00'.repeat(41))).to.equal(1);
      expect(await escrow.previewVerdict(service(7), '0x' + '00'.repeat(41))).to.equal(0);
      const a = await makeVoucher(ctx, { serviceId: service(6) });
      await expect(escrow.settleBatch([a.voucher], [await makeAttestation(ctx, a.voucher)])).to.emit(escrow, 'Paid');
      const b = await makeVoucher(ctx, { serviceId: service(7) });
      await expect(escrow.settleBatch([b.voucher], [await makeAttestation(ctx, b.voucher)])).to.emit(escrow, 'Refunded');
    });
  });
});

function anyAddress() {
  return (v) => ethers.isAddress(v);
}
