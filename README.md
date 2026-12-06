<p align="center"><img src="packages/web/public/brand/mark.webp" width="96" alt="PennyHound"></p>

# PennyHound

> **Name note.** PennyHound is the product brand. The on-chain protocol keeps its original name, **Clause** (`ClauseEscrow`, the `@clause/*` packages and the seller-protocol headers such as `X-Clause-Value`), because contracts and integrations depend on those identifiers. Customer-facing API headers are `X-PennyHound-*`.

**Refunds for x402 machine payments on X Layer.** Every paid API call locks its price in an on-chain escrow pot. Rules fixed before the payment decide where it goes: delivered as promised → seller paid; not → buyer refunded. Disputes are settled by a public NAND circuit in TapeOut's TAP-02 format, not by a company.

> **Status (Dec 4, 2026).**
> - **Complete and tested on a local EVM chain:** the end-to-end product (website, gateway, seller, keeper, terminal agent, escrow) with real transactions in a test token.
> - **Verified against the live X Layer TapeOut processor:** the TapeOut integration (ABI, netlist format, bit order).
> - **Not done:**
>   - taping the two circuits out on X Layer (needs 2,550 transistor tokens + 0.0026 OKB);
>   - deploying to X Layer testnet or mainnet;
>   - publishing on DeWEB.
>
> Every verdict on screen says which processor produced it. Details: [docs/FINAL_IMPLEMENTATION_REPORT.md](docs/FINAL_IMPLEMENTATION_REPORT.md).

## Use it (no Web3 knowledge needed)

1. Open the site and click **Get started**. Type a name. Clause creates your account, a wallet on the escrow's chain (managed for you), and an API key. Prefer your own wallet? Choose **Continue with a crypto wallet**: you sign a message, no gas.
2. Call any listed API through Clause from your tool:
   ```bash
   curl "$CLAUSE/v1/protected/<api-id>?pair=USDNGN" -H "Authorization: Bearer ck_test_…"
   ```
   - `200` + data: paid, the data kept its promise.
   - `502`: the API failed or lied; **you were refunded automatically**.
   - `402`: not charged (balance or your per-call limit).
3. Watch spend, refunds and per-call proof in the dashboard (`#/app`). Response headers: `X-PennyHound-Outcome` (paid · refunded · pending · not-charged), `X-PennyHound-Charged`, `X-PennyHound-Call-Id`, `X-PennyHound-Receipt`. On test networks, `X-PennyHound-Simulate: outage | bad-data | late | error` forces a failure.

### Brand and colour system

The assets live in `packages/web/public/brand` (the mark and nine mascot states) plus the favicons in `packages/web/public`. Colour follows a 60 · 30 · 10 split, and each highlight has one job:

| Role | Colour | Used for |
|---|---|---|
| 60 page | Midnight Ink `#0A0B12` | background |
| 30 surfaces | Deep Navy `#111B2B` + Cloud White `#F5F2FF` | cards, panels, sidebar, type |
| 10 brand | Electric Violet `#A78BFA` | PennyHound's own presence: glows, active navigation, focus, "checking" |
| 10 money | Golden Apricot `#FFB86B` | the hound, the single primary action on a screen, refunds and balance |
| 10 data | Glacier Cyan `#65E6DF` | paid / delivered calls, live status, code |

The mascot poses also carry meaning: shield = protected, monitor = watching, refund = money back, paid = delivered, warning = failure, sleep = nothing happening yet.

### Motion and texture

Motion follows the `charles-ux-animation` skill. Named tokens live in `styles.css` (`--ease-out`, `--ease-in-out`, `--t-*`), and the primitives live in `packages/web/src/lib/motion.tsx`.

- **Hero:** the headline arrives word by word once per session, never on refresh. The huge hound drifts on a sine wave and pauses off screen.
- **Landing sections:** they arrive on scroll, in order.
- **Numbers:** balances and stats roll only the digits that change.
- **Buttons:** they press to 0.97. Pending labels appear after 300ms and stay for at least 500ms.
- **Failed submits:** the field shakes.
- **App lists:** new call rows slide in. Sidebar navigation (used all day) stays instant.
- **Reduced motion:** everything becomes a plain fade.

The page also carries physical texture: a fine paper grain, concrete slabs behind the big numbers, and frosted glass for the hero stats.

The technical tools (live demo, rule tester, on-chain verifier, seller console) are under **Developers**.

**Managed wallets:** keys are encrypted with AES-256-GCM using `ACCOUNT_SECRET`, which is required in production and on X Layer mainnet.

---

## The problem

An AI agent buying data over x402 pays first and hopes. When the API is down, returns garbage, or answers after the data went stale, the money is gone: no chargeback, no support desk for a $0.01 call. *Illustrative:* 1,000,000 calls a month at 1% failure and $0.01 per call is $100 a month paid for nothing.

**Who it's for:** agents and their operators buying per-call APIs, and the small API businesses selling to them: FX and financial data, KYC and identity lookups, airtime and telecom (built with Nigerian and African developer businesses in mind). Sellers get a **Provably Refundable** badge that anyone can check on-chain.

**Business model:**
- **Implemented:** a protocol fee (1% default, immutable per deployment) on *paid* calls only.
- **Proposed, no billing built:** paid "Provably Refundable" listings.

## How a call works

```
 Agent (x402 client)          Gateway                       Seller API           ClauseEscrow (X Layer)        Circuit processor
   │ GET /v1/rate  ─────────────►│ quote ──────────────────────►│
   │◄──── 402 + plaintext quote + sealed hash
   │ signs Voucher (EIP-712) ───►│ open(voucher) ───────────────────────────────────────►│ price locked in a pot
   │                             │ deliver ────────────────────►│ signs SellerReceipt / Failure
   │◄──── 200 data / 502         │ claim(receipt+arrival) or reportFailure ─────────────►│
   │ checks data vs terms        │
   │ Confirm ───────────────────►│ confirm ─────────────────────────────────────────────►│ pay seller (−1% fee)
   │ or Dispute ────────────────►│ dispute ─────────────────────────────────────────────►│ eval(circuitId, 41 bytes) ─►│ 1 pay / 0 refund
   │ or silent                   │ keeper: finalizeMany after the window ───────────────►│ pay seller
   │                             │ keeper: unreported pot after expiry ─────────────────►│ refund buyer
```

| Outcome | Who decides | Circuit? |
|---|---|---|
| Seller signs a failure, or never answers (gateway signs) | signature, refund only | no |
| Buyer confirms | buyer | no |
| Buyer disputes a claimed success | the circuit, on the 41 signed bytes | **yes** |
| Buyer silent until the window ends | timer → seller paid | no |
| Nobody reports before expiry | timer → refund | no |

**The circuit.** Template E (exact bytes) and Template B (value within tolerance) are NAND netlists (984 and 1,566 gates) over a 41-byte input: response hash, sealed hash, arrival, deadline, grace, statusOK, delivered value, quoted value, tolerance. *The contract routes on the circuit's output; it holds no service-level rules of its own.* It does enforce signatures, expiry, one resolution per call and balance conservation.

**Trust boundary**

| Component | Trusted for | Can it cheat? |
|---|---|---|
| Circuit | the verdict | No: public, content-hashed, replayable |
| Escrow | custody, routing | No: no owner, no admin path, no upgrade |
| Seller signature | response hash, delivered value, send time | No: the gateway cannot forge it |
| Gateway | arrival time, statusOK | **Partly.** Arrival must be within ±3 s of the seller-signed send time. It can claim a failure before the seller's success lands, which only refunds. Roadmap: TLS attestation |
| Buyer voucher / decision | terms; confirm or dispute | No: a false dispute goes to the circuit and pays the seller |

Full answers: [docs/JUDGES_QA.md](docs/JUDGES_QA.md). Design decisions: [docs/DECISIONS.md](docs/DECISIONS.md).

## TapeOut, X Layer, DeWEB, TapeKit

| Component | Role | Status | Evidence |
|---|---|---|---|
| **TapeOut** (TAP-02) | evaluates disputes | ABI, netlist format and bit order **verified against the live X Layer processor** (256/256 outputs). Netlists exported in TAP-02 format and **accepted in a dry-run tape-out**. Not yet taped out (needs transistor tokens) | `npm run tap02:live`, `npm run tapeout`, `packages/core/fixtures/`, [docs/TAPE-X-INTEGRATION.md](docs/TAPE-X-INTEGRATION.md) |
| **Tap02Processor** (Clause) | local / pre-tape-out evaluator | runs the same TAP-02 bytes and ABI on-chain; reproduces the live outputs; labelled "not the TapeOut processor" | `packages/contracts/test/Tap02.test.cjs` |
| **X Layer** | settlement chain | **live on testnet (1952)** with real payment, refund and circuit-dispute transactions; mainnet (196) configured, **not deployed** (waits on the TapeOut tape-out) | [SUBMISSION.md](SUBMISSION.md), [docs/TESTNET_DEMO.md](docs/TESTNET_DEMO.md) |
| **DeWEB / TapeKit** | hosting the site | static build with relative paths and hash routing; **not published** | `npm run build` → `packages/web/dist` |
| **ERC-8183** (draft) | agent job escrow | `AgenticCommerce` + `PennyHoundEvaluator` (the TAP-02 circuit is the evaluator; bond slashed on reject). **Live on X Layer testnet**, 2 real jobs run. Not wired into the gateway or website | [docs/ERC-8183.md](docs/ERC-8183.md), `test/ERC8183.test.cjs` |
| **x402** | payment protocol | 402 → signed voucher → response, `exact`-shaped requirement + `clause` extension. Settlement is via escrow pots: a disclosed deviation, not a claim of full x402 compliance | `packages/core/src/x402.ts` |

## Quick start (local, nothing to configure)

Requires Node ≥ 22.13.

```powershell
npm install
```

```powershell
npm run dev
```

Open **http://localhost:5173** → **Try it in 60 seconds** → **Deposit 1.00 cdUSD into escrow** → **Run 10 paid calls**. The seller is killed at call 6; calls 6–10 refund on-chain with no human action. Then **Verify on-chain**: your browser checks the chain directly.

`npm run dev` starts a Hardhat chain (:8545), deploys `MockUSD` + `Tap02Processor` + `ClauseEscrow`, and runs the gateway (:8787), the FX seller (:4100/:4101) and the website (:5173). Check with `npm run doctor`; reset with `npm run demo:reset`.

**Terminal agent:**

```powershell
npm run agent -- --calls 6 --kill-at 4
```

Add `--verbose` for each call's evidence and 41-byte input, `--fault drift` for disputes, or `--silent` to let dispute windows elapse. It ends by checking every call against the chain.

## Website

| Page | Route | What you can do |
|---|---|---|
| Overview | `#/` | problem, loss calculator, how it works, templates, trust boundary, audience, business model |
| Sandbox | `#/sandbox` | wallet-free agent: deposit, run paid calls, kill the seller or make it misbehave (late, drift, tamper, signed failure, false send time), watch refunds land |
| Receipt | `#/receipt/<callId>` | 8-step lifecycle with transactions, verdict and why, the 41 bytes coloured by signer, quote vs delivery, signatures, timing check |
| Verify | `#/verify?call=<id>` | independent on-chain check: transactions, settlement amounts, circuit replay (on-chain, reference, TAP-02 in browser), TapeOut or not |
| Rule tester | `#/rules` | edit any byte or bit, boundary buttons, PRD vectors, five evaluators compared, on-chain `previewVerdict` |
| Seller console | `#/sellers` | register a service (wallet, or wallet-free on test-token chains), stats, call history, badge + snippet |
| Badge | `#/badge/<serviceId>` | the Provably Refundable promise, checked against the chain |

## Repository

| Package | Contents |
|---|---|
| `packages/core` | 41-byte codec, reference rules, NAND netlists, **TAP-02 exporter/evaluator**, EIP-712 types, x402 buyer client, vectors |
| `packages/contracts` | `ClauseEscrow` (pots + batch settlement), `Tap02Processor`, `NetlistProcessor`, deploy / tape-out / verify / preflight scripts, Hardhat tests |
| `packages/gateway` | Express x402 gateway, SQLite store, chain settlement, keeper, demo FX seller, terminal agent |
| `packages/web` | React site + Playwright browser tests |

## Commands

| Task | Command |
|---|---|
| Install | `npm install` |
| Run locally | `npm run dev` |
| Health check | `npm run doctor` |
| Reset local demo | `npm run demo:reset` |
| Typecheck | `npm run typecheck` |
| Unit + contract + chain end-to-end tests | `npm test` |
| Browser tests (Edge / Chrome) | `npm run test:browser` |
| Everything | `npm run test:all` |
| Build site | `npm run build` |
| Regenerate netlists (JSON, Verilog, TAP-02) | `npm run netlists` |
| Live TapeOut evaluator check (read-only) | `npm run tap02:live` |
| Tape out (dry run unless `TAPEOUT_SEND=yes`) | `npm run tapeout -- --network xlayer` |
| Deploy | see [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) |

## Documentation

- [END_TO_END_TESTING_GUIDE.md](docs/END_TO_END_TESTING_GUIDE.md): step-by-step manual test of the whole site
- [DEMO_WALKTHROUGH.md](docs/DEMO_WALKTHROUGH.md): 3-minute recording script
- [TEST_RESULTS.md](docs/TEST_RESULTS.md): what was run and what passed
- [JUDGES_QA.md](docs/JUDGES_QA.md): technical, security and commercial answers
- [DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md): local, X Layer testnet, mainnet
- [TAPE-X-INTEGRATION.md](docs/TAPE-X-INTEGRATION.md): TapeOut facts, tape-out steps
- [ERC-8183.md](docs/ERC-8183.md): agent jobs with PennyHound as the evaluator, live testnet jobs
- [DECISIONS.md](docs/DECISIONS.md), [TRACEABILITY.md](docs/TRACEABILITY.md), [FINAL_IMPLEMENTATION_REPORT.md](docs/FINAL_IMPLEMENTATION_REPORT.md)

## Known limitations

- **TapeOut:** the circuits are not yet taped out on X Layer; until they are, disputes run on Clause's `Tap02Processor`.
- **Deployment:** live on X Layer testnet only; no mainnet deployment and no DeWEB publish yet.
- **Gateway trust:** the gateway is trusted for `statusOK` and, within ±3 s of the seller's signed send time, for arrival. It can force refunds (grief a seller), never theft. Gateway + seller collusion on timing is possible.
- **Evaluator outage:** if the processor is unavailable for a whole dispute window, the seller is paid (D29).
- **Billing:** no billing for listings, no seller accounts, no withdrawal UI (the contract supports a 15-minute delayed withdraw).
- **Scaling:** single-process gateway (SQLite, in-memory rate limits).
- **Audit:** no independent security audit.
