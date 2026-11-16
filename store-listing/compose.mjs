// Renders the Chrome Web Store images from store-listing/slides/*.html into store-listing/out/*.png.
// Each slide declares its size in <meta name="size" content="1280x800">. Run: node store-listing/compose.mjs
import { readdir, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = import.meta.dirname;
const slidesDir = path.join(root, 'slides');
const outDir = path.join(root, 'out');

const files = (await readdir(slidesDir)).filter(file => file.endsWith('.html')).sort();
const only = process.argv[2];
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium' });
try {
  for (const file of files) {
    if (only && !file.includes(only)) continue;
    const html = await readFile(path.join(slidesDir, file), 'utf8');
    const [width, height] = (html.match(/<meta name="size" content="(\d+)x(\d+)"/) ?? [])
      .slice(1)
      .map(Number);
    if (!width || !height) throw new Error(`${file}: missing <meta name="size">`);
    // The store wants exact pixel sizes, so the page is rendered at 1x.
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(path.join(slidesDir, file)).href);
    await page.evaluate(() => document.fonts.ready);
    const out = path.join(outDir, file.replace(/\.html$/, '.png'));
    // PNG without alpha: the store rejects transparent screenshots.
    await page.screenshot({ path: out, omitBackground: false });
    await page.close();
    console.log(`${out} (${width}x${height})`);
  }
} finally {
  await browser.close();
}
