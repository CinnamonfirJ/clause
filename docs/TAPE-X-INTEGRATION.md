# Tape X (TapeOut) integration

How Clause plugs into the TapeOut circuit processors on X Layer. What is verified, what is built, and the one step left.

> **Scope.** "Tape X" is read as the TapeOut-platform work on X Layer: the rule circuits, taping them out, the processor `eval`,
> circuit IDs, DeWEB/TapeKit publishing. Everything else (escrow, vouchers, gateway, seller, keeper, frontend) is Clause.

---

## 1. Verified facts (Dec 4, 2026)

| Fact | How it was verified |
|---|---|
| The processor ABI is **`eval(uint256 id, bytes inputs) returns (bytes)`** (TAP-02 §6) | Read TAP-02 (TapeOutProtocol/TAPs, `TAPs/TAP-02.md`), then an `eth_call` to the live X Layer processor `0xDd3F87Ef37e0CA4f04431eB70D8Ecb9227f4e82f`: `eval(1, 0x9f)` returned `bytes 0x01` |
| Inputs are packed **LSB-first**: input *i* = bit (*i* mod 8) of byte ⌊*i*/8⌋; outputs likewise, ⌈nOut/8⌉ bytes | TAP-02 §5 |
| Netlist bytes: records, no header. NAND = `0x00 a:u24 b:u24` (7 bytes). Signals: 0 = const 0, 1 = const 1, 2+*i* = input *i*, then one per record. Outputs = last *nOut* signals | TAP-02 §2–§4 and `assets/tap-02/reference.py` |
| **Clause's TAP-02 evaluator matches the live processor**: 256 of 256 inputs of circuit 1 (8 in, 3 out, 19 NAND) | `npm run tap02:live` (read-only `eth_call`s). Live outputs saved in `packages/core/fixtures/tapeout-196-dd3f87ef-circuit-1.json` |
| **Clause's Solidity `Tap02Processor` reproduces those 256 live outputs** | `packages/contracts/test/Tap02.test.cjs` |
| **The live processor accepts the Clause Template E netlist as well-formed** and stops only at payment | Read-only `eth_call` of `tapeout(templateE, 328, 1)` with the fee reverts `ERC1155InsufficientBalance(sender, 0, 984, 0)`: it wants 984 transistor tokens, exactly Template E's gate count |
| Tape-out cost on that processor | `TAPEOUT_FEE()` = 0.0013 OKB per circuit, plus 1 transistor token (ERC-1155 id 0) per gate: E 984, B 1,566 |
| Circuit IDs are sequential **per processor** (ids start at 1 in each processor contract) | TAP-02 §1, §6 |

### What this fixed

The escrow previously assumed `eval(...) returns (uint8)` and decoded the first return word as the verdict. Against a real TapeOut processor the first word of an ABI-encoded `bytes` is the offset (`0x20`), so **every dispute would have been refunded regardless of the data**. `ClauseEscrow._eval` now decodes TAP-02 `bytes` and reads output 0 (bit 0 of byte 0). It does so defensively: bounded copies, offset and length checks. A revert, an empty answer, an old-style `uint8` word or an out-of-range offset fails closed (`ProcessorCallFailed`, no funds move). The regression tests are in `Tap02.test.cjs` → "ClauseEscrow reads the TAP-02 return defensively".

## 2. What is built on the Clause side

| Piece | Where | Status |
|---|---|---|
| TAP-02 exporter + evaluator (TS) | `packages/core/src/tap02.ts` | Tested on all vectors + 10,000 random inputs; matches the live processor |
| Template E / B as TAP-02 netlists | `packages/core/netlists/template-{e,b}.tap02.hex`, `tap02-manifest.json` (`npm run netlists`) | E: 984 NAND records, keccak `0x50a4785a…`; B: 1,566 records, keccak `0x12e01025…`; nIn 328, nOut 1 |
| `Tap02Processor.sol` (Clause's NAND-only TAP-02 processor) | `packages/contracts/contracts/Tap02Processor.sol` | Default local processor: same netlist bytes and ABI as TapeOut, **not** TapeOut's contract |
| `ClauseEscrow._eval` (TAP-02 decoding) | `packages/contracts/contracts/ClauseEscrow.sol` | Done |
| Tape-out script (dry-run by default) | `packages/contracts/scripts/tapeout.cjs` (`npm run tapeout`) | Simulation verified against mainnet; sending needs funds (see §4) |
| Cross-check of any processor on all 10,008 vectors | `packages/contracts/scripts/verify-processor.cjs` | Reads TAP-02 `bytes` |
| Live evaluator check | `packages/core/scripts/tap02-live-check.ts` (`npm run tap02:live`) | Done |
| In-browser verification of which processor decided a call | Verify page, §4 "TapeOut execution" | Done |

## 3. Execution modes and what each proves

| Mode | Processor | What a verdict means |
|---|---|---|
| Local chain (`npm run dev`) — **default** | `Tap02Processor` (Clause), circuits 1 and 2 | Gate-by-gate on-chain evaluation of the exact TAP-02 netlist bytes. **Not** TapeOut execution. Labelled "TAP-02 circuit · local processor" everywhere |
| X Layer testnet / mainnet without `PROCESSOR_ADDRESS` | `Tap02Processor` deployed by `deploy.cjs` | Same as above, on a public chain |
| Any network with `PROCESSOR_ADDRESS` + `CIRCUIT_ID_E/B` | the TapeOut processor | Real TapeOut evaluation. The Verify page reports "Evaluated by a TapeOut processor: pass" and checks the on-chain netlist hash against Clause's published netlist |

Nothing silently falls back. The gateway, receipts, seller console and Verify page all name the processor that decided.

## 4. The remaining external step: tape out on X Layer

Needs a wallet holding **OKB** (2 × 0.0013 fee + gas) and **2,550 transistor tokens** (984 + 1,566) for the processor you tape out on. Taping out onto someone else's processor (the hackathon rules allow building on existing processors) burns *your* transistor tokens. Alternatively, create your own processor through the TapeOut factory (`0x1f09DAeFA827f02CBb40967cc91b259763760761` per TAP-10, unverified by us) and tape out there.

```powershell
# 1. simulate (no transaction): prints requirements and whether the netlists are accepted
$env:TAPEOUT_PROCESSOR="0xDd3F87Ef37e0CA4f04431eB70D8Ecb9227f4e82f"   # or your own processor
npm run tapeout -- --network xlayer

# 2. send (spends OKB and burns transistor tokens) — only when you mean it
$env:DEPLOYER_PRIVATE_KEY="0x…"; $env:TAPEOUT_SEND="yes"
npm run tapeout -- --network xlayer          # prints PROCESSOR_ADDRESS / CIRCUIT_ID_E / CIRCUIT_ID_B

# 3. prove the taped-out circuits: all 10,008 vectors, read-only
cd packages/contracts
$env:PROCESSOR_ADDRESS="0x…"; $env:CIRCUIT_ID_E="…"; $env:CIRCUIT_ID_B="…"
npx hardhat run scripts/verify-processor.cjs --network xlayer   # expect 0 mismatches, 0 errors

# 4. deploy the escrow against them (see docs/DEPLOYMENT_GUIDE.md)
```

After step 2, the script checks that `keccak256(netlist(id))` on-chain equals the local netlist file before it prints the IDs.

## 5. Open questions

1. **Factory sealing.** TAP-02 notes the processor factory is not yet sealed, so stored netlists are not guaranteed immutable until it is. Clause's Verify page re-checks the netlist hash on every verification.
2. **Gas.** Eval through `Tap02Processor` measures about 278k gas (Template E) and 386k (Template B) per eval call, including the 21k base. TAP-02 reports about 2,317 gas per gate on the live processor, which estimates about 2.3M (E) and 3.6M (B) per dispute. Only *disputed* calls pay this (the pot flow settles confirmed, failed and silent calls without evaluation). PRD §10's optimistic fallback is effectively what the pot flow does.
3. **DeWEB / TapeKit.** `packages/web` builds to a static `dist/` with relative paths and hash routing (`VITE_GATEWAY_URL` for a separate gateway). The publish flow was not run: it needs the DeWEB tooling and a funded account.
4. **`statusOK` byte.** Clause's circuits treat only `0x01` as OK, and the encoder only writes `0x00`/`0x01`.
