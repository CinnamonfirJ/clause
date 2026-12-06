/**
 * Tape out the Clause rule circuits (TAP-02 netlists) on a TapeOut processor on X Layer.
 *
 * DRY RUN BY DEFAULT — it only simulates (eth_call) and prints what the processor requires.
 * It sends transactions ONLY with TAPEOUT_SEND=yes. Taping out costs real OKB (the processor's TAPEOUT_FEE)
 * and burns one transistor token (ERC-1155 id 0) per gate: Template E 984, Template B 1,566.
 *
 *   # simulate against the processor you will use (yours from the TapeOut factory, or an existing one)
 *   TAPEOUT_PROCESSOR=0x… npx hardhat run scripts/tapeout.cjs --network xlayer
 *
 *   # actually tape out (DEPLOYER_PRIVATE_KEY must hold OKB + transistor tokens)
 *   TAPEOUT_PROCESSOR=0x… TAPEOUT_SEND=yes npx hardhat run scripts/tapeout.cjs --network xlayer
 *
 * Writes deployments/tapeout-<network>.json with the circuit ids, and prints the env lines for deploy.cjs:
 *   PROCESSOR_ADDRESS=… CIRCUIT_ID_E=… CIRCUIT_ID_B=…
 * After taping out, run scripts/verify-processor.cjs to check all 10,008 vectors against the live circuits.
 */
const fs = require('fs');
const path = require('path');
const hre = require('hardhat');
const { ethers } = hre;
const { loadTap02 } = require('./netlist-lib.cjs');

const ABI = [
  'function tapeout(bytes netlist, uint32 nIn, uint32 nOut) payable returns (uint256 id)',
  'function TAPEOUT_FEE() view returns (uint256)',
  'function circuitInfo(uint256 id) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)',
  'function netlist(uint256 id) view returns (bytes)',
  'function eval(uint256 id, bytes inputs) view returns (bytes)',
  'error ERC1155InsufficientBalance(address sender, uint256 balance, uint256 needed, uint256 tokenId)',
];

async function main() {
  const processor = process.env.TAPEOUT_PROCESSOR;
  if (!processor) throw new Error('set TAPEOUT_PROCESSOR to the TapeOut processor contract you will tape out on');
  const send = process.env.TAPEOUT_SEND === 'yes';
  const [signer] = await ethers.getSigners();
  const from = signer ? signer.address : '0x000000000000000000000000000000000000dEaD';
  const { chainId } = await ethers.provider.getNetwork();
  const proc = new ethers.Contract(processor, ABI, signer ?? ethers.provider);
  if ((await ethers.provider.getCode(processor)) === '0x') throw new Error(`no contract at ${processor}`);
  const fee = await proc.TAPEOUT_FEE().catch(() => 0n);
  console.log(`processor ${processor} · chain ${chainId} · from ${from} · fee ${ethers.formatEther(fee)} native per tape-out · ${send ? 'SENDING' : 'dry run'}`);

  const out = { network: hre.network.name, chainId: Number(chainId), processor, tapedOutAt: new Date().toISOString(), circuits: {} };
  for (const t of ['E', 'B']) {
    const n = loadTap02(t);
    let id;
    try {
      id = await proc.tapeout.staticCall(n.netlist, n.nIn, n.nOut, { value: fee, from });
      console.log(`Template ${t}: ${n.records} NAND records, keccak ${n.keccak256} → simulation OK, would get circuit id ${id}`);
    } catch (e) {
      const parsed = e.revert ?? (e.data ? proc.interface.parseError(e.data) : null);
      if (parsed && parsed.name === 'ERC1155InsufficientBalance') {
        const [, balance, needed, tokenId] = parsed.args;
        console.log(`Template ${t}: netlist accepted; needs ${needed} transistor tokens (ERC-1155 id ${tokenId}), ${from} holds ${balance}. Fee ${ethers.formatEther(fee)}.`);
      } else {
        console.log(`Template ${t}: simulation reverted: ${e.shortMessage ?? e.message}`);
      }
      continue;
    }
    if (!send) continue;
    const tx = await proc.tapeout(n.netlist, n.nIn, n.nOut, { value: fee });
    const rc = await tx.wait();
    const onchain = await proc.netlist(id);
    if (ethers.keccak256(onchain) !== n.keccak256) throw new Error(`Template ${t}: on-chain netlist hash differs from the local file`);
    out.circuits[t] = { id: id.toString(), tx: rc.hash, keccak256: n.keccak256, records: n.records };
    console.log(`Template ${t}: taped out as circuit ${id} (tx ${rc.hash})`);
  }

  if (send && out.circuits.E && out.circuits.B) {
    const file = path.join(__dirname, '..', 'deployments', `tapeout-${hre.network.name}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out, null, 2));
    console.log(`wrote ${file}\n\nPROCESSOR_ADDRESS=${processor}\nCIRCUIT_ID_E=${out.circuits.E.id}\nCIRCUIT_ID_B=${out.circuits.B.id}`);
  } else if (!send) {
    console.log('\nNothing was sent. Re-run with TAPEOUT_SEND=yes once the deployer holds the fee and the transistor tokens.');
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
