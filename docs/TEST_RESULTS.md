# Test results

**Date:** December 4, 2026. **Machine:** Windows 11 Pro (10.0.22000).

**Versions:**
- Node 26.0.0, npm 11.12.1
- Hardhat 2.30.0, solc 0.8.24 (evm `paris`), OpenZeppelin 5.0.2
- ethers 6.17.0, TypeScript 5.9.3
- Vite 6.4.6, React 18.3.1, Express 5.3.0
- Playwright 1.49.1 driving Microsoft Edge 158.0.4370.45

Only suites that actually ran are listed. Nothing was skipped. Every run below ended with exit code 0, unless a failure is stated together with how it was fixed.

## Summary

| Suite | Command | Result |
|---|---|---|
| TypeScript (core, gateway, web) | `npm run typecheck` | ✅ 0 errors |
| Core unit tests | `npm test -w @clause/core` | ✅ 29 / 29 |
| Smart contracts | `npm test -w @clause/contracts` | ✅ 66 passing, 0 failing, 0 pending (≈ 5 min) |
| Gateway + chain end-to-end | `npm test -w @clause/gateway` | ✅ 19 / 19 (its own Hardhat node, real gateway and seller HTTP servers) |
| Browser end-to-end | `npm run test:browser` | ✅ 22 / 22 (≈ 3.8 min) against the running `npm run dev` stack |
| Production build | `npm run build` | ✅ (JS 601 kB / 213 kB gzip, CSS 37 kB) |
| Live TapeOut evaluator parity (read-only, X Layer mainnet) | `npm run tap02:live` | ✅ 256 / 256 evaluations of circuit 1, 0 mismatches (run twice) |
| Health check | `npm run doctor` | ✅ No problems found |
| Terminal agent | `npm run agent -- --calls 6 --kill-at 4` | ✅ 3 paid, 3 refunded, "6/6 calls agree with the chain" |
| Terminal agent (dispute) | `npm run agent -- --calls 1 --fault drift --verbose` | ✅ dispute → circuit verdict 0 → refunded, on-chain check agrees |

No linter is configured in this repository. TypeScript runs in `strict` mode and is the static check that was used.

## What each suite validates

### Core (29)
- 41-byte layout, encode/decode round-trip and range errors.
- All 8 PRD mandatory vectors, ignored-byte ranges, no uint32 overflow.
- EIP-712 recovery and term binding (including the seller send time), and the plaintext-quote seal check.
- **NAND netlists == reference model:** all 10,008 vectors, plus 40,000 fully random inputs (seeded PRNG).
- **TAP-02 (new, 10 tests):**
  - LSB-first packing and the wire mapping;
  - both templates are well-formed TAP-02 netlists whose output is the last signal;
  - TAP-02 evaluation == reference model on the mandatory vectors plus 10,000 seeded-random vectors;
  - TAP-02 == gate simulator == reference on 5,000 fully random inputs per template;
  - malformed netlists are rejected like the reference implementation (truncated, unknown opcode, forward reference, too few signals, latch).

### Contracts (66)
- **Escrow:** verdict routing, trust-boundary attacks, step 3/4 rejections, delayed withdraw, reclaim, immutability, and the I1–I5 randomized invariants (150 operations).
- **Pot flow:** every decision rule, buyer-only decisions, resolve-once.
- **Vectors:**
  - 10,008 vectors through `ClauseEscrow.previewVerdict` on the DEV MOCK processor;
  - 10,008 on `NetlistProcessor` (eval gas E 197,448 / B 279,496);
  - **10,008 on `Tap02Processor`** (eval gas E 278,293 / B 385,811, including the 21k base).
- **TAP-02 compatibility (new):**
  - tape-out with sequential ids, and `circuitInfo` / `netlist` read back exactly;
  - LATCH, forward references, fees and bad pin counts are refused;
  - **256 real outputs of X Layer TapeOut circuit 1 are reproduced on-chain by `Tap02Processor`**.
- **Defensive `_eval` (new):** a revert, an empty return, a pre-TAP-02 `uint8` word, zero-length `bytes` and an out-of-range offset all give `ProcessorCallFailed` with no funds moved; `0x03` pays and `0xfe` refunds.
- **Gas (DEV MOCK, for comparison):** `settleBatch(10)` = 666,138 (66,613 per call).

### Gateway end-to-end (19)

New in the product release: **accounts** (sign up → API key → paid call; outage and bad data refunded; balance 1,000,000 → 990,000; 401 without or with a bad key; per-call limit → 402; rotated key → old key 401) and **wallet sign-in** (challenge → signature → same account on a second sign-in; forged signature → 401).

On a fresh Hardhat chain with ClauseEscrow, Tap02Processor, the gateway, the FX seller and the x402 client:
- the 402 shape;
- confirm → paid;
- seller admits failure → refund; seller dies → gateway failure → refund;
- drift, tamper and late deliveries → dispute → circuit refunds;
- a false dispute → the circuit pays the seller;
- silence → the keeper pays after the window;
- only the buyer can decide; a direct on-chain confirm is picked up;
- an unfunded buyer is refused;
- **regression: a chain clock 300 s ahead of the wall clock still accepts fresh vouchers** (new);
- the rule-tester engine agrees with the on-chain gates;
- ABI and enum mirrors match the compiled artifact.

### Browser (22, Playwright on Edge)

Re-run after the PennyHound rebrand (new design system, `X-PennyHound-*` headers): 22/22 pass; gateway 19/19 pass.


New: the home page and navigation; **sign up without a wallet → key → paid call → simulated outage refunded → both visible in the dashboard → same key works from outside the browser → sign out and back in with the key**; signed-out visitors are sent to sign in; no overflow at 375 px on `/how-it-works`, `/get-started` and `/apis`.

- **Landing and navigation:** every page loads, the calculator recomputes, the not-found page works.
- **Sandbox:**
  - kill at call 6 → 5 paid / 5 refunded → receipt lifecycle → **Verify on-chain shows no failed check**;
  - drift → 10 disputes refunded → the Verify page replays the circuit (TAP-02 in the browser agrees);
  - an unfunded agent is blocked.
- **Rule tester:** a bit flip flips the verdict, no evaluator disagrees, on-chain `previewVerdict` agrees, reset works, invalid hex gives messages.
- **Verify:** bad input and unknown-call messages.
- **Seller console:** wallet-free registration → badge page → on-chain badge check all matches; validation messages.
- **Responsive:** no horizontal overflow at 375 px on all 6 routes.

## Failures found during testing and fixed

| Failure | Cause | Fix | Now |
|---|---|---|---|
| Gateway suite: 13/16 not run, `spawn npx ENOENT` | Windows needs a shell for `npx` | `shell` on win32, process-tree kill | 17/17 |
| Browser: drift run stuck at 7/10 refunded, then every call "not charged" | Local chain clock 120 s ahead of wall time; vouchers quoted in wall time → `VoucherExpired` | Quote `issuedAt` / `expiry` in chain time; `allowBlocksWithSameTimestamp`; regression test | ✅ |
| Gateway suite: 500 on `/demo/fund` | Funder nonce stale after a direct on-chain tx | Re-read the nonce and retry once | ✅ |
| Gateway suite: 429 | Faucet limit (10/min) below the suite's needs | `DEMO_FUND_PER_MINUTE` (the production default stays 10) | ✅ |
| Browser: overflow at 375 px on 3 pages | nav width, hero glow, long monospace IDs, unwrapped button | CSS fixes | ✅ |
| Browser: `Receipt for call 1` matched two links | test locator | `exact: true` | ✅ |

## Not verified (by design or external dependency)

- **Real TapeOut execution.** The circuits are not taped out on X Layer (needs transistor tokens). Parity with the live processor was checked on an existing circuit, and our netlist passed a dry-run tape-out up to the token burn.
- **X Layer deployment and DeWEB publish:** not executed.
- **Seller registration through a browser wallet:** wallet rejection handling is implemented but was not run with a real wallet.
- **Not covered by automated tests:**
  - the `--silent` terminal-agent run (the same rule is covered by the gateway "rule 4" test);
  - the refresh-mid-run / unreported-pot path;
  - the gateway-down banner.
- **Accessibility:** checked manually (focus rings, labels, text for every state); no automated audit tool was run.
- **Performance:** the JS bundle is 601 kB (ethers + the netlists for in-browser verification); no load testing.

## Parity scope

The comparisons that were actually run:
- reference model ↔ Clause NAND simulator ↔ TAP-02 evaluator ↔ `NetlistProcessor` ↔ `Tap02Processor` ↔ DEV MOCK, on the same 10,008 vectors;
- Clause's TAP-02 evaluator and `Tap02Processor` ↔ the **live TapeOut processor**, on its circuit 1 (256 inputs).

Our Templates E and B have **not** been evaluated by a TapeOut processor (not taped out yet). Agreement on finite input sets is empirical, not a proof of equivalence.

## Re-run on December 6, 2026 (after bonds, ERC-8183 and the testnet deployment)

| Suite | Result |
|---|---|
| Contracts (`npm run test -w @clause/contracts`) | **86 / 86 pass** (includes 8 bond tests, 12 ERC-8183 tests) |
| Core (`npm run test -w @clause/core`) | **29 / 29 pass** |
| Gateway (`npm run test -w @clause/gateway`) | **19 / 19 pass** |
| Browser (`npm run test:browser`), run against the **X Layer testnet** stack, not the local chain | **18 pass, 4 fail.** All 4 failures come from the suite being written for the instant local chain: one asserts the "Local chain" label (testnet shows "X Layer testnet"), two time out at 90 s while their 10 testnet calls are still landing (4/5 and 5/10 done), and one paid call exceeded its 30 s limit because the demo seller's rate feed made a quote wait on a live FX fetch. That last one is fixed (`rates.ts` now answers from the last good rates and refreshes in the background); 10/10 quotes then answered in under 3 s. |
| Live testnet walk-through (`node video/record-demo.mjs`) | sign-up → paid call → outage refund + bond → receipt → Verify (all PASS) → APIs → Agent jobs, end to end on chain 1952 |
