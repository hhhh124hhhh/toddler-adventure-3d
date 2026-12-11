import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = path.resolve('shots');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=1280,720'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });

const errors = [];
const warnings = [];
const external = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
  else if (m.type() === 'warning') warnings.push(m.text());
});
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('request', (req) => {
  const u = req.url();
  if (!u.startsWith(BASE) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
});
page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url() + ' ' + (r.failure()?.errorText ?? '')));

await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await page.waitForFunction('window.__heart && window.__debugModels', { timeout: 30000 });
await wait(2500);

const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, name) });
  console.log('shot ->', name);
};
/** 等到游戏内某个条件成立（按游戏时间，不按墙钟：headless 会掉帧，墙钟不可靠） */
const waitGame = (fn, arg, timeout = 20000) =>
  page.waitForFunction(fn, { timeout, polling: 100 }, arg);
/** 像玩家一样把头转向某个世界坐标，并等视角转到位 */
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
  await waitGame(() => {
    const { engine } = window.__heart;
    return Math.abs(engine.playerRig.rotation.y - window.__wantYaw) < 0.02;
  });
};
/** 等镜头到达某个位置 */
const waitCam = (tx, ty, tz, eps = 0.12) =>
  waitGame((t) => {
    const { engine } = window.__heart;
    const p = engine.camera.getWorldPosition(new window.__heart.THREE.Vector3());
    return Math.hypot(p.x - t[0], p.y - t[1], p.z - t[2]) < t[3];
  }, [tx, ty, tz, eps]);

/** 看向某个道具的世界位置（dy 为高度微调） */
const lookAtProp = async (id, dy = 0) => {
  const p = await page.evaluate((pid, off) => {
    const { THREE, world } = window.__heart;
    const prop = world.props.get(pid);
    const v = new THREE.Vector3();
    prop.holder.getWorldPosition(v);
    v.y += off;
    return v.toArray();
  }, id, dy);
  await lookAt(p[0], p[1], p[2]);
};
/** 第一人称双手在画面里的 NDC 包围盒（应落在 [-1,1] 内且贴下沿） */
const handsBox = async () =>
  page.evaluate(() => {
    const { THREE, engine, characters } = window.__heart;
    const out = {};
    for (const side of ['right', 'left']) {
      const g = characters.hands[side];
      const box = new THREE.Box3().setFromObject(g);
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0; i < 8; i++) {
        const v = new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z
        ).project(engine.camera);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
        y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      out[side] = { x0: +x0.toFixed(2), x1: +x1.toFixed(2), y0: +y0.toFixed(2), y1: +y1.toFixed(2) };
    }
    return out;
  });

// 拾取探针（与游戏一致：跳过不可见物体）
await page.evaluate(() => {
  window.__pickProbe = (ids) => {
    const { THREE, engine, world } = window.__heart;
    const rc = new THREE.Raycaster();
    rc.camera = engine.camera;
    const eye = engine.camera.getWorldPosition(new THREE.Vector3());
    const shown = (o) => { while (o) { if (!o.visible) return false; o = o.parent; } return true; };
    const out = {};
    const test = (id, points) => {
      let firstMiss = null;
      for (const worldPos of points) {
        const dir = worldPos.clone().sub(eye);
        const dist = dir.length();
        if (dist < 1e-4) continue;
        dir.normalize();
        rc.set(eye, dir); rc.near = 0; rc.far = dist + 1.2;
        const hits = rc.intersectObjects(world.pickRoot.children, true);
        for (const h of hits) {
          if (!shown(h.object)) continue;
          let o = h.object;
          while (o && !o.userData?.pickId) o = o.parent;
          if (!o) continue;
          if (o.userData.pickId === id) {
            out[id] = { ok: true, hit: id, dist: +h.distance.toFixed(3) };
            return;
          }
          if (!firstMiss) firstMiss = { ok: false, hit: o.userData.pickId, dist: +h.distance.toFixed(3) };
          break;
        }
      }
      out[id] = firstMiss ?? { ok: false, hit: null };
    };
    const findProxy = (id) => {
      let found = null;
      world.pickRoot.traverse((o) => {
        if (!found && o.isMesh && o.userData?.noShadow && o.userData?.pickId === id) found = o;
      });
      return found;
    };
    for (const id of ids) {
      const target = findProxy(id) ?? world.pickRoot.getObjectByName(id);
      if (!target || !shown(target)) continue;
      // 两个瞄准点：包围盒中心（可见面中心）与物件原点，谁先命中就算过
      const origin = new THREE.Vector3();
      target.getWorldPosition(origin);
      const center = new THREE.Vector3();
      const box = new THREE.Box3().setFromObject(target);
      if (!box.isEmpty()) box.getCenter(center);
      test(id, box.isEmpty() ? [origin] : [center, origin]);
    }
    return out;
  };
});

const picking = {};

// 1) 08:00：转头看向床头柜（水杯 / 呼叫铃 / 护栏比例）
await page.evaluate(() => { window.__heart.ui.hideIntro(); window.__debugModels.phase('08:00'); });
await wait(1200);
await lookAt(0.9, 0.78, 0.14);
await shot('game-0800.png');
picking['08:00'] = await page.evaluate(() => window.__pickProbe(['call_bell','bear_mug','bedrail']));
picking['hands_ndc_08'] = await handsBox();

// 2) 10:00：妈妈递果盘 + 双小胖手
await page.evaluate(() => window.__debugModels.phase('10:00'));
await wait(1200);
await lookAt(0.18, 0.98, -0.16);
await shot('game-1000.png');
picking['10:00'] = await page.evaluate(() => window.__pickProbe(['fruit_tray','fruit_watermelon','fruit_grape','fruit_mango','push_away_zone']));

// 3) 17:00：砸杯交互（杯子在空中 + 妈妈扑近）
await page.evaluate(() => window.__debugModels.phase('17:00'));
await wait(1200);
// 先把视线对准柜面上的水杯（真实玩家点它的时候本来就在看它），镜头跟杯才不会甩
await lookAtProp('bear_mug', 0.06);
await page.evaluate(() => window.__heart.game.debug.smash());
// 按游戏内的飞行进度取帧：飞行只有 0.42s，按墙钟等会错过；取帧前先冻结时间轴
await waitGame(() => window.__heart.game.state.flight && window.__heart.game.state.flight.t >= 0.11);
await page.evaluate(() => window.__heart.game.debug.freeze(true));
await wait(900);
await shot('game-1700-smash.png');
await page.evaluate(() => window.__heart.game.debug.freeze(false));
await waitGame(() => !window.__heart.game.state.flight);
await shot('game-1700-smash2.png');
await wait(1500);
await shot('game-1700.png');
picking['17:00'] = await page.evaluate(() => window.__pickProbe(['bear_mug','med_bottle','pill_spoon']));

// 4) 06:00：妈妈 + 萌萌 + 杯底刻字（走砸杯分支：17:00 砸碎 → 转场到破晓）
await page.evaluate(() => window.__debugModels.phase('17:00'));
await wait(1200);
await page.evaluate(() => window.__heart.game.debug.smash());
await waitGame(() => window.__heart.game.state.cupBroken === true);
await page.evaluate(() => window.__heart.game.debug.transitionTo('06:00'));
await waitGame(() => window.__heart.game.state.phase === '06:00' && window.__heart.game.state.sub === 'ending');
await waitCam(1.85, 2.2, 1.15, 0.16);
await shot('game-0600.png');
picking['girl_ndc_06_wide'] = await page.evaluate(() => {
  const { THREE, engine, characters } = window.__heart;
  const box = new THREE.Box3().setFromObject(characters.girl.group);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < 8; i++) {
    const v = new THREE.Vector3(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z
    ).project(engine.camera);
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
    y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
  }
  return { x0: +x0.toFixed(2), x1: +x1.toFixed(2), y0: +y0.toFixed(2), y1: +y1.toFixed(2) };
});
await waitCam(1.05, 0.95, -0.45, 0.18);
await shot('game-0600-push.png');
picking['06:00'] = await page.evaluate(() => window.__pickProbe(['mug_shards','bear_mug']));

// 端到端：真实鼠标点击水杯
await page.evaluate(() => { window.__heart.ui.hideIntro(); window.__debugModels.phase('08:00'); });
await wait(1200);
const clicked = await page.evaluate(() => {
  const { THREE, engine, world, game, input } = window.__heart;
  const prop = world.props.get('bear_mug');
  const p = new THREE.Vector3();
  prop.holder.getWorldPosition(p);
  const eye = engine.camera.getWorldPosition(new THREE.Vector3());
  const d = p.clone().sub(eye);
  input.lookTarget = { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
  return { subBefore: game.state.sub };
});
await wait(1500);
const screen = await page.evaluate(() => {
  const { THREE, engine, world } = window.__heart;
  const prop = world.props.get('bear_mug');
  const p = new THREE.Vector3();
  prop.holder.getWorldPosition(p);
  const s = p.clone().project(engine.camera);
  const rect = engine.renderer.domElement.getBoundingClientRect();
  return { x: Math.round(((s.x+1)/2)*rect.width+rect.left), y: Math.round(((-s.y+1)/2)*rect.height+rect.top) };
});
clicked.x = screen.x; clicked.y = screen.y;
await page.mouse.click(clicked.x, clicked.y);
await wait(800);
clicked.subAfter = await page.evaluate(() => window.__heart.game.state.sub);
clicked.ok = clicked.subAfter !== clicked.subBefore;
picking['e2e_click_mug'] = clicked;

// 端到端：真实鼠标点击「推开」标签（10:00 的正解，必须点得到）
await page.evaluate(() => { window.__heart.ui.hideIntro(); window.__debugModels.phase('10:00'); });
await wait(1200);
const pushTarget = await page.evaluate(() => {
  const { THREE, engine, world, input } = window.__heart;
  const item = world.pickRoot.getObjectByName('push_away_zone');
  const box = new THREE.Box3().setFromObject(item);
  const p = box.getCenter(new THREE.Vector3());
  const eye = engine.camera.getWorldPosition(new THREE.Vector3());
  const d = p.clone().sub(eye);
  input.lookTarget = { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
  return { world: p.toArray().map((v) => +v.toFixed(3)) };
});
await wait(1500);
const pushScreen = await page.evaluate(() => {
  const { THREE, engine, world } = window.__heart;
  const item = world.pickRoot.getObjectByName('push_away_zone');
  const box = new THREE.Box3().setFromObject(item);
  const p = box.getCenter(new THREE.Vector3());
  const s = p.clone().project(engine.camera);
  const rect = engine.renderer.domElement.getBoundingClientRect();
  return { x: Math.round(((s.x + 1) / 2) * rect.width + rect.left), y: Math.round(((-s.y + 1) / 2) * rect.height + rect.top) };
});
await page.mouse.click(pushScreen.x, pushScreen.y);
await wait(900);
picking['e2e_click_push'] = await page.evaluate(() => ({
  outcome: window.__heart.game.state.outcomes['10:00'] ?? null,
  sub: window.__heart.game.state.sub,
}));
picking['e2e_click_push'].target = pushTarget.world;
picking['e2e_click_push'].screen = pushScreen;

// 重玩复位
picking['reset'] = await page.evaluate(async () => {
  const { engine, characters, game } = window.__heart;
  window.__debugModels.phase('06:00');
  window.__heart.game.debug.startDawn();
  await new Promise((res) => setTimeout(res, 1500));
  const during = engine.playerRig.position.toArray().map((v) => +v.toFixed(3));
  game.restart();
  await new Promise((res) => setTimeout(res, 1200));
  return {
    rigDuringDawn: during,
    rigAfterRestart: engine.playerRig.position.toArray().map((v) => +v.toFixed(3)),
    girlVisible: characters.girl.group.visible,
    handsVisible: characters.hands.right.visible,
    phase: game.state.phase,
  };
});

console.log('===SUMMARY===');
console.log(JSON.stringify({ consoleErrors: errors, consoleWarnings: warnings.slice(0,10), externalRequests: [...new Set(external)], picking }, null, 2));
await browser.close();
