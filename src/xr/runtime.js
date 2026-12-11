import { Vector3 } from 'three';
import { createTrackedHands } from './hands.js';
import { createGestures } from './gestures.js';
import { createSeatedRig } from './seatedRig.js';
import { createNeckVignette } from './vignette.js';
import { createXRDiagnostics } from './diagnostics.js';

export function createXRRuntime({ engine, world, game, input, ui, characters }) {
  const { renderer, camera, playerRig } = engine;
  const trackedHands = createTrackedHands(engine.scene);
  const gestures = createGestures();
  const rig = createSeatedRig(engine);
  const vignette = createNeckVignette(engine.scene);
  const diagnostics = createXRDiagnostics(camera);
  const centers = { mug: new Vector3(), bell: new Vector3() };
  const state = {
    supported: 'checking', session: 'idle', space: 'none', viewerPose: false,
    renderMs: 0, frameMs: 0, error: '',
  };
  let session = null;
  let referenceSpace = null;
  let ending = false;
  let savedHands = null;
  let previousTime = null;
  let sources = [];
  let lastViewerPose = null;
  let desktopPixelRatio = renderer.getPixelRatio();
  function restoreViewport() {
    renderer.setPixelRatio(desktopPixelRatio);
    engine.resize();
  }
  renderer.xr.addEventListener('sessionend', restoreViewport);

  async function checkSupport() {
    try {
      state.supported = !!navigator.xr && await navigator.xr.isSessionSupported('immersive-vr');
    } catch (error) {
      state.supported = false;
      state.error = `支持检测失败 ${error.name}: ${error.message}`;
    }
  }
  checkSupport();
  navigator.xr?.addEventListener('devicechange', checkSupport);

  function restore() {
    session = referenceSpace = null;
    sources = [];
    ending = false;
    state.session = 'ended';
    state.space = 'none';
    state.viewerPose = false;
    previousTime = null;
    lastViewerPose = null;
    trackedHands.reset();
    gestures.reset();
    vignette.set(0);
    rig.end();
    input.setXRActive(false);
    // The game owns input.enabled, including the disabled death/acting states.
    if (savedHands) {
      characters.hands.left.visible = savedHands.left;
      characters.hands.right.visible = savedHands.right;
      savedHands = null;
    }
    if (!renderer.xr.isPresenting) restoreViewport();
  }

  async function enter() {
    if (session || state.session === 'requesting') return false;
    if (game.state.phase !== '08:00' || game.state.sub !== 'idle') return false;
    if (!navigator.xr || state.supported !== true) {
      diagnostics.showNotice(window.isSecureContext ? '当前浏览器未提供 immersive-vr。' : 'WebXR 需要可信 HTTPS 或设备 localhost。');
      return false;
    }
    state.session = 'requesting';
    state.error = '';
    desktopPixelRatio = renderer.getPixelRatio();
    diagnostics.showNotice('');
    try {
      // Keep this request directly inside the user gesture, before other awaits.
      session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['hand-tracking', 'local-floor'],
      });
      session.addEventListener('end', restore, { once: true });
      rig.begin();
      savedHands = { left: characters.hands.left.visible, right: characters.hands.right.visible };
      input.setXRActive(true);
      characters.setHandsVisible(false);
      // local is available for immersive-vr even if optional local-floor is denied.
      renderer.xr.setReferenceSpaceType('local');
      await renderer.xr.setSession(session);
      referenceSpace = renderer.xr.getReferenceSpace();
      state.space = 'local';
      try {
        referenceSpace = await session.requestReferenceSpace('local-floor');
        state.space = 'local-floor';
      } catch {
        // First-pose calibration works in local space as well as local-floor.
      }
      if (!session) return false;
      renderer.xr.setReferenceSpace(referenceSpace);
      referenceSpace.addEventListener('reset', () => {
        rig.recenter();
        lastViewerPose = null;
        gestures.reset();
        trackedHands.reset();
      });
      state.session = 'presenting';
      return true;
    } catch (error) {
      state.error = `进入 VR 失败 ${error.name}: ${error.message}`;
      const failedSession = session;
      if (failedSession) {
        try { await failedSession.end(); } catch { /* Already ended by the browser. */ }
      }
      restore();
      state.session = 'failed';
      diagnostics.showNotice(state.error);
      return false;
    }
  }

  async function end() {
    if (!session || ending) return;
    ending = true;
    state.session = 'ending';
    try {
      await session.end();
    } catch (error) {
      ending = false;
      state.error = `退出 VR 失败 ${error.name}: ${error.message}`;
      diagnostics.showNotice(state.error);
    }
  }

  function propCenter(id, target) {
    const holder = world.props.get(id).holder;
    const model = holder.children.find((child) => child.userData.modelSize);
    // Fitted models are centered at their local origin. Holders center placeholders.
    (model ?? holder).getWorldPosition(target);
  }

  function update(dt, frame, time) {
    state.frameMs = previousTime === null ? 0 : time - previousTime;
    previousTime = time;
    const active = renderer.xr.isPresenting;
    ui.setVRAvailable(state.supported === true && !active && game.state.phase === '08:00' && game.state.sub === 'idle');
    sources = session ? Array.from(session.inputSources) : [];
    if (active && referenceSpace && frame) {
      try {
        const pose = frame.getViewerPose(referenceSpace);
        state.viewerPose = !!pose;
        if (pose) lastViewerPose = pose;
        if (lastViewerPose) vignette.set(rig.update(lastViewerPose));
        // Losing the viewer pose also invalidates joints and all gesture counters.
        const visible = session.visibilityState === 'visible' && !!pose;
        const hands = trackedHands.update(visible ? frame : null, referenceSpace, sources, playerRig.matrixWorld, dt);
        characters.setHandsVisible(false);
        propCenter('bear_mug', centers.mug);
        propCenter('call_bell', centers.bell);
        const enabled = visible && game.state.phase === '08:00' && game.state.sub === 'idle';
        const action = gestures.update(hands, centers.mug, centers.bell, time / 1000, enabled);
        if (action === 'bell') game.xr.pressBell();
        if (action === 'fall') game.xr.startFall();
      } catch (error) {
        trackedHands.reset();
        gestures.reset();
        state.error = `追踪读取失败 ${error.name}: ${error.message}`;
      }
      if (game.state.sub === 'dead' || game.state.phase !== '08:00') end();
    }
    diagnostics.update(state, sources, trackedHands.hands, active, time);
  }

  function afterRender(milliseconds) {
    state.renderMs = milliseconds;
  }

  return { enter, update, afterRender };
}
