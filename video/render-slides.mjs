/** Renders video/slides.html → video/out/slide-1.png … slide-5.png at 1920×1080.  node video/render-slides.mjs */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'out'), { recursive: true });
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
for (let s = 1; s <= 5; s++) {
  await page.goto(`${pathToFileURL(join(here, 'slides.html')).href}?s=${s}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(here, 'out', `slide-${s}.png`) });
  console.log(`slide-${s}.png`);
}
await browser.close();
