# Demo walkthrough (≤ 3:00)

A recording script built only on flows verified on Dec 4, 2026 (local chain, real transactions, test token). Nothing in it needs editing to look successful. If a step fails on camera, reset and record again (see the bottom).

## Before recording

**Services:** in one terminal, run:

```powershell
npm run demo:reset
```

```powershell
npm run dev
```

Wait for the gateway box. In a second terminal, run `npm run doctor`; it must end with "No problems found."

**Browser tabs** (1920 × 1080, zoom 100%, dark OS theme fine):
1. `http://localhost:5173/#/` (Overview)
2. `http://localhost:5173/#/sandbox`: click **New demo agent**, then **Deposit 1.00 cdUSD into escrow**. Service `Live rate (B)`, pair `USDNGN`, auto-kill ticked.
3. `http://localhost:5173/#/rules`
4. `http://localhost:5173/#/sellers`

**Terminal** (optional, for beat 2b): repo root, font ≥ 16 pt.

**Editor tab** (beat 3): `packages/contracts/contracts/ClauseEscrow.sol` scrolled to `function dispute` and `_eval`.

Recording: 1920 × 1080, 30 fps, system audio off.

---

## 0:00–0:20 · The problem (tab 1)

> "An AI agent buys data the way a vending machine sells snacks: pay first, hope something comes out. When the API is down or sends garbage, the money is just gone. There's no chargeback for a $0.01 call."

Scroll to **What failed calls cost an agent**: 1,000,000 calls × 1% × $0.01 = **$100/mo**.

> "That's an illustrative number, not customer data. Change the inputs and it scales with you."

## 0:20–1:10 · The automatic refund (tab 2)

Click **Run 10 paid calls** and take your hands off the keyboard.

> "Each call locks its price in an on-chain escrow pot on its own. The agent checks the data and confirms, so the seller is paid."

At call 6 the line **✖ SELLER API KILLED HERE** appears.

> "Now the seller's API dies mid-run. Nobody clicks anything. The gateway signs that the seller never answered, and the escrow refunds each pot. That path can only ever refund."

**5 paid · 5 refunded** and **Refund landed with zero human action.** appear (about 15 s).

Click **Verify on-chain**. The page shows ✓ *Refund amount: 10000 base units to the buyer*, ✓ *Seller was not paid*, and the events `PotOpened → Refunded → Resolved`.

> "And this check isn't the gateway talking. My browser reads the chain directly."

*(2b, optional, if time allows: in the terminal run `npm run agent -- --calls 6 --kill-at 4`. It ends with "6/6 calls agree with the chain".)*

## 1:10–1:50 · Bad data and the trust boundary (tabs 2 → 3)

Back on the Sandbox: untick auto-kill, set **Drifts outside tolerance (Template B)**, click **Run 10 paid calls**, and open one **Receipt**.

> "This time the seller does answer, and signs its data, but the rate is 30 basis points off the quote. The agent disputes, and the escrow feeds 41 bytes to a public NAND circuit on-chain. The circuit says 0: refund."

Show **§0 What happened** (*Circuit verdict → 0*) and the 41-byte grid coloured by who signed each byte.

Switch to the editor:

> "The contract routes on the circuit's output. It holds no service rules of its own: `dispute` builds the bytes and calls `eval`."

Switch to tab 3, the Rule tester. Click **Reset to a paying example**, then click bit **b0** of byte 28. The verdict flips **1 → 0**. Click **previewVerdict()**; every evaluator row says *agrees*.

> "Reference model, gate simulator, TapeOut's TAP-02 netlist format, and the contract all agree."

## 1:50–2:20 · Commercial value (tab 4)

Click **Fill with a working example**, then **Register on-chain (no wallet)**. **Registered! Show the badge** appears. Click **Public badge page & on-chain check →**, then **Check the badge against the chain**: all **matches**.

> "Sellers like FX, KYC and airtime APIs in Nigeria and across Africa get a Provably Refundable badge that anyone can check on-chain. Clause earns a 1% fee only on calls that were actually delivered. Paid listings for the badge are our proposed model."

## 2:20–3:00 · Ecosystem and vision (tab 1, scroll to Trust boundary)

> "The circuits are TapeOut TAP-02 netlists: 984 and 1,566 NAND gates. We matched the live X Layer TapeOut processor bit-for-bit on 256 evaluations, and a dry-run tape-out shows TapeOut accepts our netlist. The last step is buying the transistor tokens to tape out. Until then, disputes run the same bytes on our own TAP-02 processor, and every screen says so. X Layer is the settlement chain. The site is a static build ready for DeWEB.
> Beyond refunds, it's a deterministic SLA layer for any machine-to-machine service: sealed terms, signed evidence, a public circuit."

End on the trust-boundary table.

---

## What is live vs. pending (say it if asked)

| Shown | Status |
|---|---|
| Escrow pots, refunds, disputes, verification | Real transactions on a local EVM chain, test token |
| Circuit evaluation | On-chain, by Clause's `Tap02Processor` running the TAP-02 netlist (not TapeOut's contract yet) |
| TapeOut | Evaluator parity with the live processor verified; tape-out needs transistor tokens |
| X Layer deployment, DeWEB publish | Configured and documented, not executed |
| Paid listings | Proposed, no billing |

## If something goes wrong on camera

| Problem | Fix |
|---|---|
| A call shows "Not charged" | Stop recording. Run `npm run demo:reset`, restart `npm run dev`, click **New demo agent**, deposit again. |
| The refund banner is slow | Refunds are synchronous; wait 2–3 s. If nothing changes, check the `npm run dev` terminal for errors. |
| "Can't reach the Clause gateway" | The gateway is still starting. Wait for its box in the terminal. |
| Rule tester shows a strange circuit ID | It's an old deployment. Reset and restart. |

Record again from "Before recording". Don't edit the video to fake an outcome; every number on screen comes from the chain.
