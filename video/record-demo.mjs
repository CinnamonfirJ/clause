/**
 * Records the PennyHound demo in a full-screen 1920×1080 browser against the RUNNING stack (npm run dev, testnet).
 * Writes video/out/demo-raw.mp4 and video/out/demo-markers.json (seconds from the start of the recording for each
 * step), which the editor uses to cut the testnet waits and line each step up with the voice-over.
 *
 *   node video/record-demo.mjs            (from the repo root, with npm run dev already running)
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'out');
const RAW = join(OUT, 'raw');
mkdirSync(RAW, { recursive: true });
for (const f of readdirSync(RAW)) rmSync(join(RAW, f));
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const W = 1920;
const H = 1080;

// A visible cursor + click ripple (headless recordings have no pointer).
const CURSOR = `
addEventListener('DOMContentLoaded', () => {
  const c = document.createElement('div');
  c.id = '__cur';
  c.style.cssText = 'position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;pointer-events:none;transition:transform .55s cubic-bezier(.32,.72,0,1);transform:translate(960px,600px)';
  c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l15 8-7 1.6L8 19z" fill="#F5F2FF" stroke="#0A0B12" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  document.body.appendChild(c);
  addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)'; }, true);
  addEventListener('mousedown', (e) => {
    const r = document.createElement('div');
    r.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;left:' + (e.clientX - 18) + 'px;top:' + (e.clientY - 18) + 'px;width:36px;height:36px;border-radius:50%;border:2px solid #A78BFA;opacity:.9;transform:scale(.4);transition:transform .45s cubic-bezier(.32,.72,0,1),opacity .45s';
    document.body.appendChild(r);
    requestAnimationFrame(() => { r.style.transform = 'scale(1.4)'; r.style.opacity = '0'; });
    setTimeout(() => r.remove(), 500);
  }, true);
});`;

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await context.addInitScript(CURSOR);
const page = await context.newPage();
// Capture with the browser's own screencast (no Playwright ffmpeg download); the system ffmpeg encodes it below.
const frames = [];
const cdp = await context.newCDPSession(page);
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = join(RAW, `${String(frames.length).padStart(6, '0')}.jpg`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, t: metadata.timestamp * 1000 });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
const t0 = Date.now();
const markers = [];
const mark = (name) => {
  const t = (Date.now() - t0) / 1000;
  markers.push({ name, t });
  console.log(`${t.toFixed(2).padStart(7)}s  ${name}`);
};
const pause = (s) => page.waitForTimeout(s * 1000);

/** Glide the cursor to an element, then click it. */
async function glideClick(locator, { hold = 0.25 } = {}) {
  await locator.scrollIntoViewIfNeeded();
  const b = await locator.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 18 });
  await pause(hold);
  await locator.click();
}
async function smoothScroll(y, ms = 900) {
  await page.evaluate(
    ([y, ms]) =>
      new Promise((done) => {
        const from = scrollY;
        const start = performance.now();
        const ease = (p) => 1 - Math.pow(1 - p, 3);
        const step = (now) => {
          const p = Math.min(1, (now - start) / ms);
          scrollTo(0, from + (y - from) * ease(p));
          p < 1 ? requestAnimationFrame(step) : done();
        };
        requestAnimationFrame(step);
      }),
    [y, ms],
  );
}

try {
  // ─── 1. Home ──────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/#/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await pause(1.5);
  mark('home');
  await pause(4);

  // ─── 2. Sign up, no wallet ────────────────────────────────────────────────
  mark('signup');
  await glideClick(page.getByRole('link', { name: /Get started/ }).first());
  const name = page.getByLabel('Your name or project');
  await name.waitFor();
  await pause(0.8);
  await glideClick(name);
  await name.pressSequentially('Investor Demo', { delay: 70 });
  await pause(0.5);
  await glideClick(page.getByRole('button', { name: 'Create account' }));
  await page.getByTestId('api-key').waitFor({ timeout: 60_000 });
  mark('account-created');
  await pause(2.5);
  await glideClick(page.getByRole('button', { name: /saved it/ }));
  await pause(1.2);

  // ─── 3. A paid call ───────────────────────────────────────────────────────
  mark('paid-click');
  await glideClick(page.getByRole('button', { name: '1. Call the exchange-rate API' }));
  await page.locator('.result[data-outcome="paid"]').waitFor({ timeout: 90_000 });
  mark('paid-result');
  await pause(4);

  // ─── 4. The API goes down → automatic refund + bond ───────────────────────
  mark('refund-click');
  await glideClick(page.getByRole('button', { name: '2. Call it while the API is down' }));
  await page.locator('.result[data-outcome="refunded"]').waitFor({ timeout: 90_000 });
  mark('refund-result');
  await pause(5);

  // ─── 5. Proof (receipt) ───────────────────────────────────────────────────
  mark('receipt');
  await glideClick(page.locator('.result[data-outcome="refunded"]').getByRole('link', { name: /View proof/ }));
  await page.locator('.verdict h2').first().waitFor({ timeout: 60_000 });
  await pause(2.5);
  await smoothScroll(520, 1400);
  await pause(3);

  // ─── 6. Verify on-chain, from the browser ─────────────────────────────────
  mark('verify-click');
  await glideClick(page.getByRole('link', { name: /Verify on-chain/ }).first());
  await page.getByRole('heading', { name: /On-chain state/ }).waitFor({ timeout: 120_000 });
  await page.waitForFunction(() => !document.body.innerText.includes('Reading'), null, { timeout: 60_000 }).catch(() => {});
  mark('verify-result');
  await pause(2);
  await smoothScroll(600, 1600);
  await pause(4);

  // ─── 7. Trust: bonds + on-chain record ────────────────────────────────────
  mark('apis');
  await page.goto(`${BASE}/#/app/apis`);
  await page.locator('.api-card .trust').first().waitFor({ timeout: 30_000 });
  await pause(5);

  // ─── 8. ERC-8183 agent jobs ───────────────────────────────────────────────
  mark('agent-jobs');
  await page.goto(`${BASE}/#/agent-jobs`);
  await page.getByTestId('erc8183-jobs').waitFor({ timeout: 30_000 });
  await pause(2);
  await smoothScroll(380, 1200);
  await pause(4);

  // ─── 9. Back home for the close ───────────────────────────────────────────
  mark('close');
  await page.goto(`${BASE}/#/`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await pause(4);
  mark('end');
} catch (e) {
  mark(`FAILED: ${e.message.split('\n')[0]}`);
  await page.screenshot({ path: join(OUT, 'demo-failure.png') });
  process.exitCode = 1;
} finally {
  await cdp.send('Page.stopScreencast').catch(() => {});
  const tEnd = Date.now();
  await context.close();
  await browser.close();
  // Frames arrive only when the screen changes: hold each one until the next (concat demuxer durations), 30 fps out.
  const start = frames[0].t;
  const list = frames
    .map((f, i) => `file '${f.file.replace(/\\/g, '/')}'\nduration ${(((frames[i + 1]?.t ?? tEnd) - f.t) / 1000).toFixed(4)}`)
    .join('\n');
  const listFile = join(RAW, 'frames.txt');
  writeFileSync(listFile, `${list}\nfile '${frames.at(-1).file.replace(/\\/g, '/')}'\n`);
  const out = join(OUT, 'demo-raw.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', `fps=30,scale=${W}:${H}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-crf', '16', '-preset', 'medium', out]);
  const shift = (start - t0) / 1000; // markers are from t0; the video starts at the first frame
  writeFileSync(
    join(OUT, 'demo-markers.json'),
    JSON.stringify({ width: W, height: H, markers: markers.map((m) => ({ ...m, t: +(m.t - shift).toFixed(2) })) }, null, 2),
  );
  console.log(`\n${frames.length} frames · video ${out}\nmarkers ${join(OUT, 'demo-markers.json')}`);
}
