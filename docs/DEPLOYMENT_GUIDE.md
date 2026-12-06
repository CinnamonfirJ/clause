# Deployment guide

Three supported environments. Every step that spends money or touches a public network is yours to run with your own keys. `npm run preflight` and the tape-out script's default mode are **read-only**.

| Environment | Chain ID | RPC (default) | Explorer | Gas token |
|---|---|---|---|---|
| Local Hardhat | 31337 | `http://127.0.0.1:8545` | none (verify over RPC) | test ETH |
| X Layer testnet | 1952 | `https://testrpc.xlayer.tech/terigon` | `https://www.okx.com/web3/explorer/xlayer-test` | OKB (faucet: `https://www.okx.com/xlayer/faucet`) |
| X Layer mainnet | 196 | `https://rpc.xlayer.tech` | `https://www.okx.com/web3/explorer/xlayer` | OKB |

Network values were checked against OKX's X Layer network documentation (testnet chain ID 1952 — some third-party lists still show the retired 195).

---

## A. Local (no keys, no money)

```powershell
npm install
```

```powershell
npm run dev
```

This deploys `MockUSD`, `Tap02Processor` (circuits E = 1, B = 2) and `ClauseEscrow` on a fresh Hardhat chain, then starts the gateway (:8787), seller (:4100/:4101) and web app (:5173). Check it with `npm run doctor`. Reset it with `npm run demo:reset`.

Production-style single process (gateway serves the built site):

```powershell
npm run build
```

```powershell
npm start
```

## B. X Layer testnet or mainnet

### What you need

| Item | Where it goes |
|---|---|
| Deployer key with OKB for gas | `DEPLOYER_PRIVATE_KEY` |
| Gateway key (signs attestations, pays keeper gas): **new key** | `GATEWAY_PRIVATE_KEY`; its address is `GATEWAY_ADDRESS` |
| Seller signing key, **different from the gateway** | `SELLER_PRIVATE_KEY`; address `SELLER_SIGNER` |
| Seller payee and treasury addresses | `SELLER_PAYEE`, `TREASURY_ADDRESS` |
| Stablecoin on X Layer (USDC, else USDT/USDG; PRD §9 #5), **or** `DEPLOY_TEST_TOKEN=true` on testnet | `TOKEN_ADDRESS`, `TOKEN_SYMBOL`, `TOKEN_DECIMALS` |
| Demo funder (test-token deployments: funds sandbox visitors) | `DEMO_FUNDER_PRIVATE_KEY` |
| Optional, for real TapeOut evaluation: OKB + transistor tokens | see step 1 |
| A server with a persistent disk and HTTPS | runs the gateway (not serverless: SQLite + a keeper timer) |

Generate a fresh key with `node -e "console.log(require('ethers').Wallet.createRandom().privateKey)"`. Keep keys in your host's secret manager or a local `.env` that is never committed (`.env` is git-ignored). Only `VITE_GATEWAY_URL` ever reaches the browser.

### 1. Circuits: TapeOut or Clause's processor

**Option 1, real TapeOut evaluation (recommended for submission).** Tape out the two TAP-02 netlists on a TapeOut processor on X Layer mainnet:

```powershell
$env:TAPEOUT_PROCESSOR="0x…"; npm run tapeout -- --network xlayer
```

That's a dry run: it prints the fee and transistor tokens needed (Template E 984, B 1,566) and confirms the netlists are accepted. Then:

```powershell
$env:DEPLOYER_PRIVATE_KEY="0x…"; $env:TAPEOUT_SEND="yes"; npm run tapeout -- --network xlayer
```

This prints `PROCESSOR_ADDRESS`, `CIRCUIT_ID_E` and `CIRCUIT_ID_B`. Check all 10,008 vectors against them (read-only):

```powershell
cd packages/contracts
npx hardhat run scripts/verify-processor.cjs --network xlayer
```

Expect `mismatches: 0 · errors: 0`. Details: `docs/TAPE-X-INTEGRATION.md`.

**Option 2, no TapeOut yet.** Leave `PROCESSOR_ADDRESS` unset. `deploy.cjs` deploys Clause's `Tap02Processor` and tapes out the same netlists on it. Disputes are then evaluated gate by gate on-chain, but not by a TapeOut processor; the UI says so.

### 2. Preflight (read-only)

```powershell
npm run preflight -- deploy
```

It checks the RPC and chain ID, the deployer balance, the token, and the processor (not a DEV MOCK; the 8 mandatory vectors through `eval`, decoded as TAP-02 `bytes`).

### 3. Deploy (spends gas)

Testnet with a test token:

```powershell
$env:DEPLOY_TEST_TOKEN="true"; npm run deploy:testnet
```

Mainnet (with `TOKEN_ADDRESS` and, for Option 1, `PROCESSOR_ADDRESS` / `CIRCUIT_ID_E` / `CIRCUIT_ID_B` set):

```powershell
npm run deploy:xlayer -w @clause/contracts
```

This writes `packages/contracts/deployments/<network>.json` (escrow, processor, circuits, services, `deployBlock`). Commit that file: it is public information. The script refuses a DEV MOCK processor and a test token on mainnet.

### 4. Gateway configuration

On the server, in `.env` or the environment:

```
DEPLOYMENT_FILE=packages/contracts/deployments/xlayerTestnet.json
RPC_URL=https://testrpc.xlayer.tech/terigon
PUBLIC_RPC_URL=https://testrpc.xlayer.tech/terigon     # what the Verify page uses; must be a public RPC
NODE_ENV=production
PUBLIC_URL=https://<gateway domain>
WEB_URL=https://<site>
CRANK_TOKEN=<random>
DEMO_ALLOW_GLOBAL_KILL=false
GATEWAY_PRIVATE_KEY=…  SELLER_PRIVATE_KEY=…  DEMO_FUNDER_PRIVATE_KEY=…
TOKEN_SYMBOL=…  TOKEN_DECIMALS=6  TAPEOUT_URL_E=…  TAPEOUT_URL_B=…
```

Then:

```powershell
npm run build
```

```powershell
npm run preflight -- gateway
```

The gateway preflight checks that the escrow is this build, that each key matches the address registered on-chain, that `previewVerdict` pays on a paying vector, and the gas and token balances. Fix every ✗.

### 5. Run

```powershell
npm ci
```

```powershell
npm run build
```

```powershell
npm start
```

- Put it behind HTTPS.
- Keep `packages/gateway/data/` on a persistent volume.
- Keep the server clock NTP-synced: the seller's signed send time must be within ±3 s of the gateway's arrival stamp.

### 6. Frontend on DeWEB / TapeKit (optional)

```powershell
$env:VITE_GATEWAY_URL="https://<gateway>"; npm run build -w @clause/web
```

Publish `packages/web/dist/`: static files, relative asset paths and hash routing, so any path works. The DeWEB publish flow itself was not run in this build.

### 7. Post-deployment smoke test

```powershell
npm run agent -- --gateway https://<gateway> --calls 6 --kill-at 4
```

Expect 3 paid, 3 refunded, and "6/6 calls agree with the chain", read straight from the chain. Then open the site's **Verify** page on one refund: every tx gets an explorer link and §4 shows whether a TapeOut processor decided it. Record the real values in `SUBMISSION.md`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `pot not opened: … VoucherExpired` | The gateway/chain clock is wrong. The gateway quotes voucher times in chain time; check the RPC is current |
| Every dispute fails `ProcessorCallFailed` | The processor does not answer TAP-02 `eval(uint256,bytes) returns (bytes)` for that circuit ID; run `verify-processor.cjs` |
| `BadReceipt(4)` / `bad-gateway-sig` | `GATEWAY_PRIVATE_KEY` is not the registered gateway |
| Deliveries refunded with "seller send time is … s from arrival" | Seller or gateway clock is off by more than 3 s; sync NTP |
| Sandbox cannot fund | `DEMO_FUNDER_PRIVATE_KEY` lacks the test token or gas |
| Verify page: "publishes no public RPC URL" | Set `PUBLIC_RPC_URL` |
