import * as THREE from 'three';
import { loadFittedModel } from './roomBuilder.js';
import { modelConfig } from './modelConfig.js';
import { hasModelFile } from './modelIndex.gen.js';

/**
 * 死亡结局的沙漏：浮现在眼前，把它倒过来就是「时光倒流」。
 *
 * 铁律：
 *   - 挂在 camera 下（viewmodel），绝不改 camera.position；
 *   - 不碰 vfx.js / audio.js，只调用它们已有的接口；
 *   - 模型缺席时静默降级：invert() 返回 false，调用方直接走原有重试。
 *
 * 交互入口（两条都通向同一个倒置动画）：
 *   ① VR 手势：XR 层每帧调用 gesture(grabbing)，抓满 grabHold 秒自动倒置；
 *   ② 桌面兜底：死亡结算卡上的按钮触发 invert()。
 *
 * 沙流为什么关掉深度测试：v2fun 出的模型玻璃是不透明的（沙子是画在贴图上的），
 * 真正放在玻璃里面的几何体永远看不见。关掉深度测试后沙流画在玻璃前面，
 * 读起来就是「沙子在玻璃里流」。倒置时自转会收住并对齐到立柱在左右两侧的角度，
 * 避免立柱转到沙流前面把戏演穿。
 */

const damp = THREE.MathUtils.damp;

// 模型按高度归一到 0.2m（原始导出高 1.8，缩放 1/9）后的实测剖面：
//   瓶颈在 y=0、半径 0.0098；玻璃泡最粗处半径 0.0356；玻璃泡底在 y=-0.0667
const CFG = {
  // 相机局部坐标：结算卡（520px 居中）右侧、眼前 42cm —— 卡片不会把它挡住
  offset: [0.3, -0.02, -0.42],
  // VR 里没有 HTML 结算卡，沙漏摆到脸正前方、略低于视线
  offsetVR: [0, -0.06, -0.5],
  flipSeconds: 0.9, // 倒置翻转时长
  grabHold: 0.4, // VR 抓取保持多久算「倒置」
  spin: 0.35, // 待机自转（rad/s）
  bob: 0.008, // 待机上下浮动（米）
  sandBeat: 0.6, // 倒置完成后沙流演多久再闪白重开
  sandSeconds: 1.0, // 沙堆涨满的时长
  streamTop: 0.003, // 沙流上端（瓶颈略上）
  streamBottom: -0.04, // 沙流下端（沙堆尖）
  streamRadius: 0.0028,
  pileBaseY: -0.064, // 沙堆底面（玻璃泡底）
  pileRadius: 0.027,
  pileHeight: 0.026,
};

export function createHourglass({ camera, renderer = null }) {
  const anchor = new THREE.Group();
  anchor.name = 'hourglass';
  anchor.position.set(CFG.offset[0], CFG.offset[1], CFG.offset[2]);
  anchor.visible = false;
  camera.add(anchor);

  const floatGroup = new THREE.Group(); // 浮现 / 呼吸 / 自转
  const flipGroup = new THREE.Group(); // 倒置翻转（绕 X 轴 180°）
  anchor.add(floatGroup);
  floatGroup.add(flipGroup);

  // 沙流 + 沙堆：倒置完成后才出现，挂在 floatGroup 下（不跟着模型一起翻）
  const sandMat = new THREE.MeshStandardMaterial({
    color: 0xb38054, // 取自贴图里沙子的平均色
    roughness: 0.95,
    metalness: 0,
    emissive: 0x4a2f18,
    emissiveIntensity: 0.55,
    transparent: true,
    depthTest: false, // 画在玻璃前面（见文件头注释）
  });
  const streamLen = CFG.streamTop - CFG.streamBottom;
  const stream = new THREE.Mesh(
    new THREE.CylinderGeometry(CFG.streamRadius, CFG.streamRadius, streamLen, 10),
    sandMat
  );
  stream.position.y = (CFG.streamTop + CFG.streamBottom) / 2;
  stream.visible = false;
  stream.renderOrder = 10;
  // 圆锥几何体的底面在原点、尖朝上：缩放时底面不动、只往上长
  const pileGeo = new THREE.ConeGeometry(CFG.pileRadius, CFG.pileHeight, 20);
  pileGeo.translate(0, CFG.pileHeight / 2, 0);
  const pile = new THREE.Mesh(pileGeo, sandMat);
  pile.position.y = CFG.pileBaseY;
  pile.visible = false;
  pile.renderOrder = 10;
  floatGroup.add(stream, pile);

  const s = {
    t: 0,
    shown: false,
    scale: 0,
    flipping: false,
    flipT: 0,
    flipped: false,
    grabbing: false,
    hold: 0,
    sandT: 0,
    fired: false,
    ready: false,
    onInverted: null,
  };
  let model = null;

  const cfg = modelConfig('hourglass');
  if (cfg && hasModelFile('hourglass.glb')) {
    loadFittedModel(cfg, () => null).then((holder) => {
      if (!holder) return;
      model = holder;
      flipGroup.add(holder);
      s.ready = true;
    });
  }

  function resetState() {
    s.flipping = false;
    s.flipT = 0;
    s.flipped = false;
    s.hold = 0;
    s.sandT = 0;
    s.fired = false;
    flipGroup.rotation.x = 0;
    stream.visible = false;
    pile.visible = false;
  }

  /** 死亡结算时浮现 */
  function show() {
    resetState();
    s.shown = true;
    anchor.visible = true;
  }

  function hide() {
    s.shown = false;
  }

  /** 开始倒置；已经在倒置 / 已倒置 / 不可见时返回 false */
  function invert() {
    if (!s.shown || s.flipping || s.flipped) return false;
    s.flipping = true;
    s.flipT = 0;
    return true;
  }

  /** VR 层每帧报告「手是否抓着沙漏」 */
  function gesture(grabbing) {
    s.grabbing = !!grabbing;
  }

  /** 倒置动画播完、沙流演足 sandBeat 之后回调一次（调用方在这里闪白重开） */
  function onInverted(cb) {
    s.onInverted = cb ?? null;
  }

  function update(dt) {
    if (!anchor.visible) return;
    const step = Math.min(dt, 0.05);
    s.t += step;

    // 桌面端让开结算卡；VR 里摆到脸正前方
    const off = renderer?.xr?.isPresenting ? CFG.offsetVR : CFG.offset;
    anchor.position.set(off[0], off[1], off[2]);

    s.scale = damp(s.scale, s.shown ? 1 : 0, 5, step);
    if (!s.shown && s.scale < 0.02) {
      anchor.visible = false;
      return;
    }
    floatGroup.scale.setScalar(Math.max(0.001, s.scale));
    floatGroup.position.y = Math.sin(s.t * 1.6) * CFG.bob - (1 - s.scale) * 0.06;

    // 自转：倒置一开始就把自转收住，并对齐到「立柱在左右两侧」的角度
    // （模型两根立柱在 ±X 方向，相差 180°，所以对齐到 π 的整数倍即可）
    if (s.flipping || s.flipped) {
      const target = Math.round(floatGroup.rotation.y / Math.PI) * Math.PI;
      floatGroup.rotation.y = damp(floatGroup.rotation.y, target, 6, step);
    } else {
      floatGroup.rotation.y += CFG.spin * step;
    }

    // VR 抓取保持够久就倒置
    if (s.grabbing && !s.flipping && !s.flipped) {
      s.hold += step;
      if (s.hold >= CFG.grabHold) invert();
    } else if (!s.grabbing) {
      s.hold = 0;
    }

    if (s.flipping) {
      s.flipT += step;
      const p = Math.min(1, s.flipT / CFG.flipSeconds);
      const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      flipGroup.rotation.x = ease * Math.PI;
      if (p >= 1) {
        s.flipping = false;
        s.flipped = true;
        s.sandT = 0;
        stream.visible = true;
        pile.visible = true;
        pile.scale.setScalar(0.25);
      }
    }

    if (s.flipped) {
      s.sandT += step;
      const g = Math.min(1, s.sandT / CFG.sandSeconds);
      pile.scale.setScalar(0.25 + 0.75 * g);
      const wobble = 1 + 0.18 * Math.sin(s.sandT * 42);
      stream.scale.set(wobble, 1, wobble);
      if (!s.fired && s.sandT >= CFG.sandBeat) {
        s.fired = true;
        s.onInverted?.();
      }
    }
  }

  return {
    show,
    hide,
    invert,
    gesture,
    onInverted,
    update,
    get ready() {
      return s.ready;
    },
    get visible() {
      return anchor.visible;
    },
    get flipped() {
      return s.flipped;
    },
    get model() {
      return model;
    },
  };
}
