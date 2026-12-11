import puppeteer from 'puppeteer-core';
const CHROME='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const b = await puppeteer.launch({executablePath:CHROME, headless:'new',
  args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars']});
try {
  const p = await b.newPage();
  await p.setViewport({width:1920, height:720});
  await p.goto('http://localhost:5173/tools/hand-align.html', {waitUntil:'networkidle0', timeout:60000});
  await p.waitForFunction('window.__ready===true || window.__ready==="error"', {timeout:30000});
  await p.screenshot({path:'shots/hand-align.png'});
  console.log('saved');
} catch(e) { console.log('ERR', e.message); }
await b.close();
process.exit(0);
