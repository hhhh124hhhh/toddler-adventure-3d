/**
 * 生产构建自检：只验证"零外网请求 + 控制台 0 error + 首屏能进"。
 * 用法：node tools/prod-check.mjs   （需要 vite preview 在 http://localhost:4173）
 */
import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';

const BASE = process.env.BASE_URL || 'http://localhost:4173';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });

const errors = [];
const external = [];
const allRequests = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('request', (req) => {
  const u = req.url();
  allRequests.push(u);
  if (!u.startsWith('data:') && !u.startsWith('blob:') && new URL(u).origin !== new URL(BASE).origin) external.push(u);
});
page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url() + ' ' + (r.failure()?.errorText ?? '')));

await page.goto(BASE + (process.env.CHECK_PATH || ''), { waitUntil: 'networkidle2', timeout: 60000 });
await wait(4000);
await page.mouse.click(640, 360);           // 开场：点任意位置开始
await wait(5000);
await mkdir('shots', { recursive: true });
await page.screenshot({ path: 'shots/prod-intro.png' });
console.log(JSON.stringify({
  consoleErrors: errors,
  externalRequests: [...new Set(external)],
  requestCount: allRequests.length,
  requests: [...new Set(allRequests)].map((u) => u.replace(BASE, '')).slice(0, 40),
}, null, 2));
await browser.close();
if (errors.length || external.length) process.exitCode = 1;
