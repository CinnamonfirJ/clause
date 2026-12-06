/**
 * Records the research segment: the two real arXiv abstract pages, full screen, with the key line of each
 * highlighted as it is spoken. Writes video/out/research-raw.mp4 + research-markers.json.
 *
 *   node video/record-research.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'out');
const RAW = join(OUT, 'raw-research');
mkdirSync(RAW, { recursive: true });
for (const f of readdirSync(RAW)) rmSync(join(RAW, f));
const W = 1920;
const H = 1080;

const PAPERS = [
  { url: 'https://arxiv.org/abs/2605.11781', marks: ['five concrete attacks', 'paid-but-denied outcomes'] },
  { url: 'https://arxiv.org/abs/2604.03976', marks: ['predefined and contractually enforceable compensation in cases of execution failure'] },
];

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const page = await context.newPage();
const frames = [];
const cdp = await context.newCDPSession(page);
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = join(RAW, `${String(frames.length).padStart(6, '0')}.jpg`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, t: metadata.timestamp * 1000 });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});

const markers = [];
let t0 = 0;
const mark = (name) => markers.push({ name, t: (Date.now() - t0) / 1000 });
const pause = (s) => page.waitForTimeout(s * 1000);

/** Wrap each phrase in a highlight that sweeps in left-to-right. */
async function prepare(marks) {
  await page.addStyleTag({
    content: `
      html { zoom: 1.95; }
      .ph-mark { background: linear-gradient(90deg, rgba(255,184,107,.85), rgba(255,184,107,.85)) no-repeat 0 0 / 0% 100%;
                 transition: background-size 1.1s cubic-bezier(.77,0,.175,1); border-radius: 3px; padding: 0 2px; color: #111; }
      .ph-mark.on { background-size: 100% 100%; }
      #ph-tag { position: fixed; bottom: 22px; right: 22px; z-index: 99; font: 600 13px/1 ui-monospace, Consolas, monospace; letter-spacing: .12em;
                text-transform: uppercase; color: #A78BFA; background: #0A0B12; border: 1px solid rgba(167,139,250,.5); padding: 9px 14px; border-radius: 999px; }`,
  });
  await page.evaluate((marks) => {
    const root = document.querySelector('blockquote.abstract') ?? document.body;
    for (const phrase of marks) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.nodeValue.indexOf(phrase);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + phrase.length);
        const span = document.createElement('span');
        span.className = 'ph-mark';
        r.surroundContents(span);
        break;
      }
    }
    const tag = document.createElement('div');
    tag.id = 'ph-tag';
    tag.textContent = 'The research';
    document.body.appendChild(tag);
    document.querySelector('h1.title')?.scrollIntoView({ block: 'start' });
    scrollBy(0, -40);
  }, marks);
  const found = await page.locator('.ph-mark').count();
  if (found !== marks.length) throw new Error(`highlighted ${found}/${marks.length} phrases on ${page.url()}`);
}

await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
t0 = Date.now();
try {
  for (const [p, paper] of PAPERS.entries()) {
    await page.goto(paper.url, { waitUntil: 'domcontentloaded' });
    await prepare(paper.marks);
    await pause(0.6);
    mark(`paper-${p + 1}`);
    await pause(1.5);
    for (let k = 0; k < paper.marks.length; k++) {
      await page.evaluate((k) => document.querySelectorAll('.ph-mark')[k].classList.add('on'), k);
      mark(`paper-${p + 1}-mark-${k + 1}`);
      await pause(2.4);
    }
    await pause(3);
  }
  mark('end');
} finally {
  await cdp.send('Page.stopScreencast').catch(() => {});
  const tEnd = Date.now();
  await browser.close();
  const start = frames[0].t;
  const list = frames.map((f, i) => `file '${f.file.replace(/\\/g, '/')}'\nduration ${(((frames[i + 1]?.t ?? tEnd) - f.t) / 1000).toFixed(4)}`).join('\n');
  const listFile = join(RAW, 'frames.txt');
  writeFileSync(listFile, `${list}\nfile '${frames.at(-1).file.replace(/\\/g, '/')}'\n`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', `fps=30,scale=${W}:${H}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-crf', '16', join(OUT, 'research-raw.mp4')]);
  const shift = (start - t0) / 1000;
  writeFileSync(join(OUT, 'research-markers.json'), JSON.stringify(markers.map((m) => ({ ...m, t: +(m.t - shift).toFixed(2) })), null, 2));
  console.log(markers.map((m) => `${(m.t - shift).toFixed(2)}s ${m.name}`).join('\n'));
}
