import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { loadGlb } from './modelSource.js';
import { modelConfig } from './modelConfig.js';
import { MODEL_INDEX, hasModelFile } from './modelIndex.gen.js';
import { analyzeHandGeometry } from './handGeom.js';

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

/**
 * 头颈微动（去恐怖谷）参数。
 * mom.glb 没有眼球 / 眼睑 / 下颌骨骼，也没有 blendshape —— 表情是雕刻死的。
 * 一张完全静止、又正对镜头的脸就是蜡像感，所以每帧在动画之后叠一层：
 *   ① 把脸从相机方向转开（awayMin ~ awayMax），眼睛不再直视玩家；
 *   ② 头压低一点，视线落到孩子身上而不是镜头里；
 *   ③ 呼吸式点头 / 侧头 + 每隔几秒一次缓慢「走神」。
 */
const HEAD_LIFE = {
  awayMin: 22 * DEG, // 脸至少从镜头转开这么多（四分之三侧脸，眼睛不再对镜头）
  awayGain: 0.35, // 相机越偏，转开越多（按水平夹角比例）
  awayMax: 38 * DEG,
  down: 5 * DEG, // 头压低（玩家在下方，压太多反而正对镜头）
  tilt: 5 * DEG, // 头微微歪一点：僵直的脖子是蜡像感的主要来源
  lambda: 2.2, // 阻尼：慢一点才像人，不像伺服电机
};

const _lifeCam = new THREE.Vector3();
const _lifeToCam = new THREE.Vector3();
const _lifeFace = new THREE.Vector3();
const _lifeA = new THREE.Vector3();
const _lifeB = new THREE.Vector3();
const _lifeC = new THREE.Vector3();
const _lifeX = new THREE.Vector3();
const _lifePQ = new THREE.Quaternion();
const _lifeQ = new THREE.Quaternion();
const _lifeQ2 = new THREE.Quaternion();
const _worldUp = new THREE.Vector3(0, 1, 0);

const HAND_FOREARM_M = 0.24; // 幼童前臂基准长度（米）
const MOM_HEIGHT_M = 1.63; // 妈妈身高基准（米）

/**
 * ★ 一键回退开关（改这里就能秒切）★
 *   true  = 使用 toddler_hand_r.glb 精模（已做材质美颜清洗 + 长袖筒藏断口）
 *   false = 立刻切回程序化的圆润「皮克斯小胖手」（干净、无写实违和感）
 * 精模手掌如果清洗完仍显写实 / 违和，把这个改成 false 即可，无需改其他代码。
 */
const USE_GLB_HANDS = true;

/**
 * AI 脏贴图清洗档位：
 *   false = 保留 normalMap 但把 normalScale 压到 (0.15, 0.15)（推荐）
 *   true  = 直接把 normalMap 置空（模型还显脏灰时用这一档）
 */
const STRIP_AI_NORMAL_MAP = false;

/** 角色暖肤色自发光：任何角度都不会出现黑脸 */
const CHARACTER_EMISSIVE = 0x4a3228;
const CHARACTER_EMISSIVE_INTENSITY = 0.22;

/**
 * 床头柜安全净距（米）：妈妈站位太靠近柜子时裙摆会穿模，
 * 过道侧（+X）强制留出这段距离；床边（扑到床沿的演出）不受影响。
 */
const NIGHTSTAND = { x: 0.94, z: 0.12, halfX: 0.23, halfZ: 0.24, clearance: 0.25 };

/**
 * 「端东西」的演出：妈妈模型是零骨骼静态网格，手臂姿态被烘死在网格里，
 * 没法驱动她伸手 —— 所以「她手里端着东西」只能靠两件事伪造：
 *   ① 妈妈本人挪到道具旁边（她垂着的手正好落在道具所在处）；
 *   ② 每帧把道具吸附到她手边，她转身 / 倾身时道具跟着一起动。
 * 站位取护栏外侧（不穿护栏），道具落在护栏内侧 —— 读作"她从护栏外把东西递进来"。
 */
const MOM_CARRY_SPOTS = {
  // 站位 x 从 0.78 微调到 0.86：离护栏（x=0.54）更远，伸臂时不容易蹭到栏杆；
  // 托举点由 MOM_HAND_OFFSET 抬高到 1.06m，彻底高过护栏顶（0.94~0.96m）。
  fruit_tray: { id: 'fruit_tray', x: 0.86, z: -0.45 },
  pill_spoon: { id: 'pill_spoon', x: 0.86, z: -0.55 },
};
/** 妈妈手边的局部锚点（相对她自己：右前、约胸腰之间、身前 45cm） */
const MOM_HAND_OFFSET = new THREE.Vector3(0.26, 1.06, -0.45);

/**
 * 托举高度带（世界 Y，单位米）：
 *   护栏顶 ≈ 0.94~0.96m，拖着的果盘 / 药勺必须落在 1.04~1.08m 才彻底高过护栏。
 */
const MOM_CARRY_Y = { min: 1.04, max: 1.08 };

/**
 * 精模朝向约定（全部集中在 modelConfig.js 的 rotationY / rotation 字段里）。
 * 这里只保留第一人称小手专用的旋转（模型斜置，需要额外校正）。
 */
/**
 * 第一人称小手的三件套（全部按 1:1 米制）：
 *   PALM_SPAN_M   张开的手指跨度（3 岁幼儿约 9.5cm）
 *   HAND_FORWARD  手臂主轴「肘 → 指尖」在相机空间的目标方向
 *   HAND_DEPTH / HAND_NDC_*  手到镜头的距离与在画面里的锚点（NDC）
 *
 * 相机空间：+X 右、+Y 上、-Z 正前方。
 * 右手的指尖指向“前 + 上 + 略偏左”，前臂从画面右下角伸出画外 —— 这是第一人称 viewmodel 的标准读法。
 */
const PALM_SPAN_M = 0.095;
const HAND_FORWARD = new THREE.Vector3(-0.32, 0.28, -0.86).normalize();
const HAND_FORWARD_LEFT = new THREE.Vector3(0.32, 0.28, -0.86).normalize();
const HAND_DEPTH = 0.4;
// 双手锚点：收在画面下沿偏内两侧。
// 太靠外（0.7）会让左手整只滑出画面外缘，右手又被推到贴边 —— 读起来像"两只别人的手"；
// 收到 0.52 后两只手都在画面里，袖筒从下沿穿出去，"手连着身体"的感觉才回来。
const HAND_NDC_X = 0.52;
const HAND_NDC_Y = -0.56;
// 袖筒长度（米）：从手腕一路伸到画面外。0.45m 远超任何机位下的可见范围，
// 断口永远落在画外 —— 不会再出现"管子端口"。
const SLEEVE_LEN = 0.32;
/**
 * 开发期手模朝向扫描：?handroll=90 可临时覆盖绕主轴的滚转角，
 * 用来一次性挑出"手背朝上、拇指朝身体中线"的那一档（生产构建会被剔除）。
 */
const DEV_HAND_ROLL = (() => {
  if (!import.meta.env.DEV) return null;
  const v = Number(new URLSearchParams(globalThis.location?.search ?? '').get('handroll'));
  return Number.isFinite(v) ? v : null;
})();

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

/**
 * 角色材质「美颜清洗」：把 AI 生成的 PBR 材质拉回皮克斯盲盒哑光风。
 *
 * AI 导出的 GLB 几乎都是「金属度 = 1 + 脏金属粗糙贴图 + 无环境反射」，
 * 结果就是：角色发黑发灰、油光打眼、AO 黑斑糊在脸上。
 * 这里统一做：
 *   - metalness = 0、roughness = 0.88（去掉生硬油光与死黑反射）
 *   - aoMap 直接置空、aoMapIntensity = 0（去掉脏黑斑）
 *   - normalScale 压到 (0.15, 0.15)，必要时整张 normalMap 置空
 *   - map.colorSpace = SRGBColorSpace（贴图不再偏灰）
 *   - 叠一层极轻的暖肤色自发光（任何角度都不出黑脸）
 *   - receiveShadow = false（角色不接收自阴影黑斑），castShadow 保留
 */
function cleanCharacterMaterials(root, opts = {}) {
  const emissive = opts.emissive ?? CHARACTER_EMISSIVE;
  const emissiveIntensity = opts.emissiveIntensity ?? CHARACTER_EMISSIVE_INTENSITY;
  const roughness = opts.roughness ?? 0.88;
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = false; // 角色自阴影黑斑会让脸直接变成黑炭
    const fix = (m) => {
      if (!m) return;
      if (Array.isArray(m)) {
        m.forEach(fix);
        return;
      }
      m.metalness = 0;
      m.roughness = roughness;
      // 脏 AO / 脏金属粗糙贴图：直接摘掉，避免二次压黑
      if (m.aoMap) m.aoMap = null;
      m.aoMapIntensity = 0;
      if (m.metalnessMap) m.metalnessMap = null;
      if (m.roughnessMap) m.roughnessMap = null;
      if (m.normalMap) {
        if (STRIP_AI_NORMAL_MAP) {
          m.normalMap = null;
        } else {
          m.normalScale = new THREE.Vector2(0.12, 0.12);
        }
      }
      if (m.map) {
        m.map.colorSpace = THREE.SRGBColorSpace;
        // 袖子/小腿这类细长 UV 岛在斜视角下会糊成麻线，16x 各向异性能拉回来
        m.map.anisotropy = 16;
        m.map.needsUpdate = true;
      }
      if (m.emissive) {
        m.emissive.setHex(emissive);
        m.emissiveIntensity = emissiveIntensity;
      }
      m.needsUpdate = true;
    };
    fix(o.material);
  });
  return root;
}

/**
 * 沿任意方向量一个模型组的投影长度（用来找手腕 / 肘部截断口的位置）。
 * 返回 { tMin, tMax }：顶点在该方向上的最小 / 最大投影（模型局部坐标）。
 */
function extentAlongAxis(root, axis) {
  const v = new THREE.Vector3();
  let tMin = Infinity;
  let tMax = -Infinity;
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const local = new THREE.Matrix4();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    local.multiplyMatrices(inv, o.matrixWorld);
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i).applyMatrix4(local);
      const t = v.dot(axis);
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
  });
  if (!Number.isFinite(tMin)) return { tMin: 0, tMax: 0 };
  return { tMin, tMax };
}

/**
 * 病号服长袖筒：沿前臂往后（朝肘部方向）接一段浅蓝白条纹袖子。
 * 唯一目的：把 AI 手掌前臂的截断口彻底盖住 —— 任何视角都看不到断腕。
 * 几何体的朝向 / 位置直接烘焙进顶点（不靠对象变换），
 * 这样左右手镜像（mirrorX）时才不会错位。
 */
function buildSleeve({ near, far, radius, farRadius }) {
  const dir = HAND_FORWARD.clone().negate(); // 袖筒朝肘部（画面外）方向
  const length = Math.max(near - far, 0.02);
  const rFar = farRadius ?? radius * 0.94;
  const geo = new THREE.CylinderGeometry(radius * 1.1, rFar, length, 24, 1, true);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const centerT = near - length / 2;
  m.setPosition(HAND_FORWARD.clone().multiplyScalar(centerT));
  geo.applyMatrix4(m);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({
      map: cuffTexture(),
      roughness: 0.92,
      metalness: 0,
      side: THREE.DoubleSide,
    })
  );
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.name = 'pajamaSleeve';
  return mesh;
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
function buildHandPlaceholder(side = 1) {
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
  thumb.rotation.y = -0.85 * side;
  thumb.position.set(-0.045 * side, -0.006, -0.026);
  group.add(thumb);

  return group;
}


/**
 * 完整烘焙的左右镜像（不是 scale.x = -1）。
 *
 * scale.x = -1 会把三角面绕序翻转，法线随之朝内 —— 结果是手背发黑、边缘穿模。
 * 这里的做法是把镜像“烙”进几何数据：
 *   1) 克隆每个 Mesh 的几何体（不复用原体，右手模型不受影响）；
 *   2) 每个顶点 position.x *= -1；
 *   3) 每个顶点 normal.x *= -1（法线跟着几何一起翻，法线朝外、光照正常）；
 *   4) 反转三角形绕序（镜像会翻转手性，反转后正面仍然朝外）；
 *   5) 重算包围盒与包围球（否则视锥剔除会按旧的 AABB 裁掉半个手）。
 */
function mirrorX(src) {
  const clone = src.clone(true);
  clone.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry.clone();
    const pos = geo.attributes.position;
    if (pos) {
      for (let i = 0; i < pos.count; i += 1) {
        pos.setX(i, -pos.getX(i));
      }
      pos.needsUpdate = true;
    }
    const nor = geo.attributes.normal;
    if (nor) {
      for (let i = 0; i < nor.count; i += 1) {
        nor.setX(i, -nor.getX(i));
      }
      nor.needsUpdate = true;
    }
    const idx = geo.index;
    if (idx) {
      // 反转三角形绕序：交换每个三角形的第 2、3 个顶点索引
      const arr = idx.array;
      for (let i = 0; i < arr.length; i += 3) {
        const t = arr[i + 1];
        arr[i + 1] = arr[i + 2];
        arr[i + 2] = t;
      }
      idx.needsUpdate = true;
    } else if (pos) {
      // 非索引几何：直接交换三角形内顶点顺序
      const swap = [1, 2];
      for (let i = 0; i < pos.count; i += 3) {
        for (const s of swap) {
          const a = pos.getX(i + s);
          const b = pos.getY(i + s);
          const c = pos.getZ(i + s);
          pos.setXYZ(i + s, pos.getX(i + (3 - s)), pos.getY(i + (3 - s)), pos.getZ(i + (3 - s)));
          pos.setXYZ(i + (3 - s), a, b, c);
        }
      }
      pos.needsUpdate = true;
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    o.geometry = geo;
  });
  return clone;
}

/**
 * 第一人称小胖手控制器。
 *   handsRig 挂在 playerRig 下的胸前偏下位置，整组朝向用阻尼轻微跟随视线（不跟死）。
 *   GLB 到位后自动换成精模，并镜像出左手。
 */
class PlayerHandsController {
  constructor({ playerRig, camera, world }) {
    this.camera = camera ?? null;
    this.world = world ?? null; // 只为果盘避让读一下道具位置，不参与玩法逻辑
    this.rig = new THREE.Group();
    this.rig.name = 'handsRig';
    // 双手挂在 camera 下（不是 playerRig 下）：
    // 俯仰角落在 camera.rotation.x 上，挂 playerRig 会在低头时把双手甩出画面。
    // 挂 camera 下 = 标准第一人称 viewmodel：无论怎么转头，双手永远钉在画面下角。
    (this.camera ?? playerRig).add(this.rig);
    this.rig.position.set(0, 0, 0);

    this.hands = [];
    this.action = null;
    this.time = 0;
    this.usingGlb = false;

    // 占位体：左右各造一只（不做 scale.x = -1，避免负缩放把法线翻黑）
    const rightPlaceholder = buildHandPlaceholder(1);
    const leftPlaceholder = buildHandPlaceholder(-1);
    // 占位体的前臂朝 +Z，所以「肘 → 指」= -Z，转到目标主轴上
    rightPlaceholder.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 0, -1),
      HAND_FORWARD
    );
    leftPlaceholder.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 0, -1),
      HAND_FORWARD_LEFT
    );

    this.right = new THREE.Group();
    this.left = new THREE.Group();
    this.right.add(rightPlaceholder);
    this.left.add(leftPlaceholder);
    this.rig.add(this.right, this.left);

    // 基准位：每帧按当前 FOV / 画幅重算（updateFraming），双手安静落在画面下方的左右角
    this.base = {
      right: { pos: new THREE.Vector3(0.3, -0.2, -HAND_DEPTH), pitch: 0, yaw: 0, roll: 0 },
      left: { pos: new THREE.Vector3(-0.3, -0.2, -HAND_DEPTH), pitch: 0, yaw: 0, roll: 0 },
    };

    this.state = {
      right: { pos: this.base.right.pos.clone(), pitch: this.base.right.pitch, yaw: this.base.right.yaw, roll: this.base.right.roll },
      left: { pos: this.base.left.pos.clone(), pitch: this.base.left.pitch, yaw: this.base.left.yaw, roll: this.base.left.roll },
    };

    this.lagYaw = 0; // 视线跟随的阻尼滞后量
    this.prevRigYaw = playerRig.rotation.y;

    this._trayLocal = new THREE.Vector3(); // 果盘在相机空间的坐标（避让用）
    if (USE_GLB_HANDS) this.loadGlb();
  }

  /** 精模热替换：加载失败就保持占位体，整套演出不受影响 */
  loadGlb() {
    const cfg = modelConfig('toddler_hand_r');
    if (!cfg?.path) return;
    loadGlb(
      gltfLoader,
      cfg.path,
      (gltf) => {
        const root = gltf.scene;

        // ① 量模型：手臂主轴（肘 → 指）、手掌中心、张开的手指跨度
        const info = analyzeHandGeometry(root);
        if (!info) {
          console.info('[characters] 手模型几何解析失败，沿用程序化占位体');
          return;
        }

        // ② 缩放：把张开的手指跨度归一化到 3 岁幼儿的手掌大小
        const span = Math.max(info.fingerSpread * 2, 1e-3);
        const scale = (cfg.palmSize ?? PALM_SPAN_M) / span;

        // ③ 朝向：手臂主轴对齐到「指尖朝前上方、前臂伸出画面右下角外」
        const rollDeg = DEV_HAND_ROLL ?? (cfg.rollDeg ?? 0);
        const roll = new THREE.Quaternion().setFromAxisAngle(
          info.axis,
          THREE.MathUtils.degToRad(rollDeg)
        );
        const q = new THREE.Quaternion().setFromUnitVectors(info.axis, HAND_FORWARD).premultiply(roll);

        // ④ 烘焙：缩放 + 转向 + 掌心归位全部烙进几何体。
        //    烘焙之后右手就是一份纯几何，左手只要把几何 x 取反 —— 那才是真正的镜像。
        const hc = info.handCenter.clone().applyQuaternion(q).multiplyScalar(scale);
        const bake = new THREE.Matrix4()
          .makeTranslation(-hc.x, -hc.y, -hc.z)
          .multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
          .multiply(new THREE.Matrix4().makeScale(scale, scale, scale));

        const holder = new THREE.Group();
        const baked = root.clone(true);
        baked.updateMatrixWorld(true);
        const rootInv = new THREE.Matrix4().copy(baked.matrixWorld).invert();
        baked.traverse((o) => {
          if (o.isMesh) {
            const geo = o.geometry.clone();
            const local = new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld);
            geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(bake, local));
            o.geometry = geo;
            o.castShadow = true;
            o.receiveShadow = false; // 角色不接收自阴影黑斑
            if (o.material) {
              const fix = (m) => {
                if (!m) return;
                if (Array.isArray(m)) m.forEach(fix);
                else if (m.side !== THREE.DoubleSide) {
                  m.side = THREE.DoubleSide;
                  m.needsUpdate = true;
                }
              };
              fix(o.material);
            }
          }
          // 所有节点的变换都已烘焙进几何体：统一归零，
          // 否则父节点的缩放会被二次施加（手会小一圈、位置也会漂）
          o.position.set(0, 0, 0);
          o.quaternion.identity();
          o.scale.set(1, 1, 1);
        });

        // ⑥ 材质美颜清洗：AI 手模是金属度 1 + 脏金属粗糙贴图，不洗就是「黑灰写实手」
        cleanCharacterMaterials(baked, cfg.material);

        // ⑦ 拆掉成人前臂：AI 手模的真实结构是「写实成人手 + 一截成人粗前臂，
        //    前臂末端是斜切的断面」。前臂的问题不是"太长"而是"根本不该存在"，
        //    所以这里不做压缩 —— 直接把整段前臂塌陷成手腕处的一个小点（彻底消失），
        //    只保留手掌 + 手指，再从手腕接一条长到画面外的病号服袖筒。
        const ext = extentAlongAxis(baked, HAND_FORWARD);
        const modelSpan = Math.max(ext.tMax - ext.tMin, 1e-4);
        const wristT = ext.tMax - 0.32 * modelSpan; // 手腕（手掌区 32% 分界）
        const axis = HAND_FORWARD;
        const v = new THREE.Vector3();
        const perp = new THREE.Vector3();
        // 野几何判定：离手掌中心超过 1.6 倍手掌跨度的顶点，是模型里飘着的碎片
        const palmSpan = Math.max((info.fingerSpread ?? 0.4) * 2 * scale, 0.02);
        const junkR = palmSpan * 1.15;
        const junkCenter = info.handCenter.clone().applyQuaternion(q).multiplyScalar(scale);
        let junk = 0;
        baked.traverse((o) => {
          if (!o.isMesh) return;
          const pos = o.geometry?.attributes?.position;
          if (!pos) return;
          for (let i = 0; i < pos.count; i += 1) {
            v.fromBufferAttribute(pos, i);
            const t = v.dot(axis);
            if (t < wristT) {
              // 成人前臂 → 塌陷到手腕截面上的一个小点
              perp.copy(v).addScaledVector(axis, -t).multiplyScalar(0.05);
              v.copy(axis).multiplyScalar(wristT).add(perp);
              pos.setXYZ(i, v.x, v.y, v.z);
              continue;
            }
            // 手掌 / 手指区：剔掉远离手掌的飘碎片
            if (v.distanceTo(junkCenter) > junkR) {
              v.copy(junkCenter);
              pos.setXYZ(i, v.x, v.y, v.z);
              junk += 1;
            }
          }
          pos.needsUpdate = true;
          o.geometry.computeBoundingBox();
          o.geometry.computeBoundingSphere();
        });

        // 手掌半宽：用「张开的手指跨度」反推（handRadius 会被模型里的野几何污染）
        const palmR = Math.max((info.fingerSpread ?? 0.4) * scale, 0.03);
        const sleeveR = palmR * 0.95;
        console.info(
          '[characters] 幼童手模诊断：',
          JSON.stringify({
            scale: +scale.toFixed(6),
            palmR: +palmR.toFixed(4),
            sleeveR: +sleeveR.toFixed(4),
            wristT: +wristT.toFixed(4),
            tMin: +ext.tMin.toFixed(4),
            tMax: +ext.tMax.toFixed(4),
            junkVerts: junk,
            roll: rollDeg,
          })
        );
        holder.add(baked);
        // 袖口一直延伸到画面外：0.45m 远超任何机位下的可见范围，断口永远落在画外
        holder.add(
          buildSleeve({
            near: wristT + 0.004,
            far: wristT - SLEEVE_LEN,
            radius: sleeveR,
          })
        );

        // 右手换精模；左手用完整烘焙镜像（几何体真正左右翻转，绕序正确、不发黑）
        this.right.clear();
        this.right.add(holder);
        const left = new THREE.Group();
        left.add(mirrorX(holder));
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

  /**
   * 第一人称双手的显隐：
   * 危机三时段常驻显示；06:00 破晓切第三人称机位时必须隐藏，
   * 否则会看到一双悬在镜头前的“断手”。
   */
  setVisible(v) {
    this.right.visible = v;
    this.left.visible = v;
  }

  /**
   * 依据当前 FOV / 画幅重算双手基准位：把左右手钉在画面下方的两个角上。
   * FOV 变化（17:00 拉近、破晓推近）时基准位自动跟着变，手不会跑出画面。
   */
  updateFraming() {
    const cam = this.camera;
    if (!cam) return;
    const halfH = Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5) * HAND_DEPTH;
    const halfW = halfH * cam.aspect;
    const x = HAND_NDC_X * halfW;
    const y = HAND_NDC_Y * halfH;
    this.base.right.pos.set(x, y, -HAND_DEPTH);
    this.base.left.pos.set(-x, y, -HAND_DEPTH);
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
    // 3 岁孩子的臂展上限约 0.26m：手伸到极限仍然够不着水杯（差一大截），
    // 但绝不能伸到 0.6m —— 那会让手看起来"脱离身体飘在半空"。
    return base.clone().addScaledVector(dir, Math.min(reach, 0.26));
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
    this.updateFraming(); // 基准位跟着当前 FOV / 画幅走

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

  /**
   * 果盘避让：10:00 果盘出现在视野里时，双小手横向让开、并再往下压一点，
   * 绝不让左手插进果盘 / 西瓜里（只有「推开果盘」那一瞬间才允许抬手）。
   */
  avoidFruit(pos) {
    const tray = this.world?.props?.get?.('fruit_tray')?.holder;
    if (!tray || !tray.visible) return;
    const t = this._trayLocal;
    tray.getWorldPosition(t);
    this.rig.worldToLocal(t); // 果盘 → 相机空间
    const dx = pos.x - t.x;
    const dz = pos.z - t.z;
    const dh = Math.hypot(dx, dz);
    const R = 0.26;
    if (dh >= R || dh < 1e-4) return;
    pos.x += (dx / dh) * (R - dh); // 横向让开
    const dy = pos.y - t.y;
    if (Math.abs(dy) < 0.2) pos.y -= 0.03; // 与果盘同高时再往下压一点
  }

  /** 依据当前动作算出左右手目标姿态 */
  computeTargets(dt) {
    const breathe = Math.sin(this.time * 1.5) * 0.006;
    const right = { pos: this.base.right.pos.clone(), pitch: this.base.right.pitch, yaw: this.base.right.yaw, roll: this.base.right.roll, lambda: 9 };
    const left = { pos: this.base.left.pos.clone(), pitch: this.base.left.pitch, yaw: this.base.left.yaw, roll: this.base.left.roll, lambda: 9 };
    right.pos.y += breathe;
    left.pos.y += breathe;

    const act = this.action;
    if (!act) {
      this.avoidFruit(right.pos);
      this.avoidFruit(left.pos);
      return { right, left };
    }
    act.t += dt;
    const t = act.t;

    if (act.name === 'reachMugFail') {
      const target = this.reachTarget(act.target, act.gap);
      // 手腕发颤：够不着的那一下最要命
      target.x += Math.sin(t * 37) * 0.005;
      target.y += Math.sin(t * 29 + 1.1) * 0.006;
      // 伸出 → 够不着 → 失力缩回：手不能一直挂在半空（那才是"离体"的观感）
      const back = t > 0.26 ? Math.min(1, (t - 0.26) / 0.2) : 0;
      right.pos.copy(this.base.right.pos.clone().lerp(target, 1 - back * 0.88));
      right.lambda = 7;
      right.pitch = -0.34 - back * 0.22;
      // 左手：跟着一起撑床单的小动作（不是干挂在画面角落）
      left.pos.y -= 0.015 + Math.sin(t * 9) * 0.004;
      left.pos.x -= 0.012;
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
      // 够不太着，只是横扫一下：手别抬太高挡住飞出去的杯子
      const target = this.reachTarget(act.target, 0.34);
      if (t < 0.05) {
        // 猛地挥出去：无力颤抖
        target.x += Math.sin(t * 31) * 0.006;
        target.y += Math.sin(t * 24 + 0.7) * 0.007;
        right.pos.copy(target);
        right.lambda = 10;
      } else {
        // 横扫后立刻缩回画面下角：手不能一直盖在水杯前面（否则镜头跟拍时看不见杯子）
        const k = Math.min(1, (t - 0.05) / 0.1);
        const sweep = target.clone().lerp(this.base.right.pos.clone(), k);
        right.pos.copy(sweep);
        right.lambda = 15;
        // 角度也要跟着回正：否则袖筒会一直横在画面右下角抢戏，
        // 玩家根本看不见飞出去的小熊水杯。
        right.pitch = -0.72 * (1 - k);
        right.roll = -0.5 * (1 - k);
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
    this.avoidFruit(right.pos);
    this.avoidFruit(left.pos);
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
  constructor({ world, camera }) {
    this.world = world ?? null;
    this.camera = camera ?? null; // 只读相机位置算视线方向，绝不改 camera.position
    this.dawnMode = false; // 06:00 破晓：妈妈侧身面向镜头，不能再背对观众
    this.home = new THREE.Vector3(0.92, 0, -0.48);
    this.group = new THREE.Group();
    this.group.name = 'mom';
    this.group.position.copy(this.home);
    (world?.characterAnchor ?? world?.group ?? null)?.add?.(this.group);
    if (!this.group.parent) this.group.visible = false;

    // 专属「温柔正面补光」：病房主光是 -Z 窗户的大背光，妈妈正脸会被压成黑炭。
    // 这盏灯挂在妈妈节点上（跟着她走），只照亮她的正脸，不投阴影、也不抢主光。
    // 注意：妈妈模型正面朝 -Z（见 setFacingTarget），补光必须放在 -Z 侧。
    this.faceLight = new THREE.PointLight(0xfff1e0, 0.18, 2.2);
    this.faceLight.position.set(0, 1.6, -0.55);
    this.faceLight.castShadow = false;
    this.group.add(this.faceLight);

    this.targetYaw = 0;
    this.targetPos = this.home.clone();
    this.action = 'idle_tired';
    this.actionTime = 0;
    this.usingGlb = false;
    this.mixer = null;
    this.clips = {};
    this.actions = {};
    this.current = null;
    this.turnOffset = 0;
    this.nodT = 0;

    // ---- 头颈微动状态（见 HEAD_LIFE）----
    this.lifeBones = null; // { head, pivot }：支点插在颈骨上方，不受动画驱动
    this.lifeT = 0;
    this.lifeSide = 0; // 往哪一侧转开（带滞回，避免左右抖动）
    this.lifeYaw = 0;
    this.lifePitch = 0;
    this.lifeRoll = 0;
    this.glanceT = 1.5;
    this.glanceSeed = 20261;
    this.glanceYaw = 0;
    this.glancePitch = 0;

    // ---- 一主多动：主模型 / 外部动作片段 / 右手骨骼 / 持物状态 ----
    this.handBone = null;      // 右手骨骼（果盘 / 药勺 / 手机的挂点）
    this.hasAnim = false;      // 是否真的拿到可播的动画片段
    this.carryId = null;       // 当前被妈妈端着的道具 id（null = 不端着）
    this.fade = null;          // 离场淡出状态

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

  /**
   * 站位，并自动与床头柜保持安全净距。
   * 过道侧（+X）太靠近柜子时，裙摆会插进床头柜 —— 这里强制让开 0.25m。
   * 床边（扑到床沿的演出位）在床侧，不受这条规则影响。
   */
  moveTo(x, z) {
    this.targetPos.set(x, 0, z);
    this.keepClearOfNightstand(this.targetPos);
  }

  /** 与床头柜的净距校正（只管过道侧 +X 方向） */
  keepClearOfNightstand(pos) {
    if (pos.x <= NIGHTSTAND.x) return; // 床侧站位不动
    const dx = pos.x - (NIGHTSTAND.x + NIGHTSTAND.halfX);
    const dz = Math.max(
      NIGHTSTAND.z - NIGHTSTAND.halfZ - pos.z,
      0,
      pos.z - (NIGHTSTAND.z + NIGHTSTAND.halfZ)
    );
    const dist = Math.hypot(Math.max(dx, 0), dz);
    if (dist >= NIGHTSTAND.clearance) return;
    pos.x = NIGHTSTAND.x + NIGHTSTAND.halfX + NIGHTSTAND.clearance; // 往过道侧让开
  }

  show() {
    this.group.visible = true;
  }

  hide() {
    this.group.visible = false;
  }

  /**
   * 切换到标准动作槽。
   *
   * 「一主多动」：主模型只加载一次，动作片段按需加载 ——
   * 只有 scripts/sync-models.mjs 登记进清单的文件才会发请求，零 404。
   */
  setAction(name) {
    this.action = name;
    this.actionTime = 0;
    if (!this.usingGlb || !this.mixer) return;
    if (this.clips[name]) {
      this.playClip(name);
      return;
    }
    // 主模型自带的额外片段（例如 AI 动捕动作）：直接按片段名取，无需再发请求
    const own = this.primaryAnimations?.find((c) => c && c.name === name);
    if (own) {
      this.clips[name] = own;
      this.playClip(name);
      return;
    }
    this.ensureSlotClip(name);
  }

  /**
   * 按需取某个动作槽的 AnimationClip。
   * 片段来自独立 GLB（与主模型同骨架），取到后直接挂到主模型的 mixer 上。
   */
  ensureSlotClip(slot) {
    if (!this.mixer) return null;
    if (this.clips[slot]) return this.clips[slot];
    const hit = MODEL_INDEX.mom?.slots?.[slot];
    if (!hit || !hit.file) return null;
    // 片段就在主模型自己身上：直接复用，不必再发一次请求
    if (hit.file === this.primaryFile) {
      const clip = this.primaryAnimations?.[hit.clipIndex ?? 0];
      if (clip) {
        this.clips[slot] = clip;
        if (this.action === slot) this.playClip(slot);
      }
      return clip ?? null;
    }
    if (this.slotLoading?.[slot]) return null;
    this.slotLoading = this.slotLoading || {};
    this.slotLoading[slot] = true;
    gltfLoader.load(
      '/models/' + hit.file,
      (gltf) => {
        const clip = gltf.animations?.[hit.clipIndex ?? 0] ?? gltf.animations?.[0];
        if (clip) {
          this.clips[slot] = clip;
          if (this.action === slot) this.playClip(slot);
        }
        this.slotLoading[slot] = false;
      },
      undefined,
      () => {
        // 取不到就静默降级（不抛错、不刷 warn），维持整体姿态演出
        this.slotLoading[slot] = false;
      }
    );
    return null;
  }

  playClip(name) {
    if (!this.mixer || !this.clips[name]) return;
    // clips 里存的是 AnimationClip；播放需要 AnimationAction，这里按需创建并缓存
    this.actions = this.actions || {};
    let next = this.actions[name];
    if (!next) {
      next = this.mixer.clipAction(this.clips[name]);
      this.actions[name] = next;
    }
    if (this.current === next) return;
    next.reset();
    next.setEffectiveTimeScale(name === 'idle_tired' ? 0.65 : 1);
    next.enabled = true;
    if (this.current) this.current.crossFadeTo(next, 0.35, false);
    else next.play();
    this.current = next;
  }

  /**
   * GLB 热替换：带骨骼与动画则用 AnimationMixer，否则保持占位体。
   *
   * 「一主多动」：
   *   - 主模型（mom_idle_stand.glb 优先，其次 mom.glb）是唯一渲染网格；
   *   - 清单里的其它动作 GLB 只取 animations[0] 注入同一个 mixer，随即释放其多余网格；
   *   - 清单之外的文件绝不发起请求（零 404）。
   */
  loadGlb() {
    const cfg = modelConfig('mom');
    if (!cfg?.path) return;
    const primary = MODEL_INDEX.mom?.primary ?? 'mom.glb';
    if (!hasModelFile(primary)) {
      console.info('[characters] 未发现妈妈主模型 GLB（' + primary + '），保持程序化占位体');
      return;
    }
    loadGlb(
      gltfLoader,
      '/models/' + primary,
      (gltf) => {
        const root = gltf.scene;

        // ① 旋转放在未缩放的 pivot 上：朝向修正与缩放互不干扰
        const pivot = new THREE.Group();
        pivot.rotation.y = THREE.MathUtils.degToRad(cfg.rotationY ?? 0);
        pivot.add(root);
        pivot.updateMatrixWorld(true);

        // ② 按身高等比缩放（妈妈 1.63m）
        const box = new THREE.Box3().setFromObject(pivot);
        const size = box.getSize(new THREE.Vector3());
        const scale = (cfg.targetHeightM ?? MOM_HEIGHT_M) / (size.y || 1);
        const scaled = new THREE.Group();
        scaled.scale.setScalar(scale);
        scaled.add(pivot);
        scaled.updateMatrixWorld(true);

        // ③ 归一化：水平居中 + 底面贴到 y = 0（妈妈站在地面上）
        const scaledBox = new THREE.Box3().setFromObject(scaled);
        const center = scaledBox.getCenter(new THREE.Vector3());
        scaled.position.set(-center.x, -scaledBox.min.y, -center.z);

        const holder = new THREE.Group();
        holder.add(scaled);
        holder.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
            if (o.material) {
              const fix = (m) => {
                if (!m) return;
                if (Array.isArray(m)) m.forEach(fix);
                else if (m.side !== THREE.DoubleSide) {
                  m.side = THREE.DoubleSide;
                  m.needsUpdate = true;
                }
              };
              fix(o.material);
            }
          }
        });
        // 材质美颜清洗：AI 妈妈是金属度 1 + 脏贴图，不洗就是「黑脸黑手」
        cleanCharacterMaterials(holder, cfg.material);

        this.placeholder.root.visible = false;
        this.group.add(holder);
        this.glbHolder = holder;
        this.usingGlb = true;

        const animations = gltf.animations || [];
        this.primaryFile = (cfg.path || '').split('/').pop();
        this.primaryAnimations = animations;
        // 只有带蒙皮（骨骼）的主模型才接 mixer：没骨骼就整体姿态演出
        let skinned = false;
        root.traverse((o) => {
          if (o.isSkinnedMesh) skinned = true;
        });
        if (skinned) {
          this.mixer = new THREE.AnimationMixer(root);
          this.clips = matchSlots(animations);
          // 头颈微动支点：插在颈骨（或头骨）与其父骨骼之间。
          // 支点是单位变换，骨骼的本地值与世界矩阵都不变；它没有动画轨道，
          // 所以每帧绝对赋值就不会和 mixer 打架。
          // 头骨本地 +Z = 脸朝向、本地 +Y = 头顶（实测 dot(脸, 相机) = 0.88~0.98）。
          const head = root.getObjectByName('Head');
          const anchor = root.getObjectByName('Neck') || head;
          if (head && anchor?.parent) {
            const pivot = new THREE.Object3D();
            pivot.name = 'momHeadLifePivot';
            anchor.parent.add(pivot);
            pivot.add(anchor); // 从原父节点移到支点下
            pivot.updateMatrixWorld(true);
            this.lifeBones = { head, pivot };
          }
        } else {
          // 静态精模：没有骨骼动画片段，就用整体姿态演出（倾身 / 呼吸 / 转身 / 扑近）
          console.info('[characters] 妈妈主模型无骨骼，改用静态精模的整体姿态演出');
        }
        this.setAction(this.action);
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
    // 「端东西」与破晓姿态接管：必须排在位移计算之前（它们要改 target）
    this.applyCarrySpot();
    this.applyDawnPose();
    // 位置 / 朝向平滑推进
    dampVec3(this.group.position, this.targetPos, 3.2, dt);
    this.group.rotation.y = damp(this.group.rotation.y, this.targetYaw, 3.4, dt);

    if (this.mixer && this.usingGlb) {
      this.mixer.update(dt);
      this.applyHeadLife(dt); // 必须在 mixer 之后：mixer 每帧重写骨骼，叠加不会累积
      return;
    }
    if (this.usingGlb && this.glbHolder) {
      this.updateStaticAct(dt);
      return;
    }
    this.applyJointTargets(false, dt);
  }

  /**
   * 「喂」的演出接管：让妈妈手里的东西真的在她手上。
   *
   * 道具（果盘 / 药勺）的初始位置在 storyData.js 里，位置就是"妈妈手边"的读感位；
   * 这里每帧把道具吸附到妈妈的手边 —— 她前倾、转身时，道具跟着一起动。
   * 一旦玩法层接管了道具（推开果盘 / 收回果盘），距离会偏离初始位，这里自动放手，
   * 不和 24 小时状态机抢同一个 transform。
   */
  applyCarrySpot() {
    if (this.action !== 'lean_feed' || !this.world?.props) return;
    const id = this.carryPropId();
    const spot = id ? MOM_CARRY_SPOTS[id] : null;
    if (!spot) return;
    // 药瓶红字提前亮出来：告诉玩家"先看清这是什么药"。
    // 否则第一次点药勺就是吞药 —— 玩家连一次"我不要"的机会都没有。
    if (spot.id === 'pill_spoon') this.world.setMedLabelVisible?.(true);
    const prop = this.world.props.get(spot.id);
    if (!prop || !prop.holder.visible) return;
    // 放手时机由妈妈的 action 决定：她一转姿态（推开果盘 / 扑过来抱住），
    // 道具就交还给玩法层去 damp —— 这里不再用位置距离判断（吸附本身就会让位置偏离）。
    this.targetPos.set(spot.x, 0, spot.z);
    const hand = this.group.localToWorld(MOM_HAND_OFFSET.clone());
    prop.holder.position.copy(hand);
  }

  /** 当前时段该由妈妈"端着"的是哪个道具（果盘优先，其次药勺） */
  carryPropId() {
    const props = this.world?.props;
    if (!props) return null;
    if (props.get('fruit_tray')?.holder?.visible) return 'fruit_tray';
    if (props.get('pill_spoon')?.holder?.visible) return 'pill_spoon';
    return null;
  }

  /**
   * 破晓结局：妈妈侧身面向镜头。
   * 原流程让她面朝萌萌，镜头里只剩后脑和辫子 —— 观众看不到她的脸。
   * 这里把朝向转 70°，既保留"她在看孩子"的侧身读法，也把脸露给镜头。
   */
  applyDawnPose() {
    if (!this.dawnMode) return;
    if (this.action === 'panic_hug') this.action = 'dawn_hug';
    this.turnOffset = 62 * DEG; // 从「面向萌萌」再转 62° → 正脸转向镜头（-95 是反方向）
    this.targetYaw = (this.baseYaw ?? 0) + this.turnOffset;
    // 站位也挪一下：白瓷小杯停在白色床单前几乎看不见，
    // 挪到妈妈深色衣服前才认得出来 —— "妈妈把水杯轻轻翻了过来"这句才成立。
    this.targetPos.set(1.35, 0, 0.45);
  }

  /**
   * 头颈微动：让雕刻死的脸「别像蜡像」。
   *
   * 偏移施加在颈骨上方的支点上，绝不改动画骨骼：
   * three.js 的 PropertyMixer.apply 只在动画累积值与上一帧不同才写回骨骼
   * （node_modules/three/src/animation/PropertyMixer.js:231-242），
   * 直接改动画骨骼会让偏移被保留并逐帧累积，头会被拧到背面。
   * 只读相机位置算视线方向，不碰 camera.position。
   */
  applyHeadLife(dt) {
    const b = this.lifeBones;
    if (!b || !this.camera) return;
    const { head, pivot } = b;
    const t = (this.lifeT += dt);

    // 先把支点归零再量脸朝向：否则「被自己转开的角度」会反馈进下一次计算
    pivot.rotation.set(0, 0, 0);
    pivot.updateWorldMatrix(true, true);
    this.camera.getWorldPosition(_lifeCam);
    const toCam = _lifeToCam.setFromMatrixPosition(head.matrixWorld).sub(_lifeCam).negate().normalize();
    const face = _lifeFace.set(0, 0, 1).transformDirection(head.matrixWorld);

    // ---- ① 脸从镜头转开（在水平面里算，绕世界 +Y）----
    const faceH = _lifeA.set(face.x, 0, face.z);
    const camH = _lifeB.set(toCam.x, 0, toCam.z);
    let sep = 0;
    if (faceH.lengthSq() > 1e-6 && camH.lengthSq() > 1e-6) {
      faceH.normalize();
      camH.normalize();
      sep = Math.acos(THREE.MathUtils.clamp(faceH.dot(camH), -1, 1));
      const probe = 0.12;
      _lifeC.copy(faceH).applyAxisAngle(_worldUp, probe);
      const dPos = _lifeC.dot(camH);
      _lifeC.copy(faceH).applyAxisAngle(_worldUp, -probe);
      const dNeg = _lifeC.dot(camH);
      if (this.lifeSide === 0) this.lifeSide = dPos < dNeg ? 1 : -1;
      else {
        // 只有明显更该往另一边时才换边（滞回：相机在正前方时不来回抖）
        const mine = this.lifeSide > 0 ? dPos : dNeg;
        const other = this.lifeSide > 0 ? dNeg : dPos;
        if (other < mine - 0.06) this.lifeSide = -this.lifeSide;
      }
    }

    // 相机在正上 / 正下方（破晓俯拍）或情绪高点时减弱，保住「她在看孩子」
    const flat = THREE.MathUtils.clamp(1 - Math.abs(toCam.y) * 0.5, 0.5, 1);
    const beat = this.action === 'panic_hug' || this.action === 'dawn_hug' ? 0.45 : 1;
    const k = flat * beat * (this.dawnMode ? 0.5 : 1);
    const yawTarget =
      this.lifeSide *
      k *
      THREE.MathUtils.clamp(
        HEAD_LIFE.awayMin + sep * HEAD_LIFE.awayGain,
        HEAD_LIFE.awayMin,
        HEAD_LIFE.awayMax
      );
    // 本地 +X 轴正转 = 脸朝下（右手系，实测三轴正交且无镜像）
    const pitchTarget = k * HEAD_LIFE.down;

    // ---- ③ 活着的微动 ----
    const microYaw = Math.sin(t * 0.37) * 0.03 + Math.sin(t * 0.83 + 1.3) * 0.012;
    const microPitch = Math.sin(t * 1.35) * 0.012 + Math.sin(t * 0.53 + 0.6) * 0.014;
    const microRoll = Math.sin(t * 0.29 + 0.4) * 0.022 + Math.sin(t * 0.71 + 2.1) * 0.008;

    // 走神：每 2.6~4.2 秒换一个注视落点
    this.glanceT -= dt;
    if (this.glanceT <= 0) {
      this.glanceSeed = (this.glanceSeed * 16807) % 2147483647;
      const r1 = this.glanceSeed / 2147483647 - 0.5;
      this.glanceSeed = (this.glanceSeed * 16807) % 2147483647;
      const r2 = this.glanceSeed / 2147483647 - 0.5;
      this.glanceT = 2.4 + (r1 + 0.5) * 2.4;
      this.glanceYaw = r1 * 0.16;
      this.glancePitch = r2 * 0.08;
    }

    this.lifeYaw = damp(this.lifeYaw, yawTarget + microYaw + this.glanceYaw, HEAD_LIFE.lambda, dt);
    this.lifePitch = damp(this.lifePitch, pitchTarget + microPitch + this.glancePitch, HEAD_LIFE.lambda, dt);
    this.lifeRoll = damp(this.lifeRoll, HEAD_LIFE.tilt * k + microRoll, HEAD_LIFE.lambda, dt);

    // 偏移在世界空间里算好，再换算进支点父骨骼的坐标系：
    // 不依赖任何骨骼的本地轴约定（颈骨父级的轴系和头骨并不一致）。
    const parent = pivot.parent;
    parent.getWorldQuaternion(_lifePQ);
    // ① yaw：绕世界 +Y；② pitch：绕「转开后的右轴」= up × face，正转 = 脸朝下；③ roll：绕脸朝向
    _lifeC.copy(face).applyAxisAngle(_worldUp, this.lifeYaw).normalize();
    _lifeX.crossVectors(_worldUp, _lifeC).normalize();
    _lifeQ.setFromAxisAngle(_worldUp, this.lifeYaw);
    _lifeQ2.setFromAxisAngle(_lifeX, this.lifePitch);
    _lifeQ.multiply(_lifeQ2);
    _lifeQ2.setFromAxisAngle(_lifeC, this.lifeRoll);
    _lifeQ.multiply(_lifeQ2);
    // 绝对赋值（不是 multiply）：支点没有动画轨道，不会累积
    pivot.quaternion.copy(_lifePQ).invert().multiply(_lifeQ).multiply(_lifePQ);
  }

  /**
   * 静态精模（无骨骼动画）也能演：靠整体的倾身、呼吸起伏、转身与位置移动表达情绪。
   */
  updateStaticAct(dt) {
    const t = this.actionTime;
    let lean = -0.04;
    let bob = 0;
    let tilt = 0;
    if (this.action === 'idle_tired') {
      lean = -0.07; // 熬夜：含胸低头（负值才是前倾，正值是后仰）
      bob = Math.sin(t * 1.0) * 0.008; // 熬夜：呼吸又慢又浅
      tilt = 0.03;
    } else if (this.action === 'lean_feed') {
      lean = -0.2; // 前倾递出果盘
      bob = Math.sin(t * 1.6) * 0.006;
    } else if (this.action === 'turn_phone') {
      lean = -0.02;
      bob = Math.sin(t * 1.2) * 0.005;
    } else if (this.action === 'panic_hug') {
      lean = -0.3; // 猛然扑近并俯身
      bob = Math.sin(t * 2.4) * 0.014;
    } else if (this.action === 'dawn_hug') {
      // 破晓镜头是从上方俯视：妈妈必须抬起脸才能被看见（俯身只会露出头顶）
      lean = 0.2;
      bob = Math.sin(t * 0.8) * 0.009;
      tilt = 0.02;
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
    } else if (this.action === 'dawn_hug') {
      torsoX = -0.16; // 破晓：微微后仰，把脸抬给俯视的镜头
      headX = -0.14;
      shLX = -0.62;
      shRX = -0.62;
      shLZ = 0.2;
      shRZ = -0.2;
      elLX = -0.34;
      elRX = -0.34;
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

/**
 * 动画槽位关键词（与 scripts/sync-models.mjs 的 SLOT_KEYWORDS 保持一致）：
 *   idle_tired ← idle / stand / breath / tired
 *   lean_feed  ← feed / offer / fruit / give
 *   turn_phone ← phone / call / talk
 *   panic_hug  ← panic / hug / alarm / surprised
 * dawn_hug 没有专属片段时自动回退到 idle_tired（破晓用「静静站着看孩子」演）。
 */
const SLOT_KEYWORDS = {
  idle_tired: ['idle', 'stand', 'breath', 'tired'],
  lean_feed: ['feed', 'offer', 'fruit', 'give'],
  turn_phone: ['phone', 'call', 'talk'],
  panic_hug: ['panic', 'hug', 'alarm', 'surprised'],
};

/** 槽位回退链：破晓没有专属动作时用待机演 */
const SLOT_FALLBACK = { dawn_hug: 'idle_tired' };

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
  // 回退链（dawn_hug → idle_tired）
  for (const [slot, fallback] of Object.entries(SLOT_FALLBACK)) {
    if (!out[slot] && out[fallback]) out[slot] = out[fallback];
  }
  return out;
}

/**
 * 找右手骨骼：果盘 / 药勺 / 手机的挂点都靠它。
 * 兼容 RightHand / Hand_R / mixamorigRightHand 等常见导出命名。
 */
function findHandBone(root) {
  let found = null;
  root?.traverse?.((o) => {
    if (found || !o.isBone) return;
    const n = (o.name || '').toLowerCase();
    if (/right.?hand|hand_?r$|rhand/.test(n)) found = o;
  });
  return found;
}

/** 骨架里是否存在同名节点（跨文件动画片段靠节点名绑定，名字对不上就整段丢弃） */
function hasNodeNamed(root, name) {
  if (!root || !name) return false;
  let hit = false;
  root.traverse((o) => {
    if (!hit && o.name === name) hit = true;
  });
  return hit;
}

/** 只保留能绑到主模型骨架上的轨道，避免 three 报「找不到节点」的告警 */
function filterClipToNodes(clip, root) {
  if (!clip) return null;
  if (!root) return clip;
  const tracks = clip.tracks.filter((t) => hasNodeNamed(root, t.name.split('.')[0]));
  if (!tracks.length) return null;
  if (tracks.length === clip.tracks.length) return clip;
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

/** 外部动作 GLB 的网格用完即弃：主模型才是唯一渲染网格 */
function disposeGltfScene(scene) {
  scene?.traverse?.((o) => {
    if (!o.isMesh) return;
    o.geometry?.dispose?.();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    mats.forEach((m) => m?.dispose?.());
  });
}

/**
 * 极简迷你手机（暗灰机身 + 微亮小屏）：
 *   turn_phone 期间挂到右手骨骼（无骨骼时兜底贴右耳），离开该动作立即隐藏。
 *   它是妈妈的随身小物，不进 pickRoot —— 永远抢不到玩家的点击。
 */
function buildPhoneProp() {
  const group = new THREE.Group();
  group.name = 'phoneProp';
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.068, 0.135, 0.009),
    mat(0x2b2f36, 0.5, 0.35)
  );
  body.castShadow = true;
  group.add(body);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.056, 0.112),
    new THREE.MeshBasicMaterial({ color: 0x9fd4ff, toneMapped: false })
  );
  screen.position.z = 0.0055;
  screen.name = 'phoneScreen';
  group.add(screen);
  return group;
}


/**
 * 萌萌（3 岁）：只在 06:00 破晓高光出场。
 *
 * 资产是静态精模（无骨骼、无动画片段），所以用「整体呼吸起伏 + 头部轻摆」兜底，
 * 保证站定不动时也有柔和的生命感，不会像一块贴图一样僵死。
 */
class GirlController {
  constructor({ world }) {
    this.group = new THREE.Group();
    this.group.name = 'girl';
    this.group.visible = false;
    const anchor = world?.characterAnchor ?? world?.group ?? null;
    anchor?.add?.(this.group);

    // 病床靠枕处：床垫面 0.68m，3 岁小朋友正好站在床尾靠枕的一侧
    this.home = new THREE.Vector3(-0.26, 0.68, 0.62);
    this.group.position.copy(this.home);
    this.targetPos = this.home.clone();
    this.targetYaw = Math.PI * 0.5; // 初始朝 +X（床的右侧，等妈妈走近再转向她）
    this.actionTime = 0;
    this.usingGlb = false;
    this.glbHolder = null;

    this.loadGlb();
  }

  /** GLB 精模：身高归一化到 0.95m，底面贴到床垫面 */
  loadGlb() {
    const cfg = modelConfig('girl');
    if (!cfg?.path) return;
    loadGlb(
      gltfLoader,
      cfg.path,
      (gltf) => {
        const root = gltf.scene;

        // ① 朝向放在未缩放的 pivot 上，与缩放互不干扰
        const pivot = new THREE.Group();
        pivot.rotation.y = THREE.MathUtils.degToRad(cfg.rotationY ?? 0);
        pivot.add(root);
        pivot.updateMatrixWorld(true);

        // ② 身高归一化到 0.95m
        const box = new THREE.Box3().setFromObject(pivot);
        const size = box.getSize(new THREE.Vector3());
        const scale = (cfg.targetHeightM ?? 0.95) / (size.y || 1);
        const scaled = new THREE.Group();
        scaled.scale.setScalar(scale);
        scaled.add(pivot);
        scaled.updateMatrixWorld(true);

        // ③ 水平居中 + 底面贴到 y = 0
        const scaledBox = new THREE.Box3().setFromObject(scaled);
        const center = scaledBox.getCenter(new THREE.Vector3());
        scaled.position.set(-center.x, -scaledBox.min.y, -center.z);

        const holder = new THREE.Group();
        holder.add(scaled);
        holder.traverse((o) => {
          if (!o.isMesh) return;
          o.castShadow = true;
          o.receiveShadow = true;
          if (!o.material) return;
          const fix = (m) => {
            if (!m) return;
            if (Array.isArray(m)) m.forEach(fix);
            else if (m.side !== THREE.DoubleSide) {
              m.side = THREE.DoubleSide;
              m.needsUpdate = true;
            }
          };
          fix(o.material);
        });
        // 材质美颜清洗：萌萌同理（哑光 + 无 AO 黑斑 + 暖肤色提亮）
        cleanCharacterMaterials(holder, cfg.material);

        this.group.add(holder);
        this.glbHolder = holder;
        this.usingGlb = true;
      },
      (err) => {
        console.info('[characters] 萌萌 GLB 未就绪，跳过出场：', err?.message ?? err);
      }
    );
  }

  /** 站到世界坐标 */
  moveTo(x, y, z) {
    this.targetPos.set(x, y, z);
  }

  /** 面向某个世界坐标（模型正面朝 +Z） */
  faceTo(target) {
    const dir = target.clone().sub(this.group.position);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    this.targetYaw = Math.atan2(dir.x, dir.z);
  }

  show() {
    this.group.visible = true;
  }

  hide() {
    this.group.visible = false;
  }

  /** 整局重玩：隐藏并复位 */
  reset() {
    this.group.position.copy(this.home);
    this.targetPos.copy(this.home);
    this.targetYaw = Math.PI * 0.5;
    this.actionTime = 0;
    this.hide();
  }

  update(dt) {
    this.actionTime += dt;
    dampVec3(this.group.position, this.targetPos, 4, dt);
    this.group.rotation.y = damp(this.group.rotation.y, this.targetYaw, 4, dt);

    // 静态精模兜底演出：慢呼吸 + 轻微探头
    if (!this.glbHolder) return;
    const t = this.actionTime;
    const breath = Math.sin(t * 1.5) * 0.006;
    this.glbHolder.position.y = damp(this.glbHolder.position.y, breath, 6, dt);
    this.glbHolder.rotation.x = damp(this.glbHolder.rotation.x, 0.02 + Math.sin(t * 0.9) * 0.015, 6, dt);
  }
}

// ------------------------------------------------------------ 对外接口
/**
 * 角色演出层统一入口。
 *   hands：第一人称幼童小胖手（idle / reachMugFail / pressBell / pushAway / slapRail / smashMug）
 *   mom  ：陪护妈妈（show / hide / setAction / turnAway / faceFront / moveTo）
 */
export function createCharacters({ scene, playerRig, world, camera }) {
  const anchor = world?.characterAnchor ?? null;
  const hands = new PlayerHandsController({ playerRig, camera, world });
  const mom = new MomController({ world, camera });
  const girl = new GirlController({ world });

  function update(dt) {
    const step = Math.min(dt, 0.05);
    hands.update(step, playerRig);
    mom.update(step);
    girl.update(step);
  }

  /** 单个危机重试 / 整局重开：位置、朝向、动画混合、小手状态全部干净归位 */
  function reset() {
    hands.reset();
    mom.reset();
    girl.reset();
  }

  return {
    hands,
    mom,
    girl,
    anchor,
    update,
    reset,
    /** 妈妈的可见性（08:00 独处时隐藏） */
    setMomVisible: (v) => (v ? mom.show() : mom.hide()),
    /** 萌萌只在 06:00 破晓出场，其余时段严格隐藏（避免相机穿模） */
    setGirlVisible: (v) => {
      mom.dawnMode = !!v; // 破晓：妈妈改用侧身面向镜头的姿态
      return v ? girl.show() : girl.hide();
    },
    /** 第一人称双手显隐（第三人称机位时隐藏） */
    setHandsVisible: (v) => hands.setVisible(v),
  };
}
