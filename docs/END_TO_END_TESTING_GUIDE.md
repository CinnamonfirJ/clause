# End-to-end testing guide

Follow this top to bottom to check every feature of Clause by hand. It is written for the local setup (`npm run dev`), where everything is real (a real EVM chain, real contracts, real transactions and signatures) but paid in a **test token** (`cdUSD`), so no real money is involved.

Labels in **bold** are the exact button and link texts on screen.

---

## 0. Setup

### 0.1 Requirements

| Software | Version | Check |
|---|---|---|
| Node.js | ≥ 22.13 (tested on 26.0.0) | `node --version` |
| npm | ≥ 10 | `npm --version` |
| A Chromium browser (Edge or Chrome) | current | — |
| Git | any | `git --version` |

No wallet, no crypto, no API keys and no `.env` file are needed for the local setup.

### 0.2 Install (once, from the repo root)

```powershell
npm install
```

```powershell
npm run netlists
```

`npm run netlists` regenerates the circuit files in `packages/core/netlists/`. They are committed, so this is a no-op unless you changed the rules.

### 0.3 Start everything (one terminal)

```powershell
npm run dev
```

This single command:

1. starts a local Hardhat chain on `http://127.0.0.1:8545` (chain ID 31337);
2. deploys `MockUSD` (test token), `Tap02Processor` (the rule circuits: E = circuit 1, B = circuit 2) and `ClauseEscrow`, then registers two services: **#1 FX sealed quote (Template E)** and **#2 FX live rate (Template B)**;
3. starts the gateway on `http://localhost:8787`, the demo FX seller on `:4100` (admin `:4101`), and the keeper;
4. starts the website on **http://localhost:5173**.

It's ready when the terminal shows the box starting `┌─ Clause gateway` and Vite prints `ready`. That takes about 20–40 seconds.

### 0.4 Check that all services run (second terminal)

```powershell
npm run doctor
```

Expected: every line is ✓ or ·, ending with **No problems found.** It must list `local chain on :8545`, `gateway on :8787`, `web app on :5173`, `FX seller admin on :4101 (API up)`, and `Template E: circuit 1 · tap02-local`.

### 0.5 Reset to a clean state

Stop `npm run dev` (Ctrl+C), then:

```powershell
npm run demo:reset
```

```powershell
npm run dev
```

`demo:reset` deletes only local-chain files (`packages/gateway/data/clause-31337-*.db`, `packages/contracts/deployments/localhost.json`). In the browser, click **New demo agent** on the Sandbox page to get a fresh agent with a zero balance.

### 0.6 Troubleshooting startup

| Symptom | Fix |
|---|---|
| `EADDRINUSE … 8545 / 8787 / 4100 / 5173` | Another copy is running. Stop it (Ctrl+C in its terminal), then retry. |
| Website shows "Can't reach the Clause gateway" | The gateway is still starting or crashed. Read the `npm run dev` terminal and wait for the gateway box. |
| Vite error `Failed to resolve import "@fontsource-variable/geist"` | Dependencies are stale. Run `npm install`. |
| Page looks like an old version | Hard-reload (Ctrl+Shift+R). |

---

## 1. First-time customer (the product)

### TC-01 · Home page
- **Route:** `http://localhost:5173/#/`
- **Expected:**
  - The hero reads "Pay for answers. Get failures back." with **Get started — free** (apricot) and **See how it works**.
  - Below it, the leaping hound with four live cards: Refunded automatically, Calls protected, Delivered as promised, and Crypto wallet needed: None.
  - Then: how it works (three cards), a terminal example with a paid/fails toggle, three big numbers, the two outcomes, and a closing call to action.
  - The top bar shows **APIs · How it works · Developers**, **Sign in** and **Get started**, plus the chip **Local chain · test token**.

### TC-02 · Sign up without a wallet
- **Steps:**
  1. Click **Get started**, type a name, then click **Create account**.
  2. Copy the key shown (`ck_test_…`), then click **I've saved it — continue**.
  3. Click **1. Call the exchange-rate API**, then **2. Call it while the API is down**.
  4. Click **Go to my dashboard**.
- **Expected:**
  - Step 2 says test credit was added.
  - Call 1 shows **✓ Paid — data delivered** with the JSON.
  - Call 2 shows **↺ Refunded — you were not charged**.
  - The dashboard shows both calls (Paid, Refunded), **Saved by refunds** > 0, and a **Proof** link per call.
- **Behind the scenes:** the server created a wallet for this account on the escrow's chain and pays from it. It is encrypted at rest with `ACCOUNT_SECRET`.

### TC-03 · Use the key from your own tool
```powershell
curl.exe -i "http://localhost:8787/v1/protected/<api-id>?pair=USDNGN" -H "Authorization: Bearer <your ck_test_ key>"
```
- **Expected:** `200` with the data and `X-PennyHound-Outcome: paid`.
  - Add `-H "X-PennyHound-Simulate: outage"` (test networks only) → `502`, "You were refunded automatically.", `X-PennyHound-Outcome: refunded`.
  - A wrong key → `401`.

### TC-04 · Dashboard pages
- **APIs → Try it:** set **Test what happens if…** to *The API returns wrong data*, then click **Send** → Refunded, with the reason.
- **Calls:** filter by Paid or Refunded.
- **API key & setup:** curl, Python and JavaScript snippets, plus status-code meanings. **Create new key** shows a new key once; the old key then returns `401`.
- **Funds:** **Add test credit**, or **Deposit** from a browser wallet (approve, then `depositFor` the account's wallet).
- **Settings:** the per-call limit. Set it below the API price → the call is refused with `402` and you are not charged.

### TC-05 · Wallet sign-in (needs MetaMask, OKX Wallet or another browser wallet)
- **Steps:** **Get started → Continue with a crypto wallet**, then sign the message.
- **Expected:** the wallet asks only for a **signature** (no transaction, no gas), and the account is created.
  - Signing in again with the same wallet opens the same account.
- **Sign in** also accepts an API key.

### TC-06 · Gating and developer tools
- `#/app/calls` while signed out → redirected to **Sign in**.
- **Developers** links to **How it works** (the full technical overview with the loss calculator: $100/mo → $200/mo at 2%), **Live demo**, **Rule tester**, **Verify on-chain** and **Seller console**.
- `#/nope` → **Not found** with **Back to home**.

---

## 2. Successful transaction (seller paid)

### TC-10 · Paid call, buyer confirms
- **Mode:** local chain · **Start:** Sandbox (`#/sandbox`), click **New demo agent**
- **Steps:**
  1. Click **Deposit 1.00 cdUSD into escrow**. The balance next to *Deposit* shows **1.00 cdUSD**.
  2. **Service:** `Live rate (B)`. **Pair:** `USDNGN`.
  3. Untick **Kill the seller automatically at call 6**.
  4. Set **Or make it misbehave** to **Healthy**.
  5. Click **Run 10 paid calls**.
- **Expected visual:** 10 rows appear in **Call ledger**, each showing `quote <rate> → 200 <rate>` with "delivered within the rule". The pill reads **10 paid** and the balance ends at **0.90 cdUSD**.
- **Expected backend:** for each call, the gateway issues a 402 quote, the agent signs a voucher, and the gateway opens a pot on-chain (`PotOpened`). The seller delivers and signs, and the gateway submits the claim (`Claimed`). The agent checks the data and sends a signed **Confirm**, and the escrow pays the seller (`Paid` + `Resolved(buyer-confirmed)`).
- **Expected money:** buyer −0.01 per call. Seller payee +0.0099 per call; treasury +0.0001 (1% fee).
- **Independent check:** click **Receipt** on any row, then **Verify on-chain →** (see TC-40).
- **Pass:** 10 paid, balance 0.90. **Fail:** any row "Not charged" or a 402 error (check the gateway terminal).

---

## 3. Automatic refund (flagship)

### TC-20 · Kill the seller mid-run → refunds land with no human action
- **Start:** Sandbox, click **New demo agent**, then **Deposit 1.00 cdUSD into escrow**
- **Steps:**
  1. **Service** `Live rate (B)`, **Pair** `USDNGN`.
  2. Keep **Kill the seller automatically at call 6** ticked.
  3. Click **Run 10 paid calls** and don't touch anything.
- **Expected visual:**
  - Calls 1–5: `→ 200`, **● PAID**.
  - A red line **✖ SELLER API KILLED HERE**.
  - Calls 6–10: `→ 502`, "seller dropped the connection", **↩ REFUNDED**.
  - Pills: **5 paid · 5 refunded**.
  - A banner: **Refund landed with zero human action.** with **Open refund receipt →**, **Verify on-chain** and **Test the rule**.
  - The *Kill switch* box shows Seller API **DEAD**.
- **Expected backend:** for calls 6–10 the pot is opened (price locked). The seller's socket drops, so the gateway signs a `Failure`, and `reportFailure` refunds at once (`Refunded` + `Resolved(gateway-failed)`). No circuit runs: a signed failure can only refund.
- **Expected money:** buyer ends at **0.95 cdUSD** (5 paid × 0.01). Refunded calls cost the buyer 0. Gas for every transaction is paid by the gateway/keeper in the chain's native token, never from the buyer's escrow balance.
- **Independent check:** click **Verify on-chain** in the banner (TC-41).
- **Cleanup:** click **Revive seller**.
- **Pass:** 5/5, balance 0.95, Verify shows no ✗.

### TC-21 · Refund receipt explains what happened
- **Steps:** From TC-20 click **Open refund receipt →**.
- **Expected:**
  - Headline **Refunded: the seller never answered**.
  - **§0 What happened, step by step** with 8 numbered stages, each labelled done / failed / not needed:
    - *Payment locked in escrow* (tx), *Seller delivery* = failed "seller dropped the connection", *Evidence on-chain* = "Gateway-signed failure submitted…" .
    - *Buyer decision* and *Circuit verdict* = "not needed".
    - *Refund confirmed* (tx).
  - **§1 Settlement:** Resolution `gateway-failed`, Circuit verdict "not evaluated (no dispute)".
  - **§5 Signatures:** buyer voucher ✓ valid, gateway ✓ valid, seller "n/a" with the failure-path note.

### TC-22 · Bad data → dispute → the circuit refunds
- **Start:** Sandbox, **New demo agent**, then **Deposit…**
- **Steps:**
  1. Untick the auto-kill.
  2. Set **Or make it misbehave** to **Drifts outside tolerance (Template B)**.
  3. **Run 10 paid calls**.
- **Expected:** every row shows `→ 200 <a rate about 0.3% off>` and "delivered, but outside the rule → circuit will refund", then **↩ REFUNDED**. Pill **10 refunded**, balance back to **1.00**.
- **Receipt:**
  - Headline **Refunded: the circuit returned 0**.
  - Lifecycle: *Buyer decision* = "Disputed…", *Circuit verdict* = "The on-chain circuit evaluated the 41 bytes → 0 (refund)".
  - **§2 Why this verdict:** ✗ *Delivered value within tolerance*.
- **Why:** the seller signed a success, the agent compared the value with the quote, saw it was outside ±5 bps and disputed. The escrow fed the signed values to the TAP-02 circuit on-chain, which returned 0.

### TC-23 · Other failure modes (one run each, 3 calls are enough)

Set **Or make it misbehave** and run with the auto-kill unticked:

| Setting | Service | Expected result per call |
|---|---|---|
| **Sends different bytes than sealed (Template E)** | `Sealed quote (E)` | 200, then dispute → **REFUNDED**; receipt ✗ *Delivered bytes match sealed quote* |
| **Answers late (past deadline + grace)** | either | each call takes about 10 s, then dispute → **REFUNDED**; receipt ✗ *Arrived before deadline + grace* |
| **Admits failure (signed) → instant refund** | either | 502 → **REFUNDED**, resolution `seller-failed` |
| **Signs a false send time (30 s early)** | either | 502 "seller send time is … s from arrival (limit ±3 s)" → **REFUNDED** |
| **Healthy** | either | **PAID** |

Click **Revive seller** / set **Healthy** afterwards.

### TC-24 · Unfunded agent is refused
- **Steps:** Click **New demo agent** but don't deposit.
- **Expected:** **Run 10 paid calls** is disabled, with "Deposit first: the gateway checks the escrow balance before serving." Nothing is charged.

---

## 4. Rule tester

### TC-30 · A paying example, then flip one bit
- **Route:** `#/rules`
- **Steps:**
  1. **Service / template:** `#2 FX live rate · Template B`.
  2. Click **Reset to a paying example**.
  3. Under **Flip bits of byte**, keep `28 · Status OK`.
  4. Click the right-most bit **b0** (it shows `1`).
- **Expected:**
  - Before: the verdict box shows **1 · Pay seller**.
  - After: byte 28 becomes `0x00`, the verdict flips to **0 · Refund buyer**, and the clause list shows ✗ *Upstream answered OK*.
  - In **Evaluators compared**, every row reads the same value with **agrees**: reference model, Clause gate simulator, TAP-02 netlist, and gateway.
- **Why:** byte 28 is `statusOK`. Both templates AND it, so 0 always refunds.

### TC-31 · Boundary values (Template B)
- **Steps:**
  1. **Reset to a paying example**.
  2. In the *Fields* table, under *Delivered value*, click **= quoted + tolerance** → verdict **1** (exactly at the edge, still inside).
  3. Click **+ 1 over** → verdict **0**.
  4. Under *Arrival*, click **= deadline + grace** → still pays.
  5. Click **+ 1 s late** → **0**.
- **Pass:** each step flips as stated and nothing reads DISAGREES.

### TC-32 · Template E hash rule
- **Steps:**
  1. Select `#1 FX sealed quote · Template E`.
  2. Click **Reset to a paying example**.
  3. Under *Response hash*, click **flip 1 bit** → **0**.
  4. Click **= sealed hash** → **1**.

### TC-33 · Compare with the on-chain processor
- **Steps:** Click **previewVerdict()**.
- **Expected:** the last row (*On-chain processor via ClauseEscrow.previewVerdict*) shows the same verdict with **agrees**. That's a read-only call through the escrow to `Tap02Processor`.

### TC-34 · Invalid input
- **Steps:**
  1. In **Raw hex**, type `0x1234`, then click outside the box.
  2. Type `zz`, then click outside.
- **Expected:**
  - Step 1: a red message "The input must be exactly 41 bytes (82 hex characters); this is 2."
  - Step 2: "Not valid hex…"
  - Both messages end "The last valid input is still in use." The verdict doesn't change.

### TC-35 · PRD vectors
- **Steps:** Click each button under **PRD test vectors**.
- **Expected:** the verdict equals the number shown on the button (`→ 1` / `→ 0`).

---

## 5. Verify on-chain

### TC-40 · Verify a paid call
- **Start:** any **Receipt** of a paid call (TC-10), click **Verify on-chain →**
- **Expected:** the header shows network *Local Hardhat chain · chain ID 31337*, RPC `http://127.0.0.1:8545`, and the escrow address with "local chain: no public explorer, verified over RPC". The result box reads **On-chain state: paid · buyer-confirmed**. Then:
  - **§1 Blockchain transactions:** ✓ *Connected to the right chain*, ✓ *Escrow contract exists*, and one ✓ per transaction (open, claim, confirm), each with block, confirmations, gas and `to = escrow`.
  - **§2 Contract settlement:** ✓ *Final state on-chain*, ✓ *Gateway report matches the chain*, ✓ *Payment amount* "Paid 9900 base units + 100 fee …; the pot locked 10000".
  - **§3 Circuit verdict:** *i* "Not needed: the buyer accepted the delivery".
  - **§4 TapeOut execution:** ✓ *On-chain netlist = published Clause netlist*, *i* *Evaluated by a TapeOut processor*: "No. Processor … is Clause Tap02Processor…".
  - **Events table:** `PotOpened`, `Claimed`, `Paid`, `Resolved`.

### TC-41 · Verify a refund
- **Start:** the **Verify on-chain** button in the TC-20 banner
- **Expected:** **On-chain state: refunded · gateway-failed**, then:
  - ✓ *Refund amount* "Refunded 10000 base units to <buyer>; the pot locked 10000".
  - ✓ *Refund went to the buyer*.
  - ✓ *Seller was not paid*.
  - *i* *Gas is separate from the refund*.
  - Events: `PotOpened`, `Refunded`, `Resolved`.

### TC-42 · Verify a circuit verdict
- **Start:** a refunded call from TC-22, **Verify on-chain →**
- **Expected:** **refunded · dispute-refunded**. **§3** shows, all ✓:
  - *Circuit ran on-chain* (Adjudicated verdict 0, circuit 2).
  - *Replay through the escrow now*.
  - *Reference model agrees*.
  - *TAP-02 netlist agrees (in your browser)* — 1,566 NAND gates.

### TC-43 · By transaction hash
- **Steps:**
  1. On a receipt, copy a tx hash from the lifecycle (e.g. the *Refund confirmed* tx).
  2. Paste it on `#/verify` and click **Verify on-chain**.
- **Expected:** the page resolves the call ID from the transaction's logs and shows the same result.

### TC-44 · Bad input
- **Steps:**
  1. Enter `0x123` → message "…0x followed by 64 hex characters."
  2. Enter `0x` followed by 64 × `ab` → ✗ "No escrow transaction mentions this call ID on this chain."

### Verifying on a public network (when deployed)
Same page. The header shows *X Layer testnet* (1952) or *X Layer mainnet* (196), and every tx gets an explorer link to `https://www.okx.com/web3/explorer/xlayer-test` or `…/xlayer`. The browser reads the chain directly. Local transactions are never linked to a public explorer.

---

## 6. Seller console and Provably Refundable badge

### TC-50 · Register a service without a wallet
- **Route:** `#/sellers`
- **Steps:**
  1. Click **Fill with a working example (the bundled demo FX seller)**. The form fills: Template B, upstream `http://127.0.0.1:4100/live`, price 0.02, the demo seller's payee and signer.
  2. Change **Service name** to something unique.
  3. Keep **No wallet: let the test-token funder submit the registration transaction (Local Hardhat chain)** ticked.
  4. Click **Register on-chain (no wallet)**.
- **Expected:** within a few seconds the right side shows **Registered! Show the badge**. The **Services** table gains the new row; *Recent calls* says "No calls yet."; a badge image appears; and **Badge snippet** shows HTML linking to `#/badge/<id>`.
- **Backend:** a real `registerService` transaction, then the gateway re-reads the service on-chain. It checks the gateway address, the circuit ID, and that the processor equals the configured one.
- **Invalid input:** clear **Service name**. The button disables and the text says "Still needed: name…".

### TC-51 · Transaction history
- **Steps:** In **Services**, click `#2 FX live rate`.
- **Expected:** **Recent calls** lists up to 15 recent calls with their state pill and how each was decided (e.g. `buyer-confirmed`, `gateway-failed`, `dispute-refunded`). Each call ID links to its receipt. **Earned** and **Refund rate** come from the gateway's records of real on-chain calls.

### TC-52 · Badge page and on-chain check
- **Steps:**
  1. Click **Public badge page & on-chain check →** (or open `#/badge/2`).
  2. Click **Check the badge against the chain**.
- **Expected:**
  - The page states the promise for this template, price, rule, circuit chip and endpoint.
  - The check lists ✓ *Registered in the escrow*, *Price*, *Rule circuit*, *Grace (immutable)*, *Seller signing key*, *Payee*, and *Circuit is Clause Template B*, all **matches**.
  - The disclaimer says the badge is not an audit or certification and that paid listings are a proposed model with no billing.
- **Copy:** click the copy button on **Embed this badge**, then paste. You get an `<a><img></a>` snippet.

### What is implemented vs. future (seller side)
Implemented:
- Service registration (wallet or test-token funder).
- Per-service stats and history.
- The badge SVG, the public badge page, and its on-chain check.

Future:
- Billing for "Provably Refundable" listings.
- A seller login / ownership view (anyone can view any service).
- Withdrawing earnings in the UI (the contract supports a 15-minute delayed withdraw; there is no screen).

---

## 7. Terminal agent

### TC-60 · Autonomous run with a kill
- **Steps:**

  ```powershell
  npm run agent -- --calls 6 --kill-at 4
  ```

- **Expected:**
  - The agent funds itself (with a tx hash).
  - Calls #1–3 print `200 USDNGN <rate> confirmed → paid`.
  - Then **✖ seller killed (session)**, and #4–6 print `502 … seller never answered → refunded`.
  - Then **verify on-chain**: one line per call with the chain state, the gateway state and ✓, ending "6/6 calls agree with the chain · refunded 0.03 · paid 0.03 test USD" and "escrow balance 0.97 test USD".
- **Pass:** 6/6 agree.

### TC-61 · Evidence output
- **Steps:**

  ```powershell
  npm run agent -- --calls 1 --fault drift --verbose
  ```

- **Expected:** a block per call with call ID, service and circuit, price, delivery, evidence (responseHash, value, arrival, statusOK), the 41-byte input in hex, "circuit: ran on-chain → verdict 0", settlement `refunded · dispute-refunded`, and the open / claim / final tx hashes.

### TC-62 · Silent buyer (dispute window)
- **Steps:**

  ```powershell
  npm run agent -- --calls 2 --silent
  ```

- **Expected:** each call prints "claimed — silent; seller paid after <time>". About 60 s later (the local dispute window) the keeper pays the seller and the agent prints `silent → window ended → paid`.

---

## 8. Security and edge cases

| ID | Action | Expected safe behaviour |
|---|---|---|
| TC-70 | Click **Run 10 paid calls** repeatedly while it runs | The button is disabled while running; no duplicate calls. |
| TC-71 | Refresh the Sandbox mid-run | The run stops in the browser. Calls already paid or refunded stay so (see Verify). An open pot from the interrupted call is refunded by the keeper after expiry (`unreported`, about 2 min). |
| TC-72 | Stop `npm run dev` while on a page | Footer "Gateway unreachable" and a red banner; nothing claims success. Restart, then reload. |
| TC-73 | Kill the seller **before** a run (**Kill seller API**), then run | Every call refunds; nothing is ever charged without an on-chain refund. |
| TC-74 | `#/verify` with a random 32-byte value | "No escrow transaction mentions this call ID". |
| TC-75 | `#/receipt/0x123` | "That isn't a valid call ID". |
| TC-76 | Seller console: price `0` or `abc` | "Still needed: price"; the button stays disabled. |
| TC-77 | Seller console with a browser wallet, untick "No wallet…", click Register, then **reject** in the wallet | Red message "You rejected the transaction in your wallet. Nothing was registered." |
| TC-78 | Wrong network in the wallet | The console asks the wallet to switch to the deployment's chain. |
| TC-79 | Restart the gateway only (Ctrl+C and `npm run dev` again resets everything; for a gateway-only restart the dev watcher reloads on file save) | Past receipts reload from SQLite; the keeper resumes. |

---

## 9. Responsive and accessibility

| ID | Check | Expected |
|---|---|---|
| TC-80 | DevTools device toolbar at 375 × 812: open every page | No horizontal scrolling; the nav scrolls sideways inside its pill; long hashes wrap. |
| TC-81 | 768 px and 1440 px widths | Two-column layouts collapse to one below 900 px. |
| TC-82 | Keyboard only: Tab through Sandbox, Rule tester, Verify | A visible focus ring on every control; **Skip to content** appears on the first Tab. |
| TC-83 | States without colour | Every state also has text: PAID / REFUNDED / done / failed / not needed, ✓ / ✗ marks, and "agrees" / "DISAGREES". |
| TC-84 | OS "reduce motion" on | Animations stop. |

---

## 10. Automated suites (to run before submitting)

```powershell
npm run typecheck
```

```powershell
npm test
```

```powershell
npm run test:browser
```

```powershell
npm run build
```

```powershell
npm run tap02:live
```

- `npm test` runs core, contracts, and the gateway end-to-end suite on its own Hardhat chain.
- `npm run test:browser` needs `npm run dev` running, or starts it itself.
- `npm run tap02:live` is a read-only check against X Layer mainnet and needs internet.

Results of the last run are in `docs/TEST_RESULTS.md`.

---

## 11. Regression checklist

Tick each when it passes.

**Environment**
- [ ] `npm install` clean
- [ ] `npm run dev` starts all services
- [ ] `npm run doctor` → No problems found

**Landing and navigation**
- [ ] TC-01
- [ ] TC-02
- [ ] TC-03

**Sandbox**
- [ ] TC-10 paid
- [ ] TC-20 kill → refunds
- [ ] TC-21 refund receipt
- [ ] TC-22 drift dispute
- [ ] TC-23 other faults
- [ ] TC-24 unfunded

**Circuit and rule tester**
- [ ] TC-30
- [ ] TC-31
- [ ] TC-32
- [ ] TC-33
- [ ] TC-34
- [ ] TC-35

**Verify on-chain**
- [ ] TC-40
- [ ] TC-41
- [ ] TC-42
- [ ] TC-43
- [ ] TC-44

**Seller console and badge**
- [ ] TC-50
- [ ] TC-51
- [ ] TC-52

**Terminal agent**
- [ ] TC-60
- [ ] TC-61
- [ ] TC-62

**Edge cases**
- [ ] TC-70 to TC-79

**Responsive and accessibility**
- [ ] TC-80 to TC-84

**Automated**
- [ ] typecheck
- [ ] `npm test`
- [ ] `npm run test:browser`
- [ ] build
- [ ] `tap02:live`

**Ecosystem**
- [ ] `npm run tapeout -- --network xlayer` dry run prints "netlist accepted; needs 984 transistor tokens…"
- [ ] (after tape-out) `verify-processor.cjs` reports 0 mismatches

**Deployment readiness**
- [ ] `npm run preflight -- deploy` and `npm run preflight -- gateway` pass on the target network (see `docs/DEPLOYMENT_GUIDE.md`)
