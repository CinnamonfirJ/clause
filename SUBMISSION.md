# SUBMISSION: evidence (PRD §13)

Fill these in only with real, verifiable values. **Do not** substitute local results for mainnet evidence.

| Item | Value | How to get it | Status |
|---|---|---|---|
| Processor contract address (X Layer) | — | `npm run tapeout -- --network xlayer` with `TAPEOUT_SEND=yes` prints it | pending tape-out (needs 2,550 transistor tokens + 0.0026 OKB) |
| Circuit ID: Template E | — | same | pending |
| Circuit ID: Template B | — | same | pending |
| ClauseEscrow address (X Layer 196) | — | `npm run deploy:xlayer -w @clause/contracts` → `deployments/xlayer.json` | pending |
| `tape://` name | — | DeWEB publish of `packages/web/dist` | pending |
| Gateway URL | — | DEPLOYMENT_GUIDE §B.5 | pending |
| Features used | TapeOut circuit adjudication (TAP-02 netlists), X Layer, DeWEB/TapeKit-ready static site | — | — |

## Live on X Layer testnet (chain 1952), Dec 6, 2026

Everything here is real and on the public testnet explorer. The token is cdUSD, a test stablecoin, so no real funds moved. Disputes are judged by Clause's `Tap02Processor`, which runs the same TAP-02 circuit bytes; it is not TapeOut's processor yet.

| Item | Value |
|---|---|
| ClauseEscrow | [0xe866e7d8Db7a3D5f05709FC9d1eb708fdD15e6F7](https://www.okx.com/web3/explorer/xlayer-test/address/0xe866e7d8Db7a3D5f05709FC9d1eb708fdD15e6F7) |
| Tap02Processor (circuit 1 = Template E, circuit 2 = Template B) | [0x302AbCe08cB9231661067Ec343d414440Ea33729](https://www.okx.com/web3/explorer/xlayer-test/address/0x302AbCe08cB9231661067Ec343d414440Ea33729) |
| Payment tx (call delivered, seller paid) | [0xc8fbec1d…63c9](https://www.okx.com/web3/explorer/xlayer-test/tx/0xc8fbec1d865011f210b749e7714e2d144cd4410ce8aa7f1c83521ba28fcf63c9) |
| Refund tx (seller down, zero human action, bond slashed to buyer) | [0x64e7724a…f2b1](https://www.okx.com/web3/explorer/xlayer-test/tx/0x64e7724a2b66c0ce63c8005f0c3358097b79ba2abf12b6302717fd090a95f2b1) |
| Refund tx (wrong data, circuit verdict 0 on-chain) | [0x8a193c91…9787](https://www.okx.com/web3/explorer/xlayer-test/tx/0x8a193c9155ea1e29554ce756e05db3c6ba78a91eaee514b699cf3a6cb1399787) |
| ERC-8183 job escrow / evaluator | [0x82469c0D…6352](https://www.okx.com/web3/explorer/xlayer-test/address/0x82469c0DDf84d548560E2d3e06169F719bCa6352) / [0x891AcA90…752B](https://www.okx.com/web3/explorer/xlayer-test/address/0x891AcA90C7d749bb957f777EE88AC0c1F22D752B), two jobs run: [docs/ERC-8183.md](docs/ERC-8183.md) |

Demo script for this deployment: [docs/TESTNET_DEMO.md](docs/TESTNET_DEMO.md).

## Rubric → evidence

| Rubric item | Evidence | Status |
|---|---|---|
| Refund tx (seller killed, zero human action) | explorer link | pending deployment. Locally verified: Verify page shows `PotOpened → Refunded → Resolved(gateway-failed)` |
| Payment tx | explorer link | pending deployment |
| TapeOut compatibility | 256/256 live outputs of X Layer TapeOut circuit 1 reproduced by Clause's evaluator and by `Tap02Processor` (`packages/core/fixtures/`); dry-run `tapeout` of Template E accepted up to the transistor burn (needs 984) | ✅ verified read-only |
| Measured gas | `Tap02Processor.eval`: Template E 278,293, Template B 385,811 (incl. 21k base) on Hardhat. Local pot flow: open 164,593, signed-failure refund 56,441. Live TapeOut eval gas not measured (TAP-02 reports ~2,317 gas/gate) | partial |
| Tests | see `docs/TEST_RESULTS.md` | ✅ |
| Live links | — | pending deployment |

## Description

- **Product:** a refund layer for x402 machine payments. Each call's price is locked in an on-chain escrow pot; a public TAP-02 NAND circuit settles disputes.
- **Users:** AI-agent operators buying per-call APIs; API sellers (FX, KYC, airtime, financial data) who want agents to trust them.
- **Reach / revenue / retention:** none yet. Fill these from real sellers only.
