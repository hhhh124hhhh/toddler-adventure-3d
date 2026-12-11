import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const baseUrl = process.env.BASE_URL || 'http://localhost:5173';
const outDir = process.env.OUT_DIR || 'shots';
fs.mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
         '--enable-unsafe-swiftshader', '--hide-scrollbars', '--window-size=1600,1200'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1200 });
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error' && !t.includes('favicon')) console.log('[console error]', t);
});
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

const url = baseUrl + '/tools/hand-probe.html';
await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
try {
  await page.waitForFunction('window.__ready === true || window.__ready === "error"', { timeout: 30000 });
} catch { console.log('timeout waiting for window.__ready'); }

const ready = await page.evaluate(() => window.__ready ?? null);
const err = await page.evaluate(() => window.__err ?? null);
const info = await page.evaluate(() => window.__info ?? null);

console.log('ready =', ready, err ? ('err = ' + err) : '');
if (info && info.cells) {
  console.log('cells =', info.cells.length);
  for (const c of info.cells) console.log('  ', c.id, '->', c.euler.join(','), '|', c.label);
} else {
  console.log('no __info');
}

const out = outDir + '/hand-grid.png';
await page.screenshot({ path: out });
console.log('saved', out, fs.existsSync(out) ? 'exists' : 'MISSING');
await browser.close();
