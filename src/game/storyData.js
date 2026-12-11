/**
 * 《心房：24小时自救》剧情与关卡配置。
 * 单位严格为米（1 单位 = 1 米）；相机永远只看 -Z 方向为“正前方”。
 */

/** 玩家坐姿机位：病床靠枕前，3 岁坐姿眼高 = 床垫面 0.68m + 0.40m */
export const PLAYER = {
  position: [0, 1.08, 0.45],
  yawLimitDeg: 105, // 水平转头 [-105°, +105°]
  pitchMinDeg: -65, // 俯 [-65°, +45°]
  pitchMaxDeg: 45,
  defaultPitchDeg: -14,
};

/** 病房净尺寸：4.4m 宽 × 4.2m 深 × 2.8m 高；病窗在正前方 z = -1.9m */
export const ROOM = { width: 4.4, depth: 4.2, height: 2.8, windowZ: -1.9 };

/** 病床：中心 (0, 0, -0.10)，1.05m × 2.00m，床垫顶面 y = 0.68m，床头板顶 y = 1.15m */
export const BED = {
  center: [0, 0, -0.1],
  width: 1.05,
  length: 2.0,
  mattressTop: 0.68,
  headTop: 1.15,
  // GLB 床体不含护栏。模型长轴在 X，场景床长沿 Z，故转 -90°（床头朝 +Z 的床头墙）；
  // 非等比铺满设计尺寸：模型偏短胖，等比缩放会让床垫面掉到 0.57m，摆在其上的果盘 / 药勺 / 呼叫铃全部悬空
  glbPath: '/models/hospital_bed.glb',
  glbRotYDeg: -90,
  glbFit: 'stretch',
};

/** 右侧金属护栏：x = 0.54m，拉起 y = 0.94m / 放下 y = 0.42m */
export const BEDRAIL = {
  x: 0.54,
  upY: 0.94,
  downY: 0.42,
  zMin: -1.0,
  zMax: 0.08,
  // 独立护栏资产。按高度等比缩放：模型比占位体细长，按长度缩会顶到玩家视线以上、挡住床头柜上的道具
  glbPath: '/models/bedrail.glb',
  glbRotYDeg: 90,
  glbFit: 'height',
};

/** 右侧床头柜：中心 (0.94, 0, 0.12)，顶面高 0.72m */
export const CABINET = {
  position: [0.94, 0, 0.12],
  size: [0.36, 0.72, 0.4],
  // 必须按高度缩放：顶面 0.72m 上摆着水杯与药瓶，缩矮了道具会悬空
  glbPath: '/models/nightstand.glb',
  glbRotYDeg: 0,
  glbFit: 'height',
};

/**
 * 场景级美术资源入口。
 *   wallTexture：2D 墙面贴图（public/textures/ 下），加载失败自动回退纯色墙面；
 *   其余家具 / 道具的 GLB 入口见 BED / BEDRAIL / CABINET / PROPS / FRUIT_ITEMS 的 glbPath。
 */
export const ART = {
  wallTexture: '/textures/ward_wall.png',
};

/**
 * 核心道具组。glbPath 指向 public/models/ 下的压缩模型，通过 roomBuilder.loadFittedModel 热替换占位体。
 * 可选字段：
 *   glbFit      'height'（默认，按 size[1] 缩放）| 'max'（按最长边缩放，扁平物用）
 *   glbFitSize  覆盖缩放目标尺寸（米）
 *   glbRotYDeg  绕 Y 轴旋转（度）
 * anchor: 'base' = position 为底面中心；'center' = position 为几何中心。
 */
export const PROPS = {
  call_bell: {
    glbPath: '/models/call_bell.glb',
    position: [0.48, 0.84, 0.34],
    anchor: 'center',
    size: [0.07, 0.05, 0.07],
    label: '红色呼叫铃',
  },
  bear_mug: {
    glbPath: '/models/bear_mug.glb',
    glbFitSize: 0.095, // 模型带把手，按 0.11m 高缩放会宽到 15cm
    glbRotYDeg: -71, // 小熊图案转向坐在床上的玩家
    position: [0.9, 0.72, 0.14],
    anchor: 'base',
    size: [0.08, 0.11, 0.08],
    text: '要好好的',
    label: '小熊陶瓷水杯',
  },
  mug_shards: {
    glbPath: '/models/mug_shards.glb',
    glbFit: 'max', // 扁平物按高度缩会缩成一小团
    // 床头柜按高度缩放后比占位体宽（0.57 × 0.56m），碎片要落在柜子前方的空地上
    position: [0.95, 0.01, -0.45],
    anchor: 'center',
    size: [0.3, 0.02, 0.26],
    text: '要好好的',
    label: '水杯碎片（杯底朝上）',
  },
  fruit_tray: {
    glbPath: '/models/fruit_tray.glb',
    glbFit: 'max',
    position: [0.02, 0.86, -0.02],
    anchor: 'center',
    size: [0.34, 0.1, 0.34],
    label: '妈妈递来的果盘',
  },
  med_bottle: {
    glbPath: '/models/med_bottle.glb',
    position: [0.8, 0.72, -0.02],
    anchor: 'base',
    size: [0.06, 0.1, 0.06],
    text: '成人降压药',
    label: '床头柜上的药瓶',
  },
  pill_spoon: {
    glbPath: '/models/pill_spoon.glb',
    glbFit: 'max',
    position: [0.12, 0.92, 0.02],
    anchor: 'center',
    size: [0.05, 0.03, 0.16],
    label: '递到嘴边的药勺',
  },
};

/** 果盘子项：offset = [x, 距盘面高度, z]（相对果盘中心），同样支持 glbPath */
export const FRUIT_ITEMS = {
  fruit_watermelon: {
    glbPath: '/models/fruit_watermelon.glb',
    offset: [-0.07, 0, -0.02],
    size: [0.14, 0.09, 0.06],
    label: '切得极大的带籽西瓜块',
  },
  fruit_grape: {
    glbPath: '/models/fruit_grape.glb',
    offset: [0.03, 0, 0.05],
    size: [0.05, 0.05, 0.05],
    label: '饱满紫红色整颗大葡萄',
  },
  fruit_mango: {
    glbPath: '/models/fruit_mango.glb',
    offset: [0.085, 0, -0.045],
    size: [0.07, 0.04, 0.056],
    label: '明黄色芒果块',
  },
  push_away_zone: {
    glbPath: null,
    offset: [0, 0, 0.155],
    size: [0.2, 0.01, 0.07],
    label: '推开果盘（拒绝）',
  },
};

/** 四个时段的剧情文案、道具显隐与护栏状态 */
export const STORY = {
  '08:00': {
    label: '清晨 · 高烧刚醒',
    railUp: false,
    visible: ['call_bell', 'bear_mug'],
    hidden: ['mug_shards', 'fruit_tray', 'med_bottle', 'pill_spoon'],
    subtitle: '高烧刚醒，嗓子像吞了刀片一样渴。床头柜上有半杯水……',
    fallLine: '你探出身体去够水杯——头重脚轻，整个人翻向床外……',
    nurseLine: '护士听见铃声立刻赶来，拉起了护栏，小心翼翼喂你喝了温水。',
    /** 安全过关转场前 1.5 秒的微回响（极淡小字，不说教） */
    echo: '护栏落锁的咔哒声，原来能挡住一整场意外。',
    /** 死亡结算：上层冷峻真相 + 下层家常唠叨 */
    death: {
      title: '【坠床，抢救无效】',
      text: '你忘了，自己现在只有 3 岁。',
      nag: '“哪怕就转身倒杯水，先把护栏拉上啊！”',
      retry: '重新醒来 · 08:00',
    },
  },
  '10:00': {
    label: '上午 · 妈妈喂水果',
    railUp: true,
    visible: ['fruit_tray'],
    hidden: ['mug_shards', 'med_bottle', 'pill_spoon'],
    subtitle: '妈妈端来果盘：“萌萌醒啦，来，吃点水果。”',
    pushLine: '你摇着头把大块西瓜、整颗葡萄和芒果都推开了。妈妈愣了一下，立刻明白过来去切小丁了。',
    /** 误食后按水果区分险情：卡住气管 / 急性喉头水肿（点中果盘本体时走 default） */
    chokeLines: {
      fruit_watermelon: '你咽下的一瞬间——大块西瓜卡住了气管，发不出一点声音，而妈妈恰好转身去接电话了！',
      fruit_grape: '你咽下的一瞬间——整颗葡萄滑进气管，发不出一点声音，而妈妈恰好转身去接电话了！',
      fruit_mango: '你咽下的一瞬间——芒果引发急性喉头水肿，发不出一点声音，而妈妈恰好转身去接电话了！',
      default: '你咽下的一瞬间——发不出一点声音，而妈妈恰好转身去接电话了！',
    },
    chokeAction: '你双手乱抓，只能拼命拍向身旁的金属护栏——',
    chokePrompt: '无法发声！连续点击【金属护栏】制造巨响唤回妈妈',
    rescueLines: {
      fruit_mango: '妈妈猛然回头，抱起你冲进抢救室——抗过敏药用上，你又能呼吸了。',
      default: '妈妈猛然回头，一把抱起你拍出卡住的水果——你又能呼吸了。',
    },
    echo: '少走的那一步弯路，往往藏在多问的那一句里。',
    death: {
      title: '【气道异物窒息】',
      text: '亲人的温柔里，常藏着致命的尺寸。',
      nag: '“圆的水果一定要去籽切小块，别整颗往娃嘴里塞。”',
      retry: '重新醒来 · 10:00',
    },
    deathAllergy: {
      title: '【急性过敏窒息】',
      text: '大人眼里的日常美味，对幼童可能是突发险情。',
      nag: '“没吃过的芒果先尝一丁点，过敏起来太快了。”',
      retry: '重新醒来 · 10:00',
    },
  },
  '17:00': {
    label: '黄昏 · 极度疲惫',
    railUp: true,
    visible: ['bear_mug', 'med_bottle', 'pill_spoon'],
    hidden: ['mug_shards', 'fruit_tray'],
    subtitle: '傍晚，疲惫不堪的妈妈摸黑从床头柜倒出一粒白药片递到你嘴边……',
    verifyLine: '你眯起眼睛看清了瓶身红字——【成人降压药】。这绝不是给你吃的。',
    knockLine: '你一把打翻了药勺。妈妈惊醒，看着那瓶降压药，后怕得紧紧抱住了你。',
    swallowLine: '你乖乖吞下了药片……',
    poisonLine: '视野开始重影，耳膜里只剩尖锐的鸣响——',
    poisonPrompt: '血压骤降！无法发声！在昏迷前点击【小熊陶瓷水杯】砸向地板！',
    throwLine: '你用尽最后一点力气，把水杯推下床头柜——',
    smashLine: '清脆的碎裂声惊醒了昏沉的妈妈！她看见你脸色惨白和桌上的降压药，颤抖着按下急救铃……',
    echo: '清醒的那一秒，救回了一条命。',
    death: {
      title: '【误服成人降压药】',
      text: '疲惫看护下的静默危机，往往没有预警。',
      nag: '“再困也要开灯看清药瓶，大人的药和娃的别混着放。”',
      retry: '重新醒来 · 17:00',
    },
  },
  '06:00': {
    label: '破晓 · 你活下来了',
    railUp: true,
    visible: [],
    hidden: ['fruit_tray', 'med_bottle', 'pill_spoon'],
    subtitle: '天亮了。',
  },
};

/** 三个黄金危机的数值配置 */
export const CRISIS = {
  fall: { leanX: 0.28, tiltDeg: 16, duration: 0.26, floorEyeY: 0.3 },
  choke: { seconds: 7.0, railHits: 5 },
  poison: { delay: 2.5, seconds: 8.0 },
};

/**
 * 破晓结局展示用的三段结果标签（由 loop.js 按“最终走通的分支 + 该时段重启次数”拼装）。
 *   08:00：没摔过 = 一次避险；摔过 = 坠床重启 N 次
 *   10:00 / 17:00：主动识破 / 极限自救，重启过则追加“· 重启 N 次”
 */
export const CRISIS_LOG = {
  '08:00': { safe: '一次避险', fall: '坠床重启' },
  '10:00': { push: '主动识破', rescue: '拍栏死里逃生' },
  '17:00': { verify: '验药避险', smash: '砸杯惊醒妈妈' },
};

/** 开场与结局文案 */
export const ENDING = {
  title: '心房 · 24小时自救',
  subtitle: '越是熟悉安全的地方，越藏着大人看不见的险境。',
  start: '睁开眼 · 08:00',
  cupBrokenIntro: '妈妈把你轻轻抱到床沿。你的目光落在地板上那块没有碎掉的杯底……',
  cupIntactIntro: '晨光里，妈妈把床头柜上的小熊水杯轻轻翻了过来……',
  /**
   * 留白呼吸式逐句淡入（单位：秒）。
   * settle = 晨光照亮杯底刻字前的运镜落定时间；其余为“刻字亮起”之后的相对时刻。
   */
  beats: { settle: 1.6, line1: 0.8, line2: 2.4, line3: 4.2, footer: 5.5 },
  lines: {
    first: '杯底刻着四个字：要好好的。',
    retry: (n) =>
      `你重启了 ${n} 次，才护着这具 3 岁的身体活过 24 小时；而现实里，他们没有重来键。`,
    flawless:
      '你一步未错，护着这具 3 岁的身体活过了 24 小时——这背后，是不敢有半秒松懈的提心吊胆。',
    gold: '那些我们曾经嫌烦的唠叨，原来都是替脆弱生命写好的说明书。',
  },
  replay: '再走一遍这 24 小时',
};
