import * as THREE from 'three';
import { STORY, CRISIS, CRISIS_LOG, ENDING, PLAYER, PROPS, FRUIT_ITEMS } from './storyData.js';
import * as audio from '../core/audio.js';

/**
 * 《心房：24小时自救》玩法层 —— 24 小时危机状态机。
 *   intro → 08:00 危机一 → 10:00 危机二 → 17:00 危机三 → 06:00 破晓结局
 * 每个危机都有“主动识破”与“失误极限自救”双分支；死亡后可原地重玩当前时段。
 *
 * 铁律：
 *   - 全程不碰 camera.position，只改 playerRig（位移 / 倾斜 / 抬升）与 camera.fov；
 *   - 所有插值统一使用 THREE.MathUtils.damp(cur, target, lambda, Math.min(dt, 0.05))；
 *   - VR 防眩晕：坠床 = 短促重心失衡下坠 + 黑屏撞击，绝不翻滚或高速旋转；
 *   - 守住“认知杀”、清掉“操作杀”：陷阱误导感原样保留，只在濒死倒计时里给救命目标补微光与点击容错。
 */

const DEG = Math.PI / 180;
const BASE_FOV = 70;
const IDENTITY_QUAT = new THREE.Quaternion();
const damp = THREE.MathUtils.damp;

const PHASES = ['08:00', '10:00', '17:00'];

/** 濒死抢救期的微光引导参数（只影响“看得见、点得中”，不降低陷阱难度） */
const ASSIST = {
  rail: { color: 0xffdf9e, base: 0.16, pulse: 0.78, scaleX: 2.4, scaleY: 1.15, scaleZ: 1.12 },
  mug: { color: 0xfff0d2, base: 0.14, breathe: 0.2, halo: 0.38 },
};

function dampVec3(vec, target, lambda, dt) {
  vec.x = damp(vec.x, target.x, lambda, dt);
  vec.y = damp(vec.y, target.y, lambda, dt);
  vec.z = damp(vec.z, target.z, lambda, dt);
}

/**
 * 破晓（06:00）第三人称机位：斜后侧拉远并抬高，
 * 让妈妈、萌萌与杯底刻字同框，三者互不遮挡。
 * 只改 playerRig（位移 + FOV），绝不碰 camera.position。
 */
const DAWN_CAM = {
  // 机位放在床的右侧、齐床头高度：不会被床头板挡住，萌萌站在床边地面
  // （0.95m 的孩子若站在 0.83m 床垫上，头顶会高过妈妈，读感就错了）
  rig: new THREE.Vector3(1.85, 2.2, 1.15),
  push: new THREE.Vector3(1.8, 1.45, 1.1), // 从柜子右前方俯视，推进过程避开床、柜子和人物
  fov: 58,
  girl: new THREE.Vector3(0.78, 0, 0.62), // 萌萌：站在床尾开阔地（床体会挡住靠床一侧的人）
  girlHead: new THREE.Vector3(0.78, 0.95, 0.62), // 萌萌头顶（构图瞄点用）
};

const LABELS = {
  ...Object.fromEntries(Object.entries(PROPS).map(([id, p]) => [id, p.label])),
  ...Object.fromEntries(Object.entries(FRUIT_ITEMS).map(([id, p]) => [id, p.label])),
  bedrail: '金属护栏',
};

export function createGameLoop({ engine, world, ui, input, vfx: vfxArg, characters, hourglass: hourglassArg }) {
  const hourglass = hourglassArg ?? null; // 死亡结局的沙漏（模型缺席时静默降级）
  const { renderer, camera, playerRig } = engine;
  const chars = characters ?? null; // 角色演出层（妈妈 NPC + 第一人称幼童小手），缺省时全部静默跳过
  const vfx = vfxArg ?? engine.vfx; // 轻量特效层：贴脸生理罩 / 假体积光束 / 交互粒子
  const home = new THREE.Vector3(PLAYER.position[0], PLAYER.position[1], PLAYER.position[2]);
  const holder = (id) => world.props.get(id).holder;
  const tray = holder('fruit_tray');
  const spoon = holder('pill_spoon');
  const mug = holder('bear_mug');
  const trayHome = tray.position.clone();
  const spoonHome = spoon.position.clone();
  const mugHome = mug.position.clone();
  const shardPos = holder('mug_shards').position.clone();

  // 3D 发声坐标：呼叫铃 / 护栏撞击点 / 瓷片落点 / 妈妈站位
  const bellPos = new THREE.Vector3();
  const momPos = new THREE.Vector3();
  holder('call_bell').getWorldPosition(bellPos);
  if (chars?.mom?.group) chars.mom.group.getWorldPosition(momPos);
  else momPos.set(0.92, 1.2, -0.48);

  const state = {
    phase: 'intro',
    sub: 'idle', // idle | acting | falling | choke | poison | dead | ending
    time: 0,
    timers: [],
    // ---- 全流程统计：整局重玩时清零，单个危机原地重试时累加 ----
    totalRetries: 0,
    phaseRetries: { '08:00': 0, '10:00': 0, '17:00': 0 },
    outcomes: {}, // 10:00: push | rescue；17:00: verify | smash
    crisisLog: {}, // 破晓结局展示用的三段结果标签
    // ---- 玩法状态 ----
    cupBroken: false,
    medVerified: false,
    eatenFruit: null,
    railHits: 0,
    countdown: null,
    countdownTotal: 1,
    urgency: 0,
    beatTimer: 0,
    beatPulse: 0,
    glowRail: false,
    glowMug: false,
    vignette: 0,
    vignetteTarget: 0,
    vignetteColor: 0x201234, // 隧道暗角边缘色：窒息青紫 / 昏迷深黑灰
    fall: null,
    flight: null,
    rigTarget: null,
    tiltTarget: 0,
    trayTarget: null,
    spoonTarget: null,
    mugFlip: 0,
    mugFlipTarget: 0,
    mugQuat: null,
    mugPresent: null,
    fovTarget: BASE_FOV,
    aimPoint: null,
    aimBias: 0,
    debugFreeze: false, // 调参用：冻结玩法时间轴，便于稳定截取某一帧
  };

  // ------------------------------------------------------------ 濒死微光引导（运行时，不改场景结构）
  /**
   * 克隆目标材质后只改 emissive / emissiveIntensity：
   * 不污染共享材质，也不触碰 roomBuilder 的空间结构与资产锚点。
   * 透明拾取代理（userData.noShadow）不参与发光。
   */
  function createGlow(root) {
    let items = null;
    const collect = () => {
      if (items) return items;
      items = [];
      root.traverse((o) => {
        if (!o.isMesh || o.userData.noShadow) return;
        const m = o.material;
        if (!m || !m.emissive) return;
        o.material = m.clone();
        items.push({
          material: o.material,
          color: o.material.emissive.clone(),
          intensity: o.material.emissiveIntensity,
        });
      });
      return items;
    };
    const tint = new THREE.Color();
    return {
      /** intensity <= 0 时完全恢复原材质 */
      apply(color, intensity) {
        const list = collect();
        if (intensity <= 0) {
          for (const it of list) {
            it.material.emissive.copy(it.color);
            it.material.emissiveIntensity = it.intensity;
          }
          return;
        }
        tint.setHex(color);
        for (const it of list) {
          it.material.emissive.copy(tint);
          it.material.emissiveIntensity = intensity;
        }
      },
    };
  }

  const railGlow = createGlow(world.rail.group);
  const mugGlow = createGlow(mug);
  const railProxy = world.rail.group.children.find((o) => o.isMesh && o.userData.noShadow) ?? null;

  // 水杯轮廓微光：略大一圈的背面加色壳，只在血压骤降倒计时里透出（重影中也能看见轮廓）
  const mugHalo = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.046, 0.128, 32, 1, true),
    new THREE.MeshBasicMaterial({
      color: ASSIST.mug.color,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      depthWrite: false,
      toneMapped: false,
    })
  );
  mugHalo.visible = false;
  mugHalo.userData.noShadow = true;
  mug.add(mugHalo);

  /**
   * 果盘水果的拾取盒默认按 0.1m 最小尺寸放大且贴在盘面上，会互相遮挡
   * （小葡萄的盒子会盖住旁边的芒果，点芒果却判成葡萄）。
   * 这里只做运行时收紧：盒子贴合水果真实尺寸并抬到果体中心，保证“点哪个就是哪个”。
   * 不改果盘位置、不改认知陷阱。
   */
  function fitFruitProxies() {
    for (const [id, cfg] of Object.entries(FRUIT_ITEMS)) {
      if (id === 'push_away_zone') continue; // 推开区本身就是标签，没有代理盒
      const item = world.pickRoot.getObjectByName(id);
      const proxy = item?.children.find((o) => o.isMesh && o.userData.noShadow);
      const geo = proxy?.geometry?.parameters;
      if (!geo) continue;
      // 精模水果的代理盒已在 roomBuilder 里按真实尺寸收紧，这里不再二次缩放
      if (item.children.some((o) => o.userData?.modelSize)) continue;
      const [w, h, d] = cfg.size;
      const bw = w * 1.2;
      const bh = h * 1.3;
      const bd = d * 1.2;
      proxy.scale.set(Math.min(1, bw / geo.width), Math.min(1, bh / geo.height), Math.min(1, bd / geo.depth));
      proxy.position.y = bh / 2;
    }
  }

  /** 窒息倒计时：护栏自发光随心跳闪烁 + 点击判定盒加宽（连点 5 次手感干脆） */
  function setRailAssist(on) {
    state.glowRail = on;
    if (railProxy) {
      const s = on ? ASSIST.rail : { scaleX: 1, scaleY: 1, scaleZ: 1 };
      railProxy.scale.set(s.scaleX, s.scaleY, s.scaleZ);
    }
    if (!on) railGlow.apply(0, 0);
  }

  /** 血压骤降倒计时：小熊水杯透出暖白呼吸微光 */
  function setMugGlow(on) {
    state.glowMug = on;
    mugHalo.visible = on;
    if (!on) mugGlow.apply(0, 0);
  }

  // ------------------------------------------------------------ 调度
  function after(seconds, fn) {
    state.timers.push({ t: seconds, fn });
  }

  function runTimers(dt) {
    if (!state.timers.length) return;
    const due = [];
    for (const timer of state.timers) {
      timer.t -= dt;
      if (timer.t <= 0) due.push(timer);
    }
    if (!due.length) return;
    state.timers = state.timers.filter((timer) => timer.t > 0);
    due.forEach((timer) => timer.fn());
  }

  function clearTimers() {
    state.timers = [];
  }

  // ------------------------------------------------------------ 统计
  /** 某个时段安全过关时调用：按“最终走通的分支 + 该时段重启次数”拼出结果标签 */
  function logCrisis(phase) {
    const n = state.phaseRetries[phase];
    const cfg = CRISIS_LOG[phase];
    if (phase === '08:00') {
      state.crisisLog[phase] = n > 0 ? `${cfg.fall} ${n} 次` : cfg.safe;
      return;
    }
    let label = cfg[state.outcomes[phase]] ?? '';
    if (n > 0) label += ` · 重启 ${n} 次`;
    state.crisisLog[phase] = label;
  }

  function crisisBadges() {
    return PHASES.map((phase) => ({ time: phase, label: state.crisisLog[phase] ?? '—' }));
  }

  function aimAt(point) {
    const dx = point.x - playerRig.position.x;
    const dy = point.y - playerRig.position.y;
    const dz = point.z - playerRig.position.z;
    return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
  }

  /**
   * 让水杯杯底正对玩家、刻字保持正向的朝向。
   * 水杯局部坐标：杯底法线 = -Y，刻字右 = +X，刻字上 = +Z。
   */
  function presentQuaternion(position, eye) {
    const n = new THREE.Vector3().subVectors(eye, position).normalize(); // 杯底法线指向玩家
    const worldUp = new THREE.Vector3(0, 1, 0);
    const up = worldUp.clone().addScaledVector(n, -worldUp.dot(n)).normalize(); // 玩家视角的“上”
    const right = new THREE.Vector3().crossVectors(up, n); // 玩家视角的“右”
    const basis = new THREE.Matrix4().makeBasis(right, n.clone().negate(), up);
    return new THREE.Quaternion().setFromRotationMatrix(basis);
  }

  // ------------------------------------------------------------ 时段切换
  /** 把病房摆成某个时段的样子（道具显隐 / 护栏 / 灯光），不碰 UI 与视角 */
  function stageWorld(phase) {
    const cfg = STORY[phase];
    cfg.visible.forEach((id) => world.setPropVisible(id, true));
    cfg.hidden.forEach((id) => world.setPropVisible(id, false));
    ['fruit_tray', 'pill_spoon', 'bear_mug', 'mug_shards'].forEach((id) => world.resetProp(id));
    world.setBedrailUp(cfg.railUp);
    engine.setTimeLighting(phase);
  }

  /**
   * 四幕配乐流转：08:00 只有病房底噪（突出孤立感），10:00 轻底乐，
   * 17:00 低沉底音，06:00 淡入破晓钢琴。
   */
  function syncBgm(phase) {
    if (phase === '08:00') {
      audio.fadeOutBgm('bgm_day_soft', 1.2);
      audio.fadeOutBgm('bgm_dusk', 1.2);
      audio.fadeInAmbience('amb_ward', 2.0);
    } else if (phase === '10:00') {
      audio.fadeInBgm('bgm_day_soft', 2.5);
    } else if (phase === '17:00') {
      audio.fadeOutBgm('bgm_day_soft', 1.6);
      audio.fadeInBgm('bgm_dusk', 2.5);
    } else if (phase === '06:00') {
      audio.fadeOutBgm('bgm_dusk', 2.5);
      audio.fadeInBgm('bgm_dawn', 2.5);
    }
  }

  /**
   * 进入某个时段。keepView = true 时保留玩家当前视角
   * （开场环视到的画面直接延续到 08:00，不做视角跳变）。
   */
  function enterPhase(phase, { keepView = false } = {}) {
    const cfg = STORY[phase];
    clearTimers();
    state.phase = phase;
    state.sub = 'idle';
    state.countdown = null;
    state.vignetteTarget = 0;
    state.urgency = 0;
    state.railHits = 0;
    state.eatenFruit = null;
    state.fall = null;
    state.flight = null;
    state.rigTarget = null;
    state.tiltTarget = 0;
    state.trayTarget = null;
    state.spoonTarget = null;
    state.mugFlipTarget = 0;
    state.mugQuat = null;
    state.mugPresent = null;
    state.fovTarget = BASE_FOV;
    state.aimPoint = null;
    state.aimBias = 0;
    setRailAssist(false);
    setMugGlow(false);
    audio.stopTransient(); // 单关重来：切断耳鸣 / 未播完人声 / 恢复滤波

    ui.setBlackout(false);
    ui.setGhosting(false);
    // 暗角 / 眼睑 / 重影交给 3D 生理罩：进新时段一律复原
    vfx.setVignette(0);
    vfx.setFlicker(false);
    vfx.setMugGhost(false);
    vfx.setEyelid(1);
    ui.setPrompt(null);
    ui.setFloatLabel(null);
    ui.setHover(null);
    ui.hideDeath();
    ui.hideEnding();
    hourglass?.hide();
    world.setMedLabelVisible(false);

    ui.setClock(phase, cfg.label);
    ui.setSubtitle(cfg.subtitle);

    stageWorld(phase);
    syncBgm(phase);

    // 角色演出层：按时段摆位。08:00 独处没有妈妈，强化孤立感
    if (chars) {
      chars.reset();
      // 第一人称双手：危机三时段常驻；萌萌只在 06:00 破晓出场，其余时段严格隐藏
      chars.setHandsVisible(true);
      if (phase !== '06:00') chars.setGirlVisible(false);
      if (phase === '08:00') {
        chars.setMomVisible(false);
      } else {
        chars.setMomVisible(true);
        // 17:00 妈妈往后站半步：她离镜头太近会挡住飞出去的小熊水杯（杯子比她更远才画得出来）
        const momSpot = phase === '17:00' ? [1.12, -0.58] : [0.92, -0.48];
        chars.mom.moveTo(momSpot[0], momSpot[1]);
        chars.mom.faceFront();
        // 10:00 递果盘 / 17:00 举着药勺：妈妈都在往前伸手
        chars.mom.setAction('lean_feed');
      }
    }

    playerRig.position.copy(home);
    playerRig.rotation.set(0, 0, 0);
    if (!keepView) input.resetView();
    input.lookTarget = null;
    input.setEnabled(true);
  }

  function transitionTo(phase) {
    ui.setBlackout(true);
    input.setEnabled(false);
    after(0.6, () => {
      enterPhase(phase);
      if (phase === '06:00') startDawn();
    });
  }

  /** 死亡结算 → 对应长辈唠叨人声槽位 */
  function nagVoiceKey(phase, eatenFruit) {
    if (phase === '08:00') return 'vo_nag_08';
    if (phase === '10:00') return eatenFruit === 'fruit_mango' ? 'vo_nag_10_allergy' : 'vo_nag_10_choke';
    if (phase === '17:00') return 'vo_nag_17';
    return null;
  }

  /** 原地重玩当前时段：只累加统计，不清空本局记录 */
  function retryPhase(phase) {
    state.totalRetries += 1;
    state.phaseRetries[phase] += 1;
    state.medVerified = false;
    enterPhase(phase);
  }

  /** 沙漏倒置完成 → 时光倒流：闪白 + 黑屏，然后原地重开当前时段 */
  function rewind(phase) {
    if (state.sub !== 'dead') return;
    state.sub = 'rewinding';
    ui.hideDeath();
    vfx.flash(0.55, 0.25);
    ui.setBlackout(true);
    after(0.9, () => retryPhase(phase));
  }

  function die(death, phase) {
    state.sub = 'dead';
    clearTimers();
    state.countdown = null;
    state.vignetteTarget = 0;
    setRailAssist(false);
    setMugGlow(false);
    audio.stopTinnitus();
    ui.setGhosting(false);
    ui.setPrompt(null);
    ui.setHover(null);
    input.setEnabled(false);
    // 沙漏要浮现在眼前：08:00 坠床是「闭眼 + 黑屏」进死亡的，这里把眼睛睁开、黑屏撤掉，
    // 否则 3D 沙漏会被黑屏盖住（结算卡是 HTML 层，仍然浮在最上面）
    ui.setBlackout(false);
    vfx.openEyes(0.5);
    // 结算卡弹出 0.35s 后自动触发对应的长辈唠叨（无音频文件则静默跳过）
    const nagKey = nagVoiceKey(phase, state.eatenFruit);
    if (nagKey) after(0.35, () => audio.playVoice(nagKey));
    ui.showDeath({
      title: death.title,
      text: death.text,
      nag: death.nag,
      buttonLabel: death.retry,
      onRetry: () => {
        // 沙漏在眼前：先让它倒过来（时光倒流），已经在倒置时忽略重复点击
        if (hourglass?.visible) {
          hourglass.invert();
          return;
        }
        retryPhase(phase);
      },
    });
    // 眼前浮现沙漏：VR 手势抓满 0.4s 或点结算卡按钮都会倒置
    hourglass?.show();
    hourglass?.onInverted(() => rewind(phase));
  }

  // ------------------------------------------------------------ 08:00 危机一
  /**
   * 够水杯：右小手拼命前伸却差 15cm 够不着、手腕发颤，
   * 停 0.25s 之后才失衡坠床——反差是这个危机的全部张力。
   */
  function reachForMug() {
    state.sub = 'acting';
    input.setEnabled(false);
    const pos = new THREE.Vector3();
    mug.getWorldPosition(pos);
    pos.y += 0.05;
    chars?.hands.reachMugFail(pos);
    after(0.45, startFall); // 够不着 → 失衡 → 坠床
  }

  function startFall() {
    state.sub = 'falling';
    input.setEnabled(false);
    vfx.flash(0.32, 0.12); // 失衡一瞬的白暖闪光
    ui.setSubtitle(STORY['08:00'].fallLine);
    state.tiltTarget = -CRISIS.fall.tiltDeg * DEG; // 向右侧探身倾斜 16°
    state.fall = { t: 0 };
  }

  function pressBell() {
    state.sub = 'acting';
    input.setEnabled(false);
    // 第一人称小手：抬起右小手去按呼叫铃
    const bell = new THREE.Vector3();
    holder('call_bell').getWorldPosition(bell);
    chars?.hands.pressBell(bell);
    vfx.pulseCallBell(1); // 呼叫铃光环脉冲
    audio.playBell(bellPos); // 3D 定位在床头柜上的呼叫铃
    logCrisis('08:00');
    ui.setSubtitle(STORY['08:00'].nurseLine);
    world.setBedrailUp(true); // 护栏平滑升起
    after(0.3, () => ui.setEcho(STORY['08:00'].echo)); // 转场前 1.5 秒的微回响
    after(1.8, () => transitionTo('10:00'));
  }

  // ------------------------------------------------------------ 10:00 危机二
  function pushTrayAway() {
    state.sub = 'acting';
    input.setEnabled(false);
    // 第一人称小手：双小手向前上方轻推，把果盘推开
    chars?.hands.pushAway();
    // 妈妈：轻轻点头，收回果盘
    chars?.mom.setAction('idle_tired');
    chars?.mom.nod();
    state.outcomes['10:00'] = 'push';
    logCrisis('10:00');
    ui.setSubtitle(STORY['10:00'].pushLine);
    audio.playVoice('vo_mom_fruit', { worldPos: momPos }); // 妈妈递水果的絮叨（3D 定位）
    state.trayTarget = trayHome.clone().add(new THREE.Vector3(0.5, 0.12, -0.4));
    after(1.1, () => world.setPropVisible('fruit_tray', false));
    after(1.3, () => ui.setEcho(STORY['10:00'].echo));
    after(2.8, () => transitionTo('17:00'));
  }

  function eatFruit(id) {
    state.sub = 'acting';
    state.eatenFruit = id;
    input.setEnabled(false);
    const lines = STORY['10:00'].chokeLines;
    ui.setSubtitle(lines[id] ?? lines.default);
    // 妈妈转身 155° 背对病床接电话——她为什么没看见你窒息
    chars?.mom.turnAway(155);
    chars?.mom.setAction('turn_phone');
    state.trayTarget = new THREE.Vector3(0.26, 0.76, -0.06); // 果盘收回到床边
    // 妈妈转身接电话：口袋手机双拍震动 + 来电铃（3D 定位在妈妈站位）
    audio.fadeOutBgm('bgm_day_soft', 1.2);
    audio.playPhoneRing(momPos);
    audio.setCrisisMuffle(true); // 误食瞬间：世界开始发闷
    after(1.5, startChoke);
  }

  function startChoke() {
    state.sub = 'choke';
    state.railHits = 0;
    state.countdown = CRISIS.choke.seconds;
    state.countdownTotal = CRISIS.choke.seconds;
    state.urgency = 0;
    state.beatTimer = 0;
    state.beatPulse = 1;
    state.vignetteTarget = 1; // 暗角隧道视野急剧缩窄
    state.vignetteColor = 0x201234; // 压抑的暗青紫
    vfx.setVignette(1, 0x201234);
    setRailAssist(true); // 救命目标：护栏随心跳闪烁 + 点击判定盒加宽
    input.setEnabled(true);
    ui.setSubtitle(STORY['10:00'].chokeAction);
    ui.setPrompt(`${STORY['10:00'].chokePrompt}（0 / ${CRISIS.choke.railHits}）`, state.countdown);
  }

  /** 拍栏声波环的爆发点：优先用真实击中点，没有则回落到护栏靠玩家一侧的中段 */
  function railRipplePos() {
    const pos = new THREE.Vector3();
    if (input.lastHitPoint) {
      pos.copy(input.lastHitPoint);
      pos.x -= 0.06; // 稍稍挪到护栏外侧，避免贴在白栏杆上看不见
      return pos;
    }
    world.rail.group.getWorldPosition(pos);
    pos.y += 0.24;
    pos.x -= 0.14;
    return pos;
  }

  function hitRail() {
    // 第一人称小手：右小手朝撞击点抽打并回弹（与声波环同帧起手）
    const hit = new THREE.Vector3();
    world.rail.group.getWorldPosition(hit);
    hit.y += 0.24;
    hit.x -= 0.14;
    chars?.hands.slapRail(hit);
    const hitPos = railRipplePos();
    vfx.spawnRailRipple(hitPos); // 拍栏声波环
    audio.playRailClang(hitPos); // 3D 定位在真实撞击点
    world.rail.shake = 1;
    state.railHits += 1;
    ui.setPrompt(
      `${STORY['10:00'].chokePrompt}（${state.railHits} / ${CRISIS.choke.railHits}）`,
      state.countdown
    );
    if (state.railHits >= CRISIS.choke.railHits) rescueFromChoke();
  }

  function rescueFromChoke() {
    state.sub = 'acting';
    input.setEnabled(false);
    // 妈妈猛然回头、冲近半步，扑到床边查看
    chars?.mom.faceFront();
    chars?.mom.moveTo(0.76, -0.32);
    chars?.mom.setAction('panic_hug');
    state.outcomes['10:00'] = 'rescue';
    logCrisis('10:00');
    state.countdown = null;
    state.vignetteTarget = 0; // 暗角迅速消退
    audio.setCrisisMuffle(false); // 获救瞬间：声音重新炸开
    setRailAssist(false);
    ui.setPrompt(null);
    const lines = STORY['10:00'].rescueLines;
    ui.setSubtitle(lines[state.eatenFruit] ?? lines.default);
    after(1.3, () => ui.setEcho(STORY['10:00'].echo));
    after(2.8, () => transitionTo('17:00'));
  }

  // ------------------------------------------------------------ 17:00 危机三
  function verifyMed() {
    state.medVerified = true;
    state.fovTarget = 52; // 镜头轻微拉近
    world.setMedLabelVisible(true);
    ui.setFloatLabel(`【${PROPS.med_bottle.text}】`);
    ui.setSubtitle(STORY['17:00'].verifyLine);
    // 第一人称小手：抬起手指向床头柜上的药瓶（看清红字的那一下）
    const med = new THREE.Vector3();
    holder('med_bottle').getWorldPosition(med);
    med.y += 0.06;
    chars?.hands.pointMed(med);
    chars?.mom.setAction('lean_feed'); // 妈妈举着药勺，等孩子看清
  }

  function knockSpoon() {
    state.sub = 'acting';
    input.setEnabled(false);
    // 第一人称小手：一把把递到嘴边的药勺扫开
    chars?.hands.swatSpoon();
    // 妈妈被惊醒，扑到床边抱住孩子
    chars?.mom.faceFront();
    chars?.mom.moveTo(0.74, -0.28);
    chars?.mom.setAction('panic_hug');
    state.outcomes['17:00'] = 'verify';
    logCrisis('17:00');
    state.cupBroken = false;
    state.fovTarget = BASE_FOV;
    world.setMedLabelVisible(false);
    ui.setFloatLabel(null);
    state.spoonTarget = spoonHome.clone().add(new THREE.Vector3(0.16, -0.2, 0.12));
    ui.setSubtitle(STORY['17:00'].knockLine);
    after(1.2, () => world.setPropVisible('pill_spoon', false));
    after(1.5, () => ui.setEcho(STORY['17:00'].echo));
    after(3.0, () => transitionTo('06:00'));
  }

  function swallowPill() {
    state.sub = 'acting';
    input.setEnabled(false);
    // 第一人称小手：乖乖张嘴接下药片
    chars?.hands.takePill();
    // 妈妈半靠向床头，昏沉地垂下头
    chars?.mom.turnAway(22);
    chars?.mom.setAction('idle_tired');
    ui.setSubtitle(STORY['17:00'].swallowLine);
    after(CRISIS.poison.delay, startPoison); // 先静默 2.5 秒，制造无预警寒意
  }

  function startPoison() {
    state.sub = 'poison';
    state.countdown = CRISIS.poison.seconds;
    state.countdownTotal = CRISIS.poison.seconds;
    state.urgency = 0;
    state.beatTimer = 0;
    state.beatPulse = 1;
    state.vignetteTarget = 1;
    state.vignetteColor = 0x14100f; // 昏迷：深黑灰边缘
    vfx.setVignette(1, 0x14100f);
    vfx.setFlicker(true); // 边缘微弱明暗闪烁
    vfx.setEyelid(0.45); // 眼皮发沉，微微半阖
    vfx.setMugGhost(true); // 3D 重影：VR 下也能看见眼前发花
    audio.playTinnitus(CRISIS.poison.seconds); // 高频耳鸣
    audio.setCrisisMuffle(true); // 血压骤降：世界发闷、耳鸣刺耳
    if (!renderer.xr.isPresenting) ui.setGhosting(true); // Web 端补一层轻量 CSS 模糊
    setMugGlow(true); // 救命目标：重影里也能凭本能摸到水杯
    ui.setSubtitle(STORY['17:00'].poisonLine);
    ui.setPrompt(STORY['17:00'].poisonPrompt, state.countdown);
    input.setEnabled(true);
  }

  function smashMug() {
    state.sub = 'acting';
    input.setEnabled(false);
    state.countdown = null;
    state.vignetteTarget = 0;
    vfx.setVignette(0);
    vfx.setFlicker(false);
    vfx.setMugGhost(false);
    vfx.setEyelid(1);
    setMugGlow(false);
    audio.stopTinnitus();
    audio.setCrisisMuffle(false); // 0.1s 弹回 20000Hz：清脆炸穿沉闷
    ui.setGhosting(false);
    ui.setPrompt(null);
    ui.setSubtitle(STORY['17:00'].throwLine);
    // 第一人称小手：带着无力颤抖伸出去，把小熊水杯横扫下柜
    const mugPos = new THREE.Vector3();
    mug.getWorldPosition(mugPos);
    mugPos.y += 0.06;
    chars?.hands.smashMug(mugPos);
    state.flight = { t: 0, dur: 0.42, from: mug.position.clone(), to: shardPos.clone() };
    state.fovTarget = 46; // 砸杯瞬间推近：让飞出去的小熊水杯成为画面主角
  }

  function landMug() {
    // 碎裂声惊醒了昏沉的妈妈：猛然转回并扑近床沿（与瓷片爆散同帧）
    chars?.mom.faceFront();
    chars?.mom.moveTo(0.74, -0.28);
    chars?.mom.setAction('panic_hug');
    world.setPropVisible('bear_mug', false);
    world.setPropVisible('mug_shards', true);
    state.aimPoint = null; // 杯子落地：镜头交还给玩家
    state.aimBias = 0;
    state.fovTarget = BASE_FOV; // 推近结束，视野复原
    vfx.spawnCeramicBurst(shardPos); // 瓷片飞溅 + 白雾 + 闪光
    audio.playCeramicShatter(shardPos); // 3D 定位在地板瓷片落点
    state.cupBroken = true;
    state.outcomes['17:00'] = 'smash';
    logCrisis('17:00');
    ui.setSubtitle(STORY['17:00'].smashLine);
    after(1.0, () => ui.setEcho(STORY['17:00'].echo));
    after(2.5, () => transitionTo('06:00'));
  }

  // ------------------------------------------------------------ 06:00 破晓结局
  function startDawn() {
    state.sub = 'ending';
    audio.playDawnChord();

    // 破晓切第三人称治愈机位：斜后侧拉远并抬高（只动 playerRig，绝不碰 camera.position）
    state.rigTarget = DAWN_CAM.rig.clone();
    state.fovTarget = DAWN_CAM.fov;
    chars?.setHandsVisible(false); // 第三人称不再挂第一人称双手

    // 信物（刻字载体）：砸碎过水杯 → 地板上朝上的杯底残片；未砸碎 → 被举起来翻转的小熊水杯
    let keepsake;
    if (state.cupBroken) {
      world.setPropVisible('bear_mug', false);
      world.setPropVisible('mug_shards', true);
      world.setBedrailUp(false);
      keepsake = shardPos.clone();
      ui.setSubtitle(ENDING.cupBrokenIntro);
    } else {
      world.setPropVisible('bear_mug', true);
      world.setPropVisible('mug_shards', false);
      const present = mugHome.clone().add(new THREE.Vector3(-0.2, 0.17, 0.1));
      state.mugPresent = present;
      // 杯底正对镜头，让那四个字读得出来
      state.mugQuat = presentQuaternion(
        present,
        state.rigTarget.clone().add(new THREE.Vector3(0, -0.15, 0))
      );
      state.mugFlipTarget = 1;
      keepsake = present;
      ui.setSubtitle(ENDING.cupIntactIntro);
    }

    // 视线落在“萌萌头顶 ↔ 信物”之间：两样都在画面里，刻字也看得见
    const aim = DAWN_CAM.girlHead.clone().lerp(keepsake, 0.5);
    state.aimPoint = aim;

    // 破晓：妈妈站位按构图摆好；万一她还挡住刻字视线，就换到备用位
    if (chars) {
      const eye = state.rigTarget ?? home;
      const dir = keepsake.clone().sub(eye);
      const len = dir.length() || 1;
      dir.normalize();
      // 妈妈站在床头柜外侧的开阔地（镜头一侧）：不会挡在镜头与杯底残片之间，
      // 也能把萌萌整个人放进画面（靠床一侧会被床体挡住下半身）
      const primary = new THREE.Vector3(1.35, 0, 0.45);
      const backup = new THREE.Vector3(1.55, 0, 0.68);
      const toMom = primary.clone().sub(eye);
      const along = toMom.dot(dir);
      const perp = toMom.clone().addScaledVector(dir, -along).length();
      const safe = along > 0 && along < len && perp < 0.25 ? backup : primary;
      chars.setMomVisible(true);
      chars.mom.moveTo(safe.x, safe.z);
      // 用最终站位计算朝向，避免上一段动作的位置影响结局构图。
      chars.mom.setFacingTarget(DAWN_CAM.girl, chars.mom.targetPos);
      chars.mom.turnAway(35);
      chars.mom.setAction('dawn_hug');

      // 萌萌：站在病床靠枕处，转身面向妈妈
      chars.setGirlVisible(true);
      chars.girl.moveTo(DAWN_CAM.girl.x, DAWN_CAM.girl.y, DAWN_CAM.girl.z);
      chars.girl.faceTo(new THREE.Vector3(safe.x, 1.0, safe.z));
    }

    // 破晓信物聚光：暖金聚光牢牢锁住那四个字
    vfx.focusDawnKeepsake(keepsake);

    // 留白呼吸式逐句淡入：先让晨光照亮杯底刻字，再一句一句浮出来（每句间隔 1.5s 以上）
    const beats = ENDING.beats;
    const lit = beats.settle; // 运镜落定、刻字亮起的时刻
    after(lit + beats.line1, () => {
      ui.setSubtitle(null);
      state.aimBias = -0.05; // 视线略微下压，让刻字落在结语上方
      if (state.fovTarget === DAWN_CAM.fov) state.fovTarget = DAWN_CAM.fov + 2;
      ui.showEndingLine(1, ENDING.lines.first);
    });
    after(lit + beats.line2, () => {
      ui.showEndingLine(
        2,
        state.totalRetries > 0 ? ENDING.lines.retry(state.totalRetries) : ENDING.lines.flawless
      );
    });
    after(lit + beats.line3, () => ui.showEndingLine(3, ENDING.lines.gold));
    // 最后一推：第一句结语之后，镜头缓缓推向窗前的杯底，那四个字要能一眼读出来
    after(lit + beats.line1, () => {
      state.rigTarget = DAWN_CAM.push.clone();
      state.aimPoint = keepsake.clone();
      state.fovTarget = 46;
    });
    after(lit + beats.footer, () => {
      ui.showEndingFooter({
        badges: crisisBadges(),
        buttonLabel: ENDING.replay,
        onReplay: restart,
      });
    });
  }

  /** 整局重玩：清空本局全部统计 */
  function restart() {
    vfx.reset(); // 整局重玩：粒子 / 雾效 / 暗角 / 眼睑全部干净复原
    state.totalRetries = 0;
    state.phaseRetries = { '08:00': 0, '10:00': 0, '17:00': 0 };
    state.outcomes = {};
    state.crisisLog = {};
    state.cupBroken = false;
    state.medVerified = false;
    audio.reset(); // 整局重玩：淡出所有 BGM，回到 08:00 寂静底噪
    ui.hideEnding();
    enterPhase('08:00');
  }

  // ------------------------------------------------------------ 抽象事件入口
  function onHover(id) {
    // 开场浮层与破晓结局留白：不弹悬停标签（开场可自由环视，结局不压住逐句结语）
    if (state.phase === 'intro' || state.phase === '06:00') {
      ui.setHover(null);
      return;
    }
    ui.setHover(id ? LABELS[id] ?? null : null);
  }

  function onTrigger(id) {
    if (state.phase === '08:00' && state.sub === 'idle') {
      if (id === 'bear_mug') reachForMug();
      else if (id === 'call_bell') pressBell();
      return;
    }

    if (state.phase === '10:00') {
      if (state.sub === 'idle') {
        if (id === 'push_away_zone') pushTrayAway();
        else if (id.startsWith('fruit_')) eatFruit(id);
      } else if (state.sub === 'choke' && id === 'bedrail') {
        hitRail();
      }
      return;
    }

    if (state.phase === '17:00') {
      if (state.sub === 'idle') {
        if (id === 'med_bottle') verifyMed();
        else if (id === 'pill_spoon') {
          if (state.medVerified) knockSpoon();
          else swallowPill();
        }
      } else if (state.sub === 'poison' && id === 'bear_mug') {
        smashMug();
      }
      return;
    }

    if (state.phase === '06:00' && state.sub === 'ending') {
      // 点击信物可拉近端详
      if (state.cupBroken && id === 'mug_shards') state.fovTarget = 18;
      if (!state.cupBroken && id === 'bear_mug') state.fovTarget = 18;
    }
  }

  // ------------------------------------------------------------ 每帧
  function update(rawDt) {
    const dt = Math.min(rawDt, 0.05);
    if (state.debugFreeze) return; // 调参用：冻结时间轴（镜头仍会跟随视线）
    state.time += dt;
    runTimers(dt);
    vfx.update(dt); // 特效层统一步进（内部已 Math.min(dt, 0.05)）
    chars?.update(dt); // 角色演出层：妈妈动作 + 第一人称小手
    hourglass?.update(dt); // 死亡结局沙漏：浮现 / 自转 / 倒置翻转 / 沙流

    // 坠床：短促重心失衡下坠（0.26s），随后黑屏 + 沉闷重击
    if (state.fall) {
      const fall = state.fall;
      fall.t += dt;
      playerRig.position.x = damp(playerRig.position.x, home.x + CRISIS.fall.leanX, 14, dt);
      playerRig.position.y = damp(playerRig.position.y, CRISIS.fall.floorEyeY, 14, dt);
      if (fall.t >= CRISIS.fall.duration) {
        state.fall = null;
        vfx.closeEyes(0.16); // 闭眼切黑（不再靠 CSS 黑屏）
        ui.setBlackout(true);
        audio.playFallThud(playerRig.position);
        after(0.7, () => die(STORY['08:00'].death, '08:00'));
      }
    }

    // 结局：被妈妈抱起，缓缓微抬
    if (state.rigTarget) dampVec3(playerRig.position, state.rigTarget, 2.2, dt);
    playerRig.rotation.z = damp(playerRig.rotation.z, state.tiltTarget, 14, dt);

    // 护栏平滑升降 + 拍打微晃
    const rail = world.rail;
    rail.group.position.y = damp(rail.group.position.y, rail.targetY, 6, dt);
    rail.shake = damp(rail.shake, 0, 8, dt);
    rail.group.rotation.z = Math.sin(state.time * 46) * 0.035 * rail.shake;

    // 果盘 / 药勺
    if (state.trayTarget) dampVec3(tray.position, state.trayTarget, 5, dt);
    if (state.spoonTarget) dampVec3(spoon.position, state.spoonTarget, 7, dt);

    // 水杯抛物线砸向地板
    if (state.flight) {
      const flight = state.flight;
      flight.t += dt;
      // 镜头跟着杯子飞：这一拍是全场的动作高点，必须让杯子稳稳在画面里
      const flying = new THREE.Vector3();
      mug.getWorldPosition(flying);
      state.aimPoint = flying;
      const k = Math.min(1, flight.t / flight.dur);
      mug.position.lerpVectors(flight.from, flight.to, k);
      mug.position.y += Math.sin(Math.PI * k) * 0.62;
      mug.rotation.z += dt * 9;
      if (k >= 1) {
        state.flight = null;
        landMug();
      }
    }

    // 水杯被举到面前翻转：位置与朝向都用 damp 推进（k 由 damp 给出，再做四元数插值）
    if (state.mugFlip !== state.mugFlipTarget) {
      state.mugFlip = damp(state.mugFlip, state.mugFlipTarget, 3.5, dt);
      if (state.mugQuat) {
        mug.quaternion.slerpQuaternions(IDENTITY_QUAT, state.mugQuat, state.mugFlip);
        dampVec3(mug.position, state.mugPresent, 3.5, dt);
      }
    }

    // 窒息 / 昏迷倒计时 + 越来越急促的心跳
    if (state.sub === 'choke' || state.sub === 'poison') {
      state.countdown -= dt;
      state.urgency = 1 - Math.max(0, state.countdown) / state.countdownTotal;
      state.beatTimer -= dt;
      if (state.beatTimer <= 0) {
        audio.playHeartbeat(state.urgency > 0.45);
        state.beatTimer = 0.78 - 0.46 * state.urgency;
        state.beatPulse = 1; // 心跳触发一次微光闪烁
      }
      ui.setCountdown(state.countdown);
      if (state.countdown <= 0) {
        if (state.sub === 'choke') {
          const cfg = STORY['10:00'];
          die(state.eatenFruit === 'fruit_mango' ? cfg.deathAllergy : cfg.death, '10:00');
        } else {
          die(STORY['17:00'].death, '17:00');
        }
      }
    }

    // 濒死微光引导：护栏随心跳闪烁，水杯轮廓呼吸微光
    state.beatPulse = damp(state.beatPulse, 0, 7, dt);
    if (state.glowRail) {
      railGlow.apply(ASSIST.rail.color, ASSIST.rail.base + ASSIST.rail.pulse * state.beatPulse);
    }
    if (state.glowMug) {
      const breathe = 0.5 + 0.5 * Math.sin(state.time * 2.4);
      mugGlow.apply(ASSIST.mug.color, ASSIST.mug.base + ASSIST.mug.breathe * breathe);
      mugHalo.material.opacity = ASSIST.mug.halo * (0.35 + 0.65 * breathe);
    }

    // 暗角隧道视野
    state.vignette = damp(
      state.vignette,
      state.vignetteTarget,
      state.vignetteTarget > state.vignette ? 1.7 : 5,
      dt
    );
    // 隧道暗角改由 3D 贴脸生理罩渲染（Web 与 VR 一致），随心跳轻微搏动
    vfx.setVignette(state.vignetteTarget * (1 + 0.12 * state.beatPulse), state.vignetteColor);

    // 结局视线聚焦（跟随 playerRig 实时重算）
    if (state.aimPoint) {
      const target = aimAt(state.aimPoint);
      target.pitch += state.aimBias;
      input.lookTarget = target;
    }

    // 镜头推拉：只改 FOV，不改 camera.position
    if (!renderer.xr.isPresenting) {
      const fov = damp(camera.fov, state.fovTarget, 3.5, dt);
      if (Math.abs(fov - camera.fov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    }
  }

  // ------------------------------------------------------------ 开场
  // 背景透明：实时 3D 病房直接透出，开场即可自由拖拽环视
  fitFruitProxies();
  vfx.bindWorld(world); // 拿到呼叫铃与水杯挂点
  vfx.setEyelid(0.28); // 开场半眯眼：实景病房 + 待苏醒
  stageWorld('08:00');
  world.rail.group.position.y = world.rail.targetY; // 护栏直接就位，不在标题后面升降
  ui.setClock(null);
  ui.setSubtitle(null);
  ui.setHover(null);
  input.resetView();
  // 角色 GLB 就绪前不开放拖拽：否则妈妈/双手可能在拖拽过程中从占位体跳成精模。
  input.setEnabled(false);

  let introStarted = false;
  let modelsReady = false;
  function startFromIntro() {
    if (introStarted || state.phase !== 'intro' || !modelsReady) return;
    introStarted = true;
    audio.unlockAudio(); // 点击同时解锁 Web Audio
    audio.preload(); // 异步预载真音频（无文件则全部走程序化兜底）
    vfx.openEyes(0.9); // 0.9 秒平滑睁眼，彻底告别生硬黑屏
    ui.fadeIntro(); // 0.6 秒：微模糊散去 + 标题淡出
    after(0.6, () => {
      ui.hideIntro();
      enterPhase('08:00', { keepView: true }); // 延续开场环视到的视角，无缝进入 08:00
    });
  }

  // 点击屏幕任意位置同样开始（拖拽环视不算点击：位移 < 6px 才算）
  const canvas = renderer.domElement;
  let introDown = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (renderer.xr.isPresenting) return;
    introDown = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointerup', (e) => {
    const down = introDown;
    introDown = null;
    if (renderer.xr.isPresenting) return;
    if (!down || state.phase !== 'intro') return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) startFromIntro();
  });

  ui.showIntro({
    title: ENDING.title,
    subtitle: ENDING.subtitle,
    button: ENDING.start,
    onStart: startFromIntro,
  });

  // 等妈妈与双手都完成 GLB 加载（失败则明确回退占位体）后再开放开场交互。
  const unlockIntro = () => {
    modelsReady = true;
    ui.setIntroLoading(false);
    input.setEnabled(true);
  };
  if (chars?.ready) {
    ui.setIntroLoading(true);
    chars.ready.then(unlockIntro, unlockIntro);
  } else {
    unlockIntro();
  }

  return {
    state,
    update,
    onHover,
    onTrigger,
    restart,
    /** XR actions reuse the original phase/state gates and story callbacks. */
    xr: {
      trigger(id, point) {
        if (point) input.lastHitPoint.copy(point);
        onTrigger(id);
      },
      startFall() {
        if (state.phase === '08:00' && state.sub === 'idle') startFall();
      },
      pressBell() {
        if (state.phase === '08:00' && state.sub === 'idle') pressBell();
      },
    },
    /** 调参用：直接跳时段 / 重演破晓结局 / 单独触发关键交互 */
    debug: {
      enterPhase,
      transitionTo,
      startDawn,
      smash: () => smashMug(),
      /** 直接进死亡结算（验收沙漏浮现 / 倒置 / 重开用） */
      die: (phase = '08:00') => die(STORY[phase].death, phase),
      poison: () => startPoison(),
      choke: (fruit) => eatFruit(fruit ?? 'fruit_grape'),
      pushTray: () => pushTrayAway(),
      verifyMed: () => verifyMed(),
      freeze: (v) => {
        state.debugFreeze = !!v;
      },
      /** 当前画面里所有关键模型的世界坐标与尺寸 */
      snapshot: () => {
        const out = {};
        for (const [id, prop] of world.props) {
          const p = new THREE.Vector3();
          prop.holder.getWorldPosition(p);
          out[id] = { pos: p.toArray().map((v) => +v.toFixed(3)), visible: prop.holder.visible };
        }
        return out;
      },
    },
  };
}
