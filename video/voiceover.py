"""
Turns a voice-over recording + its word timestamps (faster-whisper JSON) into:
  - out/vo-clean.wav   : long pauses shortened, then denoised / de-essed / compressed / loudness-normalised
  - out/vo-blocks.txt  : block start times (seconds, in the cleaned audio) for edit.mjs --blocks
  - out/captions.ass   : captions, from the corrected text below, timed to the spoken words

python -I video/voiceover.py <recording> <words.json>
"""
import json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
src, words_json = sys.argv[1], sys.argv[2]

# What was actually said, block by block (the transcriber's mishearings corrected). `first` = the first spoken
# word(s) of the block as the transcriber wrote them, used to find where each block starts.
BLOCKS = [
    ("A1", "EI agents now", "AI agents now pay for APIs on their own. PennyHound is the guard dog for your agent's money. Think PayPal buyer protection, built for agents."),
    ("A2", "X402 proves the buyer", "x402 proves the buyer paid. It doesn't prove the seller delivered. If the API is down, late, or sends the wrong data, the agent's money is gone. And at machine speed, nobody is watching."),
    ("A3", "PennyHound watches", "PennyHound watches every call. The payment waits in escrow on X Layer. Delivered as promised? The seller gets paid. Down, late, or wrong? PennyHound brings the money back automatically, and the seller's bond pays a penalty. Disputes are judged on-chain by a public TAP-02 circuit."),
    ("A4", "It's live", "It's live on X Layer testnet, so let's watch it guard."),
    ("B1", "I sign up", "I sign up with just a name. No wallet, no crypto. And PennyHound gives me an API key and test credit."),
    ("B2", "My agent calls", "My agent calls an exchange-rate API. The payment is held in escrow. The data arrives on time, and the seller gets paid. One cent."),
    ("B3", "Now the API", "Now the API goes down. Nobody clicks anything. PennyHound refunds me automatically, and the seller's bond pays me the price again. Failing costs the seller, not the buyer."),
    ("B4", "Every call gets", "Every call gets a receipt, with each step linked to its transaction on X Layer."),
    ("B5", "I don't have", "You don't have to trust our server. This page reads directly from the chain: refund amount, recipient, seller not paid, bond paid out. All green."),
    ("B6", "Every API shows", "Every API shows its bond and an on-chain track record: paid, refunded, disputes lost."),
    ("B7", "PennyHound also", "PennyHound also evaluates ERC-8183 agent jobs. The circuit decides who gets paid, and no person can overrule it."),
    ("B8", "That's one", "x402 proves payment. PennyHound guards it until delivery. A guard dog for your agent's money."),
]

segs = json.load(open(words_json))
W = [w for s in segs for w in s["words"]]
norm = lambda t: re.sub(r"[^a-z0-9']", "", t.lower())
toks = [norm(w["w"]) for w in W]

# ─── Where each block starts (index into W) ─────────────────────────────────
starts, at = [], 0
for bid, first, _ in BLOCKS:
    key = [norm(x) for x in first.split()]
    for i in range(at, len(W)):
        if toks[i : i + len(key)] == key:
            starts.append(i)
            at = i + 1
            break
    else:
        sys.exit(f"could not find the start of {bid}: {first!r}")
ends = starts[1:] + [len(W)]

# ─── Keep speech, shorten pauses ────────────────────────────────────────────
PAD = 0.14          # breath kept around speech
GAP_IN = 0.40       # longest pause inside a block
GAP_BLOCK = 0.75    # pause between blocks (the screen changes in the middle of it)
spans = []          # (src_start, src_end, block_index)
for b, (i0, i1) in enumerate(zip(starts, ends)):
    cur = None
    for w in W[i0:i1]:
        s, e = w["s"] - PAD, w["e"] + PAD
        if cur and s - cur[1] <= GAP_IN:
            cur[1] = max(cur[1], e)
        else:
            if cur:
                spans.append((cur[0], cur[1], b))
            cur = [s, e]
    spans.append((cur[0], cur[1], b))

# Lay the spans out on the new timeline.
out_spans, t, block_start = [], 0.25, {}
for k, (s, e, b) in enumerate(spans):
    s = max(0.0, s)
    if k > 0:
        prev_b = spans[k - 1][2]
        gap_src = s - spans[k - 1][1]
        gap = GAP_BLOCK if b != prev_b else min(max(gap_src, 0.12), GAP_IN)
        if b != prev_b:
            block_start[b] = t + gap / 2
        t += gap
    out_spans.append((s, e, t))
    t += e - s
total = t + 0.9
block_start[0] = 0.0

def remap(x):
    """Source time → new time (clamped into the span that holds it)."""
    best = None
    for s, e, n in out_spans:
        if s <= x <= e:
            return n + (x - s)
        if x < s:
            return n if best is None else best
        best = n + (e - s)
    return best

# ─── Audio: cut + clean ─────────────────────────────────────────────────────
parts = [f"[0:a]atrim={s:.3f}:{e:.3f},asetpts=PTS-STARTPTS,afade=t=in:d=0.03,afade=t=out:st={e - s - 0.04:.3f}:d=0.04[p{k}]"
         for k, (s, e, _) in enumerate(out_spans)]
silences, chain = [], []
for k, (s, e, n) in enumerate(out_spans):
    lead = n - (out_spans[k - 1][2] + out_spans[k - 1][1] - out_spans[k - 1][0] if k else 0)
    silences.append(f"anullsrc=r=48000:cl=mono,atrim=0:{max(lead, 0.001):.3f}[z{k}]")
    chain += [f"[z{k}]", f"[p{k}]"]
tail = f"anullsrc=r=48000:cl=mono,atrim=0:{total - (out_spans[-1][2] + out_spans[-1][1] - out_spans[-1][0]):.3f}[zt]"
clean = ("highpass=f=85,lowpass=f=13000,afftdn=nf=-28:tn=1,deesser=i=0.35,"
         "equalizer=f=220:t=q:w=1.2:g=-2,equalizer=f=3200:t=q:w=1.4:g=2,"
         "acompressor=threshold=-22dB:ratio=3:attack=6:release=140:makeup=2,"
         "loudnorm=I=-16:TP=-1.5:LRA=8")
fc = ";".join(parts + silences + [tail]) + ";" + "".join(chain) + f"[zt]concat=n={len(chain) + 1}:v=0:a=1,aformat=sample_rates=48000:channel_layouts=mono,{clean}[a]"
script = os.path.join(OUT, "vo-filter.txt")
open(script, "w").write(fc)
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-/filter_complex", script, "-map", "[a]", "-ar", "48000", os.path.join(OUT, "vo-clean.wav")], check=True)

# ─── Captions ───────────────────────────────────────────────────────────────
def ass_time(x):
    x = max(0, x)
    h, m, s = int(x // 3600), int(x % 3600 // 60), x % 60
    return f"{h}:{m:02d}:{s:05.2f}"

events = []
for b, (bid, _, text) in enumerate(BLOCKS):
    spoken = W[starts[b] : ends[b]]
    said = text.split()
    # Map each written word onto the spoken words proportionally (counts differ slightly after correction).
    def t_of(j, edge):
        k = min(len(spoken) - 1, round(j * (len(spoken) - 1) / max(1, len(said) - 1)))
        return remap(spoken[k]["s"] if edge == "s" else spoken[k]["e"])
    # Chunk: break after sentence punctuation, or at ~38 characters on a comma / natural break.
    chunks, cur = [], []
    # Sentences first; a sentence longer than one comfortable line is split into balanced halves, preferring a comma.
    MAX = 46
    def split(idx):
        txt = " ".join(said[i] for i in idx)
        if len(txt) <= MAX or len(idx) < 4:
            return [idx]
        best, score = None, 1e9
        # A comma where both sides fit on a line wins outright (most balanced such comma).
        for k in range(2, len(idx) - 1):
            if said[idx[k - 1]].endswith(","):
                l, r = len(" ".join(said[i] for i in idx[:k])), len(" ".join(said[i] for i in idx[k:]))
                if l <= MAX + 4 and r <= MAX + 4 and abs(l - r) < score:
                    best, score = k, abs(l - r)
        if best:
            return [idx[:best], idx[best:]]
        for k in range(2, len(idx) - 1):  # never leave fewer than 2 words on a line
            left = len(" ".join(said[i] for i in idx[:k]))
            sc = abs(left - len(txt) / 2) - (14 if said[idx[k - 1]].endswith(",") else 0)
            if sc < score:
                best, score = k, sc
        return split(idx[:best]) + split(idx[best:])
    for j, wd in enumerate(said):
        cur.append(j)
        if re.search(r"[.?!:]$", wd):
            chunks += split(cur)
            cur = []
    if cur:
        chunks += split(cur)
    for c in chunks:
        s, e = t_of(c[0], "s"), t_of(c[-1], "e")
        events.append([s - 0.05, e + 0.25, " ".join(said[i] for i in c)])
# No overlaps: each caption ends when the next begins.
for a, nxt in zip(events, events[1:]):
    a[1] = min(a[1], nxt[0] - 0.02)

ass = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Segoe UI Semibold,40,&H00FFF2F5,&H00FFF2F5,&H00120B0A,&H00120B0A,0,0,0,0,100,100,0,0,1,0,0,2,80,80,30,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
for s, e, txt in events:
    ass += f"Dialogue: 0,{ass_time(s)},{ass_time(e)},Cap,,0,0,0,,{{\\fad(90,90)}}{txt}\n"
open(os.path.join(OUT, "captions.ass"), "w", encoding="utf-8").write(ass)

starts_new = [block_start[b] for b in range(len(BLOCKS))]
open(os.path.join(OUT, "vo-blocks.txt"), "w").write(",".join(f"{x:.3f}" for x in starts_new))
print("blocks:", " ".join(f"{BLOCKS[b][0]}@{x:.2f}" for b, x in enumerate(starts_new)))
print(f"captions: {len(events)} · cleaned audio {total:.1f}s (was {W[-1]['e']:.1f}s of speech end)")
