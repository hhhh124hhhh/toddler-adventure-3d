import './style.css';
import * as THREE from 'three';
import { createEngine } from './core/engine.js';
import { createInput } from './core/input.js';
import { buildWard } from './world/roomBuilder.js';
import { createCharacters } from './world/characters.js';
import { createHourglass } from './world/hourglass.js';
import { PLAYER } from './game/storyData.js';
import { createGameLoop } from './game/loop.js';
import { createUI } from './ui/uiAdapter.js';
import * as audio from './core/audio.js';
import { createXRRuntime } from './xr/runtime.js';

// ---------- 组装 ----------
const appEl = document.getElementById('app');
const engine = createEngine(appEl, { rigPosition: PLAYER.position });
const world = buildWard(engine.scene);
engine.registerSkyMaterial(world.skyMaterial); // 病窗天光跟随时段灯光

// 角色演出层：陪护妈妈 NPC + 第一人称幼童小胖手（GLB 精模缺席时自动用程序化占位体）
const characters = createCharacters({
  scene: engine.scene,
  playerRig: engine.playerRig,
  camera: engine.camera, // 第一人称双手挂在 camera 下（viewmodel）
  world,
});

let game = null; // 玩法层在 UI / 输入之后创建，回调里延迟引用

// 音频引擎：复用 engine 挂在 camera 上的 AudioListener.context 作为唯一 AudioContext
audio.setup({ getListener: () => engine.getAudioListener() });

const ui = createUI(document.getElementById('hud'), {
  canvasRoot: appEl,
  onEnterVR: () => xr.enter(),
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

// 死亡结局的沙漏：浮在眼前，倒置即时光倒流（VR 手势 / 结算卡按钮都能触发）
const hourglass = createHourglass({ camera: engine.camera, renderer: engine.renderer });

game = createGameLoop({ engine, world, ui, input, vfx: engine.vfx, characters, hourglass });

// ---------- WebXR 可选接入（不支持就静默不显示） ----------
const xr = createXRRuntime({ engine, world, game, input, ui, characters });

// 仅开发模式：暴露调试句柄，方便在控制台定位道具 / 校验机位（生产构建会被剔除）
if (import.meta.env.DEV) {
  window.__heart = { THREE, engine, world, game, input, ui, vfx: engine.vfx, characters, hourglass, audio, audioState: audio.debugState };

  /**
   * 3D 模型调试句柄：
   *   __debugModels.list()            已加载模型清单（路径 / 实际尺寸 / 世界坐标）
   *   __debugModels.phase('10:00')    跳到某个时段
   *   __debugModels.dawn()            直接重演 06:00 破晓结局
   *   __debugModels.mom('panic_hug')  切妈妈动作
   *   __debugModels.hands('slapRail') 切小手动作
   *   __debugModels.girl(true)        萌萌显隐
   *   __debugModels.nudge('bear_mug', { offset: [0, 0.01, 0], rotationY: 15 })
   *   __debugModels.snapshot()        当前所有道具的世界坐标
   */
  window.__debugModels = {
    list() {
      const rows = [];
      for (const [id, prop] of world.props) {
        const pos = new THREE.Vector3();
        prop.holder.getWorldPosition(pos);
        const model = prop.holder.children.find((o) => o.userData?.modelSize) ?? null;
        rows.push({
          id,
          visible: prop.holder.visible,
          pos: pos.toArray().map((v) => +v.toFixed(3)),
          size: model ? model.userData.modelSize.toArray().map((v) => +v.toFixed(3)) : null,
        });
      }
      console.table(rows);
      return rows;
    },
    phase: (p) => game.debug.enterPhase(p),
    dawn: () => game.debug.startDawn(),
    mom: (action) => characters.mom.setAction(action),
    hands: (action) => characters.hands[action]?.(),
    girl: (v) => characters.setGirlVisible(v),
    handsVisible: (v) => characters.setHandsVisible(v),
    nudge: (id, patch) => world.nudgeModel(id, patch),
    snapshot: () => game.debug.snapshot(),
    state: () => game.state,
  };
}

// ---------- 主循环：统一 setAnimationLoop，兼容 WebXR ----------
// dt 直接取自循环回调的时间戳（XR 下同样有效），不依赖 requestAnimationFrame
let lastTime = null;
engine.renderer.setAnimationLoop((time, frame) => {
  const dt = lastTime === null ? 0 : (time - lastTime) / 1000;
  lastTime = time;
  xr.beforeUpdate();
  input.update(dt);
  game.update(dt);
  xr.update(dt, frame, time);
  const renderStart = performance.now();
  engine.renderer.render(engine.scene, engine.camera);
  xr.afterRender(performance.now() - renderStart);
});
