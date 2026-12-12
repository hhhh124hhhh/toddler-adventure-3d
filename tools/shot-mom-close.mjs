import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = path.resolve('shots');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TAG = process.argv[2] || 'after';

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=1280,720'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors = [], warnings = [], failed = [], external = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (m.type() === 'warning') warnings.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('requestfailed', (r) => failed.push(r.url()));
page.on('response', (r) => { if (r.status() >= 400) failed.push(r.status() + ' ' + r.url()); });
page.on('request', (req) => { const u = req.url(); if (!u.startsWith(BASE) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u); });

await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction('window.__heart && window.__debugModels', { timeout: 30000 });
await page.evaluate(() => { window.__heart.ui.hideIntro(); window.__debugModels.phase('10:00'); });
await wait(2200);

const lookAt = async (x, y, z) => {
  await page.evaluate((px, py, pz) => {
    const { THREE, engine, input } = window.__heart;
    const eye = engine.camera.getWorldPosition(new THREE.Vector3());
    const d = new THREE.Vector3(px, py, pz).sub(eye);
    const yaw = Math.atan2(-d.x, -d.z);
    const pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    input.lookTarget = { yaw, pitch };
    window.__wantYaw = yaw;
  }, x, y, z);
  await page.waitForFunction(() => {
    const { engine } = window.__heart;
    return Math.abs(engine.playerRig.rotation.y - window.__wantYaw) < 0.03;
  }, { timeout: 15000, polling: 100 }).catch(() => {});
};

const info = await page.evaluate(() => {
  const { THREE, characters, engine } = window.__heart;
  const v = new THREE.Vector3();
  characters.mom.glbHolder.getWorldPosition(v);
  const cam = engine.camera.getWorldPosition(new THREE.Vector3());
  return { mom: v.toArray().map(n => +n.toFixed(2)), cam: cam.toArray().map(n => +n.toFixed(2)) };
});
await lookAt(info.mom[0], info.mom[1] + 0.95, info.mom[2]);
await wait(1200);
const file = path.join(OUT, 'mom-close-' + TAG + '.png');
await page.screenshot({ path: file });
console.log('shot ->', file, JSON.stringify(info));
console.log('ERRORS ' + JSON.stringify(errors.slice(0, 6)));
console.log('WARNINGS ' + JSON.stringify(warnings.slice(0, 6)));
console.log('FAILED ' + JSON.stringify(failed.slice(0, 6)));
console.log('EXTERNAL ' + JSON.stringify(external.slice(0, 6)));
await browser.close();
