import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createVFX } from '../world/vfx.js';

/**
 * 引擎底座：Renderer / Scene / Camera / playerRig / 时段灯光 / WebXR 预埋。
 * 铁律：camera 永远是 playerRig 的子节点，局部坐标保持 (0,0,0)；
 *       任何位移、倾斜、抬升都只改 playerRig，绝不直接改写 camera.position。
 */

/** 四个时段的灯光预设（toneMappingExposure 恒为 0.96） */
const LIGHTING = {
  // 08:00 清晨：保留冷白晨光，但整体压低一档，避免粉/绿墙面贴图过曝发白
  '08:00': {
    background: 0xf3ece6,
    sky: 0xe6f4ff,
    hemiSky: 0xfff8f0,
    hemiGround: 0xe6dccf,
    hemiIntensity: 3.4,
    sunColor: 0xffffff,
    sunIntensity: 2.4,
    sunPos: [1.4, 3.8, -3.4],
    sunTarget: [0, 0.6, 0],
  },
  // 10:00 柔和明亮日间自然光
  '10:00': {
    background: 0xf6f1ea,
    sky: 0xcfe9ff,
    hemiSky: 0xfffaf0,
    hemiGround: 0xe8dccd,
    hemiIntensity: 3.2,
    sunColor: 0xfff1d6,
    sunIntensity: 2.2,
    sunPos: [0.6, 4.4, -2.8],
    sunTarget: [0, 0.6, 0],
  },
  // 17:00 昏暗压抑的黄昏灰橙：环境光压低、阴影加深（仍要能看清药瓶红字与墙面）
  '17:00': {
    background: 0x352d29,
    sky: 0xc9805a,
    hemiSky: 0xc9b3a4,
    hemiGround: 0x6b5c52,
    hemiIntensity: 1.9,
    sunColor: 0xff9a5c,
    sunIntensity: 1.4,
    sunPos: [-2.0, 1.4, -3.8],
    sunTarget: [0, 0.6, 0],
  },
  // 06:00 温暖金橙色破晓阳光斜照，驱散冷寂
  '06:00': {
    background: 0xf6e3c8,
    sky: 0xffc27a,
    hemiSky: 0xffe6c4,
    hemiGround: 0xe9bd94,
    hemiIntensity: 3.0,
    sunColor: 0xffb866,
    sunIntensity: 2.8,
    sunPos: [1.5, 1.25, -4.2],
    sunTarget: [0, 0.6, 0.2],
  },
};

export function createEngine(container, { rigPosition = [0, 1.08, 0.45] } = {}) {
  // ---------- Renderer（VR 级轻量：只有 1 盏实时阴影，无全屏后处理） ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  renderer.xr.enabled = true; // 桌面端不报错、不阻塞
  container.appendChild(renderer.domElement);

  // ---------- Scene ----------
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeaf3f8);

  // ---------- 柔和环境反射（IBL）----------
  // PBR 材质在没有环境贴图时，镜面反射与间接光全是死黑：
  // AI 生成的角色 GLB（金属度 = 1、无环境贴图）会被压成“黑脸 / 脏灰”。
  // 这里用 three 内置的 RoomEnvironment 生成一张柔和的漫反射环境贴图，
  // 只做“托底”，强度压到 0.55，绝不抢主光。
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envRT = pmrem.fromScene(roomEnv, 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.28;
  roomEnv.traverse((o) => {
    if (o.isMesh) {
      o.geometry?.dispose?.();
      if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
      else o.material?.dispose?.();
    }
  });
  pmrem.dispose();

  // ---------- Camera + playerRig ----------
  const camera = new THREE.PerspectiveCamera(
    70,
    container.clientWidth / container.clientHeight,
    0.05,
    60
  );
  camera.position.set(0, 0, 0); // 局部坐标永远 (0,0,0)

  const playerRig = new THREE.Group();
  playerRig.name = 'playerRig';
  playerRig.position.set(rigPosition[0], rigPosition[1], rigPosition[2]);
  playerRig.add(camera);
  scene.add(playerRig);

  // ---------- AudioListener（延迟到用户手势后再创建，避免自动播放告警） ----------
  // listener.context 是全局唯一的 AudioContext：音频引擎复用它做多总线混音，
  // listener 挂在 camera 上以获得正确的听者朝向（HRTF 3D 定位）。
  let audioListener = null;
  function getAudioListener() {
    if (!audioListener) {
      audioListener = new THREE.AudioListener();
      camera.add(audioListener);
    }
    return audioListener;
  }

  // ---------- 轻量特效层：贴脸生理罩 / 假体积光束 / 微尘 / 交互粒子 ----------
  // camera.near = 0.05 已保证罩体（camera 子节点 z = -0.15）不会被近裁切
  const vfx = createVFX({ scene, camera, renderer });

  // ---------- 灯光：半球环境光 + 唯一一盏实时阴影平行光 ----------
  const hemi = new THREE.HemisphereLight(0xf2f8ff, 0xdde7ee, 1.3);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffffff, 3.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = 12;
  sun.shadow.camera.left = -4.5;
  sun.shadow.camera.right = 4.5;
  sun.shadow.camera.top = 4.5;
  sun.shadow.camera.bottom = -4.5;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  // ---------- 时段灯光 ----------
  const skyMaterials = []; // 病窗天光材质，由 setTimeLighting 统一着色

  function registerSkyMaterial(material) {
    if (material) skyMaterials.push(material);
  }

  /** 切换时段灯光：'08:00' / '10:00' / '17:00' / '06:00'，未知时段回退到 10:00 */
  function setTimeLighting(phase) {
    const p = LIGHTING[phase] ?? LIGHTING['10:00'];
    scene.background.setHex(p.background);
    hemi.color.setHex(p.hemiSky);
    hemi.groundColor.setHex(p.hemiGround);
    hemi.intensity = p.hemiIntensity;
    sun.color.setHex(p.sunColor);
    sun.intensity = p.sunIntensity;
    sun.position.set(p.sunPos[0], p.sunPos[1], p.sunPos[2]);
    sun.target.position.set(p.sunTarget[0], p.sunTarget[1], p.sunTarget[2]);
    sun.target.updateMatrixWorld();
    skyMaterials.forEach((m) => m.color.setHex(p.sky));
    vfx.setPhase(phase); // 光束 / 微尘 / 雾效 跟随时段联动
    return p;
  }
  setTimeLighting('08:00');

  // ---------- Resize ----------
  function resize() {
    if (renderer.xr.isPresenting) return; // XR 下由头显驱动分辨率
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);

  // ---------- WebXR 可选接入（桌面端静默降级） ----------
  const sessionStartHandlers = [];
  renderer.xr.addEventListener('sessionstart', () => {
    sessionStartHandlers.forEach((fn) => fn());
  });

  async function xrSupported() {
    try {
      return !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-vr')));
    } catch {
      return false;
    }
  }

  /** 预留：进入 VR 会话。失败只返回 false，不抛错、不阻塞桌面端。 */
  async function enterVR() {
    try {
      if (!navigator.xr) return false;
      renderer.xr.setReferenceSpaceType('local-floor');
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      await renderer.xr.setSession(session);
      return true;
    } catch (err) {
      console.warn('[engine] WebXR 会话未启动：', err?.message ?? err);
      return false;
    }
  }

  function onSessionStart(fn) {
    sessionStartHandlers.push(fn);
  }

  /** 预留：把手柄射线交给 input 层（玩法层零改动）。 */
  function attachControllers(input) {
    for (let i = 0; i < 2; i += 1) {
      const controller = renderer.xr.getController(i);
      playerRig.add(controller); // 跟随玩家整体
      input.attachXRController(controller);
    }
  }

  return {
    renderer,
    scene,
    camera,
    playerRig,
    sun,
    hemi,
    vfx,
    resize,
    setTimeLighting,
    registerSkyMaterial,
    xrSupported,
    enterVR,
    onSessionStart,
    attachControllers,
    getAudioListener,
  };
}
