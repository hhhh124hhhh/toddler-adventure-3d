import './style.css';
import * as THREE from 'three';
import { createEngine } from './core/engine.js';
import { createInput } from './core/input.js';
import { buildWard } from './world/roomBuilder.js';
import { createCharacters } from './world/characters.js';
import { PLAYER } from './game/storyData.js';
import { createGameLoop } from './game/loop.js';
import { createUI } from './ui/uiAdapter.js';
import * as audio from './core/audio.js';

// ---------- 组装 ----------
const appEl = document.getElementById('app');
const engine = createEngine(appEl, { rigPosition: PLAYER.position });
const world = buildWard(engine.scene);
engine.registerSkyMaterial(world.skyMaterial); // 病窗天光跟随时段灯光

// 角色演出层：陪护妈妈 NPC + 第一人称幼童小胖手（GLB 精模缺席时自动用程序化占位体）
const characters = createCharacters({ scene: engine.scene, playerRig: engine.playerRig, world });

let game = null; // 玩法层在 UI / 输入之后创建，回调里延迟引用

// 音频引擎：复用 engine 挂在 camera 上的 AudioListener.context 作为唯一 AudioContext
audio.setup({ getListener: () => engine.getAudioListener() });

const ui = createUI(document.getElementById('hud'), {
  canvasRoot: appEl,
  onEnterVR: () => engine.enterVR(),
  onToggleMute: () => {
    const muted = audio.toggleMuted();
    ui.setMuted(muted);
    return muted;
  },
});

const input = createInput({
  renderer: engine.renderer,
  camera: engine.camera,
  playerRig: engine.playerRig,
  pickRoot: world.pickRoot,
  limits: PLAYER,
  onHover: (id) => game?.onHover(id),
  onTrigger: (id) => game?.onTrigger(id),
});

game = createGameLoop({ engine, world, ui, input, vfx: engine.vfx, characters });

// ---------- WebXR 可选接入（不支持就静默不显示） ----------
engine.onSessionStart(() => engine.attachControllers(input));
engine.xrSupported().then((ok) => ui.setVRAvailable(ok));

// 仅开发模式：暴露调试句柄，方便在控制台定位道具 / 校验机位（生产构建会被剔除）
if (import.meta.env.DEV) {
  window.__heart = { THREE, engine, world, game, input, ui, vfx: engine.vfx, characters, audio, audioState: audio.debugState };
}

// ---------- 主循环：统一 setAnimationLoop，兼容 WebXR ----------
// dt 直接取自循环回调的时间戳（XR 下同样有效），不依赖 requestAnimationFrame
let lastTime = null;
engine.renderer.setAnimationLoop((time) => {
  const dt = lastTime === null ? 0 : (time - lastTime) / 1000;
  lastTime = time;
  input.update(dt);
  game.update(dt);
  engine.renderer.render(engine.scene, engine.camera);
});
