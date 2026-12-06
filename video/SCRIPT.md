# PennyHound: 2-minute demo script

**Format.** A short pitch over slides (like Quittance), then the live product (like MCPay). Your voice runs the whole time, and the screen changes under it.

**The idea to carry in your voice:** PennyHound is a guard dog for your agent's money, like PayPal buyer protection, built for agents. Calm and confident, not salesy.

**Length.** 1:55 at a calm pace (about 275 words). Don't rush. If you go long, I'll trim pauses, not words.

## How to record

- Record **audio only**: phone voice memo, laptop mic, anything. Use a quiet room and keep the mic a hand's width from your mouth.
- Read each block, then **pause for about 2 seconds** before the next one. I use those gaps to cut the screen exactly on your words.
- If you fluff a line, pause, then say the whole block again. I'll keep the last good take.
- Send me the file (m4a, mp3, wav or ogg, any of them).

---

## PART A: The pitch (slides)

**[A1 · Slide 1: title]** *≈ 8 s*
> AI agents now pay for APIs on their own. PennyHound is the guard dog for your agent's money. Think PayPal buyer protection, built for agents.

**[A2 · Slide 2: the problem]** *≈ 12 s*
> x402 proves the buyer paid. It doesn't prove the seller delivered. If the API is down, late, or sends the wrong data, the agent's money is gone, and at machine speed, nobody's watching.

**[A3 · Slide 3: the solution]** *≈ 15 s*
> PennyHound watches every call. The payment waits in an escrow on X Layer. Delivered as promised? The seller gets paid. Down, late, or wrong? PennyHound brings the money back automatically, and the seller's bond pays a penalty. Disputes are judged on-chain by a public TAP-02 circuit.

**[A4 · Slide 4: what ships]** *≈ 5 s*
> It's live on X Layer testnet. Let's watch it guard.

## PART B: The live demo (screen recording)

**[B1 · Home → sign up]** *≈ 9 s*
> I sign up with just a name. No wallet, no crypto. PennyHound gives me an API key and test credit.

**[B2 · Paid call]** *≈ 10 s*
> My agent calls an exchange-rate API. PennyHound holds the payment, the data arrives on time, and the seller is paid. One cent.

**[B3 · API down → refund]** *≈ 13 s*
> Now the API goes down. Nobody clicks anything. PennyHound refunds me automatically, and the seller's bond pays me the price again. Failing costs the seller, not the buyer.

**[B4 · Receipt]** *≈ 7 s*
> Every call gets a receipt, with each step linked to its transaction on X Layer.

**[B5 · Verify on-chain]** *≈ 11 s*
> And you don't have to trust our server. This page reads the chain straight from your browser. Refund, recipient, seller not paid, bond paid out. All green.

**[B6 · APIs page: bonds + record]** *≈ 7 s*
> Every API shows its bond and an on-chain track record, so your agent knows who to trust.

**[B7 · Agent jobs: ERC-8183]** *≈ 9 s*
> PennyHound also guards ERC-8183 agent jobs. The circuit decides who gets paid, and no person can overrule it.

**[B8 · End card]** *≈ 7 s*
> x402 proves payment. PennyHound guards it until delivery. A guard dog for your agent's money.

---

**[A1 · Slide 1: title]**
> AI agents now pay for APIs on their own. PennyHound is the guard dog for your agent's money. Think PayPal buyer protection, built for agents.

**[A2 · Slide 2: the problem]**
> x402 proves the buyer paid. It doesn't prove the seller delivered. If the API is down, late, or sends the wrong data, the agent's money is gone. And at machine speed, nobody's watching.

**[A3 · Slide 3: the solution]**
> PennyHound watches every call. The payment waits in escrow on X Layer. Delivered as promised? The seller gets paid. Down, late, or wrong? PennyHound brings the money back automatically, and the seller's bond pays a penalty. Disputes are judged on-chain by a public TAP-02 circuit.

**[R · The research: the real arXiv pages, key lines highlighted]** (recorded separately and spliced in)
> This isn't just our idea. Researchers have identified this weakness too. A May 2026 paper found five practical attacks on x402, where agents can pay and still get nothing. Another proposes guaranteed compensation when an agent's task fails. PennyHound enforces that on-chain, call by call.

*On screen: "Five Attacks on x402 Agentic Payment Protocol" (Li, Wang & Wang, arXiv 2605.11781) with "five concrete attacks" and "paid-but-denied outcomes" highlighted, then "Quantifying Trust: Financial Risk Management for Trustworthy AI Agents" (Hua et al., arXiv 2604.03976) with "predefined and contractually enforceable compensation in cases of execution failure" highlighted.*

**[A4 · Slide 4: what ships]**
> It's live on X Layer testnet. Let's watch it guard.

**[B1 · Home → sign up]**
> I sign up with just a name. No wallet, no crypto. PennyHound gives me an API key and test credit.

**[B2 · Paid call]**
> My agent calls an exchange-rate API. The payment is held in escrow, the data arrives on time, and the seller gets paid. One cent.

**[B3 · API down → refund]**
> Now the API goes down. Nobody clicks anything. PennyHound refunds me automatically, and the seller's bond pays me the price again. Failing costs the seller, not the buyer.

**[B4 · Receipt]**
> Every call gets a receipt, with each step linked to its transaction on X Layer.

**[B5 · Verify on-chain]**
> And you don't have to trust our server. This page reads directly from the chain. Refund amount, recipient, seller not paid, bond paid out. All green.

**[B6 · APIs page: bonds + record]**
> Every API shows its bond and an on-chain track record: paid, refunded, and disputes lost.

**[B7 · Agent jobs: ERC-8183]**
> PennyHound also evaluates ERC-8183 agent jobs. The circuit decides who gets paid, and no person can overrule it.

**[B8 · End card]**
> x402 proves payment. PennyHound guards it until delivery. A guard dog for your agent's money.

## What the viewer sees under each block

| Block | Screen |
|---|---|
| A1–A4 | Slides 1–4 (`video/out/slide-*.png`) |
| B1 | Home page → Get started → typing "Investor Demo" → API key appears |
| B2 | "1. Call the exchange-rate API" → **Paid** card (the 15–20 s testnet wait is cut) |
| B3 | "2. Call it while the API is down" → **Refunded** card, bond line |
| B4 | Receipt page, scrolling the lifecycle |
| B5 | Verify page, green PASS rows |
| B6 | APIs page with the bond pills and paid/refunded/disputes counts |
| B7 | Agent jobs page: job 1 Completed, job 2 Rejected, provider bond |
| B8 | End card (slide 5) |

## Accuracy notes (so nothing in the video overclaims)

- "Live on X Layer testnet" is true. Don't say "mainnet".
- "Public TAP-02 circuit" is true: TapeOut's circuit format, run on-chain by our processor until the tape-out. Don't say "TapeOut's processor".
- "Test credit" is cdUSD, a testnet token.
