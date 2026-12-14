/**
 * 3D 模型统一配置表（Single Source of Truth）。
 *
 * 所有 GLB 的路径、目标米制尺寸、贴地方式、朝向微调、位置微调都在这里集中定义。
 * roomBuilder.js（家具 / 道具）与 characters.js（角色）都只从这里取参数，
 * 剧情层 storyData.js 只保留玩法语义（位置、标签、显隐），不再出现 glbPath / glbFit 等字段。
 *
 * 字段说明：
 *   path        GLB 相对路径（public/models/ 下）
 *   fit         缩放模式：
 *                 'height'  按目标高度等比缩放（默认）
 *                 'width'   按目标宽度等比缩放
 *                 'max'     按最长边等比缩放（扁平物：果盘 / 碎片 / 药勺）
 *                 'stretch' 非等比铺满 size（家具专用：必须保住床头柜顶面高度等基准）
 *   size        目标包围盒（米）[宽, 高, 深]；stretch 时是三轴分别拉伸的目标
 *   targetHeightM 便捷写法：给出高度目标（与 size[1] 二选一）
 *   rotationY   绕 Y 轴朝向修正（度）
 *   offset      位置微调（米）[x, y, z]，在玩法位之上叠加
 *   groundToY   贴地对齐：模型底面贴到 holder 的哪条基线（'base' = 底面本身，'center' = 几何中心）
 *   decalOffset 贴花 / 刻字的局部偏移（碎片杯底用）
 *   doubleSide  AI 生成模型绕序不统一，统一双面渲染，保证射线能命中、正面不出现黑面
 *   proxy       透明拾取代理：true = 按模型实际尺寸加一个隐形盒，让点击判定比白盒更稳
 */

export const MODEL_CONFIG = {
  // ---------------------------------------------------------------- 家具
  hospital_bed: {
    path: '/models/hospital_bed.glb',
    fit: 'stretch',
    // 病床：非等比铺满，保证床垫面与床头板高度这两个道具摆位基准不漂移
    size: [1.05, 1.15, 2.0],
    rotationY: -90,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
  },
  bedrail: {
    path: '/models/bedrail.glb',
    // 护栏：原来按 height 等比缩放导致 Z 向跨距只有 0.716m（< 玩法要求的 1.08m），
    // 现在按目标包围盒拉伸，Z 向跨距精确回到 1.08m，X 向压到 0.06m 不挡床头柜
    fit: 'stretch',
    size: [0.06, 0.38, 1.08],
    rotationY: 90,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
  },
  nightstand: {
    path: '/models/nightstand.glb',
    // 床头柜：按高度等比缩放会得到 0.571m 宽的笨重柜子（挤到护栏边上）；
    // 改为轻度拉伸到 0.40 × 0.72 × 0.44m，比例接近模型本身的方正轮廓，
    // 且右缘离护栏（0.57m）还有 0.17m，彻底不与病床 / 护栏重叠
    fit: 'stretch',
    size: [0.46, 0.72, 0.48],
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
  },

  // ---------------------------------------------------------------- 核心道具
  call_bell: {
    path: '/models/call_bell.glb',
    fit: 'height',
    targetHeightM: 0.05,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  bear_mug: {
    path: '/models/bear_mug.glb',
    // 水杯：改为按水平最大宽度约束（目标宽 0.095m），避免缩成宽大像碗的矮胖杯
    fit: 'width',
    size: [0.095, 0.095, 0.095],
    rotationY: -71,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  mug_shards: {
    path: '/models/mug_shards.glb',
    fit: 'max',
    targetHeightM: 0.3,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
    decalOffset: [0, 0],
    // 杯底刻字朝向：正对破晓结尾的第三人称机位（相机在 +X/+Z 角落俯视）
    decalRotation: 0.36,
    // 刻字圆盘半径（米）：碎片堆上的那四个字必须读得出来
    decalRadius: 0.09,
  },
  fruit_tray: {
    path: '/models/fruit_tray.glb',
    fit: 'max',
    targetHeightM: 0.34,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  med_bottle: {
    path: '/models/med_bottle.glb',
    fit: 'height',
    targetHeightM: 0.1,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  pill_spoon: {
    path: '/models/pill_spoon.glb',
    fit: 'max',
    targetHeightM: 0.16,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  hourglass: {
    path: '/models/hourglass.glb',
    // 死亡结局的沙漏：按高度等比缩放，挂在相机下浮在眼前（见 src/world/hourglass.js）
    fit: 'height',
    targetHeightM: 0.2,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'center',
    doubleSide: true,
  },

  // ---------------------------------------------------------------- 果盘子项
  fruit_watermelon: {
    path: '/models/fruit_watermelon.glb',
    fit: 'height',
    targetHeightM: 0.09,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  fruit_grape: {
    path: '/models/fruit_grape.glb',
    fit: 'height',
    targetHeightM: 0.05,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },
  fruit_mango: {
    path: '/models/fruit_mango.glb',
    fit: 'height',
    targetHeightM: 0.04,
    rotationY: 0,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    proxy: true,
  },

  // ---------------------------------------------------------------- 角色
  mom: {
    path: '/models/mom.glb',
    fit: 'height',
    targetHeightM: 1.75,
    rotationY: 180, // v2fun 导出默认朝 +Z，转 180° 让妈妈正面朝病床
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    // 材质美颜清洗参数（characters.js 的 cleanCharacterMaterials 使用）
    material: {
      roughness: 0.88, // 哑光：去掉 AI 生硬油光
      emissive: 0x3a241b, // 暖肤色提亮：任何角度都不出黑脸
      emissiveIntensity: 0.04,
    },
  },
  girl: {
    path: '/models/girl.glb',
    fit: 'height',
    targetHeightM: 0.95, // 3 岁小朋友身高
    rotationY: 0, // 模型正面朝 +Z；运行时用 faceTo() 转向妈妈
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    material: {
      roughness: 0.88,
      emissive: 0x4a3228,
      emissiveIntensity: 0.22,
    },
  },
  toddler_hand_r: {
    path: '/models/toddler_hand_r.glb',
    fit: 'palm', // 特殊模式：按手掌可见跨度归一化到 palmSize
    palmSize: 0.075, // 3 岁幼儿的手掌约 8cm，别做成大人的大手
    // 朝向修正（欧拉 XYZ，度）：v2fun 导出的手是斜置的，绕 X 轴 -90° 把掌心摆正朝上
    rotation: [-90, 0, 0],
    rotationY: 0,
    // 绕手臂主轴的滚转角（度）：
    //   270 = 手背朝上、掌心朝下、拇指朝身体中线 —— 第一人称唯一正确的读法。
    //   0 会让手整个藏进袖筒、只露指尖，看上去像"左右手方向反了"（实测四档比对得出）。
    rollDeg: 270,
    offset: [0, 0, 0],
    groundToY: 'base',
    doubleSide: true,
    material: {
      roughness: 0.88,
      emissive: 0x4a3228,
      emissiveIntensity: 0.22,
    },
  },
  toddler_arm_r: {
    path: '/models/toddler_arm_r.glb',
    fit: 'palm',
    palmSize: 0.075,
    // 模型自带细前臂（Rodin 多视图图生 3D，幼童比例）。
    // 自带上臂 → 不塌陷前臂、不再补 sleeve，前臂就是模型的一部分。
    selfForearm: true,
    // 新写实手模自带完整前臂：整条保留，不再截断拼接运行时 sleeve。
    // 截断会在手腕处留下锯齿断口，且袖筒颜色与写实皮肤不一致。
    // 双手已固定在相机空间，不再随视角摆动，长前臂不会横进画面。
    forearmKeep: 0,
    // V2Fun 单图写实幼童手：五指完整分离，指节/手背结构自然。
    // 首轮标定按源模型就是右手处理；若游戏内拇指方向相反再改回 true。
    mirrorSource: false,
    // 半径启发式把更密的手端误判成肘端；显式翻转后手掌区/截断方向一起重算。
    flipAxis: true,
    // 分箱实测：前臂占全长前半段，手腕约在 50% 处，手掌/手指占 0.5→1.0。
    handFraction: 0.5,
    rotation: [-90, 0, 0],
    rotationY: 0,
    // 四档实拍对比（?handroll=0/90/180/270）标定：
    //   90  = 手背朝上、五指全部展开可见、拇指朝身体中线 —— 唯一正确的一档
    //   0   = 只看到手的侧缘，拇指不可见
    //   180 = 掌心朝上
    //   270 = 手腕翻转、手指外撇
    rollDeg: 90,
    offset: [0, 0, 0],
    groundToY: 'base',
    // 单面：双面渲染会把模型内部背面层画穿皮肤，形成暗红斑点（已实拍对照）。
    doubleSide: false,
    material: {
      // V2Fun 模型自带写实肤色贴图；主色只做极轻压暖，避免病房强光把浅肤色冲白，
      // 也避免压过头变成橙褐色（0xe2b7a1 实测明显偏深）。
      color: 0xf5dccf,
      roughness: 0.88,
      emissive: 0x4a3228,
      emissiveIntensity: 0.12,
    },
  },
};

/** 取配置；未登记的资产返回 null（调用方自行处理，绝不抛错） */
export function modelConfig(key) {
  return MODEL_CONFIG[key] ?? null;
}

/** 配置里的目标高度（米）：size[1] 优先，其次 targetHeightM */
export function targetHeightOf(cfg) {
  if (!cfg) return null;
  if (cfg.size) return cfg.size[1];
  return cfg.targetHeightM ?? null;
}
