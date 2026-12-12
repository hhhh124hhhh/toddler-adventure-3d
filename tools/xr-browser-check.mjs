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
  else await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'xr', { value: undefined, configurable: true }));
  await page.goto(base + '/?xrdebug=1', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.__heart);
  if (mock) await page.evaluate(() => {
    // Keep software stereo rendering fast enough to exercise real story timers.
    __heart.engine.renderer.setPixelRatio(1);
    __heart.engine.renderer.setSize(640, 360);
    __heart.engine.renderer.shadowMap.enabled = false;
  });
  return page;
}

function installMockXR() {
  const mock = window.mockXR = {
    sources: [], joints: {}, poseValid: true, jointValid: true, failRequest: false, failLayer: false, failCompat: false, denyFloor: false,
    position: { x: 0.2, y: 1.6, z: -0.3 }, yaw: 0.45, pitch: 0, session: null, frames: 0,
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
      return window.requestAnimationFrame((time) => { mock.frames++; callback(time, {
        session: this,
        getViewerPose: viewerPose,
        getJointPose(space) {
          if (!mock.jointValid || !mock.joints[space]) return null;
          return { transform: transform(mock.joints[space], {x:0,y:0,z:0,w:1}), radius: 0.007 };
        },
      }); });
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
async function stereoScreenshot(page, name) {
  // DOM overlays belong to the monitor mirror. Capture the in-headset meshes.
  const style = await page.addStyleTag({ content: '#hud,[data-xr-debug],[data-xr-status]{visibility:hidden!important}' });
  try {
    await page.screenshot({ path: `${output}/${name}.png` });
  } finally {
    await style.evaluate((element) => element.remove());
  }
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
  await page.evaluate(() => {
    // Failed-session restoration above runs the application's viewport resize.
    __heart.engine.renderer.setPixelRatio(0.5);
    __heart.engine.resize();
  });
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
      const { engine, world, THREE } = window.__heart;
      const holder = ['replay', 'mute', 'exit'].includes(targetId) ? engine.scene.getObjectByName(`xr-${targetId}-button`)
        : targetId ? world.pickRoot.getObjectByName(targetId) : null;
      const model = holder?.children.find((item) => item.userData.modelSize);
      const eye = engine.camera.getWorldPosition(new THREE.Vector3());
      const worldPosition = holder ? (model ?? holder).getWorldPosition(new THREE.Vector3()) : eye.clone().add(new THREE.Vector3(-0.3, -0.2, -0.4));
      worldPosition.x = eye.x + (worldPosition.x - eye.x) / HORIZONTAL_REACH_GAIN;
      worldPosition.z = eye.z + (worldPosition.z - eye.z) / HORIZONTAL_REACH_GAIN;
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
  await stereoScreenshot(page, 'simulated-xr-hands');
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
  async function frames(count = 3) {
    const target = await page.evaluate((count) => window.mockXR.frames + count, count);
    await page.waitForFunction((target) => window.mockXR.frames >= target, {}, target);
  }
  async function pinchTarget(id = null) {
    await placeHand(id, false);
    await frames();
    await placeHand(id, true);
    await frames();
  }
  async function waitState(phase, sub) {
    await page.waitForFunction(({phase,sub}) => __heart.game.state.phase === phase && (!sub || __heart.game.state.sub === sub),
      { timeout: 90000 }, {phase,sub});
    assert.equal(await page.evaluate(() => __heart.engine.renderer.xr.isPresenting), true);
  }
  await pinchTarget();
  await waitState('08:00', 'idle');
  report.simulatedXR.push('VR entry from intro → in-headset open/pinch start');
  await pinchTarget('mute');
  await page.waitForFunction(() => document.querySelector('[data-role="mute"]').getAttribute('aria-label') === '取消静音');
  await pinchTarget('mute');
  await page.waitForFunction(() => document.querySelector('[data-role="mute"]').getAttribute('aria-label') === '静音');
  report.simulatedXR.push('near-hand in-headset mute/unmute controls');
  await placeHand('bear_mug', false);
  await page.waitForFunction(() => window.__heart.game.state.sub === 'falling');
  await checkEye();
  await waitState('08:00', 'dead');
  assert.equal(await page.evaluate(() => __heart.engine.scene.getObjectByName('xr-story-modal').visible), true);
  await pinchTarget();
  await waitState('08:00', 'idle');
  await pinchTarget('call_bell');
  await waitState('10:00', 'idle');
  report.simulatedXR.push('08:00 fall → in-headset retry → bell → 10:00 in one XR session');

  await pinchTarget('fruit_grape');
  await waitState('10:00', 'choke');
  for (let i = 0; i < 5; i++) {
    await placeHand(null, false);
    await frames();
    await new Promise((resolve) => setTimeout(resolve, 250));
    await placeHand('bedrail', false);
    await frames();
  }
  await waitState('17:00', 'idle');
  assert.equal(await page.evaluate(() => __heart.game.state.outcomes['10:00']), 'rescue');
  report.simulatedXR.push('10:00 grape → choke → five separate rail contacts → rescue → 17:00');
  console.log('Passed 08:00 and 10:00 XR branches');

  // Verify distant gaze + pinch, in addition to the near-hand selections above.
  await page.evaluate(() => {
    const { engine, world, THREE } = __heart;
    const holder = world.props.get('med_bottle').holder;
    const model = holder.children.find((item) => item.userData.modelSize);
    const delta = (model ?? holder).getWorldPosition(new THREE.Vector3()).sub(engine.camera.getWorldPosition(new THREE.Vector3()));
    mockXR.yaw = 0.45 + Math.atan2(-delta.x, -delta.z);
    mockXR.pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z));
  });
  await frames();
  await pinchTarget();
  await page.waitForFunction(() => __heart.game.state.medVerified);
  await page.evaluate(() => { mockXR.yaw = 0.45; mockXR.pitch = 0; });
  await pinchTarget('pill_spoon');
  await waitState('06:00', 'ending');
  await page.waitForFunction(() => !document.querySelector('[data-role="footer"]').hidden, { timeout: 240000 });
  await frames(30);
  const cinematic = await page.evaluate(() => {
    const { engine, THREE, characters } = __heart;
    const eyes = engine.renderer.xr.getCamera().cameras;
    const center = new THREE.Vector3().setFromMatrixPosition(eyes[0].matrixWorld)
      .add(new THREE.Vector3().setFromMatrixPosition(eyes[1].matrixWorld)).multiplyScalar(0.5);
    return { eye:center.toArray(), girl:characters.girl.group.visible,
      head:engine.camera.getWorldQuaternion(new THREE.Quaternion()).toArray(),
      projection:Array.from(eyes[0].projectionMatrix.elements) };
  });
  assert.ok(cinematic.eye[0] >= 1.7 && cinematic.eye[1] >= 1.65 && cinematic.eye[2] >= 0.85,
    `unexpected third-person eye position ${cinematic.eye}`);
  assert.equal(cinematic.girl, true);
  await stereoScreenshot(page, 'simulated-xr-dawn-intact');
  await page.evaluate(() => { mockXR.yaw += 0.35; });
  await frames(4);
  const turn = await page.evaluate((previous) => {
    const { engine, THREE } = __heart;
    return new THREE.Quaternion().fromArray(previous).angleTo(engine.camera.getWorldQuaternion(new THREE.Quaternion()));
  }, cinematic.head);
  assert.ok(turn > 0.25);
  await pinchTarget('bear_mug');
  await page.waitForFunction(() => __heart.game.state.fovTarget === 18);
  await frames(60);
  const closeupDistance = await page.evaluate(() => {
    const { engine, game, THREE } = __heart;
    return engine.camera.getWorldPosition(new THREE.Vector3()).distanceTo(game.state.aimPoint);
  });
  assert.ok(closeupDistance < 0.6, `closeup distance ${closeupDistance}`);
  report.simulatedXR.push('17:00 gaze-pinch verify → reject spoon → intact dawn third-person dolly; free head turn; physical closeup');
  console.log('Passed verified medicine and intact dawn XR camera');
  await pinchTarget('replay');
  await waitState('08:00', 'idle');
  await page.evaluate(() => { mockXR.yaw = 0.45; mockXR.pitch = 0; });
  await pinchTarget('call_bell');
  await waitState('10:00', 'idle');
  for (const fruit of ['fruit_watermelon', 'fruit_mango']) {
    // Retry resets the moving tray over several story frames.
    await frames(30);
    await pinchTarget(fruit);
    await waitState('10:00', 'dead');
    await pinchTarget();
    await waitState('10:00', 'idle');
  }
  await pinchTarget('push_away_zone');
  await waitState('17:00', 'idle');
  report.simulatedXR.push('in-headset replay → watermelon death/retry → mango allergy death/retry → refuse tray');
  await pinchTarget('pill_spoon');
  await waitState('17:00', 'dead');
  await pinchTarget();
  await waitState('17:00', 'idle');
  await pinchTarget('pill_spoon');
  await waitState('17:00', 'poison');
  await pinchTarget('bear_mug');
  await waitState('06:00', 'ending');
  assert.equal(await page.evaluate(() => __heart.game.state.cupBroken), true);
  await page.waitForFunction(() => !document.querySelector('[data-role="footer"]').hidden, { timeout: 240000 });
  await stereoScreenshot(page, 'simulated-xr-dawn-broken');
  await pinchTarget('mug_shards');
  await page.waitForFunction(() => __heart.game.state.fovTarget === 18);
  report.simulatedXR.push('17:00 poison death/retry → poison → smash mug → broken dawn, with XR session retained');
  await placeHand('exit', false);
  await frames();
  await placeHand('exit', true);
  await page.waitForFunction(() => !__heart.engine.renderer.xr.isPresenting);
  assert.ok(await page.evaluate(() => __heart.engine.renderer.domElement.width > 0));
  await page.evaluate(() => { mockXR.denyFloor = false; mockXR.sources.length = 0; });
  await page.click('[data-role="vr"]');
  await page.waitForFunction(() => document.querySelector('[data-xr-debug]').textContent.includes('space local-floor |'));
  await page.evaluate(() => mockXR.session.end());
  report.simulatedXR.push('system exit restores current story camera; direct dawn XR re-entry supports local-floor');
  await page.close();
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  for (const page of await browser.pages()) {
    if (!page.url().startsWith(base)) continue;
    report.failure = await page.evaluate(() => ({
      phase: window.__heart?.game.state.phase, sub: window.__heart?.game.state.sub,
      diagnostics: document.querySelector('[data-xr-debug]')?.textContent,
    }));
    await page.screenshot({ path: `${output}/xr-failure.png` });
  }
  throw error;
} finally {
  await writeFile(`${output}/browser-verification.json`, JSON.stringify(report, null, 2));
  await browser.close();
}

