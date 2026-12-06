/**
 * Deploy Clause: a circuit processor + ClauseEscrow, then register the two FX services.
 *
 * Processor (in order of precedence):
 *   PROCESSOR_ADDRESS + CIRCUIT_ID_E/B   a TapeOut processor where the TAP-02 netlists were taped out
 *                                        (scripts/tapeout.cjs) — processorKind "tapeout"
 *   PROCESSOR_KIND=netlist               NetlistProcessor (Clause's own gate format)
 *   default                              Tap02Processor: Clause's NAND-only implementation of the TAP-02 ABI,
 *                                        running the same netlist bytes TapeOut takes — processorKind "tap02-local"
 *
 * Local (chainId 31337) — zero config:
 *   MockUSD test token, Tap02Processor with the Clause TAP-02 netlists, ClauseEscrow, two services.
 *   Hardhat's public test accounts: #1 treasury · #2 gateway · #3 seller signer · #4 seller payee · #5 funder
 *
 * X Layer testnet (1952) / mainnet (196): DEPLOYER_PRIVATE_KEY (funded with OKB for gas) plus
 *   GATEWAY_ADDRESS, SELLER_SIGNER, SELLER_PAYEE, TREASURY_ADDRESS   (defaults: the deployer)
 *   TOKEN_ADDRESS        a stablecoin; or DEPLOY_TEST_TOKEN=true on testnet to deploy MockUSD
 *   PROCESSOR_ADDRESS + CIRCUIT_ID_E + CIRCUIT_ID_B   optional: a TapeOut processor instead of NetlistProcessor
 *   DISPUTE_WINDOW (s, default 900 public / 60 local), FEE_BPS (100), PRICE (10000 = 0.01), GRACE (5)
 */
const fs = require('fs');
const path = require('path');
const hre = require('hardhat');
const { ethers } = hre;
const { registerNetlists, tapeoutNetlists, loadTap02 } = require('./netlist-lib.cjs');

function env(name, fallback) {
  const v = process.env[name];
  if (v) return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing env ${name} (see docs/DEPLOY.md)`);
}

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  const local = chainId === 31337n;
  const signers = await ethers.getSigners();
  if (!signers.length) throw new Error('no deployer: set DEPLOYER_PRIVATE_KEY');
  const deployer = signers[0];
  const out = { network: hre.network.name, chainId: Number(chainId), deployedAt: new Date().toISOString(), deployer: deployer.address };

  const feeBps = Number(process.env.FEE_BPS ?? 100);
  const price = BigInt(process.env.PRICE ?? 10_000); // 0.01 at 6 decimals
  const grace = Number(process.env.GRACE ?? 5);
  const disputeWindow = Number(process.env.DISPUTE_WINDOW ?? (local ? 60 : 900));

  let token, treasury, gateway, sellerSigner, payee;
  if (local) {
    const [, t, g, s, p, funder] = signers;
    const usd = await (await ethers.getContractFactory('MockUSD')).deploy();
    await usd.waitForDeployment();
    token = await usd.getAddress();
    treasury = t.address;
    gateway = g.address;
    sellerSigner = s.address;
    payee = p.address;
    await (await usd.mint(funder.address, 1_000_000n * 10n ** 6n)).wait();
    out.demoFunder = funder.address;
    out.testToken = true;
  } else {
    if (process.env.DEPLOY_TEST_TOKEN === 'true') {
      if (chainId === 196n) throw new Error('refusing to deploy a test token on X Layer mainnet — set TOKEN_ADDRESS');
      const usd = await (await ethers.getContractFactory('MockUSD')).deploy();
      await usd.waitForDeployment();
      token = await usd.getAddress();
      const funder = env('DEMO_FUNDER_ADDRESS', deployer.address);
      await (await usd.mint(funder, 1_000_000n * 10n ** 6n)).wait();
      out.demoFunder = funder;
      out.testToken = true;
      console.log(`MockUSD test token ${token} (1,000,000 minted to ${funder})`);
    } else {
      token = env('TOKEN_ADDRESS');
      out.testToken = false;
    }
    treasury = env('TREASURY_ADDRESS', deployer.address);
    gateway = env('GATEWAY_ADDRESS', deployer.address);
    sellerSigner = env('SELLER_SIGNER', deployer.address);
    payee = env('SELLER_PAYEE', deployer.address);
  }

  // The circuits.
  let processor, circuits;
  if (process.env.PROCESSOR_ADDRESS) {
    processor = process.env.PROCESSOR_ADDRESS;
    if ((await ethers.provider.getCode(processor)) === '0x') throw new Error('PROCESSOR_ADDRESS has no code');
    const probe = new ethers.Contract(processor, ['function NOTICE() view returns (string)'], ethers.provider);
    const notice = await probe.NOTICE().catch(() => '');
    if (/DEV MOCK/.test(notice) && !local) throw new Error('refusing to use the DEV MOCK processor on a public network');
    circuits = { E: BigInt(env('CIRCUIT_ID_E')), B: BigInt(env('CIRCUIT_ID_B')) };
    out.processorKind = 'tapeout';
  } else if ((process.env.PROCESSOR_KIND ?? 'tap02') === 'netlist') {
    const np = await (await ethers.getContractFactory('NetlistProcessor')).deploy();
    await np.waitForDeployment();
    processor = await np.getAddress();
    circuits = await registerNetlists(np);
    out.processorKind = 'netlist';
    console.log(`NetlistProcessor ${processor} · circuit E ${circuits.E} · circuit B ${circuits.B}`);
  } else {
    // Default: the Clause TAP-02 processor running the exact netlist bytes a TapeOut processor takes.
    const tp = await (await ethers.getContractFactory('Tap02Processor')).deploy();
    await tp.waitForDeployment();
    processor = await tp.getAddress();
    circuits = await tapeoutNetlists(tp);
    out.processorKind = 'tap02-local';
    out.netlists = { E: loadTap02('E').keccak256, B: loadTap02('B').keccak256 };
    console.log(`Tap02Processor ${processor} (Clause, TAP-02 ABI) · circuit E ${circuits.E} · circuit B ${circuits.B}`);
  }

  const escrow = await (await ethers.getContractFactory('ClauseEscrow')).deploy(treasury, feeBps, disputeWindow);
  await escrow.waitForDeployment();
  const escrowAddress = await escrow.getAddress();
  out.deployBlock = (await escrow.deploymentTransaction().wait()).blockNumber;
  console.log(`ClauseEscrow ${escrowAddress} (treasury ${treasury}, fee ${feeBps} bps, dispute window ${disputeWindow}s)`);

  Object.assign(out, {
    escrow: escrowAddress,
    processor,
    token,
    treasury,
    feeBps,
    disputeWindow,
    circuits: { E: circuits.E.toString(), B: circuits.B.toString() },
  });

  if (local || process.env.REGISTER_DEMO_SERVICES !== 'false') {
    const register = async (circuitId) => {
      const tx = await escrow.registerService(processor, circuitId, payee, sellerSigner, gateway, token, price, grace);
      const rc = await tx.wait();
      const ev = rc.logs.map((l) => { try { return escrow.interface.parseLog(l); } catch { return null; } }).find((l) => l && l.name === 'ServiceRegistered');
      return ev.args.serviceId.toString();
    };
    const sealed = await register(circuits.E);
    const live = await register(circuits.B);
    out.services = { fxSealed: { id: sealed, template: 'E' }, fxLive: { id: live, template: 'B' } };
    Object.assign(out, { gateway, sellerSigner, payee, price: price.toString(), grace });
    console.log(`registered services: E=${sealed} B=${live}`);

    // Seller bond behind each demo service: BOND_AMOUNT base units (default 100 calls' worth with a test token,
    // none with a real token unless set). With a test token the deployer mints it; otherwise it must hold it.
    const bond = BigInt(process.env.BOND_AMOUNT || (out.testToken ? (price * 100n).toString() : '0'));
    if (bond > 0n) {
      const erc20 = await ethers.getContractAt(
        ['function mint(address,uint256)', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)'],
        token,
      );
      if (out.testToken) await (await erc20.mint(deployer.address, bond * 2n)).wait();
      else if ((await erc20.balanceOf(deployer.address)) < bond * 2n) throw new Error(`deployer needs ${bond * 2n} token units to post BOND_AMOUNT on both services`);
      await (await erc20.approve(await escrow.getAddress(), bond * 2n)).wait();
      for (const id of [sealed, live]) await (await escrow.postBond(id, bond)).wait();
      out.bond = bond.toString();
      console.log(`seller bond ${bond} on each service (each failed call slashes up to the price to the buyer)`);
    }
  }

  const dir = path.join(__dirname, '..', 'deployments');
  fs.mkdirSync(dir, { recursive: true });
  const file = process.env.DEPLOYMENT_OUT ? path.resolve(process.env.DEPLOYMENT_OUT) : path.join(dir, `${hre.network.name}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`wrote ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
