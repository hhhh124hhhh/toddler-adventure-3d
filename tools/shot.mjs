import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const baseUrl = process.env.BASE_URL || 'http://localhost:5173';
const outDir = process.env.OUT_DIR || 'shots';
fs.mkdirSync(outDir, { recursive: true });

const shots = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
         '--enable-unsafe-swiftshader', '--hide-scrollbars', '--window-size=1280,720'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
page.on('console', (m) => { if (m.type() === 'error') console.log('[console error]', m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

for (const s of shots) {
  const url = baseUrl + '/model-viewer.html?model=' + encodeURIComponent(s.model) +
    '&az=' + (s.az ?? 35) + '&el=' + (s.el ?? 20) + '&fov=' + (s.fov ?? 35) + '&bg=' + (s.bg ?? '#f3efe9');
  await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
  try {
    await page.waitForFunction('window.__ready === true || window.__ready === "error"', { timeout: 30000 });
  } catch { console.log('timeout waiting', s.name); }
  const info = await page.evaluate(() => window.__info ?? null);
  await page.screenshot({ path: outDir + '/' + s.name + '.png' });
  console.log(s.name, JSON.stringify(info));
}
await browser.close();
