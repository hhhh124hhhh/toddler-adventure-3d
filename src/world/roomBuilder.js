import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { ROOM, BED, BEDRAIL, CABINET, PROPS, FRUIT_ITEMS, ART, PLAYER } from '../game/storyData.js';
import { loadGlb } from './modelSource.js';

// 模型经 gltf-transform 压缩：meshopt 几何 + WebP 贴图，必须挂解码器
const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);

/** 给 holder 里的模型打上最终尺寸信息（holder 坐标 = 模型包围盒中心在原点） */
function tagModel(holder, size) {
  holder.userData.modelSize = size.clone();
  holder.userData.modelBox = new THREE.Box3(
    size.clone().multiplyScalar(-0.5),
    size.clone().multiplyScalar(0.5)
  );
  return holder;
}

/**
 * GLB 居中归一化加载器（V2Fun 模型热替换入口）。
 *   - 可选绕 Y 轴旋转 opts.rotYDeg（度），旋转后再量包围盒；
 *   - opts.fit = 'height'（默认，按 targetHeightM 等比缩放到指定高度）
 *                'max'（按最长边缩放到 targetHeightM，用于果盘 / 碎片这类扁平物）；
 *   - 把模型包围盒中心移到原点，缩放后的尺寸记在 holder.userData.modelSize，
 *     调用方用 seatModel() 把模型底面贴到需要的高度；
 *   - glbPath 为空 / 加载失败时返回 fallback()，永不抛错、不阻塞场景。
 */
export function loadFittedModel(glbPath, targetHeightM, fallback = () => null, opts = {}) {
  return new Promise((resolve) => {
    if (!glbPath) {
      resolve(fallback());
      return;
    }
    loadGlb(
      gltfLoader,
      glbPath,
      (gltf) => {
        const root = gltf.scene;
        if (opts.rotYDeg) root.rotation.y = THREE.MathUtils.degToRad(opts.rotYDeg);
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const span =
          opts.fit === 'max' ? Math.max(size.x, size.y, size.z) : size.y || Math.max(size.x, size.z) || 1;
        const scale = targetHeightM / (span || 1);
        root.scale.setScalar(scale);
        root.position.copy(center).multiplyScalar(-scale);
        const holder = new THREE.Group();
        holder.add(root);
        holder.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });
        resolve(tagModel(holder, size.clone().multiplyScalar(scale)));
      },
      (err) => {
        console.warn(`[roomBuilder] GLB 加载失败，回退占位体：${glbPath}`, err?.message ?? err);
        resolve(fallback());
      }
    );
  });
}

/**
 * 家具级 GLB 加载（病床 / 床头柜 / 护栏）。
 *   - opts.rotYDeg：绕 Y 轴旋转（度），旋转后再量包围盒；
 *   - opts.fit = 'box'（默认，按目标包围盒取最小比例等比缩放，绝不拉伸变形）
 *                 'height' / 'width' / 'depth'（按单边等比缩放，用于必须对齐某个尺寸的家具）
 *                 'stretch'（非等比铺满目标包围盒，用于比例差得多、但尺寸被玩法层依赖的家具）；
 *   - 底面落地（y = 0）、水平居中，方便直接挂到家具组上；
 *   - 加载失败返回 fallback()，永不抛错、不阻塞场景。
 */
export function loadFurnitureModel(glbPath, target, fallback = () => null, opts = {}) {
  return new Promise((resolve) => {
    if (!glbPath) {
      resolve(fallback());
      return;
    }
    loadGlb(
      gltfLoader,
      glbPath,
      (gltf) => {
        const root = gltf.scene;
        // 先在模型自身坐标里量尺寸：缩放作用在局部轴上，旋转必须放在外层，否则宽 / 深会跟着旋转轴错位
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        // 旋转 90° 的整数倍时，局部 X 对应世界 Z、局部 Z 对应世界 X
        const quarter = Math.abs(Math.round((opts.rotYDeg || 0) / 90)) % 2 === 1;
        const tw = quarter ? target.depth : target.width;
        const td = quarter ? target.width : target.depth;
        const scale = new THREE.Vector3(1, 1, 1);
        if (opts.fit === 'height') scale.setScalar(target.height / (size.y || 1));
        else if (opts.fit === 'width') scale.setScalar(tw / (size.x || 1));
        else if (opts.fit === 'depth') scale.setScalar(td / (size.z || 1));
        else if (opts.fit === 'stretch') {
          // 非等比铺满目标包围盒：模型比例与设计尺寸差得多时，宁可轻微变形也要保住玩法层依赖的尺寸
          //（病床的床垫高度、床头柜顶面高度都是道具摆位的基准）
          scale.set(tw / (size.x || 1), target.height / (size.y || 1), td / (size.z || 1));
        } else {
          scale.setScalar(
            Math.min(tw / (size.x || 1), target.height / (size.y || 1), td / (size.z || 1))
          );
        }
        root.scale.copy(scale);
        root.position.set(-center.x * scale.x, -box.min.y * scale.y, -center.z * scale.z);
        const pivot = new THREE.Group(); // 承载旋转
        pivot.rotation.y = THREE.MathUtils.degToRad(opts.rotYDeg || 0);
        pivot.add(root);
        const holder = new THREE.Group();
        holder.add(pivot);
        holder.updateMatrixWorld(true);
        // 旋转后重新水平居中（底面高度不受绕 Y 轴旋转影响）
        const rotated = new THREE.Box3().setFromObject(holder);
        const rotatedCenter = rotated.getCenter(new THREE.Vector3());
        pivot.position.set(-rotatedCenter.x, 0, -rotatedCenter.z);
        holder.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });
        resolve(tagModel(holder, rotated.getSize(new THREE.Vector3())));
      },
      (err) => {
        console.warn(`[roomBuilder] 家具 GLB 加载失败，回退占位体：${glbPath}`, err?.message ?? err);
        resolve(fallback());
      }
    );
  });
}

/** 把 holder 里的模型底面贴到 baseY（holder 所在父级的坐标） */
function seatModel(holder, baseY) {
  const size = holder.userData.modelSize;
  if (size) holder.position.y = baseY + size.y / 2;
  return holder;
}

/**
 * 射线检测（量尺寸用）。AI 生成的模型有正反面绕序不一致的情况，
 * 单面材质下从正面打不中，量尺寸时临时按双面检测，测完还原。
 */
function rayHits(root, ray) {
  const restored = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
    if (o.material.side === THREE.DoubleSide) return;
    restored.push([o.material, o.material.side]);
    o.material.side = THREE.DoubleSide;
  });
  const hits = ray.intersectObject(root, true);
  for (const [material, side] of restored) material.side = side;
  return hits;
}

/** 垂直打一条射线，返回模型表面 y（holder 自身坐标；fromTop = false 时从下往上打） */
function surfaceY(holder, x, z, fromTop = true) {
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  const origin = new THREE.Vector3(x, fromTop ? box.max.y + 0.05 : box.min.y - 0.05, z);
  const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, fromTop ? -1 : 1, 0));
  const hit = rayHits(holder, ray)[0];
  return hit ? hit.point.y : null;
}

/**
 * 在高度 y 处沿 Z 方向扫一圈水平射线，量出圆柱体的轴心与半径。
 * 杯子（带把手）、药瓶这类回转体的包围盒中心并不在轴心上，贴刻字 / 标签前必须先量准。
 */
function measureCylinder(holder, y) {
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  const ray = new THREE.Raycaster();
  const probe = (x, fromMin) => {
    const origin = new THREE.Vector3(x, y, fromMin ? box.min.z - 0.02 : box.max.z + 0.02);
    ray.set(origin, new THREE.Vector3(0, 0, fromMin ? 1 : -1));
    return rayHits(holder, ray)[0]?.point ?? null;
  };
  const N = 48;
  let best = null;
  for (let i = 0; i <= N; i += 1) {
    const x = box.min.x + ((box.max.x - box.min.x) * i) / N;
    const front = probe(x, true);
    const back = probe(x, false);
    if (!front || !back) continue;
    const chord = back.z - front.z;
    if (!best || chord > best.chord) best = { chord, x, cz: (front.z + back.z) / 2 };
  }
  return best ? { cx: best.x, cz: best.cz, r: best.chord / 2 } : null;
}

/** 从 (cx, cz) 向外扫，找到与中心等高的平面半径（杯底残片的平整内圈） */
function measureFlatRadius(holder, cx, cz, step = 0.002, maxR = 0.2) {
  const y0 = surfaceY(holder, cx, cz, true);
  if (y0 === null) return null;
  for (let r = step; r <= maxR; r += step) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const y = surfaceY(holder, cx + dx * r, cz + dz * r, true);
      if (y === null || Math.abs(y - y0) > 0.004) return { y: y0, r: Math.max(r - step, step) };
    }
  }
  return { y: y0, r: maxR };
}

// ---------------------------------------------------------------- 基础工具
const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

function mat(color, roughness = 0.85, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

/** 圆角盒：全场景统一“圆润倒角、无尖锐硬边”的盲盒质感 */
function addRoundedBox(group, w, h, d, radius, material, x, y, z, { cast = true, receive = true } = {}) {
  const r = Math.min(radius, Math.min(w, h, d) / 2);
  const mesh = new THREE.Mesh(
    new RoundedBoxGeometry(w, h, d, 4, r),
    typeof material === 'number' ? mat(material) : material
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  group.add(mesh);
  return mesh;
}

function addBox(group, w, h, d, material, x, y, z, { cast = true, receive = true } = {}) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    typeof material === 'number' ? mat(material) : material
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  group.add(mesh);
  return mesh;
}

function addCyl(group, rTop, rBottom, h, material, x, y, z, { cast = true, segments = 28 } = {}) {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(rTop, rBottom, h, segments),
    typeof material === 'number' ? mat(material) : material
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function canvasTexture(w, h, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d'), w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** 暖木色地板：奶白 / 米黄相间的宽木板，带极淡拼缝 */
function plankTexture() {
  const tex = canvasTexture(512, 512, (g, w, h) => {
    const rows = 8;
    const rowH = h / rows;
    for (let r = 0; r < rows; r += 1) {
      g.fillStyle = r % 2 ? '#e9d6b6' : '#f1e2c8';
      g.fillRect(0, r * rowH, w, rowH);
      g.strokeStyle = 'rgba(186, 154, 112, 0.32)';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, r * rowH);
      g.lineTo(w, r * rowH);
      g.stroke();
      for (const j of r % 2 ? [0.28, 0.78] : [0.53]) {
        g.beginPath();
        g.moveTo(j * w, r * rowH);
        g.lineTo(j * w, (r + 1) * rowH);
        g.stroke();
      }
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

/** 浅蓝底 + 白色软云朵印花（床单 / 窗帘共用） */
function cloudSheetTexture() {
  return canvasTexture(512, 512, (g, w, h) => {
    g.fillStyle = '#bcdcf7';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff';
    const cloud = (cx, cy, s) => {
      g.beginPath();
      g.arc(cx - s * 0.95, cy, s * 0.55, 0, Math.PI * 2);
      g.arc(cx - s * 0.3, cy - s * 0.35, s * 0.78, 0, Math.PI * 2);
      g.arc(cx + s * 0.45, cy - s * 0.2, s * 0.66, 0, Math.PI * 2);
      g.arc(cx + s * 0.98, cy, s * 0.5, 0, Math.PI * 2);
      g.fill();
    };
    cloud(118, 108, 34);
    cloud(362, 176, 28);
    cloud(206, 326, 36);
    cloud(432, 418, 26);
    cloud(64, 436, 22);
  });
}

/**
 * 墙面 2D 贴图：樱花粉 + 白云 + 苹果绿山丘。
 * 贴图按 3:2 制作，与侧墙 4.2m × 2.8m 的宽高比一致，整面铺满不拉伸、不平铺。
 */
function applyWallTexture(material) {
  if (!ART.wallTexture) return;
  new THREE.TextureLoader().load(
    ART.wallTexture,
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      material.map = tex;
      material.color.setHex(0xffffff);
      material.needsUpdate = true;
    },
    undefined,
    (err) => {
      console.warn('[roomBuilder] 墙面贴图加载失败，保持纯色墙面', err?.message ?? err);
    }
  );
}

/** 布帘：平面沿宽度方向做正弦褶皱 */
function curtainMesh(width, height, material) {
  const geo = new THREE.PlaneGeometry(width, height, 28, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setZ(i, Math.sin(pos.getX(i) * 36) * 0.028);
  }
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

/** 圆形刻字贴图（杯底“要好好的”） */
function inscriptionTexture(text) {
  return canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#fffaf2';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#e3cdb0';
    g.lineWidth = w * 0.03;
    g.beginPath();
    g.arc(w / 2, h / 2, w * 0.43, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = '#3b2a1c';
    g.font = `bold ${Math.floor(w * 0.2)}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + w * 0.01);
  });
}

function shadowize(group, cast = true) {
  group.traverse((o) => {
    if (o.isMesh && !o.userData.noShadow) {
      o.castShadow = cast;
      o.receiveShadow = true;
    }
  });
  return group;
}

/** 透明拾取代理：让小道具更容易点中（不渲染，但参与射线检测） */
const PROXY_MATERIAL = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0,
  depthWrite: false,
});
function addPickProxy(holder, size) {
  const [w, h, d] = size;
  const proxy = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(w, 0.1) * 1.1, Math.max(h, 0.08) * 1.1, Math.max(d, 0.1) * 1.1),
    PROXY_MATERIAL
  );
  proxy.userData.noShadow = true;
  holder.add(proxy);
  return proxy;
}

// ---------------------------------------------------------------- 道具占位体
function buildCallBell() {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.04, 0.02, 28), mat(0xf7f9fa, 0.5));
  base.position.y = -0.015;
  const button = new THREE.Mesh(
    new THREE.SphereGeometry(0.028, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xe5281f, emissive: 0x5a0b08, roughness: 0.35 })
  );
  button.position.y = -0.005;
  const led = new THREE.Mesh(
    new THREE.SphereGeometry(0.0045, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x8dffb0 })
  );
  led.position.set(0, -0.012, 0.039);
  led.userData.noShadow = true;
  g.add(base, button, led);
  return shadowize(g);
}

function buildBearMug(text) {
  const g = new THREE.Group();
  const R = 0.04;
  const H = 0.11;
  const ceramic = mat(0xfff6e6, 0.45);

  const bodyTex = canvasTexture(512, 256, (c, w, h) => {
    c.fillStyle = '#fff6e6';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#f7c9a3';
    c.fillRect(0, h * 0.84, w, h * 0.07);
    const cx = w / 2;
    const cy = h * 0.45;
    const r = h * 0.26;
    const dot = (x, y, rad, color) => {
      c.fillStyle = color;
      c.beginPath();
      c.arc(x, y, rad, 0, Math.PI * 2);
      c.fill();
    };
    dot(cx - r * 0.85, cy - r * 0.78, r * 0.42, '#b9824f');
    dot(cx + r * 0.85, cy - r * 0.78, r * 0.42, '#b9824f');
    dot(cx, cy, r, '#b9824f');
    dot(cx, cy + r * 0.32, r * 0.48, '#f6dfc0');
    dot(cx - r * 0.38, cy - r * 0.12, r * 0.11, '#3b2a1c');
    dot(cx + r * 0.38, cy - r * 0.12, r * 0.11, '#3b2a1c');
    dot(cx, cy + r * 0.2, r * 0.13, '#3b2a1c');
  });

  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R * 0.9, H, 32, 1, true),
    new THREE.MeshStandardMaterial({ map: bodyTex, roughness: 0.45, side: THREE.DoubleSide })
  );
  body.rotation.y = 1.9; // 让小熊图案朝向坐在床上的玩家

  const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.004, 8, 32), ceramic);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = H / 2;

  const water = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.93, 24),
    new THREE.MeshStandardMaterial({ color: 0xbfe3f5, roughness: 0.15 })
  );
  water.rotation.x = -Math.PI / 2;
  water.position.y = H * 0.16;
  water.userData.noShadow = true;

  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.006, 8, 16, Math.PI), ceramic);
  handle.rotation.z = -Math.PI / 2;
  handle.position.set(R + 0.004, 0, 0);

  // 杯底刻字：朝下，翻转水杯后朝上可读
  const bottom = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.92, 32),
    new THREE.MeshStandardMaterial({ map: inscriptionTexture(text), roughness: 0.6 })
  );
  bottom.rotation.x = Math.PI / 2;
  bottom.position.y = -H / 2 - 0.0006;
  bottom.userData.noShadow = true;

  g.add(body, rim, water, handle, bottom);
  return shadowize(g);
}

function buildMugShards(text) {
  const g = new THREE.Group();
  const ceramic = mat(0xfdfaf4, 0.4);

  // 朝上完整保留刻字的杯底残片
  const base = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.008, 28), ceramic);
  const face = new THREE.Mesh(
    new THREE.CircleGeometry(0.034, 28),
    new THREE.MeshStandardMaterial({ map: inscriptionTexture(text), roughness: 0.55 })
  );
  face.rotation.x = -Math.PI / 2;
  face.position.y = 0.0046;
  face.userData.noShadow = true;
  base.add(disc, face);
  base.rotation.set(0, -1.66, 0.05); // 刻字朝向结局视线（从床沿俯视地面）时保持正向可读
  g.add(base);

  // 散落的白瓷片（固定布局，避免每次重置都变样）
  const pieces = [
    [-0.13, 0.008, -0.08, 0.5, 0.034, 0.024],
    [0.12, 0.006, -0.12, 1.3, 0.028, 0.02],
    [-0.06, 0.005, -0.19, 2.2, 0.04, 0.018],
    [0.09, 0.008, -0.02, 0.9, 0.026, 0.026],
    [-0.14, 0.006, -0.01, 2.8, 0.03, 0.016],
    [0.05, 0.005, -0.08, 0.3, 0.022, 0.014],
  ];
  for (const [x, y, z, rot, w, d] of pieces) {
    const shard = new THREE.Mesh(new THREE.BoxGeometry(w, 0.006, d), ceramic);
    shard.position.set(x, y, z);
    shard.rotation.y = rot;
    g.add(shard);
  }
  return shadowize(g);
}

function buildWatermelon() {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(-0.07, 0);
  shape.lineTo(0.07, 0);
  shape.lineTo(0, 0.085);
  shape.closePath();
  const depth = 0.055;
  const flesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }),
    mat(0xe63946, 0.55)
  );
  flesh.position.z = -depth / 2;
  const rind = new THREE.Mesh(new THREE.BoxGeometry(0.142, 0.012, depth + 0.002), mat(0x2f8f4e, 0.6));
  rind.position.y = -0.006;
  g.add(flesh, rind);
  const seedMat = mat(0x2b1b14, 0.4);
  const seeds = [
    [-0.03, 0.02],
    [0.03, 0.02],
    [0, 0.045],
    [-0.014, 0.032],
    [0.014, 0.032],
  ];
  for (const [x, y] of seeds) {
    for (const side of [-1, 1]) {
      const seed = new THREE.Mesh(new THREE.SphereGeometry(0.0045, 8, 6), seedMat);
      seed.scale.z = 0.5;
      seed.position.set(x, y, side * (depth / 2 + 0.0005));
      g.add(seed);
    }
  }
  return shadowize(g);
}

function buildGrape() {
  const g = new THREE.Group();
  const grape = new THREE.Mesh(new THREE.SphereGeometry(0.025, 24, 18), mat(0x7a1f4b, 0.25));
  grape.position.y = 0.025;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.012, 8), mat(0x4f7a3a, 0.7));
  stem.position.y = 0.054;
  g.add(grape, stem);
  return shadowize(g);
}

function buildMango() {
  const g = new THREE.Group();
  const mango = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), mat(0xffc21a, 0.5));
  mango.scale.set(0.035, 0.02, 0.028);
  mango.position.y = 0.02;
  g.add(mango);
  return shadowize(g);
}

function buildPushAwayZone() {
  const tex = canvasTexture(512, 176, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(255, 138, 76, 0.72)';
    c.beginPath();
    c.roundRect(6, 6, w - 12, h - 12, 34);
    c.fill();
    c.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    c.lineWidth = 6;
    c.stroke();
    c.fillStyle = '#ffffff';
    c.font = `bold 76px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('✋ 推开', w / 2, h / 2 + 4);
  });
  // 贴在盘沿的扁平提示标签：朝上并略向玩家倾斜，不遮挡水果
  const tab = new THREE.Mesh(
    new THREE.PlaneGeometry(0.2, 0.07),
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  tab.rotation.x = -Math.PI / 2 + 0.3;
  tab.position.y = 0.006;
  tab.userData.noShadow = true;
  const g = new THREE.Group();
  g.add(tab);
  return g;
}

function buildFruitTray() {
  const g = new THREE.Group();
  const plateTop = -0.034;
  // 盘体单独成组：换成 GLB 果盘时只替换盘体，水果与“推开”标签必须保留
  const plateGroup = new THREE.Group();
  plateGroup.name = 'trayPlate';
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.012, 40), mat(0xf4f8fb, 0.35));
  plate.position.y = plateTop - 0.006;
  plate.castShadow = true;
  plate.receiveShadow = true;
  plateGroup.add(plate);
  g.add(plateGroup);

  const builders = {
    fruit_watermelon: buildWatermelon,
    fruit_grape: buildGrape,
    fruit_mango: buildMango,
    push_away_zone: buildPushAwayZone,
  };
  for (const [id, cfg] of Object.entries(FRUIT_ITEMS)) {
    const item = new THREE.Group();
    item.name = id;
    item.userData.pickId = id;
    item.position.set(cfg.offset[0], plateTop + cfg.offset[1], cfg.offset[2]);
    const placeholder = builders[id]();
    item.add(placeholder);
    if (id !== 'push_away_zone') addPickProxy(item, cfg.size); // 推开区本身就是一块大标签，无需代理
    g.add(item);
    if (cfg.glbPath) {
      const fit = cfg.glbFit ?? 'height';
      const target = cfg.glbFitSize ?? (fit === 'max' ? Math.max(cfg.size[0], cfg.size[2]) : cfg.size[1]);
      loadFittedModel(cfg.glbPath, target, () => null, { fit, rotYDeg: cfg.glbRotYDeg }).then((model) => {
        if (!model) return; // 保持占位体
        item.remove(placeholder);
        seatModel(model, 0); // 水果底面落在盘面上
        item.add(model);
      });
    }
  }
  return g;
}

function buildMedBottle(text) {
  const g = new THREE.Group();
  const labelTex = medLabelTexture(text);
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.03, 0.03, 0.075, 32),
    new THREE.MeshStandardMaterial({
      map: labelTex,
      roughness: 0.5,
      emissive: 0xffffff,
      emissiveMap: labelTex,
      emissiveIntensity: 0.4, // 黄昏昏暗光下仍能看清红字
    })
  );
  body.position.y = -0.0125;
  body.rotation.y = 2.1; // 标签朝向坐在床上的玩家
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.025, 28), mat(0xd81e1e, 0.4));
  cap.position.y = 0.0375;
  g.add(body, cap);

  // 识破后浮现的浮字标签
  const floatTex = canvasTexture(512, 128, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(255, 255, 255, 0.97)';
    c.beginPath();
    c.roundRect(6, 6, w - 12, h - 12, 20);
    c.fill();
    c.strokeStyle = '#d81e1e';
    c.lineWidth = 8;
    c.stroke();
    c.fillStyle = '#d81e1e';
    c.font = `bold 68px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, w / 2, h / 2 + 4);
  });
  const label = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: floatTex, transparent: true, depthTest: false })
  );
  label.scale.set(0.34, 0.085, 1);
  label.position.set(0, 0.17, 0);
  label.visible = false;
  label.renderOrder = 10;
  label.name = 'medLabel';
  g.add(label);

  return shadowize(g);
}

function buildPillSpoon() {
  const g = new THREE.Group();
  const spoonMat = mat(0xfafcfd, 0.3);
  const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.022, 20, 14), spoonMat);
  bowl.scale.set(1, 0.35, 1.3);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.004, 0.09), spoonMat);
  handle.position.set(0, 0, 0.075);
  const pill = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.004, 16), mat(0xffffff, 0.6));
  pill.position.y = 0.008;
  g.add(bowl, handle, pill);
  return shadowize(g);
}

/** 药瓶标签贴图：白底 + 上下红条 + 红字（黄昏昏暗光下仍能看清） */
function medLabelTexture(text) {
  return canvasTexture(512, 256, (c, w, h) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#d81e1e';
    c.fillRect(0, h * 0.08, w, h * 0.1);
    c.fillRect(0, h * 0.82, w, h * 0.1);
    c.font = `bold ${Math.floor(h * 0.24)}px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, w / 2, h / 2 + 4);
  });
}

// ---------------------------------------------------------------- GLB 贴花
// 生成的模型上没有剧情必需的图文（杯底刻字、药瓶红字）。换模后必须补回，
// 否则破晓结局读不出“要好好的”、17:00 也认不出【成人降压药】。

/** 杯底刻字：朝下贴在杯底（法线 -Y，刻字右 = +X，刻字上 = +Z，与 loop.presentQuaternion 的约定一致） */
function addMugInscription(model, text) {
  const size = model.userData.modelSize;
  const axis =
    measureCylinder(model, -size.y / 2 + size.y * 0.08) ??
    { cx: 0, cz: 0, r: Math.min(size.x, size.z) / 2 };
  const y = surfaceY(model, axis.cx, axis.cz, false) ?? -size.y / 2;
  const face = new THREE.Mesh(
    new THREE.CircleGeometry(axis.r * 0.88, 32),
    new THREE.MeshStandardMaterial({ map: inscriptionTexture(text), roughness: 0.6 })
  );
  face.rotation.x = Math.PI / 2;
  face.position.set(axis.cx, y - 0.0006, axis.cz);
  face.userData.noShadow = true;
  model.add(face);
}

/** 碎片中央杯底的刻字：朝上，绕 Y 轴转到结局视线下正向可读 */
function addShardsInscription(model, text, offset = [0, 0]) {
  const flat = measureFlatRadius(model, offset[0], offset[1], 0.002, 0.12);
  if (!flat) return;
  const group = new THREE.Group();
  group.rotation.set(0, -1.66, 0); // 与占位体一致：刻字朝向结局视线（从床沿俯视地面）时保持正向可读
  const face = new THREE.Mesh(
    new THREE.CircleGeometry(flat.r * 0.96, 32),
    new THREE.MeshStandardMaterial({ map: inscriptionTexture(text), roughness: 0.55 })
  );
  face.rotation.x = -Math.PI / 2;
  face.position.y = 0.0006;
  face.userData.noShadow = true;
  group.add(face);
  group.position.set(offset[0], flat.y, offset[1]);
  model.add(group);
}

/** 药瓶标签：绕瓶身一圈的弧形贴花，弧心朝向坐在床上的玩家 */
function addBottleLabel(model, text, propPosition) {
  const size = model.userData.modelSize;
  const axis = measureCylinder(model, 0) ?? { cx: 0, cz: 0, r: Math.min(size.x, size.z) / 2 };
  const arc = 2.2;
  const dx = PLAYER.position[0] - propPosition[0];
  const dz = PLAYER.position[2] - propPosition[2];
  const thetaStart = Math.atan2(dx, dz) - arc / 2;
  const labelTex = medLabelTexture(text);
  const radius = axis.r * (model.userData.labelRadiusScale ?? 1.03);
  const label = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, size.y * 0.36, 48, 1, true, thetaStart, arc),
    new THREE.MeshStandardMaterial({
      map: labelTex,
      roughness: 0.5,
      emissive: 0xffffff,
      emissiveMap: labelTex,
      emissiveIntensity: 0.4,
    })
  );
  label.position.set(axis.cx, -size.y / 2 + size.y * 0.45, axis.cz);
  label.userData.noShadow = true;
  model.add(label);
}

const GLB_DECORATORS = {
  bear_mug: (model, cfg) => addMugInscription(model, cfg.text),
  mug_shards: (model, cfg) => addShardsInscription(model, cfg.text, cfg.glbDecalOffset),
  med_bottle: (model, cfg) => addBottleLabel(model, cfg.text, cfg.position),
};

/** 果盘换模：只替换盘体，水果与“推开”标签保留并重新落到新盘面上 */
function swapTrayPlate(placeholder, model, cfg) {
  const plate = placeholder.getObjectByName('trayPlate');
  if (!plate) return false;
  const size = model.userData.modelSize;
  const bottomY = -cfg.size[1] / 2;
  const surface = surfaceY(model, 0, 0, true); // 必须在挂进场景前量，此时模型坐标 = 自身坐标
  const fruitY = surface ?? bottomY + size.y * 0.5;
  plate.clear();
  plate.add(model);
  const radius = Math.max(size.x, size.z) / 2;
  for (const child of placeholder.children) {
    if (child === plate) continue;
    if (child.name === 'push_away_zone') {
      // “推开”标签挪到碗沿外侧，否则会被碗壁挡住
      child.position.set(0, bottomY + size.y * 0.45, radius + 0.035);
    } else {
      child.position.y = fruitY;
    }
  }
  return true;
}

const PROP_BUILDERS = {
  call_bell: () => buildCallBell(),
  bear_mug: (p) => buildBearMug(p.text),
  mug_shards: (p) => buildMugShards(p.text),
  fruit_tray: () => buildFruitTray(),
  med_bottle: (p) => buildMedBottle(p.text),
  pill_spoon: () => buildPillSpoon(),
};

// ---------------------------------------------------------------- 病房
/**
 * 构建 1:1 米制的极简纯白儿科病房 + 病床 + 可升降护栏 + 床头柜 + 核心道具组。
 * 返回 { group, pickRoot, props, rail, skyMaterial, setPropVisible, resetProp, setMedLabelVisible, setBedrailUp }。
 */
export function buildWard(scene) {
  const group = new THREE.Group();
  group.name = 'ward';
  scene.add(group);

  const { width: W, depth: D, height: H, windowZ } = ROOM;
  const hw = W / 2;
  const hd = D / 2;

  // ---------- 地面 / 墙 / 顶 ----------
  // 墙面：2D 贴图（public/textures/ward_wall.png），加载失败时保持淡樱花粉纯色
  const wallMaterial = new THREE.MeshStandardMaterial({ color: 0xf8e2e4, roughness: 0.95 });
  applyWallTexture(wallMaterial);
  addBox(group, W, 0.1, D, new THREE.MeshStandardMaterial({ map: plankTexture(), roughness: 0.82 }), 0, -0.05, 0, {
    cast: false,
  }); // 暖木色地板
  addBox(group, W + 0.2, H, 0.1, wallMaterial, 0, H / 2, hd + 0.05, { cast: false }); // 床头墙
  addBox(group, W + 0.2, H, 0.1, wallMaterial, 0, H / 2, -hd - 0.05, { cast: false }); // 病窗墙
  addBox(group, 0.1, H, D, wallMaterial, -hw - 0.05, H / 2, 0, { cast: false }); // 左墙
  addBox(group, 0.1, H, D, wallMaterial, hw + 0.05, H / 2, 0, { cast: false }); // 右墙
  const ceiling = new THREE.Mesh(
    new THREE.BoxGeometry(W + 0.2, 0.1, D + 0.2),
    new THREE.MeshBasicMaterial({ color: 0xfdfaf5, toneMapped: false })
  );
  ceiling.position.set(0, H + 0.05, 0);
  group.add(ceiling);
  // 奶白色踢脚线
  addBox(group, W, 0.08, 0.02, 0xfdf6ea, 0, 0.04, hd - 0.01, { cast: false });
  addBox(group, 0.02, 0.08, D, 0xfdf6ea, -hw + 0.01, 0.04, 0, { cast: false });
  addBox(group, 0.02, 0.08, D, 0xfdf6ea, hw - 0.01, 0.04, 0, { cast: false });

  // ---------- 正前方大面积病窗 + 窗帘 ----------
  // 窗体贴齐病窗墙内侧（原窗口悬空 0.2m，墙面换成贴图后会露出缝隙）
  const wz = -hd;
  const skyMaterial = new THREE.MeshBasicMaterial({ color: 0xe6f4ff, toneMapped: false });
  const glass = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.5, 0.02), skyMaterial);
  glass.position.set(0, 1.55, wz + 0.03);
  group.add(glass);
  const frameMat = mat(0xfdf8ef, 0.5);
  addBox(group, 2.9, 0.06, 0.06, frameMat, 0, 2.33, wz + 0.05, { cast: false });
  addBox(group, 2.9, 0.06, 0.06, frameMat, 0, 0.77, wz + 0.05, { cast: false });
  addBox(group, 0.06, 1.5, 0.06, frameMat, -1.42, 1.55, wz + 0.05, { cast: false });
  addBox(group, 0.06, 1.5, 0.06, frameMat, 1.42, 1.55, wz + 0.05, { cast: false });
  addBox(group, 0.05, 1.5, 0.05, frameMat, 0, 1.55, wz + 0.05, { cast: false });
  addBox(group, 2.96, 0.04, 0.16, mat(0xfdf6ea, 0.5), 0, 0.76, wz + 0.1, { cast: false }); // 窗台板
  // 窗帘：浅蓝云朵布帘 + 奶白窗帘杆
  const curtainTex = cloudSheetTexture();
  curtainTex.repeat.set(0.6, 2);
  const curtainMat = new THREE.MeshStandardMaterial({
    map: curtainTex,
    roughness: 0.95,
    side: THREE.DoubleSide,
  });
  for (const side of [-1, 1]) {
    const curtain = curtainMesh(0.56, 2.3, curtainMat);
    curtain.position.set(side * 1.62, 1.35, wz + 0.16);
    group.add(curtain);
  }
  const rod = addCyl(group, 0.022, 0.022, 3.8, mat(0xfdf6ea, 0.6), 0, 2.52, wz + 0.16, { cast: false });
  rod.rotation.z = Math.PI / 2;

  // ---------- 病床（床体本身不含护栏，护栏是独立资产） ----------
  const [bx, , bz] = BED.center;
  const bedGroup = new THREE.Group();
  bedGroup.name = 'hospital_bed';
  bedGroup.position.set(bx, 0, bz);
  group.add(bedGroup);
  const cream = mat(0xf6efe0, 0.7);
  const orange = mat(0xf2a15c, 0.7);
  const halfL = BED.length / 2;
  addRoundedBox(bedGroup, BED.width, 0.08, BED.length, 0.03, cream, 0, 0.48, 0); // 床架
  addRoundedBox(bedGroup, BED.width, 0.16, BED.length, 0.05, mat(0xfbfaf5, 0.85), 0, 0.6, 0); // 床垫（顶面 0.68m）
  const sheetMat = new THREE.MeshStandardMaterial({ map: cloudSheetTexture(), roughness: 0.92 });
  addRoundedBox(bedGroup, BED.width + 0.02, 0.05, 1.32, 0.02, sheetMat, 0, 0.705, -0.33); // 浅蓝云朵床单
  addRoundedBox(bedGroup, BED.width + 0.02, 0.02, 0.18, 0.008, mat(0xe4f1fb, 0.9), 0, 0.735, 0.24); // 翻边
  addRoundedBox(bedGroup, 0.52, 0.11, 0.34, 0.05, mat(0xf5fafe, 0.9), 0, 0.735, 0.72); // 软枕
  // 床头板 / 床尾板：米白圆角板 + 暖橙饰板（内外两面都有）
  addRoundedBox(bedGroup, BED.width, 0.7, 0.05, 0.025, cream, 0, 0.8, halfL + 0.025);
  addRoundedBox(bedGroup, BED.width * 0.74, 0.2, 0.012, 0.006, orange, 0, 0.92, halfL - 0.004);
  addRoundedBox(bedGroup, BED.width * 0.74, 0.2, 0.012, 0.006, orange, 0, 0.92, halfL + 0.054);
  addRoundedBox(bedGroup, BED.width, 0.5, 0.05, 0.025, cream, 0, 0.66, -halfL - 0.025);
  addRoundedBox(bedGroup, BED.width * 0.74, 0.16, 0.012, 0.006, orange, 0, 0.7, -halfL + 0.004);
  addRoundedBox(bedGroup, BED.width * 0.74, 0.16, 0.012, 0.006, orange, 0, 0.7, -halfL - 0.054);
  // 四条床腿 + 灰白圆润万向轮
  for (const [lx, lz] of [
    [-0.47, -0.93],
    [0.47, -0.93],
    [-0.47, 0.93],
    [0.47, 0.93],
  ]) {
    addCyl(bedGroup, 0.03, 0.03, 0.4, cream, lx, 0.26, lz);
    const wheel = new THREE.Mesh(new THREE.SphereGeometry(0.055, 20, 14), mat(0xdfe3e6, 0.6));
    wheel.position.set(lx, 0.055, lz);
    wheel.castShadow = true;
    bedGroup.add(wheel);
  }
  if (BED.glbPath) {
    loadFurnitureModel(
      BED.glbPath,
      { width: BED.width, height: BED.headTop, depth: BED.length },
      () => null,
      { rotYDeg: BED.glbRotYDeg, fit: BED.glbFit }
    ).then((model) => {
      if (!model) return; // 保持占位体
      bedGroup.clear();
      bedGroup.add(model);
    });
  }

  // ---------- 右侧可升降护栏（独立资产，床体本身不含护栏） ----------
  const railGroup = new THREE.Group();
  railGroup.name = 'bedrail';
  railGroup.userData.pickId = 'bedrail';
  railGroup.position.set(BEDRAIL.x, BEDRAIL.downY, 0);
  const metal = new THREE.MeshStandardMaterial({ color: 0xf4ecdc, roughness: 0.45, metalness: 0.25 });
  const railLen = BEDRAIL.zMax - BEDRAIL.zMin;
  const railMidZ = (BEDRAIL.zMax + BEDRAIL.zMin) / 2;
  const railParts = new THREE.Group();
  railGroup.add(railParts);
  addRoundedBox(railParts, 0.034, 0.034, railLen, 0.016, metal, 0, 0, railMidZ);
  addRoundedBox(railParts, 0.028, 0.028, railLen, 0.013, metal, 0, -0.18, railMidZ);
  for (let i = 0; i < 4; i += 1) {
    const z = BEDRAIL.zMin + (railLen / 3) * i;
    addRoundedBox(railParts, 0.026, 0.36, 0.026, 0.012, metal, 0, -0.18, z);
  }
  // 拾取代理严格贴合护栏实际范围，避免挡住护栏后方（床头柜上的药瓶 / 水杯）
  const railProxy = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.4, railLen),
    PROXY_MATERIAL
  );
  railProxy.position.set(0, -0.16, railMidZ);
  railProxy.userData.noShadow = true;
  railGroup.add(railProxy);
  // 床架上的固定导柱
  addCyl(group, 0.014, 0.014, 0.34, metal, BEDRAIL.x, 0.4, railMidZ - 0.3);
  addCyl(group, 0.014, 0.014, 0.34, metal, BEDRAIL.x, 0.4, railMidZ + 0.3);
  if (BEDRAIL.glbPath) {
    loadFurnitureModel(
      BEDRAIL.glbPath,
      { width: 0.06, height: 0.38, depth: railLen },
      () => null,
      { rotYDeg: BEDRAIL.glbRotYDeg, fit: BEDRAIL.glbFit }
    ).then((model) => {
      if (!model) return; // 保持占位体
      railGroup.remove(railParts);
      model.position.set(0, -0.36, railMidZ); // 底面贴齐护栏下沿
      // 拾取代理跟着模型实际长度收窄，避免点到没有护栏的空处（loop 的连点加宽仍然叠加在几何体上）
      railProxy.geometry = new THREE.BoxGeometry(0.06, 0.4, model.userData.modelSize.z);
      railGroup.add(model);
    });
  }

  // ---------- 右侧床头柜 ----------
  const [cx, , cz] = CABINET.position;
  const [cw, ch, cd] = CABINET.size;
  const cabinetGroup = new THREE.Group();
  cabinetGroup.name = 'nightstand';
  cabinetGroup.position.set(cx, 0, cz);
  group.add(cabinetGroup);
  const cabBody = mat(0xf5e6c8, 0.75);
  const cabFace = mat(0xf9efd9, 0.7);
  const bodyH = ch - 0.07;
  addRoundedBox(cabinetGroup, cw, bodyH, cd, 0.03, cabBody, 0, 0.04 + bodyH / 2, 0);
  addRoundedBox(cabinetGroup, cw + 0.02, 0.03, cd + 0.02, 0.012, cabFace, 0, ch - 0.015, 0); // 顶板，顶面 = ch
  // 上方圆角抽屉 + 下方单开柜门（朝病床一侧）
  addRoundedBox(cabinetGroup, 0.012, 0.14, cd * 0.86, 0.005, cabFace, -cw / 2 - 0.004, ch * 0.78, 0);
  addRoundedBox(cabinetGroup, 0.012, 0.4, cd * 0.86, 0.005, cabFace, -cw / 2 - 0.004, ch * 0.4, 0);
  // 暖橙内凹小拉手
  addRoundedBox(cabinetGroup, 0.016, 0.03, 0.1, 0.007, orange, -cw / 2 - 0.012, ch * 0.78, 0);
  addRoundedBox(cabinetGroup, 0.016, 0.1, 0.03, 0.007, orange, -cw / 2 - 0.012, ch * 0.46, 0);
  for (const [lx, lz] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ]) {
    addCyl(cabinetGroup, 0.022, 0.022, 0.04, cabBody, lx * (cw / 2 - 0.04), 0.02, lz * (cd / 2 - 0.04));
  }
  if (CABINET.glbPath) {
    loadFurnitureModel(
      CABINET.glbPath,
      { width: cw, height: ch, depth: cd },
      () => null,
      { rotYDeg: CABINET.glbRotYDeg, fit: CABINET.glbFit }
    ).then((model) => {
      if (!model) return; // 保持占位体
      cabinetGroup.clear();
      cabinetGroup.add(model);
    });
  }

  // ---------- 左侧输液架与吊瓶（高 2.05m，压迫感） ----------
  const iv = new THREE.Group();
  iv.position.set(-0.78, 0, 0.1);
  const steel = new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.4, metalness: 0.3 });
  addCyl(iv, 0.2, 0.2, 0.03, 0xf4ecdc, 0, 0.015, 0);
  addCyl(iv, 0.014, 0.014, 2.05, steel, 0, 1.025, 0);
  addBox(iv, 0.3, 0.014, 0.014, steel, 0, 2.03, 0);
  const bottleMat = new THREE.MeshStandardMaterial({
    color: 0xf3fbff,
    transparent: true,
    opacity: 0.55,
    roughness: 0.2,
  });
  addCyl(iv, 0.045, 0.045, 0.18, bottleMat, 0.13, 1.9, 0, { cast: false });
  addCyl(iv, 0.041, 0.041, 0.1, new THREE.MeshStandardMaterial({ color: 0xdff2fb, transparent: true, opacity: 0.85 }), 0.13, 1.86, 0, { cast: false });
  addCyl(iv, 0.012, 0.012, 0.05, bottleMat, 0.13, 1.775, 0, { cast: false });
  const tube = new THREE.Mesh(
    new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.13, 1.75, 0),
        new THREE.Vector3(0.12, 1.3, 0.05),
        new THREE.Vector3(0.3, 0.95, 0.22),
        new THREE.Vector3(0.55, 0.8, 0.3),
      ]),
      32,
      0.004,
      6
    ),
    new THREE.MeshStandardMaterial({ color: 0xe9f4f8, transparent: true, opacity: 0.8 })
  );
  iv.add(tube);
  group.add(iv);

  // ---------- 床头设备带 / 陪护椅 ----------
  addRoundedBox(group, 1.8, 0.22, 0.04, 0.015, mat(0xfdf6ea, 0.7), 0, 1.45, hd - 0.02, { cast: false });
  addRoundedBox(group, 0.08, 0.08, 0.03, 0.012, mat(0x9fd3ee, 0.6), -0.5, 1.45, hd - 0.045, { cast: false });
  addRoundedBox(group, 0.08, 0.08, 0.03, 0.012, mat(0xf2a15c, 0.6), -0.3, 1.45, hd - 0.045, { cast: false });
  addRoundedBox(group, 0.08, 0.08, 0.03, 0.012, mat(0x9ad4a8, 0.6), 0.4, 1.45, hd - 0.045, { cast: false });
  const chair = new THREE.Group();
  chair.position.set(1.6, 0, 0.85);
  addRoundedBox(chair, 0.42, 0.05, 0.42, 0.02, mat(0xcfe3f5, 0.9), 0, 0.44, 0);
  addRoundedBox(chair, 0.42, 0.45, 0.05, 0.02, mat(0xcfe3f5, 0.9), 0, 0.7, 0.2);
  for (const [lx, lz] of [
    [-0.18, -0.18],
    [0.18, -0.18],
    [-0.18, 0.18],
    [0.18, 0.18],
  ]) {
    addCyl(chair, 0.016, 0.016, 0.42, cream, lx, 0.21, lz);
  }
  group.add(chair);

  // ---------- 核心道具组（可拾取，几何占位 + glbPath 热替换） ----------
  const pickRoot = new THREE.Group();
  pickRoot.name = 'props';
  scene.add(pickRoot);
  pickRoot.add(railGroup); // 护栏同样参与射线拾取

  const props = new Map();
  for (const [id, cfg] of Object.entries(PROPS)) {
    const holder = new THREE.Group();
    holder.name = id;
    holder.userData.pickId = id;
    if (cfg.anchor === 'base') {
      holder.position.set(cfg.position[0], cfg.position[1] + cfg.size[1] / 2, cfg.position[2]);
    } else {
      holder.position.set(cfg.position[0], cfg.position[1], cfg.position[2]);
    }
    const placeholder = PROP_BUILDERS[id](cfg);
    holder.add(placeholder);
    if (id !== 'fruit_tray') addPickProxy(holder, cfg.size);
    holder.visible = false;
    pickRoot.add(holder);
    props.set(id, {
      holder,
      home: { position: holder.position.clone(), rotation: holder.rotation.clone() },
    });

    if (cfg.glbPath) {
      const fit = cfg.glbFit ?? 'height';
      const target = cfg.glbFitSize ?? (fit === 'max' ? Math.max(cfg.size[0], cfg.size[2]) : cfg.size[1]);
      loadFittedModel(cfg.glbPath, target, () => null, { fit, rotYDeg: cfg.glbRotYDeg }).then((model) => {
        if (!model) return; // 保持占位体
        if (id === 'fruit_tray' && swapTrayPlate(placeholder, model, cfg)) return;
        // 玩法层按名字引用的部件（药瓶浮字标签）必须留在 holder 里
        for (const child of [...placeholder.children]) {
          if (child.name === 'medLabel') holder.add(child);
        }
        // 贴花要在模型挂进场景前量尺寸（此时模型坐标 = 自身坐标）
        GLB_DECORATORS[id]?.(model, cfg);
        holder.remove(placeholder);
        seatModel(model, -cfg.size[1] / 2); // 模型底面贴齐占位盒底边（base 锚点即道具底面）
        holder.add(model);
      });
    }
  }

  const rail = { group: railGroup, targetY: BEDRAIL.downY, shake: 0 };
  const medLabel = props.get('med_bottle').holder.getObjectByName('medLabel');

  // ---------- 角色锚点：妈妈 NPC 由 characters.js 挂在这里（不进 pickRoot，永不抢玩家点击） ----------
  const characterAnchor = new THREE.Group();
  characterAnchor.name = 'characters';
  group.add(characterAnchor);

  return {
    group,
    pickRoot,
    characterAnchor,
    props,
    rail,
    skyMaterial,
    setPropVisible(id, visible) {
      const p = props.get(id);
      if (p) p.holder.visible = visible;
    },
    resetProp(id) {
      const p = props.get(id);
      if (!p) return;
      p.holder.position.copy(p.home.position);
      p.holder.rotation.copy(p.home.rotation);
    },
    setMedLabelVisible(visible) {
      if (medLabel) medLabel.visible = visible;
    },
    /** 护栏平滑升降：true = 拉起（0.94m），false = 放下（0.42m） */
    setBedrailUp(up) {
      rail.targetY = up ? BEDRAIL.upY : BEDRAIL.downY;
    },
  };
}
