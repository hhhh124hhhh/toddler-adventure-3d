import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { loadGlb } from './modelSource.js';

/**
 * 角色演出层：陪护妈妈 NPC + 第一人称幼童小胖手。
 *
 * 铁律（与玩法层一致）：
 *   - 绝不改写 camera.position，只在 playerRig 下挂 handsRig；
 *   - 妈妈不参与射线拾取（不进 pickRoot），永远抢不到玩家的点击；
 *   - 所有插值统一 THREE.MathUtils.damp(cur, target, lambda, Math.min(dt, 0.05))；
 *   - public/models/mom.glb、public/models/toddler_hand_r.glb 放进来就自动热替换精模，
 *     没放就一直是程序化占位体，整套演出现在就能跑通。
 */

const DEG = Math.PI / 180;
const damp = THREE.MathUtils.damp;

const HAND_FOREARM_M = 0.24; // 幼童前臂基准长度（米）
const MOM_HEIGHT_M = 1.63; // 妈妈身高基准（米）

/** 精模朝向约定（美术导出按此即可，不用改代码） */
const HAND_GLB_ROT = new THREE.Euler(-Math.PI / 2, 0, 0); // 模型 +Y → 世界 -Z（指尖朝前）
const MOM_GLB_ROT_Y = Math.PI; // v2fun 导出的模型默认朝 +Z，转 180° 让妈妈面向病床

const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);

const PALETTE = {
  skin: 0xf7d3c1,
  skinSoft: 0xecc0ab,
  cuff: 0xf2f7fb,
  cuffStripe: 0xcfe2f4,
  momSkin: 0xf6d2be,
  momHair: 0x4a2f2a,
  momCardigan: 0xb9c4d2,
  momShirt: 0xe8eef6,
  momPants: 0xd9cdb4,
  momShoe: 0x3a3a44,
};

function dampVec3(vec, target, lambda, dt) {
  vec.x = damp(vec.x, target.x, lambda, dt);
  vec.y = damp(vec.y, target.y, lambda, dt);
  vec.z = damp(vec.z, target.z, lambda, dt);
}

function mat(color, roughness = 0.82, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

/** 病号服袖口：浅蓝白细条纹（程序化贴图，不吃外部资源） */
function cuffTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const g = canvas.getContext('2d');
  g.fillStyle = '#f2f7fb';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#cfe2f4';
  for (let x = 0; x < 64; x += 8) g.fillRect(x, 0, 4, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 1);
  return tex;
}

/** 圆润胶囊体（沿 Y），旋转到沿 Z */
function capsule(radius, length, material, seg = 14) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 6, seg), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ------------------------------------------------------------ 幼童小胖手
/**
 * 程序化占位小手：圆润手掌 + 5 根短圆手指 + 前臂 + 条纹袖口。
 * 右手建一次，左手用 scale.x = -1 镜像（和 GLB 热替换同一套逻辑）。
 */
function buildHandPlaceholder() {
  const group = new THREE.Group();
  const skin = mat(PALETTE.skin, 0.72);
  const skinSoft = mat(PALETTE.skinSoft, 0.78);

  // 前臂：从手掌中心往 +Z 延伸（身体方向）
  const forearm = capsule(0.03, 0.13, skinSoft);
  forearm.rotation.x = Math.PI / 2;
  forearm.position.z = 0.115;
  group.add(forearm);

  // 袖口：宽松浅蓝白细条纹病号服
  const cuff = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.044, 0.055, 20, 1, true),
    new THREE.MeshStandardMaterial({ map: cuffTexture(), roughness: 0.92, side: THREE.DoubleSide })
  );
  cuff.rotation.x = Math.PI / 2;
  cuff.position.z = 0.17;
  cuff.castShadow = true;
  group.add(cuff);

  // 手掌（略扁的圆润球）
  const palm = new THREE.Mesh(new THREE.SphereGeometry(0.036, 20, 16), skin);
  palm.scale.set(0.92, 0.54, 1.05);
  palm.castShadow = true;
  group.add(palm);

  // 4 根短圆手指：自然微张，指尖朝 -Z
  for (let i = 0; i < 4; i += 1) {
    const finger = capsule(0.0105, 0.052, skin, 10);
    finger.rotation.x = Math.PI / 2;
    finger.rotation.z = (i - 1.5) * 0.16;
    finger.position.set((i - 1.5) * 0.023, -0.008, -0.075);
    group.add(finger);
  }
  // 拇指：靠身体中线一侧，略微张开
  const thumb = capsule(0.0125, 0.03, skin, 10);
  thumb.rotation.x = Math.PI / 2;
  thumb.rotation.y = -0.85;
  thumb.position.set(-0.045, -0.006, -0.026);
  group.add(thumb);

  return group;
}

/**
 * 第一人称小胖手控制器。
 *   handsRig 挂在 playerRig 下的胸前偏下位置，整组朝向用阻尼轻微跟随视线（不跟死）。
 *   GLB 到位后自动换成精模，并镜像出左手。
 */
class PlayerHandsController {
  constructor({ playerRig }) {
    this.rig = new THREE.Group();
    this.rig.name = 'handsRig';
    this.rig.position.set(0, -0.26, -0.24);
    playerRig.add(this.rig);

    this.hands = [];
    this.action = null;
    this.time = 0;
    this.usingGlb = false;

    // 右手占位体 + 镜像左手
    const rightPlaceholder = buildHandPlaceholder();
    const leftPlaceholder = buildHandPlaceholder();
    leftPlaceholder.scale.x = -1;

    this.right = new THREE.Group();
    this.left = new THREE.Group();
    this.right.add(rightPlaceholder);
    this.left.add(leftPlaceholder);
    this.rig.add(this.right, this.left);

    // 基准位：双手安静落在视野底端（比视平线低约 0.16m，正好在画面下缘）
    this.base = {
      right: { pos: new THREE.Vector3(0.13, 0.075, -0.12), pitch: -0.32, yaw: 0.26, roll: -0.12 },
      left: { pos: new THREE.Vector3(-0.13, 0.075, -0.12), pitch: -0.32, yaw: -0.26, roll: 0.12 },
    };

    this.state = {
      right: { pos: this.base.right.pos.clone(), pitch: this.base.right.pitch, yaw: this.base.right.yaw, roll: this.base.right.roll },
      left: { pos: this.base.left.pos.clone(), pitch: this.base.left.pitch, yaw: this.base.left.yaw, roll: this.base.left.roll },
    };

    this.lagYaw = 0; // 视线跟随的阻尼滞后量
    this.prevRigYaw = playerRig.rotation.y;

    this.loadGlb();
  }

  /** 精模热替换：加载失败就保持占位体，整套演出不受影响 */
  loadGlb() {
    loadGlb(
      gltfLoader,
      '/models/toddler_hand_r.glb',
      (gltf) => {
        const root = gltf.scene;
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        // 朝向约定：模型 +Y 指向指尖；若模型明显沿 Z 排布就不要再旋转
        // 归一化按“手掌可见尺寸 0.13m”，前臂自然延伸出画面外
        const palmSpan = Math.max(size.x, size.z) || 1;
        const scale = 0.13 / palmSpan;
        root.scale.setScalar(scale);
        root.rotation.x += HAND_GLB_ROT.x;
        root.updateMatrixWorld(true);
        const scaled = new THREE.Box3().setFromObject(root);
        // 把模型中心对齐到手的落点：精模与程序化占位体在同一位置出现，不会忽高忽低
        const center = scaled.getCenter(new THREE.Vector3());
        root.position.x -= center.x;
        root.position.y -= center.y;
        const holder = new THREE.Group();
        holder.add(root);
        holder.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });

        // 右手换精模，左手镜像
        this.right.clear();
        this.right.add(holder);
        const left = holder.clone(true);
        left.scale.x = -1;
        this.left.clear();
        this.left.add(left);
        this.usingGlb = true;
      },
      (err) => {
        // 加载失败静默降级到程序化占位体，不在控制台留下告警
        console.info('[characters] 幼童小手 GLB 未就绪，使用程序化占位体：', err?.message ?? err);
      }
    );
  }

  /** 把世界坐标换算成 handsRig 局部坐标 */
  toLocal(worldPos, out = new THREE.Vector3()) {
    out.copy(worldPos);
    this.rig.worldToLocal(out);
    return out;
  }

  /** 右手朝目标伸出的落点：距离目标 gap 米（够不着时留缺口） */
  reachTarget(worldPos, gap) {
    const local = this.toLocal(worldPos);
    // 基准必须是固定的休息位，不能用当前位——否则每帧都会朝目标再逼近一点，最后“够到”
    const base = this.base.right.pos;
    const dir = local.clone().sub(base);
    const dist = dir.length();
    if (dist < 1e-4) return base.clone();
    dir.normalize();
    const reach = Math.max(0.06, dist - gap);
    // 3 岁短手臂伸到极限也够不着：极限 0.6m，离杯子还差约 15cm，只能把手伸直发抖
    return base.clone().addScaledVector(dir, Math.min(reach, 0.6));
  }

  // ------------------------------------------------------------ 动作
  /** 安静落在视野底端，随呼吸微微起伏 */
  idle() {
    this.action = null;
  }

  /** 08:00 够水杯：拼命前伸却差一截，手腕发颤 */
  reachMugFail(targetWorldPos) {
    this.action = {
      name: 'reachMugFail',
      t: 0,
      dur: 1.2,
      gap: 0.15,
      target: targetWorldPos.clone(),
    };
  }

  /** 08:00 按呼叫铃：抬起轻按 */
  pressBell(targetWorldPos) {
    this.action = {
      name: 'pressBell',
      t: 0,
      dur: 0.9,
      gap: 0.015,
      target: targetWorldPos.clone(),
    };
  }

  /** 10:00 拒绝果盘：双小手同步向前上方轻推 */
  pushAway() {
    this.action = { name: 'pushAway', t: 0, dur: 0.7 };
  }

  /** 10:00 拍护栏：快速抽打并回弹 */
  slapRail(hitWorldPos) {
    this.action = {
      name: 'slapRail',
      t: 0,
      dur: 0.42,
      target: hitWorldPos.clone(),
    };
  }

  /** 17:00 砸杯：无力颤抖地伸出去横扫 */
  smashMug(targetWorldPos) {
    this.action = {
      name: 'smashMug',
      t: 0,
      dur: 0.42,
      target: targetWorldPos.clone(),
    };
  }

  /** 17:00 验药：抬起小手朝床头柜方向一指（看清红字） */
  pointMed(targetWorldPos) {
    this.action = {
      name: 'pointMed',
      t: 0,
      dur: 1.1,
      target: targetWorldPos.clone(),
    };
  }

  /** 17:00 打翻药勺：一把把递到嘴边的药勺扫开 */
  swatSpoon() {
    this.action = { name: 'swatSpoon', t: 0, dur: 0.95 };
  }

  /** 17:00 吞药：乖乖张嘴接下药片 */
  takePill() {
    this.action = { name: 'takePill', t: 0, dur: 1.3 };
  }

  reset() {
    this.action = null;
    this.time = 0;
    this.lagYaw = 0;
    for (const key of ['right', 'left']) {
      const b = this.base[key];
      const s = this.state[key];
      s.pos.copy(b.pos);
      s.pitch = b.pitch;
      s.yaw = b.yaw;
      s.roll = b.roll;
    }
    this.right.position.copy(this.state.right.pos);
    this.left.position.copy(this.state.left.pos);
    this.right.rotation.set(this.state.right.pitch, this.state.right.yaw, this.state.right.roll);
    this.left.rotation.set(this.state.left.pitch, this.state.left.yaw, this.state.left.roll);
  }

  // ------------------------------------------------------------ 每帧
  update(dt, playerRig) {
    this.time += dt;

    // 视线跟随：水平朝向只跟一部分，且带阻尼滞后，避免像 FPS 枪械一样贴死屏幕
    const rigYaw = playerRig.rotation.y;
    this.lagYaw = damp(this.lagYaw, -rigYaw * 0.22, 4.5, dt);
    this.rig.rotation.y = this.lagYaw;

    const targets = this.computeTargets(dt);
    for (const key of ['right', 'left']) {
      const s = this.state[key];
      const t = targets[key];
      dampVec3(s.pos, t.pos, t.lambda, dt);
      s.pitch = damp(s.pitch, t.pitch, t.lambda, dt);
      s.yaw = damp(s.yaw, t.yaw, t.lambda, dt);
      s.roll = damp(s.roll, t.roll, t.lambda, dt);
    }
    this.right.position.copy(this.state.right.pos);
    this.left.position.copy(this.state.left.pos);
    this.right.rotation.set(this.state.right.pitch, this.state.right.yaw, this.state.right.roll);
    this.left.rotation.set(this.state.left.pitch, this.state.left.yaw, this.state.left.roll);
  }

  /** 依据当前动作算出左右手目标姿态 */
  computeTargets(dt) {
    const breathe = Math.sin(this.time * 1.5) * 0.006;
    const right = { pos: this.base.right.pos.clone(), pitch: this.base.right.pitch, yaw: this.base.right.yaw, roll: this.base.right.roll, lambda: 9 };
    const left = { pos: this.base.left.pos.clone(), pitch: this.base.left.pitch, yaw: this.base.left.yaw, roll: this.base.left.roll, lambda: 9 };
    right.pos.y += breathe;
    left.pos.y += breathe;

    const act = this.action;
    if (!act) return { right, left };
    act.t += dt;
    const t = act.t;

    if (act.name === 'reachMugFail') {
      const target = this.reachTarget(act.target, act.gap);
      // 手腕发颤：够不着的那一下最要命
      target.x += Math.sin(t * 37) * 0.005;
      target.y += Math.sin(t * 29 + 1.1) * 0.006;
      right.pos.copy(target);
      right.lambda = 7;
      right.pitch = -0.34;
      left.pos.y -= 0.02;
      left.lambda = 6;
    } else if (act.name === 'pressBell') {
      const out = t < 0.42 ? Math.min(1, t / 0.34) : 1;
      const press = t > 0.42 && t < 0.62 ? (t - 0.42) / 0.2 : 0;
      const target = this.reachTarget(act.target, act.gap);
      target.addScaledVector(target.clone().normalize(), press * 0.012);
      right.pos.lerp(target, out);
      right.lambda = 11;
      right.pitch = -0.42;
    } else if (act.name === 'pushAway') {
      const k = Math.min(1, t / 0.28);
      const ease = 1 - Math.pow(1 - k, 2);
      right.pos.set(0.12 * (1 - ease), 0.03 + 0.11 * ease, -0.02 - 0.2 * ease);
      left.pos.set(-0.12 * (1 - ease), 0.03 + 0.11 * ease, -0.02 - 0.2 * ease);
      right.pitch = -0.5;
      left.pitch = -0.5;
      right.yaw = 0.1;
      left.yaw = -0.1;
      right.lambda = 12;
      left.lambda = 12;
    } else if (act.name === 'slapRail') {
      const target = this.reachTarget(act.target, 0.02);
      if (t < 0.09) {
        right.pos.copy(target);
        right.lambda = 26; // 抽打要快
      } else if (t < 0.2) {
        right.pos.copy(target);
        right.lambda = 20;
      } else {
        // 回弹
        const back = Math.min(1, (t - 0.2) / 0.18);
        right.pos.lerp(this.base.right.pos, back);
        right.lambda = 12;
      }
      right.pitch = -0.5;
    } else if (act.name === 'smashMug') {
      const target = this.reachTarget(act.target, 0.02);
      if (t < 0.22) {
        // 伸出去：明显无力颤抖
        target.x += Math.sin(t * 31) * 0.006;
        target.y += Math.sin(t * 24 + 0.7) * 0.007;
        right.pos.copy(target);
        right.lambda = 10;
      } else {
        // 横扫：把杯子推下床头柜
        const k = Math.min(1, (t - 0.22) / 0.2);
        const sweep = target.clone().lerp(new THREE.Vector3(0.04, -0.22, -0.16), k);
        right.pos.copy(sweep);
        right.lambda = 15;
        right.pitch = -0.72;
        right.roll = -0.5;
      }
    } else if (act.name === 'pointMed') {
      // 验药：手抬到胸前偏右，手腕朝床头柜方向转，像在指“就是那个瓶子”
      const lift = Math.min(1, t / 0.42);
      const target = this.base.right.pos.clone().add(new THREE.Vector3(0.03, 0.05, -0.04));
      right.pos.lerp(target, lift);
      right.lambda = 7;
      right.pitch = -0.24;
      right.yaw = -0.42 + 0.06 * Math.sin(t * 2.4);
      right.roll = -0.06;
    } else if (act.name === 'swatSpoon') {
      // 打翻药勺：先贴住药勺，再狠狠往右下扫开
      const contact = this.base.right.pos.clone().add(new THREE.Vector3(0, 0.03, -0.05));
      const away = this.base.right.pos.clone().add(new THREE.Vector3(0.09, -0.13, 0.09));
      if (t < 0.14) {
        right.pos.lerpVectors(this.base.right.pos, contact, Math.min(1, t / 0.14));
        right.lambda = 16;
      } else if (t < 0.34) {
        const k = Math.min(1, (t - 0.14) / 0.2);
        right.pos.lerpVectors(contact, away, k);
        right.lambda = 24;
        right.pitch = -0.62;
        right.roll = -0.34;
      } else {
        const back = Math.min(1, (t - 0.34) / 0.24);
        right.pos.lerpVectors(away, this.base.right.pos, back);
        right.lambda = 10;
        right.pitch = -0.32;
        right.roll = -0.12;
      }
    } else if (act.name === 'takePill') {
      // 吞药：小手举到嘴边接住药片（凑近镜头，掌心明显变大），停一下再放下
      const mouth = new THREE.Vector3(0.02, 0.16, 0.14);
      if (t < 0.45) {
        right.pos.lerpVectors(this.base.right.pos, mouth, Math.min(1, t / 0.45));
        right.lambda = 7;
        right.pitch = -0.78;
        right.yaw = 0.05;
        right.roll = -0.1;
      } else {
        const back = Math.min(1, (t - 0.45) / 0.5);
        right.pos.lerpVectors(mouth, this.base.right.pos, back);
        right.lambda = 8;
        right.pitch = -0.32;
        right.yaw = 0.26;
        right.roll = -0.12;
      }
    }
    return { right, left };
  }
}

// ------------------------------------------------------------ 妈妈
/** 程序化占位妈妈：圆润几何体 + 头 / 躯干 / 双臂独立旋转轴 */
function buildMomPlaceholder() {
  const root = new THREE.Group();

  const skin = mat(PALETTE.momSkin, 0.72);
  const hair = mat(PALETTE.momHair, 0.85);
  const cardigan = mat(PALETTE.momCardigan, 0.9);
  const shirt = mat(PALETTE.momShirt, 0.9);
  const pants = mat(PALETTE.momPants, 0.9);
  const shoe = mat(PALETTE.momShoe, 0.6);

  // 腿（浅卡其长裤）
  for (const sx of [-1, 1]) {
    const leg = capsule(0.058, 0.66, pants);
    leg.position.set(sx * 0.085, 0.45, 0);
    root.add(leg);
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.06, 14, 10), shoe);
    foot.scale.set(0.85, 0.5, 1.35);
    foot.position.set(sx * 0.085, 0.045, -0.02);
    foot.castShadow = true;
    root.add(foot);
  }

  // 上身躯干（浅灰蓝针织开衫），绕髋部旋转
  const torsoPivot = new THREE.Group();
  torsoPivot.position.set(0, 0.84, 0);
  root.add(torsoPivot);

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 16), cardigan);
  torso.scale.set(1, 1.15, 0.62);
  torso.position.y = 0.24;
  torso.castShadow = true;
  torso.receiveShadow = true;
  torsoPivot.add(torso);

  const collar = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10), shirt);
  collar.scale.set(1.1, 0.7, 0.6);
  collar.position.set(0, 0.42, -0.1);
  torsoPivot.add(collar);

  // 头（含低马尾深棕发）
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.52, 0);
  torsoPivot.add(headPivot);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.08, 12), skin);
  neck.position.y = -0.05;
  headPivot.add(neck);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 16), skin);
  head.scale.set(1, 1.06, 0.96);
  head.castShadow = true;
  headPivot.add(head);

  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.122, 20, 16), hair);
  hairCap.scale.set(1.02, 1.02, 1.0);
  hairCap.position.set(0, 0.018, 0.012);
  hairCap.castShadow = true;
  headPivot.add(hairCap);

  const ponytail = capsule(0.05, 0.24, hair);
  ponytail.position.set(0, -0.09, 0.115);
  ponytail.rotation.x = 0.28;
  headPivot.add(ponytail);

  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 8), mat(0x2a2020, 0.5));
    eye.position.set(sx * 0.042, 0.01, -0.106);
    headPivot.add(eye);
  }

  // 双臂：大臂 / 小臂两节
  const arms = {};
  for (const side of ['left', 'right']) {
    const sx = side === 'left' ? -1 : 1;
    const shoulder = new THREE.Group();
    shoulder.position.set(sx * 0.19, 0.44, 0);
    torsoPivot.add(shoulder);

    const upper = capsule(0.048, 0.2, cardigan);
    upper.position.y = -0.13;
    shoulder.add(upper);

    const elbow = new THREE.Group();
    elbow.position.y = -0.26;
    shoulder.add(elbow);

    const fore = capsule(0.042, 0.18, skin);
    fore.position.y = -0.12;
    elbow.add(fore);

    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.048, 12, 10), skin);
    hand.scale.set(0.9, 1.15, 0.7);
    hand.position.y = -0.235;
    elbow.add(hand);

    arms[side] = { shoulder, elbow };
  }

  return { root, torsoPivot, headPivot, arms };
}

/**
 * 妈妈控制器：站位 / 朝向 / 四个标准动作槽 / GLB 骨骼动画自动匹配。
 */
class MomController {
  constructor({ world }) {
    this.home = new THREE.Vector3(0.92, 0, -0.48);
    this.group = new THREE.Group();
    this.group.name = 'mom';
    this.group.position.copy(this.home);
    (world?.characterAnchor ?? world?.group ?? null)?.add?.(this.group);
    if (!this.group.parent) this.group.visible = false;

    this.targetYaw = 0;
    this.targetPos = this.home.clone();
    this.action = 'idle_tired';
    this.actionTime = 0;
    this.usingGlb = false;
    this.mixer = null;
    this.clips = {};
    this.current = null;
    this.turnOffset = 0;
    this.nodT = 0;

    // 占位体
    const ph = buildMomPlaceholder();
    this.placeholder = ph;
    this.group.add(ph.root);
    this.setFacingTarget(new THREE.Vector3(0, 1.08, 0.45));

    // 占位体各关节的当前角度与目标角度
    this.joint = {
      torsoX: 0.04,
      headX: 0.1,
      shoulderLX: 0,
      shoulderLZ: 0.08,
      shoulderRX: 0,
      shoulderRZ: -0.08,
      elbowLX: -0.22,
      elbowRX: -0.22,
      torsoTargetX: 0.04,
      headTargetX: 0.1,
      shoulderTargetLX: 0,
      shoulderTargetLZ: 0.08,
      shoulderTargetRX: 0,
      shoulderTargetRZ: -0.08,
      elbowTargetLX: -0.22,
      elbowTargetRX: -0.22,
    };

    this.loadGlb();
  }

  /** 让妈妈面向某个世界坐标（默认：病床上的玩家） */
  setFacingTarget(target) {
    const dir = target.clone().sub(this.group.position);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    // 妈妈模型正面朝 -Z
    this.baseYaw = Math.atan2(-dir.x, -dir.z);
    this.targetYaw = this.baseYaw + this.turnOffset;
  }

  /** 背对病床转身（度） */
  turnAway(deg) {
    this.turnOffset = deg * DEG;
    this.targetYaw = (this.baseYaw ?? 0) + this.turnOffset;
  }

  /** 回到正面 */
  faceFront() {
    this.turnOffset = 0;
    this.targetYaw = this.baseYaw ?? 0;
  }

  /** 轻微点头（推开果盘时妈妈的回应） */
  nod() {
    this.nodT = 0.7;
  }

  moveTo(x, z) {
    this.targetPos.set(x, 0, z);
  }

  show() {
    this.group.visible = true;
  }

  hide() {
    this.group.visible = false;
  }

  /** 切换到标准动作槽 */
  setAction(name) {
    this.action = name;
    this.actionTime = 0;
    if (this.usingGlb && this.clips[name]) {
      this.playClip(name);
    }
  }

  playClip(name) {
    if (!this.mixer || !this.clips[name]) return;
    const next = this.clips[name];
    if (this.current === next) return;
    next.reset();
    next.setEffectiveTimeScale(name === 'idle_tired' ? 0.65 : 1);
    next.enabled = true;
    if (this.current) this.current.crossFadeTo(next, 0.35, false);
    else next.play();
    this.current = next;
  }

  /** GLB 热替换：带骨骼与动画则用 AnimationMixer，否则保持占位体 */
  loadGlb() {
    loadGlb(
      gltfLoader,
      '/models/mom.glb',
      (gltf) => {
        const root = gltf.scene;
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const scale = MOM_HEIGHT_M / (size.y || 1);
        root.scale.setScalar(scale);
        root.rotation.y += MOM_GLB_ROT_Y;
        root.updateMatrixWorld(true);
        const scaled = new THREE.Box3().setFromObject(root);
        const center = scaled.getCenter(new THREE.Vector3());
        root.position.x -= center.x;
        root.position.y -= scaled.min.y;
        root.position.z -= center.z;

        const holder = new THREE.Group();
        holder.add(root);
        holder.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });

        this.placeholder.root.visible = false;
        this.group.add(holder);
        this.glbHolder = holder;
        this.usingGlb = true;

        const animations = gltf.animations || [];
        if (animations.length) {
          this.mixer = new THREE.AnimationMixer(root);
          this.clips = matchSlots(animations);
          this.setAction(this.action);
        } else {
          // 静态精模：没有骨骼动画片段，就用整体姿态演出（倾身 / 呼吸 / 转身 / 扑近）
          console.info('[characters] mom.glb 无动画片段，改用静态精模的整体姿态演出');
        }
      },
      (err) => {
        // 加载失败静默降级到程序化占位体，不在控制台留下告警
        console.info('[characters] 妈妈 GLB 未就绪，使用程序化占位体：', err?.message ?? err);
      }
    );
  }

  reset() {
    this.targetPos.copy(this.home);
    this.group.position.copy(this.home);
    this.turnOffset = 0;
    this.targetYaw = this.baseYaw ?? 0;
    this.action = 'idle_tired';
    this.actionTime = 0;
    if (this.mixer && this.clips.idle_tired) {
      this.current?.fadeOut(0.2);
      this.current = null;
      this.playClip('idle_tired');
    }
    this.applyJointTargets(true);
  }

  // ------------------------------------------------------------ 每帧
  update(dt) {
    this.actionTime += dt;
    // 位置 / 朝向平滑推进
    dampVec3(this.group.position, this.targetPos, 3.2, dt);
    this.group.rotation.y = damp(this.group.rotation.y, this.targetYaw, 3.4, dt);

    if (this.mixer && this.usingGlb) {
      this.mixer.update(dt);
      return;
    }
    if (this.usingGlb && this.glbHolder) {
      this.updateStaticAct(dt);
      return;
    }
    this.applyJointTargets(false, dt);
  }

  /**
   * 静态精模（无骨骼动画）也能演：靠整体的倾身、呼吸起伏、转身与位置移动表达情绪。
   */
  updateStaticAct(dt) {
    const t = this.actionTime;
    let lean = 0.04;
    let bob = 0;
    let tilt = 0;
    if (this.action === 'idle_tired') {
      lean = 0.07;
      bob = Math.sin(t * 1.0) * 0.008; // 熬夜：呼吸又慢又浅
      tilt = 0.03;
    } else if (this.action === 'lean_feed') {
      lean = 0.22; // 前倾递出果盘
      bob = Math.sin(t * 1.6) * 0.006;
    } else if (this.action === 'turn_phone') {
      lean = 0.02;
      bob = Math.sin(t * 1.2) * 0.005;
    } else if (this.action === 'panic_hug') {
      lean = 0.34; // 猛然扑近并俯身
      bob = Math.sin(t * 2.4) * 0.014;
    }
    this.glbHolder.rotation.x = damp(this.glbHolder.rotation.x, lean, 6, dt);
    this.glbHolder.rotation.z = damp(this.glbHolder.rotation.z, tilt, 6, dt);
    this.glbHolder.position.y = damp(this.glbHolder.position.y, bob, 6, dt);
  }

  /** 依据动作槽算出各关节目标角度 */
  applyJointTargets(immediate, dt = 0) {
    const j = this.joint;
    const t = this.actionTime;
    let torsoX = 0.04;
    let headX = 0.1;
    let shLX = 0;
    let shLZ = 0.08;
    let shRX = 0;
    let shRZ = -0.08;
    let elLX = -0.22;
    let elRX = -0.22;

    if (this.action === 'idle_tired') {
      // 熬夜疲惫：含胸低头，0.65 倍率的慢呼吸
      const breath = Math.sin(t * 1.0) * 0.012;
      torsoX = 0.07 + breath;
      headX = 0.16;
      shLZ = 0.12;
      shRZ = -0.12;
      elLX = -0.3;
      elRX = -0.3;
    } else if (this.action === 'lean_feed') {
      torsoX = 0.34;
      headX = 0.18;
      shLX = -0.95;
      shRX = -0.95;
      shLZ = 0.26;
      shRZ = -0.26;
      elLX = -0.35;
      elRX = -0.35;
    } else if (this.action === 'turn_phone') {
      // 转身接电话：右手抬到耳边
      torsoX = 0.03;
      headX = 0.04;
      shRX = -1.85;
      shRZ = -0.5;
      elRX = -1.75;
      shLZ = 0.05;
      elLX = -0.2;
    } else if (this.action === 'panic_hug') {
      torsoX = 0.44;
      headX = 0.24;
      shLX = -1.15;
      shRX = -1.15;
      shLZ = 0.3;
      shRZ = -0.3;
      elLX = -0.5;
      elRX = -0.5;
    }

    // 点头：短促的低头（推果盘时妈妈的轻微回应）
    if (this.nodT > 0 && !immediate) {
      this.nodT = Math.max(0, this.nodT - dt);
      const k = 1 - this.nodT / 0.7;
      headX += Math.sin(Math.min(1, k) * Math.PI) * 0.2;
    }

    j.torsoTargetX = torsoX;
    j.headTargetX = headX;
    j.shoulderTargetLX = shLX;
    j.shoulderTargetLZ = shLZ;
    j.shoulderTargetRX = shRX;
    j.shoulderTargetRZ = shRZ;
    j.elbowTargetLX = elLX;
    j.elbowTargetRX = elRX;

    if (immediate) {
      j.torsoX = torsoX;
      j.headX = headX;
      j.shoulderLX = shLX;
      j.shoulderLZ = shLZ;
      j.shoulderRX = shRX;
      j.shoulderRZ = shRZ;
      j.elbowLX = elLX;
      j.elbowRX = elRX;
    } else {
      const l = 8;
      j.torsoX = damp(j.torsoX, torsoX, l, dt);
      j.headX = damp(j.headX, headX, l, dt);
      j.shoulderLX = damp(j.shoulderLX, shLX, l, dt);
      j.shoulderLZ = damp(j.shoulderLZ, shLZ, l, dt);
      j.shoulderRX = damp(j.shoulderRX, shRX, l, dt);
      j.shoulderRZ = damp(j.shoulderRZ, shRZ, l, dt);
      j.elbowLX = damp(j.elbowLX, elLX, l, dt);
      j.elbowRX = damp(j.elbowRX, elRX, l, dt);
    }

    const p = this.placeholder;
    p.torsoPivot.rotation.x = j.torsoX;
    p.headPivot.rotation.x = j.headX;
    p.arms.left.shoulder.rotation.set(j.shoulderLX, 0, j.shoulderLZ);
    p.arms.right.shoulder.rotation.set(j.shoulderRX, 0, j.shoulderRZ);
    p.arms.left.elbow.rotation.x = j.elbowLX;
    p.arms.right.elbow.rotation.x = j.elbowRX;
  }
}

/** 动画片段模糊匹配：兼容 Mixamo / Meshy / Tripo 导出命名 */
const SLOT_KEYWORDS = {
  idle_tired: ['idle', 'breath', 'stand', 'wait', 'tired', 'breathe'],
  lean_feed: ['feed', 'reach', 'hand', 'give', 'offer', 'lean', 'pick'],
  turn_phone: ['phone', 'call', 'talk', 'speak', 'answer'],
  panic_hug: ['panic', 'terrified', 'kneel', 'hug', 'care', 'rush', 'alarm'],
};

function matchSlots(animations) {
  const out = {};
  const used = new Set();
  for (const [slot, keys] of Object.entries(SLOT_KEYWORDS)) {
    for (const clip of animations) {
      if (used.has(clip.name)) continue;
      const name = clip.name.toLowerCase().replace(/[\s_-]+/g, '');
      if (keys.some((k) => name.includes(k))) {
        out[slot] = clip;
        used.add(clip.name);
        break;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ 对外接口
/**
 * 角色演出层统一入口。
 *   hands：第一人称幼童小胖手（idle / reachMugFail / pressBell / pushAway / slapRail / smashMug）
 *   mom  ：陪护妈妈（show / hide / setAction / turnAway / faceFront / moveTo）
 */
export function createCharacters({ scene, playerRig, world }) {
  const anchor = world?.characterAnchor ?? null;
  const hands = new PlayerHandsController({ playerRig });
  const mom = new MomController({ world });

  function update(dt) {
    const step = Math.min(dt, 0.05);
    hands.update(step, playerRig);
    mom.update(step);
  }

  /** 单个危机重试 / 整局重开：位置、朝向、动画混合、小手状态全部干净归位 */
  function reset() {
    hands.reset();
    mom.reset();
  }

  return {
    hands,
    mom,
    anchor,
    update,
    reset,
    /** 妈妈的可见性（08:00 独处时隐藏） */
    setMomVisible: (v) => (v ? mom.show() : mom.hide()),
  };
}
