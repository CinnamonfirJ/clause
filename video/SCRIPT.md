# PennyHound: 2-minute demo script

**Format.** A short pitch over slides (like Quittance), then the live product (like MCPay). Your voice runs the whole time, and the screen changes under it.

**Length.** 1:55 at a calm pace (about 275 words). Don't rush. If you go long, I'll trim pauses, not words.

## How to record

- Record **audio only**: phone voice memo, laptop mic, anything. Use a quiet room and keep the mic a hand's width from your mouth.
- Read each block, then **pause for about 2 seconds** before the next one. I use those gaps to cut the screen exactly on your words.
- If you fluff a line, pause, then say the whole block again. I'll keep the last good take.
- Send me the file (m4a, mp3, wav or ogg, any of them).

---

## PART A: The pitch (slides)

**[A1 · Slide 1: title]** *≈ 6 s*
> AI agents can now pay for APIs on their own, one call at a time. This is PennyHound.

**[A2 · Slide 2: the problem]** *≈ 12 s*
> x402 proves the buyer paid. It doesn't prove the seller delivered. If the API is down, late, or sends the wrong data, the agent's money is gone. No refund, and at machine speed, nobody's watching.

**[A3 · Slide 3: the solution]** *≈ 15 s*
> PennyHound holds every call's payment in an escrow on X Layer. Delivered as promised? The seller gets paid. Down, late, or wrong? The buyer is refunded automatically, and the seller's bond pays a penalty. Disputes are judged on-chain by a public TAP-02 circuit. No human in the loop.

**[A4 · Slide 4: what ships]** *≈ 5 s*
> It's live on X Layer testnet. Here it is.

## PART B: The live demo (screen recording)

**[B1 · Home → sign up]** *≈ 9 s*
> I sign up with just a name. No wallet, no crypto. PennyHound gives me an API key and test credit.

**[B2 · Paid call]** *≈ 10 s*
> My agent calls an exchange-rate API. The payment is locked in escrow, the data arrives on time, and the seller is paid. One cent.

**[B3 · API down → refund]** *≈ 13 s*
> Now the API goes down. Nobody clicks anything. The escrow refunds me automatically, and the seller's bond pays me the price again. Failing costs the seller, not the buyer.

**[B4 · Receipt]** *≈ 7 s*
> Every call gets a receipt, with each step linked to its transaction on X Layer.

**[B5 · Verify on-chain]** *≈ 11 s*
> And you don't have to trust our server. This page reads the chain straight from your browser. Refund amount, who got it, seller not paid, bond paid out. All green.

**[B6 · APIs page: bonds + record]** *≈ 7 s*
> Every API shows its bond and an on-chain track record: paid, refunded, disputes lost.

**[B7 · Agent jobs: ERC-8183]** *≈ 9 s*
> PennyHound is also an evaluator for ERC-8183 agent jobs. The circuit decides who gets paid. No person can overrule it.

**[B8 · End card]** *≈ 6 s*
> x402 proves payment. PennyHound proves delivery, or gives your money back.

---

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
