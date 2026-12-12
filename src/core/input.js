import * as THREE from 'three';

const DEG = Math.PI / 180;

/**
 * 输入层（病床坐姿版）：
 *   1) 拖拽环视 —— 偏航落在 playerRig.rotation.y，俯仰落在 camera.rotation.x；
 *      偏航 / 俯仰都被限制在坐姿可达范围内，不提供任何行走移动。
 *   2) 统一射线拾取，向上抛出抽象事件 onHover(pickId) / onTrigger(pickId)。
 * 绝不在 DOM 事件里写任何玩法逻辑；玩法层对输入来源完全无感。
 */
export function createInput({ renderer, camera, playerRig, pickRoot, limits = {}, onHover, onTrigger }) {
  const dom = renderer.domElement;
  const raycaster = new THREE.Raycaster();
  // 必须给 raycaster 挂上相机：场景里有 THREE.Sprite（药瓶浮字标签），
  // Sprite.raycast 会去读 raycaster.camera.matrixWorld，没挂相机就会抛异常，
  // 整棵场景树的拾取直接中断 —— 表现为“点什么都点不动”。
  raycaster.camera = camera;
  const pointer = new THREE.Vector2();
  const xrControllers = [];

  const yawLimit = (limits.yawLimitDeg ?? 105) * DEG;
  const pitchMin = (limits.pitchMinDeg ?? -65) * DEG;
  const pitchMax = (limits.pitchMaxDeg ?? 45) * DEG;
  const defaultPitch = (limits.defaultPitchDeg ?? -14) * DEG;

  let drag = null;
  let pointerInside = false;
  let xrActive = false;
  /** 最近一次射线命中的世界坐标（声波环等反馈特效用真实击中点） */
  const lastHitPoint = new THREE.Vector3();
  let lastHover = null;
  let cursor = '';

  const api = {
    enabled: true,
    yaw: 0,
    lastHitPoint,
    pitch: defaultPitch,
    /** 剧情运镜用：设置后视角自动缓动到目标（结局聚焦），此时忽略手动拖拽 */
    lookTarget: null,
    setEnabled,
    setXRActive(v) {
      xrActive = v;
      drag = null;
      if (v) onHover?.(null);
    },
    attachXRController,
    resetView,
    update,
  };

  function setEnabled(v) {
    api.enabled = v;
    if (!v) drag = null;
  }

  function resetView() {
    api.yaw = 0;
    api.pitch = defaultPitch;
    drag = null;
  }

  function setCursor(next) {
    if (next === cursor) return;
    cursor = next;
    dom.style.cursor = next;
  }

  // ---------- 指针：拖拽环视 + 点击即交互 ----------
  function updatePointer(e) {
    const rect = dom.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    pointerInside = true;
  }

  dom.addEventListener('pointerdown', (e) => {
    if (xrActive || !api.enabled) return;
    updatePointer(e);
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    try {
      dom.setPointerCapture?.(e.pointerId);
    } catch {
      /* 合成事件没有真实指针可捕获，忽略 */
    }
  });

  dom.addEventListener('pointermove', (e) => {
    if (xrActive) return;
    updatePointer(e);
    if (!drag || !api.enabled || api.lookTarget) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = e.clientX;
    drag.y = e.clientY;
    api.yaw = THREE.MathUtils.clamp(api.yaw - dx * 0.0035, -yawLimit, yawLimit);
    api.pitch = THREE.MathUtils.clamp(api.pitch - dy * 0.0035, pitchMin, pitchMax);
  });

  dom.addEventListener('pointerup', () => {
    // 防误触：拖拽位移 < 6px 才算“点击即交互”
    const isClick = drag && drag.moved < 6;
    drag = null;
    if (xrActive || !isClick || !api.enabled) return;
    const id = pickFromPointer();
    if (id) onTrigger?.(id); // 抽象事件
  });

  dom.addEventListener('pointerleave', () => {
    pointerInside = false;
  });

  // ---------- 统一射线拾取 ----------
  function findPickId(obj) {
    let cur = obj;
    while (cur) {
      if (cur.userData?.pickId) return cur.userData.pickId;
      cur = cur.parent;
    }
    return null;
  }

  /** 隐藏的道具（visible = false）不参与拾取 */
  function isShown(obj) {
    let cur = obj;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  }

  /** 用 raycaster.ray 当前已设置好的射线做拾取 */
  function pickNow() {
    const hits = raycaster.intersectObjects(pickRoot.children, true);
    for (const hit of hits) {
      if (!isShown(hit.object)) continue;
      const id = findPickId(hit.object);
      if (id) {
        lastHitPoint.copy(hit.point);
        return id;
      }
    }
    return null;
  }

  function pickFromPointer() {
    if (renderer.xr.isPresenting) return null;
    camera.updateWorldMatrix(true, false);
    raycaster.setFromCamera(pointer, camera);
    return pickNow();
  }

  const tmpMatrix = new THREE.Matrix4();
  const tmpDir = new THREE.Vector3();
  function pickFromController(controller) {
    tmpMatrix.identity().extractRotation(controller.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
    tmpDir.set(0, 0, -1).applyMatrix4(tmpMatrix);
    raycaster.ray.direction.copy(tmpDir);
    return pickNow();
  }

  /** 预留：接入 renderer.xr.getController(i)，玩法层零改动。 */
  function attachXRController(controller) {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, -1.5),
      ]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 })
    );
    controller.add(line);
    controller.addEventListener('selectstart', () => {
      if (xrActive || !api.enabled) return;
      const id = pickFromController(controller);
      if (id) onTrigger?.(id);
    });
    xrControllers.push(controller);
  }

  // ---------- 每帧 ----------
  function update(rawDt) {
    if (xrActive) return;
    const dt = Math.min(rawDt, 0.05);

    if (api.lookTarget) {
      api.yaw = THREE.MathUtils.damp(api.yaw, api.lookTarget.yaw, 3.2, dt);
      api.pitch = THREE.MathUtils.damp(api.pitch, api.lookTarget.pitch, 3.2, dt);
    }

    // 只改 playerRig 的偏航与 camera 的俯仰，绝不碰 camera.position
    playerRig.rotation.y = api.yaw;
    camera.rotation.x = api.pitch;

    // 悬停（桌面指针 + XR 手柄）
    let hoverId = null;
    if (api.enabled) {
      if (pointerInside) hoverId = pickFromPointer();
      if (!hoverId) {
        for (const c of xrControllers) {
          hoverId = pickFromController(c);
          if (hoverId) break;
        }
      }
    }
    if (hoverId !== lastHover) {
      lastHover = hoverId;
      onHover?.(hoverId); // 抽象事件（null 表示离开）
    }

    // 轻微的悬停光标变化
    if (!api.enabled) setCursor('default');
    else if (drag && !api.lookTarget) setCursor('grabbing');
    else setCursor(hoverId ? 'pointer' : 'grab');
  }

  return api;
}
