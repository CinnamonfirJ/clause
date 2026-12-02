# Implementation decisions

Where the PRD was silent, ambiguous, or (in one case) unsafe as written, this is what we chose and why. PRD statements are quoted. Everything else is our assumption.

## Security corrections

### D1. `gatewaySig` is verified on-chain; `Service` gains an immutable `gateway` field
The PRD's `Attestation` struct carries a `gatewaySig`, but the `settleBatch` step list never verifies it. `settleBatch` is permissionless, and the seller signature only covers `{callId, responseHash, deliveredValue}`. Without the fix, **anyone (including the buyer) could resubmit a real seller signature with `arrival` rewritten to the far future and force a refund.** The fix: `ClauseEscrow` verifies an EIP-712 `GatewayAttestation{callId, responseHash, deliveredValue, arrival, statusOK}` against `Service.gateway`, an immutable field set at registration. Test: *"nobody can rewrite arrival/statusOK on a permissionless settle"*.

### D2. Failure-path attestation when the seller is dead
PRD step 2 requires a seller signature, but a killed seller can't sign anything. That would make the headline demo ("kill a seller's API → refund lands with zero human action") wait for voucher expiry. Our choice: if `statusOK == false` **and** `sellerSig` is empty, the escrow accepts a gateway-only attestation, but only with `responseHash == 0` and `deliveredValue == 0`. This stays inside the PRD §8 trust boundary, because the gateway is already the trusted party for `statusOK`. Every template ANDs `statusOK`, so this path can **only** refund, never pay. Tests: *"seller dead…"*, *"failure attestation must zero the delivery fields"*, *"statusOK=true without a seller signature is rejected"*.

### D3. `reclaim` requires the buyer's real signature
Otherwise anyone could void an arbitrary `callId` with a forged expired voucher and deny a seller payment for valid delivery (I4).

### D4. `MAX_VOUCHER_LIFETIME = 10 min` enforced on-chain
PRD: "Delayed withdraw: delay must exceed max voucher expiry (use 15 min)". We enforce `expiry − issuedAt ≤ 600 s` so the 15-minute withdraw delay always outlasts any voucher.

### D5. SSRF guard on seller upstream URLs
The gateway fetches seller-registered URLs. With `ALLOW_PRIVATE_UPSTREAMS=false` (default when `NODE_ENV=production`), loopback, private, link-local and CGNAT targets are refused at registration and before every fetch.

## Semantics the PRD left open

| # | Topic | Decision |
|---|---|---|
| D6 | What `reclaim` does to funds | Buyer funds are only debited at settlement, so before adjudication nothing is locked. `reclaim` voids the voucher and gives the call a terminal on-chain state (`Reclaimed`). It moves no tokens. |
| D7 | Where seller earnings go | Credited to the payee's internal escrow balance (pull model) and withdrawn via the same delayed withdraw. This avoids a reverting token transfer (blacklist, etc.) bricking a whole batch. |
| D8 | `feeBps` | Immutable constructor parameter of the escrow, copied into each `Service` at registration (so it's per-service immutable, PRD I5). Max 10%. Default 1% to a fixed `treasury`. |
| D9 | Bad items in a batch | Skipped with `Skipped(callId, reason)` and no state change; the rest of the batch settles. Only a length mismatch reverts the whole batch. |
| D10 | Order of steps 5 and 7 | The processor is evaluated before the debit, so a skipped item leaves no trace. The observable effect equals the PRD order, executed atomically. |
| D11 | `depositFor` | Added so a wallet-free demo agent can be funded on-chain by a faucet. It pulls from `msg.sender` and credits the beneficiary. Harmless. |
| D12 | Who picks `callId` | The gateway, at 402 time (random 32 bytes); the buyer signs it inside the voucher. Uniqueness is enforced on-chain. |
| D13 | Seller signs `{callId, responseHash, deliveredValue, sentAt}` | PRD §5 step 2 plus the `ts` from the architecture diagram, as `sentAt` (see D22). `arrival` still comes from the gateway and is what enters the circuit. |
| D14 | `statusOK` byte | The reference model treats only `0x01` as OK. Unresolved with the partner (see TAPE-X-INTEGRATION §9). |
| D15 | Plaintext quote | The 402 body includes `plaintextQuote` (UTF-8) and `plaintextQuoteB64` (exact bytes). The buyer client checks `hash8(bytes) == sealedHash` and, for JSON quotes with a `value` field, `value == quotedValue` before signing ("Buyer must approve the actual value before signing"). |
| D16 | Deadline | `deadline = quote time + service SLA` (seller-chosen, default 10 s; demo 3 s). `grace` is per-service and immutable. |
| D17 | Values | uint32 fixed-point with seller-chosen decimals (demo FX: 5 decimals). |
| D18 | Demo kill switch | Two scopes. **Global** closes the seller's API listener (connections are refused for everyone) and auto-revives after 2 min. **Session** makes the seller drop the socket for one demo session, so concurrent public visitors don't break each other. The sandbox uses session scope by default; `npm run agent -- --global` uses global. |
| D19 | Simulated mode | For a wallet-free, chain-free sandbox (PRD §7: "Simulated mode wallet-free"), a SQLite ledger mirrors `ClauseEscrow` step for step, including real EIP-712 recovery. It is labelled "simulated" everywhere, and its verdicts come from the reference model, never a circuit. |
| D20 | x402 headers | x402 v2-style `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE`, `scheme: "exact"`, `network: eip155:<chainId>`, `payTo: <escrow>`, plus `extensions.clause`. Deferred settlement is disclosed (PRD §6 "x402 honesty"). |
| D21 | Toolchain | Hardhat (no Foundry on the build machine), `evmVersion: paris`, OpenZeppelin pinned to 5.0.2 (later 5.x uses the Cancun `mcopy` opcode). Node's built-in `node:sqlite`, so there's no native DB dependency. |

## Narrowing the gateway trust gap

### D22. Seller-signed send time bounds the gateway's arrival (`MAX_TRANSIT_SKEW = 3 s`)
PRD §8 trusts the gateway for `arrival` and `statusOK`. Without TLS attestation that trust can't be removed, but it can be narrowed without touching the circuit:

- The seller signs `sentAt` (its own send time, header `X-Clause-Sent-At`) inside `SellerReceipt`; the gateway signs `sentAt` alongside `arrival` in `GatewayAttestation`.
- `ClauseEscrow` skips any delivered item where `|arrival − sentAt| > MAX_TRANSIT_SKEW` (`Skipped(…, 15 ArrivalOutOfBounds)`). The check runs after both signatures are verified. The failure path must carry `sentAt = 0`.
- The bundled gateway pre-checks the same bound and treats an out-of-window seller timestamp (bad clock or a lie) as a failed delivery, so it refunds the buyer instead of submitting an item the escrow would skip.
- The 41-byte circuit input is **unchanged**; the partner's netlists are unaffected.

What this closes: a gateway acting alone can no longer turn a late delivery into an on-time one (the direction that pays it a fee), nor push an on-time delivery past the deadline by more than 3 s. Both directions now need the seller to sign a false time.

What remains (still disclosed as the gap): the gateway can claim a failure for a call the seller answered. That path can only refund the buyer and costs the gateway its fee. Gateway + seller collusion on timing also remains. Closing these needs TLS attestation of the seller's response (roadmap).

Cost: about +600 gas per settled call (66,182/call in a batch of 10 with the DEV MOCK processor, from 65,581).

Requirement for sellers: an NTP-synced clock. ±3 s covers transit plus ordinary skew.

### D23. Reference NAND netlists and a gate-level simulator
`packages/core/src/netlist.ts` builds Templates E and B from NAND2 gates (984 and 1,566 gates, depth 75 and 79; the PRD estimated ~800 and ~1,350 for hand-optimised netlists). They are proven equal to the reference model on all 10,008 vectors plus 40,000 fully random inputs (`packages/core/test/netlist.test.ts`). The rule tester and the gateway's `/v1/rule/:id/test` now produce verdicts gate by gate (`engine.kind = "netlist-sim"`) and report agreement with the reference model. `npm run netlists` exports them as JSON and structural Verilog for the partner. They are a reference, not the taped-out circuit: the processor on X Layer stays authoritative.
