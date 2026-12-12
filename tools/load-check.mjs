import puppeteer from 'puppeteer-core';
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=1280,720'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const msgs = [];
page.on('console', (m) => msgs.push(m.type() + ': ' + m.text()));
page.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction('window.__heart && window.__debugModels', { timeout: 40000 });
await new Promise((r) => setTimeout(r, 6000));
const state = await page.evaluate(() => {
  const { THREE, characters } = window.__heart;
  const mom = characters.mom;
  return { usingGlb: !!mom?.usingGlb, hasMixer: !!mom?.mixer, clips: mom?.clips ? Object.keys(mom.clips) : [] };
});
console.log('STATE ' + JSON.stringify(state));
console.log(msgs.filter(m => /mom|model|glb|GLTF|error|fail/i.test(m)).slice(0, 25).join('\n'));
await browser.close();
