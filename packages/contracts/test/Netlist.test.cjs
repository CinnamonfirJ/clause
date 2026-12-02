/**
 * NetlistProcessor: the Clause NAND netlists evaluated gate by gate on-chain.
 * "Local sim must equal on-chain eval for every one" (PRD §4): every vector, through ClauseEscrow.previewVerdict.
 */
const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const { ethers } = require('hardhat');
const { deployFixture } = require('./helpers.cjs');
const { loadNetlist } = require('../scripts/netlist-lib.cjs');

const VECTORS = path.join(__dirname, '..', '..', 'core', 'vectors', 'vectors.json');

describe('NetlistProcessor (real circuit)', function () {
  it('circuit IDs are content addresses and registration is idempotent', async () => {
    const { proc, circuits } = await deployFixture({ netlist: true });
    for (const t of ['E', 'B']) {
      const n = loadNetlist(t);
      expect(circuits[t]).to.equal(BigInt(ethers.solidityPackedKeccak256(['bytes', 'uint32'], [n.gates, n.output])));
      expect(await proc.register.staticCall(n.gates, n.output, 'again')).to.equal(circuits[t]);
      const [gates, output] = await proc.netlistOf(circuits[t]);
      expect(gates).to.equal(n.gates);
      expect(output).to.equal(n.output);
      expect((await proc.circuit(circuits[t])).gates).to.equal(n.count);
    }
  });

  it('refuses a gate that reads a wire not yet computed', async () => {
    const proc = await (await ethers.getContractFactory('NetlistProcessor')).deploy();
    // gate 0 reads wire 330 = itself
    await expect(proc.register('0x014a0000', 330, 'bad')).to.be.revertedWithCustomError(proc, 'NotTopological');
    await expect(proc.eval(123, '0x' + '00'.repeat(41))).to.be.revertedWithCustomError(proc, 'UnknownCircuit');
  });

  it('every vector: reference model == on-chain gates (via the escrow)', async function () {
    if (!fs.existsSync(VECTORS)) this.skip();
    const { vectors } = JSON.parse(fs.readFileSync(VECTORS, 'utf8'));
    const { escrow, proc, circuits } = await deployFixture({ netlist: true });
    const mismatches = [];
    for (const v of vectors) {
      const got = Number(await escrow.previewVerdict(v.template === 'E' ? 1 : 2, v.input));
      if (got !== v.expect) mismatches.push({ ...v, got });
    }
    const gasE = await proc.eval.estimateGas(circuits.E, vectors[0].input);
    const gasB = await proc.eval.estimateGas(circuits.B, vectors[0].input);
    console.log(`      ${vectors.length} vectors on-chain · eval gas: E ${gasE} · B ${gasB} (incl. 21k base)`);
    expect(mismatches, JSON.stringify(mismatches.slice(0, 3))).to.have.length(0);
  });
});
