/**
 * Builds the PennyHound video from video/timeline.json, the slides and the raw demo recording.
 *
 *   node video/edit.mjs                         → video/out/pennyhound-preview.mp4 (silent, script-estimate timing)
 *   node video/edit.mjs --audio vo.m4a          → video/out/pennyhound-demo.mp4 (your voice; block lengths read
 *                                                 from the pauses in the recording, see --blocks)
 *   node video/edit.mjs --audio vo.m4a --blocks 0,6.1,18.4,...   (explicit block start times, seconds, 12 values)
 *
 * Each demo block's ranges are played back-to-back and sped up (≤ 2.2×) or held on the last frame so the block
 * lasts exactly as long as its narration. Every clip fades in/out against the brand background, 0.2 s.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
const work = join(out, 'edit');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const audio = opt('--audio') ? resolve(opt('--audio')) : null;
const tl = JSON.parse(readFileSync(join(here, 'timeline.json'), 'utf8'));
const blocks = tl.blocks;
let blockStart = null;
const RAW = join(out, 'demo-raw.mp4');
const BG = '0x0A0B12';
const FPS = 30;
const ff = (a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: ['ignore', 'pipe', 'inherit'] });
const probe = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim());

// ─── Block lengths from the voice-over ─────────────────────────────────────
if (audio) {
  let starts = opt('--blocks')?.split(',').map(Number);
  const total = probe(audio);
  if (!starts) {
    // Find the pauses (≥ 1.1 s of silence) and take the longest N-1 as block boundaries.
    const text = spawnSync('ffmpeg', ['-hide_banner', '-i', audio, '-af', `silencedetect=noise=${opt('--noise') ?? '-35dB'}:d=1.1`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const sil = [];
    let s = null;
    for (const line of text.split(/\r?\n/)) {
      const a = line.match(/silence_start: ([\d.]+)/);
      const b = line.match(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/);
      if (a) s = Number(a[1]);
      if (b && s !== null) sil.push({ start: s, end: Number(b[1]), d: Number(b[2])}), (s = null);
    }
    const inner = sil.filter((x) => x.start > 0.5 && x.end < total - 0.5);
    if (inner.length < blocks.length - 1) throw new Error(`found ${inner.length} pauses, need ${blocks.length - 1}; pass --blocks`);
    const cuts = inner.sort((a, b) => b.d - a.d).slice(0, blocks.length - 1).sort((a, b) => a.start - b.start);
    // A boundary sits in the middle of its pause, so each block keeps a breath on both sides.
    starts = [0, ...cuts.map((c) => (c.start + c.end) / 2)];
    console.log('block starts from pauses:', starts.map((x) => x.toFixed(2)).join(', '));
  }
  if (starts.length !== blocks.length) throw new Error(`need ${blocks.length} block starts, got ${starts.length}`);
  blockStart = starts;
  blocks.forEach((b, i) => (b.dur = +((starts[i + 1] ?? total + 0.6) - starts[i]).toFixed(3)));
}

// ─── Render each block as its own clip ─────────────────────────────────────
const fade = (d) => `fade=t=in:st=0:d=0.2:color=${BG},fade=t=out:st=${(d - 0.2).toFixed(3)}:d=0.2:color=${BG}`;
const clips = [];
for (const [i, b] of blocks.entries()) {
  const file = join(work, `${String(i).padStart(2, '0')}-${b.id}.mp4`);
  const frames = Math.round(b.dur * FPS);
  if (b.slide) {
    // Slow push-in on the slide so it never looks frozen.
    ff([
      '-loop', '1', '-i', join(out, `slide-${b.slide}.png`), '-t', String(b.dur),
      '-vf', `scale=3840:-1,zoompan=z='1+0.035*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=${FPS},${fade(b.dur)},format=yuv420p`,
      '-frames:v', String(frames), '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', file,
    ]);
  } else if (b.ranges.some((r) => r.length > 2)) {
    // Word-cued block: each range after the first starts on a spoken word (third element, e.g. "five" or
    // "compensation-0.4"), read from out/vo-words-clean.json, and is sped or slowed to fill until the next cue.
    if (!blockStart) throw new Error(`${b.id} is word-cued; it needs --audio`);
    const words = JSON.parse(readFileSync(join(out, 'vo-words-clean.json'), 'utf8'));
    const norm = (t) => t.toLowerCase().replace(/[^a-z0-9']/g, '');
    let from = blockStart[i];
    const at = b.ranges.map(([, , cue], k) => {
      if (k === 0) return 0;
      const [word, shift] = cue.split(/(?=[+-]\d)/);
      const w = words.find((x) => x.s >= from - 0.3 && norm(x.w) === norm(word));
      if (!w || w.s > blockStart[i] + b.dur) throw new Error(`${b.id}: cue "${cue}" not spoken in the block`);
      from = w.s;
      return Math.max(0, w.s + Number(shift ?? 0) - blockStart[i]);
    });
    const parts = b.ranges.map(([a, z], k) => {
      const len = (at[k + 1] ?? b.dur) - at[k];
      const sp = (z - a) / len;
      console.log(`${b.id}.${k}: raw ${a}-${z} → ${at[k].toFixed(2)}s +${len.toFixed(2)}s (×${sp.toFixed(2)})`);
      return `[0:v]trim=${a}:${z},setpts=(PTS-STARTPTS)/${sp.toFixed(5)},fps=${FPS},trim=0:${len.toFixed(4)},setpts=PTS-STARTPTS[r${k}]`;
    });
    ff([
      '-i', join(out, b.src ?? 'demo-raw.mp4'),
      '-filter_complex', `${parts.join(';')};${b.ranges.map((_, k) => `[r${k}]`).join('')}concat=n=${b.ranges.length}:v=1:a=0,tpad=stop_mode=clone:stop_duration=1,trim=0:${b.dur},setpts=PTS-STARTPTS,${fade(b.dur)},format=yuv420p[v]`,
      '-map', '[v]', '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', file,
    ]);
  } else {
    const src = b.ranges.reduce((s, [a, z]) => s + (z - a), 0);
    const speed = Math.min(2.2, Math.max(0.65, src / b.dur));
    const trims = b.ranges.map(([a, z], k) => `[0:v]trim=${a}:${z},setpts=PTS-STARTPTS[r${k}]`).join(';');
    const cat = `${b.ranges.map((_, k) => `[r${k}]`).join('')}concat=n=${b.ranges.length}:v=1:a=0[c]`;
    const hold = Math.max(0, b.dur - src / speed);
    ff([
      '-i', b.src ? join(out, b.src) : RAW,
      '-filter_complex', `${trims};${cat};[c]setpts=PTS/${speed.toFixed(4)},fps=${FPS},tpad=stop_mode=clone:stop_duration=${hold.toFixed(3)},trim=0:${b.dur},setpts=PTS-STARTPTS,${fade(b.dur)},format=yuv420p[v]`,
      '-map', '[v]', '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', file,
    ]);
    console.log(`${b.id}: ${src.toFixed(1)}s of screen → ${b.dur}s (×${speed.toFixed(2)}${hold > 0.05 ? `, hold ${hold.toFixed(1)}s` : ''})`);
  }
  clips.push(file);
}

// ─── Join, add the voice ───────────────────────────────────────────────────
const list = join(work, 'list.txt');
writeFileSync(list, clips.map((c) => `file '${c.replace(/\\/g, '/')}'`).join('\n'));
const silent = join(work, 'joined.mp4');
ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', silent]);
const final = join(out, audio ? 'pennyhound-demo.mp4' : 'pennyhound-preview.mp4');
const captions = opt('--captions');
if (audio) {
  // With captions: the picture is scaled to 90 % and sits above a caption band in the brand colour, so a caption
  // never covers the demo. The subtitles are rendered by libass from an ASS file (run from out/ so the path is plain).
  const vf = captions
    ? `color=c=${BG}:s=1920x1080:r=${FPS}[bg];[0:v]scale=1728:972:flags=lanczos[pic];[bg][pic]overlay=96:10:shortest=1,` +
      `drawbox=x=95:y=9:w=1730:h=974:color=0xF5F2FF@0.10:t=1,subtitles=${captions}:fontsdir=.,format=yuv420p[v]`
    : `[0:v]copy[v]`;
  // --raw-audio: the voice is already cleaned (video/voiceover.py); otherwise apply a light clean-up here.
  const af = args.includes('--raw-audio') ? 'volume=1dB,alimiter=limit=0.75:level=false,apad' : 'highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=5:release=120,loudnorm=I=-16:TP=-1.5:LRA=11,apad';
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', silent, '-i', audio, '-filter_complex', `${vf};[1:a]${af}[a]`,
      '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', final], { cwd: out, stdio: ['ignore', 'pipe', 'inherit'] });
} else {
  ff(['-i', silent, '-c', 'copy', final]);
}
console.log(`\n${final}  ·  ${probe(final).toFixed(1)} s`);
