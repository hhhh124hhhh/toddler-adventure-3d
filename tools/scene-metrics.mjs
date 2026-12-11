/**
 * 场景度量：打印关键模型的实际尺寸 / 世界坐标 / 屏幕投影位置（构图自检）。
 * 用法：node tools/scene-metrics.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction('window.__heart && window.__debugModels', { timeout: 30000 });
await wait(3000);

const out = await page.evaluate(() => {
  const { THREE, engine, world, characters } = window.__heart;
  const sizeOf = (obj) => {
    const b = new THREE.Box3().setFromObject(obj);
    const s = b.getSize(new THREE.Vector3());
    return { x: +s.x.toFixed(3), y: +s.y.toFixed(3), z: +s.z.toFixed(3) };
  };
  const worldPos = (obj) => {
    const p = new THREE.Vector3();
    obj.getWorldPosition(p);
    return p.toArray().map((v) => +v.toFixed(3));
  };
  const res = { furniture: {}, props: {}, characters: {} };
  // 家具
  const named = ['hospital_bed', 'bedrail', 'nightstand'];
  for (const n of named) {
    const o = engine.scene.getObjectByName(n) || world.pickRoot.getObjectByName(n);
    if (o) res.furniture[n] = { size: sizeOf(o), pos: worldPos(o) };
  }
  // 道具
  for (const [id, prop] of world.props) {
    const model = prop.holder.children.find((o) => o.userData?.modelSize);
    res.props[id] = {
      size: model ? model.userData.modelSize.toArray().map((v) => +v.toFixed(3)) : null,
      pos: worldPos(prop.holder),
    };
  }
  // 角色
  res.characters.mom = characters.mom.group.visible ? { size: sizeOf(characters.mom.group), pos: worldPos(characters.mom.group) } : { hidden: true };
  res.characters.girl = characters.girl.group.visible ? { size: sizeOf(characters.girl.group), pos: worldPos(characters.girl.group) } : { hidden: true };
  res.characters.hands = { visible: characters.hands.right.visible };
  return res;
});
console.log(JSON.stringify(out, null, 2));

// 06:00 构图：三个关键主体的屏幕投影
const dawn = await page.evaluate(async () => {
  window.__heart.ui.hideIntro();
  window.__debugModels.phase('06:00');
  window.__heart.game.debug.startDawn();
  await new Promise((r) => setTimeout(r, 3500));
  const { THREE, engine, world, characters } = window.__heart;
  const rect = engine.renderer.domElement.getBoundingClientRect();
  const project = (obj) => {
    const p = new THREE.Vector3();
    obj.getWorldPosition(p);
    const s = p.clone().project(engine.camera);
    return { x: Math.round(((s.x + 1) / 2) * rect.width), y: Math.round(((-s.y + 1) / 2) * rect.height), inFront: s.z < 1 };
  };
  const shards = world.props.get('mug_shards').holder;
  const girl = characters.girl.group;
  const mom = characters.mom.group;
  const girlHead = new THREE.Vector3();
  girl.getWorldPosition(girlHead);
  girlHead.y += 0.9;
  return {
    fov: +engine.camera.fov.toFixed(1),
    camPos: engine.camera.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)),
    girl: project(girl),
    girlHead: project(girlHead),
    mom: project(mom),
    shards: project(shards),
  };
});
console.log('DAWN=' + JSON.stringify(dawn, null, 2));
await browser.close();
