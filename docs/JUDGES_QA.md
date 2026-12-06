# Judges' Q&A

Short, honest answers that match the code as of Dec 4, 2026. File references are the source of truth.

## Product

**What problem does Clause solve?**
An AI agent paying for an API over x402 has no refund when the call fails, returns bad data or arrives late. Clause locks each payment in an on-chain escrow pot for that one call. Rules fixed before payment then decide whether the seller is paid or the buyer refunded. No support desk, no company deciding.

**Who is it for?**
Agents (and their operators) buying per-call APIs, and the small API businesses selling to them: FX and financial data, KYC and identity lookups, airtime and telecom APIs, especially where a failed call is expensive and trust is thin (e.g. Nigerian and African developer businesses). These are target use cases, not customers.

**How big is the problem?**
Illustrative only: 1,000,000 paid calls a month, 1% failing, $0.01 per call → $100 a month paid for nothing. The calculator on the landing page lets you plug in your own numbers. We have no measured customer data.

**How does Clause make money?**
Implemented: a protocol fee on *paid* calls (`feeBps`, 1% by default, immutable per deployment, max 10%, to a treasury). Refunded calls pay no fee. Proposed, not built: a paid "Provably Refundable" listing for sellers (e.g. $9/month). The badge and its public on-chain check exist; billing does not.

## Architecture

**What happens to one call?** (`ClauseEscrow.sol`, pot flow)
1. The gateway returns 402 with the seller's exact quoted bytes and their hash.
2. The buyer signs an EIP-712 voucher committing hash, value, tolerance and deadline.
3. `open` locks the price in a pot.
4. The seller delivers and signs a receipt (`claim`), or signs a failure (`reportFailure`, instant refund).
5. The buyer confirms (instant pay) or disputes (circuit decides), or stays silent (seller paid when the window closes).
6. If nobody reports before expiry, the buyer is refunded.

**Why TapeOut? Why not write the rules in Solidity?**
The rule is a fixed NAND circuit in TapeOut's TAP-02 format (984 gates for Template E, 1,566 for B). It is public, content-hashed and replayable by anyone with the 41 input bytes. The escrow has no rule logic of its own: it builds the 41 bytes from signed data and routes on the circuit's 1-bit output. A seller picks a template; the rule cannot drift after a buyer pays. Writing it in Solidity would work technically, but the escrow would then hold the rules, and each new rule would need a new contract audit instead of a new circuit.

**Does the contract really hold no rules?**
It holds no *service-level* rules: delivery, hash match, tolerance and lateness are all in the circuit. It does enforce financial and protocol invariants: signatures, expiry, one resolution per call, balance conservation, the ±3 s timing bound and the dispute window. Precisely: "The contract routes on the circuit's output; it holds no rules of its own" refers to the SLA rules.

**Is the real TapeOut circuit deployed?**
Not yet. What is verified:
- Clause's TAP-02 evaluator matches the live X Layer TapeOut processor on all 256 inputs of an existing circuit.
- Clause's Solidity `Tap02Processor` reproduces those live outputs.
- The live processor accepts the Clause Template E netlist as well-formed in a dry run; it stops only because the tape-out burns 984 transistor tokens we don't hold.

Taping out both templates needs 0.0026 OKB in fees plus 2,550 transistor tokens (`npm run tapeout`, docs/TAPE-X-INTEGRATION.md §4). Until then, disputes run on Clause's `Tap02Processor`, which runs the same netlist bytes through the same ABI. Every screen labels it "not the TapeOut processor".

**Which parts are mocked?**
- **Test token:** the local and testnet deployments use `MockUSD`, a 6-decimal test token.
- **FX seller:** the bundled FX seller serves real-time-style rates but is a demo seller.
- **Processor:** `MockRuleProcessor` is only used in some unit tests.
- **Not mocked:** nothing in the escrow, gateway, signatures or circuit path is mocked. The local chain is a real EVM with real transactions.

**Why X Layer?**
Low-cost EVM transactions make per-call escrow practical, and the TapeOut processors live there. Measured on the local chain: opening a pot used 164,593 gas and a signed-failure refund 56,441 gas. The network is configured for X Layer testnet (chain 1952) and mainnet (196). It has not been deployed to either yet.

**How does it scale to millions of calls?**
Each paid call is its own pot, so there's no shared state between calls. Only disputed calls pay for circuit evaluation; confirmed, failed and silent calls settle with cheap signature checks. The keeper finalizes expired windows in batches (`finalizeMany`). The gateway is a single Node process with SQLite; a multi-instance deployment would need a shared database and rate limiter (not built).

## Security and trust

**What does each party sign?** (`packages/core/src/eip712.ts`)
- **Buyer:** `Voucher` (terms), `Confirm`, `Dispute`.
- **Seller:** `SellerReceipt{callId, responseHash, deliveredValue, sentAt}` or `Failure{callId}`.
- **Gateway:** `GatewayAttestation{…, sentAt, arrival, statusOK}`, or `Failure{callId}` only while the pot is still open (the seller never answered).

**What does the circuit verify?**
Template E: `statusOK ∧ responseHash == sealedHash ∧ arrival ≤ deadline + grace`.
Template B: `statusOK ∧ |delivered − quoted| ≤ tolerance ∧ arrival ≤ deadline + grace`.
On the 41 bytes the escrow builds from the voucher, the seller-signed receipt and the gateway's arrival.

**What does the contract verify?**
- **Signatures:** every signature (buyer, seller, gateway) against the addresses fixed at registration.
- **Timing:** voucher lifetime ≤ 10 min, expiry, and |arrival − sentAt| ≤ 3 s.
- **Lifecycle:** one resolution per call, and that only the buyer can confirm or dispute, within the window.
- **Funds:** pending-withdrawal rules and balances.

**Can a seller fabricate a successful delivery?**
The seller signs what it delivered, and the gateway checks that signature against the hash of the bytes it actually received (and the body's value against the signed value) before submitting a claim. If the data breaks the terms, the buyer disputes and the circuit refunds. A seller and gateway colluding could submit a false claim, but the buyer can still dispute it, and the circuit judges the signed values.

**What if the gateway lies?**
- **Arrival time:** the gateway is trusted for it, but only within ±3 s of the seller-signed send time. It cannot make a late delivery look on time (or the reverse) by more than that alone.
- **Failure claims:** it can claim a failure only before the seller's success claim lands, and that can only refund the buyer. A gateway can therefore grief a seller (force refunds), but it cannot steal from the buyer or pay a seller for bad data.
- **Collusion:** gateway + seller collusion on timing is possible.
- **Roadmap:** TLS attestation of the seller's response would remove the gateway from the trust set.

**Can the gateway suppress a valid delivery?**
Yes: it can withhold the seller's claim and attest a failure, refunding the buyer. This is disclosed. It harms the seller, not the buyer.

**Can the buyer get multiple refunds?**
No. Each `callId` resolves exactly once (`callStatus` becomes terminal). This is tested in `Pot.test.cjs` and `ClauseEscrow.test.cjs`, and checked in the randomized invariant test.

**What prevents replaying evidence?**
`callId` uniqueness on-chain, voucher expiry, and EIP-712 domains bound to the chain ID and the escrow address. A signature from one deployment or chain is invalid on another.

**How are timestamps validated?**
- **Voucher times:** `issuedAt` and `expiry` are checked against `block.timestamp`.
- **Arrival vs. send time:** `arrival` (gateway) must be within ±3 s of `sentAt` (seller), so both parties must agree.
- **Deadline:** the circuit checks `arrival ≤ deadline + grace`.
- **What this is not:** none of these are independent proofs of wall-clock time; they are consistency checks between two signers. Sellers need NTP.

**What if the evaluator is unavailable?**
`settleBatch` skips the item with no state change. `dispute` reverts and can be retried. If the processor stays down for the whole dispute window, the seller is paid when the window closes. That is a deliberate trade-off (D29): refunding on evaluator failure would let a buyer starve the inner call of gas and force refunds.

**Was it audited?**
No independent audit. There is an internal review, 66 contract tests (adversarial cases, randomized invariants, malformed processor answers, 10,008 on-chain vectors per processor), and documented fixes in `docs/DECISIONS.md`.

## Verification

**How can I check a call myself?**
On the Verify page, paste a call ID or a transaction hash. Your browser reads the escrow events, transaction receipts and contract state from the chain's RPC, replays any circuit verdict three ways (on-chain `previewVerdict`, the reference model, and the TAP-02 netlist in your browser) and reports whether a TapeOut processor decided it. From a terminal: `npm run agent` ends with the same on-chain check for every call it made.

**Are the circuits proven correct?**
Tested, not formally proven:
- Reference model vs. NAND netlists on 10,008 vectors (8 PRD-mandatory, 10,000 seeded-random) plus 40,000 random inputs.
- TAP-02 netlists on the same vectors plus 10,000 random inputs.
- On-chain evaluation of all 10,008 vectors through the escrow, on both `NetlistProcessor` and `Tap02Processor`.
- Parity of our evaluator with 256 live X Layer outputs.

It is empirical parity on finite sets, not a proof.
