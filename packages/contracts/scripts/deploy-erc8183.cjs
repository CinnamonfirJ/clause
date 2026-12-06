/**
 * Deploys the ERC-8183 job escrow (AgenticCommerce) and the PennyHound evaluator next to an existing Clause
 * deployment, then (with --demo) runs two real jobs through them:
 *   job A: the provider delivers exactly what the terms promised → the TAP-02 circuit completes it, provider paid
 *   job B: the provider delivers something else → the circuit rejects it, client refunded + paid from the bond
 *
 *   npx hardhat run scripts/deploy-erc8183.cjs --network xlayerTestnet            (deploy only)
 *   ERC8183_DEMO=1 npx hardhat run scripts/deploy-erc8183.cjs --network xlayerTestnet
 *
 * Reads token / processor / circuit ids / treasury from DEPLOYMENT_FILE (default deployments/<network>.json) and
 * writes the new addresses back into it under `erc8183`. Refuses mainnet unless ALLOW_MAINNET=1.
 */
const fs = require('fs');
const path = require('path');
const { ethers, network } = require('hardhat');

const FEE_BP = Number(process.env.ERC8183_FEE_BP ?? 100);

async function main() {
  if (network.config.chainId === 196 && process.env.ALLOW_MAINNET !== '1') throw new Error('refusing mainnet without ALLOW_MAINNET=1');
  const file = path.resolve(process.cwd(), process.env.DEPLOYMENT_FILE_8183 || `deployments/${network.name}.json`);
  const dep = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [deployer] = await ethers.getSigners();
  const explorer = network.config.chainId === 1952 ? 'https://www.okx.com/web3/explorer/xlayer-test' : 'https://www.okx.com/web3/explorer/xlayer';
  const tx = (h) => `${explorer}/tx/${h}`;
  console.log(`network ${network.name} · deployer ${deployer.address} · ${ethers.formatEther(await ethers.provider.getBalance(deployer))} OKB`);

  let acp, ev;
  if (dep.erc8183?.acp && process.env.ERC8183_REDEPLOY !== '1') {
    acp = await ethers.getContractAt('AgenticCommerce', dep.erc8183.acp);
    ev = await ethers.getContractAt('PennyHoundEvaluator', dep.erc8183.evaluator);
    console.log(`reusing AgenticCommerce ${dep.erc8183.acp} · PennyHoundEvaluator ${dep.erc8183.evaluator}`);
  } else {
    acp = await (await ethers.getContractFactory('AgenticCommerce')).deploy(dep.token, dep.treasury, FEE_BP);
    await acp.waitForDeployment();
    ev = await (await ethers.getContractFactory('PennyHoundEvaluator')).deploy(await acp.getAddress());
    await ev.waitForDeployment();
    dep.erc8183 = {
      acp: await acp.getAddress(),
      evaluator: await ev.getAddress(),
      feeBps: FEE_BP,
      deployedAt: new Date().toISOString(),
      deployBlock: await ethers.provider.getBlockNumber(),
    };
    fs.writeFileSync(file, JSON.stringify(dep, null, 2));
    console.log(`AgenticCommerce     ${dep.erc8183.acp}\nPennyHoundEvaluator ${dep.erc8183.evaluator}`);
  }

  if (process.env.ERC8183_DEMO !== '1') return;
  if (!dep.testToken) throw new Error('the demo mints the payment token, so it only runs on a test-token deployment');

  // A provider wallet derived from the deployer key (reproducible, never printed). It only needs gas for 2 txs per job.
  const provider = new ethers.Wallet(ethers.keccak256(ethers.concat([deployer.privateKey ?? (await deployerKey()), ethers.toUtf8Bytes('erc8183-provider')])), ethers.provider);
  const usd = await ethers.getContractAt('MockUSD', dep.token);
  const budget = BigInt(dep.price || 10000) * 10n; // 0.10
  const bond = budget * 20n;
  const wait = async (p) => (await (await p).wait()).hash;

  const gas = await ethers.provider.getBalance(provider.address);
  if (gas < ethers.parseEther('0.002')) await wait(deployer.sendTransaction({ to: provider.address, value: ethers.parseEther('0.003') }));
  await wait(usd.mint(deployer.address, budget * 2n + bond));
  await wait(usd.approve(await acp.getAddress(), ethers.MaxUint256));
  await wait(usd.approve(await ev.getAddress(), ethers.MaxUint256));
  if ((await ev.bondOf(provider.address)) < bond) console.log(`bond posted for the provider: ${tx(await wait(ev.postBond(provider.address, bond)))}`);

  const payload = `USDNGN=1083.20 @ ${new Date().toISOString()}`;
  const promised = ethers.keccak256(ethers.toUtf8Bytes(payload)).slice(0, 18);
  const record = { provider: provider.address, budget: budget.toString(), bond: bond.toString(), jobs: [] };

  for (const [label, delivered] of [
    ['A (delivers what was promised)', promised],
    ['B (delivers something else)', ethers.keccak256(ethers.toUtf8Bytes('a different answer')).slice(0, 18)],
  ]) {
    const now = (await ethers.provider.getBlock('latest')).timestamp;
    const created = await (await acp.createJob(provider.address, await ev.getAddress(), now + 3600, `PennyHound FX quote, job ${label[0]}`, await ev.getAddress())).wait();
    const jobId = acp.interface.parseLog(created.logs.find((l) => l.address.toLowerCase() === dep.erc8183.acp.toLowerCase())).args.jobId;
    const steps = { createJob: created.hash };
    steps.setTerms = await wait(
      ev.setTerms(jobId, {
        processor: dep.processor,
        circuitId: dep.circuits.E,
        sealedHash: promised,
        quotedValue: 0,
        tolerance: 0,
        deadline: now + 600,
        grace: 30,
      }),
    );
    steps.setBudget = await wait(acp.connect(provider).setBudget(jobId, budget, '0x'));
    steps.fund = await wait(acp.fund(jobId, budget, '0x'));
    const deliverable = ethers.solidityPackedKeccak256(['bytes8', 'uint32'], [delivered, 0]);
    steps.submit = await wait(acp.connect(provider).submit(jobId, deliverable, '0x'));
    steps.evaluate = await wait(ev.evaluate(jobId, delivered, 0));
    const job = await acp.getJob(jobId);
    const status = ['Open', 'Funded', 'Submitted', 'Completed', 'Rejected', 'Expired'][Number(job.status)];
    console.log(`\njob ${jobId} ${label} → ${status}`);
    for (const [k, h] of Object.entries(steps)) console.log(`  ${k.padEnd(9)} ${tx(h)}`);
    record.jobs.push({ jobId: jobId.toString(), label, status, txs: steps });
  }
  const rep = await ev.reputation(provider.address);
  record.reputation = { completed: rep.completed.toString(), rejected: rep.rejected.toString(), expired: rep.expired.toString(), slashed: rep.slashed.toString() };
  record.bondLeft = (await ev.bondOf(provider.address)).toString();
  console.log(`\nprovider reputation: ${JSON.stringify(record.reputation)} · bond left ${record.bondLeft}`);
  dep.erc8183.demo = record;
  fs.writeFileSync(file, JSON.stringify(dep, null, 2));
}

async function deployerKey() {
  const k = process.env.DEPLOYER_PRIVATE_KEY;
  if (!k) throw new Error('DEPLOYER_PRIVATE_KEY not set');
  return k.startsWith('0x') ? k : `0x${k}`;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
