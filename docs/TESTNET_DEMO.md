# Investor demo on X Layer testnet

Everything below was run end to end on X Layer testnet (chain 1952) on Dec 6, 2026. Every transaction is public on the testnet explorer. Each demo API has a **50 cdUSD seller bond** staked in the escrow.

## What's deployed

| Contract | Address |
|---|---|
| ClauseEscrow (holds each call's payment and each seller's bond) | [0xe866e7d8…15e6F7](https://www.okx.com/web3/explorer/xlayer-test/address/0xe866e7d8Db7a3D5f05709FC9d1eb708fdD15e6F7) |
| Tap02Processor (judges disputes on-chain, circuits 1 and 2) | [0x302AbCe0…a33729](https://www.okx.com/web3/explorer/xlayer-test/address/0x302AbCe08cB9231661067Ec343d414440Ea33729) |
| ERC-8183 job escrow (AgenticCommerce) | [0x82469c0D…Ca6352](https://www.okx.com/web3/explorer/xlayer-test/address/0x82469c0DDf84d548560E2d3e06169F719bCa6352) |
| ERC-8183 evaluator (PennyHoundEvaluator) | [0x891AcA90…22D752B](https://www.okx.com/web3/explorer/xlayer-test/address/0x891AcA90C7d749bb957f777EE88AC0c1F22D752B) |
| cdUSD test stablecoin | [0x8080b36f…8A3146](https://www.okx.com/web3/explorer/xlayer-test/address/0x8080b36fdf68c1E00862029688Ed5bC7A68A3146) |

## Start it (2 minutes before the meeting)

```powershell
npm run dev
```

Wait for the box that says `chain 1952 (X Layer testnet)`, then open http://localhost:5173.

## The demo (about 4 minutes)

1. **Home page.** One sentence: "PennyHound holds your AI's payment for each API call and gives it back automatically when the API fails."
2. **Get started.** Type a name and click **Create account**. A wallet is created behind the scenes and gets 1.00 cdUSD of test credit on-chain. No crypto wallet is needed.
3. **Call the exchange-rate API.** Takes about 15–20 s, since each step is a real testnet transaction. Result: **Paid — data delivered**, charged 0.01.
4. **Call it while the API is down.** Result: **Refunded — you were not charged**. Nobody clicked anything. The seller's bond also paid the buyer the price again, so failing costs the seller.
4b. **APIs page** (dashboard → APIs). Each API shows its seller bond and its on-chain record: paid, refunded, disputes won/lost, and how much the bond has paid out to buyers. These numbers come from the escrow contract, not our database.
5. **View proof** on the refund. Shows each step with a link to its testnet transaction, and a **Seller bond** line: +0.01 paid to the buyer from the bond.
6. **Verify on-chain.** Your browser reads the chain directly, not our server. Takes about 15–20 s. Every row is a green PASS: the refund amount, that it went to the buyer, that the seller wasn't paid, and that the seller's bond compensated the buyer.
7. **Bad data, judged by the circuit** (optional, terminal):

   ```powershell
   npm run agent -- --calls 4 --pair USDNGN --service 2 --fault drift --fault-at 3
   ```

   Calls 1–2 are paid. From call 3 the API sends a wrong exchange rate. The agent disputes, the circuit runs on-chain, and the buyer is refunded. It ends with "4/4 calls agree with the chain". Paste a refunded call ID into the Verify page to show **Circuit ran on-chain → verdict 0**.

8. **ERC-8183** (optional, explorer tabs). "PennyHound also works as the evaluator in the new ERC-8183 agent-job standard." Show the two evaluate transactions in [docs/ERC-8183.md](ERC-8183.md): job 1 delivered what was promised and the provider was paid; job 2 delivered other data and the client got a refund plus 0.10 from the provider's bond. The circuit decided both; no person did.

## Say this plainly if asked

- **Test money.** cdUSD is a test token on a testnet. No real funds move.
- **Our processor, not TapeOut's (yet).** Disputes are judged by our on-chain processor running the exact TAP-02 circuit bytes TapeOut takes. The Verify page labels it that way. Moving to TapeOut's processor on mainnet is a configuration change once the circuits are taped out.
- **Speed.** The waits are testnet block confirmations, not PennyHound.

## If something goes wrong

- **Page won't load:** stop the terminal (Ctrl+C) and run `npm run dev` again.
- **"Cannot reach PennyHound":** the gateway isn't running. Same fix.
- **Calls fail with a gas error:** the gateway wallet (`0x74bF…7BF1`) needs testnet OKB from the faucet. It had 0.05 OKB at setup, enough for thousands of calls.
- **Back to the local chain:** in `.env`, comment out `DEPLOYMENT_FILE`.
