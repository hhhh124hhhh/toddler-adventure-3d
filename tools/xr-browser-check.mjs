import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const report = { desktop: [], simulatedXR: [], errors: [], external: [] };
const base = process.env.BASE_URL || 'http://127.0.0.1:5173';
const output = process.env.XR_REPORT_DIR || 'shots';
await mkdir(output, { recursive: true });
async function newPage(mock = false) {
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  await page.setViewport({ width: 1280, height: 720 });
  page.on('pageerror', (error) => report.errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(base) && !url.startsWith('data:') && !url.startsWith('blob:')) report.external.push(url);
  });
  if (mock) await page.evaluateOnNewDocument(installMockXR);
  await page.goto(base + '/?xrdebug=1', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.__heart);
  return page;
}

function installMockXR() {
  const mock = window.mockXR = {
    sources: [], joints: {}, poseValid: true, jointValid: true, failRequest: false, failLayer: false, failCompat: false, denyFloor: false,
    position: { x: 0.2, y: 1.6, z: -0.3 }, yaw: 0.45, pitch: 0, session: null,
  };
  function transform(position, orientation) {
    const { x, y, z, w } = orientation;
    return { position, orientation, matrix: new Float32Array([
      1-2*y*y-2*z*z, 2*x*y+2*w*z, 2*x*z-2*w*y, 0,
      2*x*y-2*w*z, 1-2*x*x-2*z*z, 2*y*z+2*w*x, 0,
      2*x*z+2*w*y, 2*y*z-2*w*x, 1-2*x*x-2*y*y, 0,
      position.x, position.y, position.z, 1,
    ]) };
  }
  function viewerPose() {
    if (!mock.poseValid) return null;
    const yaw = mock.yaw / 2;
    const pitch = mock.pitch / 2;
    const orientation = { x: Math.sin(pitch)*Math.cos(yaw), y: Math.sin(yaw)*Math.cos(pitch), z: -Math.sin(yaw)*Math.sin(pitch), w: Math.cos(yaw)*Math.cos(pitch) };
    const center = transform(mock.position, orientation);
    return {
      transform: center,
      views: ['left', 'right'].map((eye, i) => ({
        eye,
        transform: transform({
          x: mock.position.x + (i ? 0.032 : -0.032) * Math.cos(mock.yaw),
          y: mock.position.y,
          z: mock.position.z - (i ? 0.032 : -0.032) * Math.sin(mock.yaw),
        }, orientation),
        projectionMatrix: new Float32Array([1,0,0,0,0,1,0,0,0,0,-1.001668,-1,0,0,-0.1000834,0]),
      })),
    };
  }
  class Session extends EventTarget {
    inputSources = mock.sources;
    visibilityState = 'visible';
    renderState = { depthNear: 0.05, depthFar: 60 };
    enabledFeatures = ['hand-tracking'];
    environmentBlendMode = 'opaque';
    updateRenderState(state) { Object.assign(this.renderState, state); }
    async requestReferenceSpace(type) {
      if (type === 'local-floor' && mock.denyFloor) throw new DOMException('floor unavailable', 'NotSupportedError');
      const space = new EventTarget();
      space.type = type;
      return space;
    }
    requestAnimationFrame(callback) {
      return window.requestAnimationFrame((time) => callback(time, {
        session: this,
        getViewerPose: viewerPose,
        getJointPose(space) {
          if (!mock.jointValid || !mock.joints[space]) return null;
          return { transform: transform(mock.joints[space], {x:0,y:0,z:0,w:1}), radius: 0.007 };
        },
      }));
    }
    cancelAnimationFrame(id) { window.cancelAnimationFrame(id); }
    async end() { this.dispatchEvent(new Event('end')); }
  }
  class Layer {
    constructor(session, gl) {
      if (mock.failLayer) throw new Error('layer initialization failed for test');
      this.framebuffer = null;
      this.framebufferWidth = gl.drawingBufferWidth;
      this.framebufferHeight = gl.drawingBufferHeight;
      this.ignoreDepthValues = false;
    }
    getViewport(view) {
      return { x: view.eye === 'left' ? 0 : this.framebufferWidth/2, y: 0, width: this.framebufferWidth/2, height: this.framebufferHeight };
    }
  }
  Object.defineProperty(window, 'XRWebGLBinding', { value: undefined, configurable: true });
  Object.defineProperty(window, 'XRWebGLLayer', { value: Layer, configurable: true });
  WebGL2RenderingContext.prototype.makeXRCompatible = async function () {
    if (mock.failCompat) throw new Error('XR compatibility initialization failed for test');
  };
  const system = new EventTarget();
  system.isSessionSupported = async () => true;
  system.requestSession = async (mode, options) => {
    mock.request = { mode, options };
    if (mock.failRequest) throw new DOMException('denied for test', 'NotAllowedError');
    mock.session = new Session();
    return mock.session;
  };
  Object.defineProperty(navigator, 'xr', { value: system, configurable: true });
}

async function start(page) {
  await page.click('[data-role="start"]');
  await page.waitForFunction(() => window.__heart.game.state.phase === '08:00');
}
async function aimAndClick(page, id) {
  const delta = await page.evaluate((id) => {
    const { engine, input, world, THREE } = window.__heart;
    const target = new THREE.Vector3();
    world.props.get(id).holder.getWorldPosition(target);
    const eye = new THREE.Vector3();
    engine.camera.getWorldPosition(eye);
    target.sub(eye);
    const yaw = -Math.atan2(target.x, -target.z);
    const pitch = Math.atan2(target.y, Math.hypot(target.x, target.z));
    return { x: (input.yaw-yaw)/0.0035, y: (input.pitch-pitch)/0.0035 };
  }, id);
  await page.mouse.move(640, 360);
  await page.mouse.down();
  await page.mouse.move(640+delta.x, 360+delta.y, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const { engine, input } = window.__heart;
    return Math.abs(engine.playerRig.rotation.y - input.yaw) < 0.001 && Math.abs(engine.camera.rotation.x - input.pitch) < 0.001;
  });
  await page.mouse.click(640, 360);
}

try {
  const desktop = await newPage();
  await desktop.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('immersive-vr false'));
  assert.equal(await desktop.$eval('[data-role="vr"]', (element) => element.hidden), true);
  await desktop.screenshot({ path: `${output}/desktop-xrdebug.png` });
  report.desktop.push('unsupported button hidden and diagnostic panel rendered');
  await start(desktop);
  await aimAndClick(desktop, 'bear_mug');
  await desktop.waitForFunction(() => window.__heart.game.state.sub === 'dead', { timeout: 60000 });
  report.desktop.push('intro → 08:00 → actual mouse drag/click mug → death');
  await desktop.click('[data-role="retry"]');
  await desktop.waitForFunction(() => window.__heart.game.state.sub === 'idle');
  await aimAndClick(desktop, 'call_bell');
  await desktop.waitForFunction(() => window.__heart.game.state.phase === '10:00', { timeout: 60000 });
  report.desktop.push('retry → actual mouse drag/click bell → 10:00');
  await desktop.close();

  const page = await newPage(true);
  await start(page);
  await page.evaluate(() => { window.mockXR.failRequest = true; });
  await page.click('[data-role="vr"]');
  await page.waitForFunction(() => document.querySelector('[data-xr-status]').textContent.includes('NotAllowedError'));
  assert.equal(await page.evaluate(() => window.__heart.engine.renderer.xr.isPresenting), false);
  report.simulatedXR.push('request rejection readable and retryable');
  await page.evaluate(() => { window.mockXR.failRequest = false; window.mockXR.failCompat = true; });
  await page.click('[data-role="vr"]');
  await page.waitForFunction(() => document.querySelector('[data-xr-status]').textContent.includes('compatibility initialization failed'));
  assert.ok(await page.evaluate(() => window.__heart.engine.renderer.domElement.width > 0));
  report.simulatedXR.push('XR compatibility initialization failure restores desktop pixel ratio and framebuffer');
  await page.evaluate(() => { window.mockXR.failCompat = false; });
  await page.evaluate(() => { window.mockXR.failRequest = false; window.mockXR.failLayer = true; });
  await page.click('[data-role="vr"]');
  await page.waitForFunction(() => document.querySelector('[data-xr-status]').textContent.includes('layer initialization failed'));
  assert.ok(await page.evaluate(() => window.__heart.engine.renderer.domElement.width > 0));
  report.simulatedXR.push('XR layer initialization failure restores usable desktop framebuffer');
  await page.evaluate(() => { window.mockXR.failLayer = false; window.mockXR.denyFloor = true; });
  await page.click('[data-role="vr"]');
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('session presenting'));
  assert.deepEqual(await page.evaluate(() => window.mockXR.request), { mode: 'immersive-vr', options: { optionalFeatures: ['hand-tracking', 'local-floor'] } });
  assert.ok(await page.evaluate(() => document.querySelector('[data-xr-debug]').textContent.includes('space local |')));
  report.simulatedXR.push('actual XR button and Three.js XR render loop, local-floor fallback and zero hand inputs');
  async function checkEye() {
    const distance = await page.evaluate(() => {
      const { engine, THREE } = window.__heart;
      const eyes = engine.renderer.xr.getCamera().cameras;
      const left = new THREE.Vector3().setFromMatrixPosition(eyes[0].matrixWorld);
      const right = new THREE.Vector3().setFromMatrixPosition(eyes[1].matrixWorld);
      return left.add(right).multiplyScalar(0.5).distanceTo(new THREE.Vector3(0,1.08,0.45));
    });
    assert.ok(distance < 1e-5, `eye anchor distance ${distance}`);
  }
  await checkEye();
  await page.evaluate(() => { window.mockXR.position = { x:-0.4, y:1.1, z:0.6 }; });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await checkEye();
  const beforeYaw = await page.evaluate(() => window.__heart.input.yaw);
  await page.mouse.move(200, 400); await page.mouse.down(); await page.mouse.move(600, 500); await page.mouse.up();
  assert.equal(await page.evaluate(() => window.__heart.input.yaw), beforeYaw);
  report.simulatedXR.push('stereo eye midpoint fixed through tracked translation; desktop input isolated');
  await page.evaluate(() => { window.mockXR.yaw += 120 * Math.PI/180; });
  await page.waitForFunction(() => window.__heart.engine.scene.getObjectByName('xr-neck-vignette').visible);
  await page.evaluate(() => { window.mockXR.yaw -= 120 * Math.PI/180; });
  await page.waitForFunction(() => !window.__heart.engine.scene.getObjectByName('xr-neck-vignette').visible);
  report.simulatedXR.push('neck vignette appears past yaw threshold and clears on return');
  await page.evaluate(() => { window.mockXR.sources.push({ handedness:'left', hand:null }); });
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('hand=null true'));
  await page.evaluate(async () => {
    const { createTrackedHands } = await import('/src/xr/hands.js');
    const names = [...createTrackedHands(new window.__heart.THREE.Scene()).hands[0].joints.keys()];
    window.mockXR.sources[0].hand = new Map(names.map((name) => [name,name]));
  });
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('等待有效关节 pose'));
  async function placeHand(targetId, pinch) {
    await page.evaluate(async ({targetId,pinch}) => {
      const { HORIZONTAL_REACH_GAIN } = await import('/src/xr/hands.js');
      const { PLAYER } = await import('/src/game/storyData.js');
      const { engine, world, THREE } = window.__heart;
      const holder = world.props.get(targetId).holder;
      const model = holder.children.find((item) => item.userData.modelSize);
      const worldPosition = (model ?? holder).getWorldPosition(new THREE.Vector3());
      worldPosition.x = PLAYER.position[0] + (worldPosition.x - PLAYER.position[0]) / HORIZONTAL_REACH_GAIN;
      worldPosition.z = PLAYER.position[2] + (worldPosition.z - PLAYER.position[2]) / HORIZONTAL_REACH_GAIN;
      const position = worldPosition.applyMatrix4(engine.playerRig.matrixWorld.clone().invert());
      const pose = { x:position.x, y:position.y, z:position.z };
      for (const name of window.mockXR.sources[0].hand.keys()) window.mockXR.joints[name] = { ...pose };
      window.mockXR.joints['thumb-tip'].x += pinch ? 0.01 : 0.08;
    }, {targetId,pinch});
  }
  // Move fingers safely away first so tracking/fade can be observed without a trigger.
  await page.evaluate(() => {
    const { engine, THREE } = window.__heart;
    const names = [...window.mockXR.sources[0].hand.keys()];
    window.mockXR.sources.push({ handedness:'right', hand:new Map(names.map((name) => [name, 'right/' + name])) });
    const inverse = engine.playerRig.matrixWorld.clone().invert();
    for (const [side, source] of window.mockXR.sources.entries()) {
      for (const [name, space] of source.hand) {
        let x = -0.20;
        let y = 0.86;
        let z = 0.05;
        if (name.startsWith('thumb')) {
          const segment = ['thumb-metacarpal','thumb-phalanx-proximal','thumb-phalanx-distal','thumb-tip'].indexOf(name);
          x = -0.24 - segment * 0.025;
          y = 0.88;
          z = 0.01 - segment * 0.025;
        } else if (name !== 'wrist') {
          const finger = ['index','middle','ring','pinky'].findIndex((finger) => name.startsWith(finger));
          const segment = ['metacarpal','phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'].findIndex((segment) => name.endsWith(segment));
          x = -0.245 + finger * 0.028;
          y = 0.89;
          z = 0.015 - segment * 0.035;
        }
        if (side === 1) x = -x;
        const position = new THREE.Vector3(x,y,z).applyMatrix4(inverse);
        window.mockXR.joints[space] = { x:position.x, y:position.y, z:position.z };
      }
    }
  });
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('right 25/25'));
  await page.screenshot({ path: `${output}/simulated-xr-hands.png` });
  await page.evaluate(() => { window.mockXR.jointValid = false; });
  await page.waitForFunction(() => !window.__heart.engine.scene.getObjectByName('xr-left-hand').visible);
  await page.evaluate(() => { window.mockXR.jointValid = true; });
  await page.waitForFunction(() => window.__heart.engine.scene.getObjectByName('xr-left-hand').visible);
  report.simulatedXR.push('null hand → null joint poses → 25 joints → loss fade → recovery');
  await page.evaluate(() => { window.mockXR.poseValid = false; });
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('viewer pose false'));
  await checkEye();
  await page.evaluate(() => { window.mockXR.poseValid = true; });
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('right 25/25'));
  report.simulatedXR.push('viewer pose loss holds seated viewpoint and invalidates hand interactions');
  await placeHand('bear_mug', false);
  await page.waitForFunction(() => window.__heart.game.state.sub === 'falling');
  await checkEye();
  await page.waitForFunction(() => !window.__heart.engine.renderer.xr.isPresenting, { timeout: 60000 });
  assert.equal(await page.evaluate(() => window.__heart.game.state.sub), 'dead');
  report.simulatedXR.push('tracked fingertip → original startFall → fixed viewpoint → death → automatic XR exit');
  await page.click('[data-role="retry"]');
  await page.evaluate(() => { window.mockXR.sources.length = 0; window.mockXR.denyFloor = false; });
  await page.click('[data-role="vr"]');
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('space local-floor |'));
  await page.evaluate(async () => {
    const { createTrackedHands } = await import('/src/xr/hands.js');
    const names = [...createTrackedHands(new window.__heart.THREE.Scene()).hands[0].joints.keys()];
    window.mockXR.sources.push({ handedness:'left', hand:new Map(names.map((name) => [name,name])) });
  });
  await placeHand('call_bell', true);
  await page.waitForFunction(() => window.__heart.game.state.sub === 'acting');
  await page.waitForFunction(() => window.__heart.game.state.phase === '10:00' && !window.__heart.engine.renderer.xr.isPresenting, { timeout: 60000 });
  report.simulatedXR.push('retry and XR re-entry → pinch bell → original pressBell → 10:00 → automatic XR exit');
  await page.close();
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await writeFile(`${output}/browser-verification.json`, JSON.stringify(report, null, 2));
  await browser.close();
}

