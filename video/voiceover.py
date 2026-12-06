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
    ("A1", "AI agents now", "AI agents now pay for APIs on their own. PennyHound is the guard dog for your agent's money. Think PayPal buyer protection, built for agents."),
    ("A2", "X402 proves the buyer", "x402 proves the buyer paid. It doesn't prove the seller delivered. If the API is down, late, or sends the wrong data, the agent's money is gone. And at machine speed, nobody is watching."),
    ("A3", "PennyHound watches", "PennyHound watches every call. The payment waits in escrow on X Layer. Delivered as promised? The seller gets paid. Down, late, or wrong? PennyHound brings the money back automatically, and the seller's bond pays a penalty. Disputes are judged on-chain by a public TAP-02 circuit."),
    ("R", "This isn't just", "This isn't just our idea. Researchers have identified this weakness too. A May 2026 paper found five practical attacks on x402, where agents can pay and still get nothing. Another proposes guaranteed compensation when an agent's task fails. PennyHound enforces that on-chain, call by call."),
    ("A4", "It's live", "It's live on X Layer testnet, so let's watch it guard."),
    ("B1", "I sign up", "I sign up with just a name. No wallet, no crypto. And PennyHound gives me an API key and test credit."),
    ("B2", "My agent calls", "My agent calls an exchange-rate API. The payment is held in escrow. The data arrives on time, and the seller gets paid. One cent."),
    ("B3", "Now the API", "Now the API goes down. Nobody clicks anything. PennyHound refunds me automatically, and the seller's bond pays me the price again. Failing costs the seller, not the buyer."),
    ("B4", "Every call gets", "Every call gets a receipt, with each step linked to its transaction on X Layer."),
    ("B5", "I don't have", "And you don't have to trust our server. This page reads directly from the chain: refund amount, recipient, seller not paid, bond paid out. All green."),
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

# ─── Shorten pauses, cutting ONLY inside measured silence ───────────────────
# The transcriber's word times are approximate, so cuts are placed by the audio itself: silencedetect finds the
# real pauses, and only their middles are removed. Speech, its breath-in and its decay are never touched.
KEEP_AFTER = 0.30   # silence kept after speech (lets words decay naturally)
KEEP_BEFORE = 0.18  # silence kept before speech (the breath-in)
BLOCK_GAP = 0.80    # total pause kept between blocks (the screen changes in the middle of it)
det = subprocess.run(["ffmpeg", "-hide_banner", "-i", src, "-af", "silencedetect=noise=-38dB:d=0.35", "-f", "null", "-"],
                     capture_output=True, text=True).stderr
sil, s0 = [], None
for line in det.splitlines():
    a = re.search(r"silence_start: (-?[\d.]+)", line)
    b = re.search(r"silence_end: ([\d.]+)", line)
    if a: s0 = max(0.0, float(a.group(1)))
    if b and s0 is not None: sil.append((s0, float(b.group(1)))); s0 = None
src_len = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src],
                               capture_output=True, text=True).stdout)
if s0 is not None: sil.append((s0, src_len))

# Which pause separates block b-1 from block b: the longest silence between their last and first words.
boundary_sil = {}
for b in range(1, len(BLOCKS)):
    last_prev, first_cur = W[starts[b] - 1]["e"], W[starts[b]]["s"]
    cands = [x for x in sil if x[1] > last_prev - 0.3 and x[0] < first_cur + 0.3]
    if cands: boundary_sil[b] = max(cands, key=lambda x: x[1] - x[0])

removed = []   # (src_from, src_to): audio taken out, always strictly inside a silence
for k, (a, z) in enumerate(sil):
    blk = next((b for b, x in boundary_sil.items() if x == (a, z)), None)
    if a <= 0.01:                      # leading silence: keep 0.25 s
        if z - 0.25 > 0: removed.append((0.0, z - 0.25)); continue
    if z >= src_len - 0.01:            # trailing silence: keep 0.9 s
        if a + 0.9 < z: removed.append((a + 0.9, z)); continue
    keep = BLOCK_GAP if blk else KEEP_AFTER + KEEP_BEFORE
    if z - a > keep + 0.05:
        after = keep * KEEP_AFTER / (KEEP_AFTER + KEEP_BEFORE)
        removed.append((a + after, z - (keep - after)))

import json as _j; open(os.path.join(OUT, "vo-removed.json"), "w").write(_j.dumps(removed))
def remap(x):
    """Source time → new time."""
    return x - sum(min(z, x) - a for a, z in removed if a < x)

kept, cur = [], 0.0
for a, z in sorted(removed):
    if a > cur: kept.append((cur, a))
    cur = max(cur, z)
if cur < src_len: kept.append((cur, src_len))
total = sum(z - a for a, z in kept)
block_start = {0: 0.0}
for b in range(1, len(BLOCKS)):
    if b in boundary_sil:
        a, z = boundary_sil[b]
        block_start[b] = (remap(a) + remap(z)) / 2      # middle of the kept pause
    else:
        block_start[b] = remap(W[starts[b]]["s"]) - 0.12  # no pause: cut just before the first word

# ─── Audio: keep the kept ranges (with 15 ms micro-fades at each join), then clean ─────────────
parts = [f"[0:a]atrim={a:.4f}:{z:.4f},asetpts=PTS-STARTPTS,afade=t=in:d=0.015,afade=t=out:st={max(0, z - a - 0.015):.4f}:d=0.015[p{k}]"
         for k, (a, z) in enumerate(kept)]
clean = ("highpass=f=85,lowpass=f=13000,afftdn=nf=-28:tn=1,deesser=i=0.35,"
         "equalizer=f=220:t=q:w=1.2:g=-2,equalizer=f=3200:t=q:w=1.4:g=2,"
         "acompressor=threshold=-22dB:ratio=3:attack=6:release=140:makeup=2,"
         "loudnorm=I=-16:TP=-1.5:LRA=8")
fc = ";".join(parts) + ";" + "".join(f"[p{k}]" for k in range(len(kept))) + f"concat=n={len(kept)}:v=0:a=1,aformat=sample_rates=48000:channel_layouts=mono,{clean}[a]"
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
                if l <= MAX + 10 and r <= MAX + 10 and abs(l - r) < score:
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

# Every spoken word on the cleaned timeline (edit.mjs uses these to land on-screen moments on the words).
open(os.path.join(OUT, "vo-words-clean.json"), "w").write(json.dumps(
    [{"w": w["w"].strip(), "s": round(remap(w["s"]), 3), "e": round(remap(w["e"]), 3)} for w in W], indent=0))
starts_new = [block_start[b] for b in range(len(BLOCKS))]
open(os.path.join(OUT, "vo-blocks.txt"), "w").write(",".join(f"{x:.3f}" for x in starts_new))
print("blocks:", " ".join(f"{BLOCKS[b][0]}@{x:.2f}" for b, x in enumerate(starts_new)))
print(f"captions: {len(events)} · cleaned audio {total:.1f}s (was {W[-1]['e']:.1f}s of speech end)")
