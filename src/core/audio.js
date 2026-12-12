/**
 * 一体化音频引擎：多总线混音 + 程序化双混响 + 濒死发闷滤波 + 3D HRTF 定位 + 程序化兜底。
 *
 * 铁律：
 *   - AudioContext 唯一来源是 engine 挂在 camera 上的 THREE.AudioListener.context；
 *     首次用户手势（unlockAudio）时才创建，避免浏览器自动播放告警。
 *   - 全部槽位都有程序化兜底：没有真音频文件也必须零报错、零 404 跑完全流程。
 *   - 真音频统一由 public/audio/manifest.json 声明，运行时只请求清单里有的文件。
 */

const BASE = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';

/** 完整槽位表：键名 → 类型 / 建议音量 / 混响路由 */
export const AUDIO_KEYS = {
  bgm_day_soft: { kind: 'bgm', gain: 0.16 },
  bgm_dusk: { kind: 'bgm', gain: 0.22 },
  bgm_dawn: { kind: 'bgm', gain: 0.44 },
  amb_ward: { kind: 'amb', gain: 0.15 },
  sfx_bell: { kind: 'sfx' },
  sfx_fall: { kind: 'sfx' },
  sfx_rail_hit: { kind: 'sfx' },
  sfx_phone_ring: { kind: 'sfx' },
  sfx_cup_shatter: { kind: 'sfx' },
  vo_mom_fruit: { kind: 'vo' },
  vo_nag_08: { kind: 'vo' },
  vo_nag_10_choke: { kind: 'vo' },
  vo_nag_10_allergy: { kind: 'vo' },
  vo_nag_17: { kind: 'vo' },
};

const MUFFLE_FREQ = 720; // 濒死发闷：耳朵像塞了棉花
const OPEN_FREQ = 20000; // 恢复：清脆炸穿沉闷
const DUCK_FACTOR = 0.65; // 人声闪避：bgm / ambience 压到 65%

// ------------------------------------------------------------ 状态
let ctx = null;
let getListener = null;
let graph = null;
let manifestEntries = null;
const bufferCache = new Map(); // key -> AudioBuffer | null
const bgmPlayers = new Map(); // key -> { source, gain }
let ambPlayer = null;
let muted = false;
let crisisMuffled = false;
let currentVoice = null; // 自动切前一句防重叠
let tinnitusHandle = null;
let activeRing = null;
let masterMute = null;

// ------------------------------------------------------------ 上下文
function ensureContext() {
  if (ctx) return ctx;
  if (!getListener) return null;
  const listener = getListener();
  if (!listener) return null;
  ctx = listener.context;
  buildGraph();
  return ctx;
}

/** 必须在用户手势里调用：解锁 AudioContext 并构建总线 */
export function unlockAudio() {
  const c = ensureContext();
  if (!c) return false;
  if (c.state === 'suspended') c.resume();
  if (!manifestEntries) loadManifest();
  return true;
}

export function setup(options = {}) {
  getListener = options.getListener || null;
}

/** 运行时读取清单（只请求清单里声明的文件，永远不会 404） */
async function loadManifest() {
  try {
    const res = await fetch(BASE + 'audio/manifest.json', { cache: 'no-cache' });
    if (!res.ok) {
      manifestEntries = {};
      return;
    }
    const json = await res.json();
    manifestEntries = json && json.entries ? json.entries : {};
  } catch {
    manifestEntries = {};
  }
}

/** 按槽位取真音频缓冲；没有就返回 null（走程序化兜底） */
async function loadBuffer(key) {
  if (bufferCache.has(key)) return bufferCache.get(key);
  bufferCache.set(key, null); // 占位，避免并发重复请求
  const file = manifestEntries ? manifestEntries[key] : null;
  if (!file) return null;
  try {
    const res = await fetch(BASE + 'audio/' + file, { cache: 'force-cache' });
    if (!res.ok) return null;
    const raw = await res.arrayBuffer();
    const buf = await ctx.decodeAudioData(raw);
    bufferCache.set(key, buf);
    return buf;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ 总线图
function buildGraph() {
  const c = ctx;

  masterBus = c.createDynamicsCompressor();
  masterBus.threshold.value = -10;
  masterBus.knee.value = 12;
  masterBus.ratio.value = 6;
  masterBus.attack.value = 0.005;
  masterBus.release.value = 0.15;

  masterGain = c.createGain();
  masterGain.gain.value = 0.9;

  masterMute = c.createGain();
  masterMute.gain.value = 1;

  masterBus.connect(masterGain).connect(masterMute).connect(c.destination);

  // 濒死发闷低通：ambience / bgm / sfx 三条总线共用下游
  crisisFilter = c.createBiquadFilter();
  crisisFilter.type = 'lowpass';
  crisisFilter.frequency.value = OPEN_FREQ;
  crisisFilter.Q.value = 0.7;
  crisisFilter.connect(masterBus);

  ambienceBus = c.createGain();
  ambienceBus.gain.value = AMB_LEVEL;
  ambienceBus.connect(crisisFilter);

  bgmBus = c.createGain();
  bgmBus.gain.value = BGM_LEVEL;
  bgmBus.connect(crisisFilter);

  sfxBus = c.createGain();
  sfxBus.gain.value = 1;
  sfxBus.connect(crisisFilter);

  voBus = c.createGain();
  voBus.gain.value = 1;
  voBus.connect(crisisFilter);

  // 记忆人声专线：绕过发闷滤波，耳边的唠叨始终清晰
  voMemoryBus = c.createGain();
  voMemoryBus.gain.value = 1;
  voMemoryBus.connect(masterBus);

  // 病房混响（真实空间）
  wardSend = c.createGain();
  wardSend.gain.value = 1;
  wardConv = c.createConvolver();
  wardConv.normalize = false;
  wardConv.buffer = makeWardIR(c);
  wardSend.connect(wardConv).connect(masterBus);

  // 记忆混响（温暖厅堂 + 极轻延迟反馈）
  memorySend = c.createGain();
  memorySend.gain.value = 1;
  memoryConv = c.createConvolver();
  memoryConv.normalize = false;
  memoryConv.buffer = makeMemoryIR(c);
  memorySend.connect(memoryConv).connect(masterBus);

  memoryDelay = c.createDelay(1.0);
  memoryDelay.delayTime.value = 0.18;
  memoryFeedback = c.createGain();
  memoryFeedback.gain.value = 0.15;
  memorySend.connect(memoryDelay);
  memoryDelay.connect(memoryFeedback).connect(memoryDelay);
  const memDelayOut = c.createGain();
  memDelayOut.gain.value = 0.35;
  memoryDelay.connect(memDelayOut).connect(masterBus);
}

let masterBus, masterGain, crisisFilter, ambienceBus, bgmBus, sfxBus, voBus, voMemoryBus;
let wardSend, wardConv, memorySend, memoryConv, memoryDelay, memoryFeedback;

const AMB_LEVEL = 0.15;
const BGM_LEVEL = 1;

/** 依据“是否濒死 / 是否有人声”重算总线音量 */
function applyLevels() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const crisis = crisisMuffled ? 0.4 : 1; // 危机时环境音自动避让
  const duck = currentVoice ? DUCK_FACTOR : 1;
  ambienceBus.gain.setTargetAtTime(AMB_LEVEL * crisis * duck, t, 0.08);
  bgmBus.gain.setTargetAtTime(BGM_LEVEL * duck, t, 0.08);
}

// ------------------------------------------------------------ 程序化脉冲响应
/** 真实儿科病房：前 28ms 五组离散早反射 + 指数衰减尾 + 3800Hz 低通 */
function makeWardIR(c) {
  const sr = c.sampleRate;
  const len = Math.floor(sr * 0.55);
  const buf = c.createBuffer(2, len, sr);
  const early = [
    [0.004, 0.55],
    [0.009, 0.4],
    [0.014, 0.32],
    [0.020, 0.26],
    [0.027, 0.2],
  ];
  for (let ch = 0; ch < 2; ch += 1) {
    const d = buf.getChannelData(ch);
    const a = Math.exp((-2 * Math.PI * 3800) / sr);
    let lp = 0;
    for (let i = 0; i < len; i += 1) {
      const t = i / sr;
      const env = Math.exp(-t * 9) * (1 - Math.exp(-t * 320));
      const n = (Math.random() * 2 - 1) * env * 0.45;
      lp = n * (1 - a) + lp * a;
      d[i] = lp;
    }
    early.forEach(([dt, g], k) => {
      const idx = Math.floor(dt * sr * (ch ? 1.08 : 1));
      if (idx < len) {
        d[idx] += g * (ch ? -0.9 : 1) * (1 - k * 0.12);
        if (idx + 1 < len) d[idx + 1] += g * 0.55;
      }
    });
  }
  return buf;
}

/** 记忆回声：温暖衰减 + 2200Hz 低通 + 30ms 柔和起音 */
function makeMemoryIR(c) {
  const sr = c.sampleRate;
  const len = Math.floor(sr * 1.45);
  const buf = c.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch += 1) {
    const d = buf.getChannelData(ch);
    const a = Math.exp((-2 * Math.PI * 2200) / sr);
    let lp = 0;
    for (let i = 0; i < len; i += 1) {
      const t = i / sr;
      const env = Math.exp(-t * 3.1) * (1 - Math.exp(-t * 33));
      const n = (Math.random() * 2 - 1) * env * 0.55;
      lp = n * (1 - a) + lp * a;
      d[i] = lp * 0.9;
    }
  }
  return buf;
}

// ------------------------------------------------------------ 程序化兜底缓冲
/** 生成可无缝循环的缓冲：生成函数按时间取样，首尾做等长交叉淡化 */
function makeLoopBuffer(c, duration, sampleAt) {
  const sr = c.sampleRate;
  const len = Math.floor(sr * duration);
  const buf = c.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const fade = Math.min(Math.floor(sr * 0.35), Math.floor(len / 3));
  for (let i = 0; i < len; i += 1) d[i] = sampleAt(i / sr, i);
  for (let i = 0; i < fade; i += 1) {
    const k = i / fade;
    const head = d[i];
    const tail = d[len - fade + i];
    d[i] = head * k + tail * (1 - k);
  }
  for (let i = 0; i < fade; i += 1) d[len - fade + i] *= 1 - i / fade;
  return buf;
}

/** 电钢 / 钢琴音：基频 + 三个泛音，各自独立衰减 */
function pianoSample(freq, t, amp = 1) {
  if (t < 0) return 0;
  const parts = [
    [1, 1, 2.6],
    [2, 0.42, 4.2],
    [3, 0.22, 6.5],
    [4, 0.1, 9],
  ];
  let v = 0;
  for (const [k, a, dec] of parts) {
    v += a * Math.sin(2 * Math.PI * freq * k * t + k) * Math.exp(-t * dec);
  }
  return v * amp * Math.min(1, t * 220);
}

/** 病房空调底噪：260Hz 低通粉噪 + 110Hz 极轻嗡鸣 */
function makeAmbWardBuffer(c) {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let lp = 0;
  const a = Math.exp((-2 * Math.PI * 260) / c.sampleRate);
  return makeLoopBuffer(c, 6, (t) => {
    const w = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    const pink = (b0 + b1 + b2 + w * 0.1848) * 0.06;
    // The low-pass filter needs its own history, separate from the pink-noise poles.
    lp = pink * (1 - a) + lp * a;
    const hum = Math.sin(2 * Math.PI * 110 * t) * 0.02;
    return lp + hum;
  });
}

/** 破晓钢琴：68BPM，8 小节，温暖分解和弦 */
function makeDawnPianoBuffer(c) {
  const beat = 60 / 68;
  const chords = [
    [261.63, 329.63, 392.0], // C
    [220.0, 261.63, 329.63], // Am
    [174.61, 220.0, 261.63], // F
    [196.0, 246.94, 293.66], // G
  ];
  const bars = 8;
  const total = bars * 4 * beat;
  const events = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const chord = chords[Math.floor(bar / 2) % chords.length];
    for (let b = 0; b < 4; b += 1) {
      const t0 = (bar * 4 + b) * beat;
      const order = [0, 1, 2, 1];
      for (let s = 0; s < 4; s += 1) {
        const idx = order[s];
        const freq = chord[idx] * (s === 3 ? 2 : 1);
        events.push({ t: t0 + s * beat * 0.5, freq, amp: s === 0 ? 0.5 : 0.3 });
      }
    }
  }
  return makeLoopBuffer(c, total, (t) => {
    let v = 0;
    for (const e of events) {
      const dt = t - e.t;
      if (dt >= 0 && dt < 2.2) v += pianoSample(e.freq, dt, e.amp * 0.22);
    }
    return v;
  });
}

/** 黄昏底音：D2 + A2 缓慢低频呼吸垫音 + 极远钟摆 */
function makeDuskBuffer(c) {
  const d2 = 73.42;
  const a2 = 110;
  return makeLoopBuffer(c, 12, (t) => {
    const breath = 0.55 + 0.45 * Math.sin(2 * Math.PI * 0.08 * t);
    let v = Math.sin(2 * Math.PI * d2 * t) * 0.16 * breath;
    v += Math.sin(2 * Math.PI * a2 * t) * 0.1 * breath;
    v += Math.sin(2 * Math.PI * d2 * 2 * t) * 0.03;
    const tick = t % 3;
    if (tick < 0.05) v += Math.sin(2 * Math.PI * 900 * t) * 0.03 * (1 - tick / 0.05);
    return v;
  });
}

/** 日常微铺底：F 大调极轻音垫 */
function makeDaySoftBuffer(c) {
  const notes = [174.61, 220.0, 261.63, 349.23];
  return makeLoopBuffer(c, 10, (t) => {
    const trem = 0.75 + 0.25 * Math.sin(2 * Math.PI * 0.12 * t);
    let v = 0;
    notes.forEach((f, i) => {
      v += Math.sin(2 * Math.PI * f * t + i) * 0.055 * trem;
      v += Math.sin(2 * Math.PI * f * 2 * t) * 0.012 * trem;
    });
    return v;
  });
}

const FALLBACK_FACTORY = {
  bgm_dawn: makeDawnPianoBuffer,
  bgm_dusk: makeDuskBuffer,
  bgm_day_soft: makeDaySoftBuffer,
  amb_ward: makeAmbWardBuffer,
};

/** 程序化兜底缓冲（惰性生成一次） */
function fallbackBuffer(key) {
  const factory = FALLBACK_FACTORY[key];
  if (!factory) return null;
  if (!bufferCache.has('fb:' + key)) bufferCache.set('fb:' + key, factory(ctx));
  return bufferCache.get('fb:' + key);
}

/** 取槽位缓冲：真音频优先，否则程序化兜底（同步返回，立即可播） */
function slotBuffer(key) {
  const real = bufferCache.get(key);
  if (real) return real;
  return fallbackBuffer(key);
}

/** 槽位是否声明了真音频（清单里存在该文件） */
function hasRealAudio(key) {
  return !!(manifestEntries && manifestEntries[key]);
}

/**
 * 取“可播放缓冲”：真音频已就绪就用它；
 * 真音频已声明但还在下载 → 等它（最多等 3.5s），超时先用程序化兜底顶上。
 */
async function resolveBuffer(key, timeoutMs = 3500) {
  if (bufferCache.get(key)) return bufferCache.get(key);
  if (hasRealAudio(key)) {
    const pending = loadBuffer(key);
    const timedOut = new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs));
    const buf = await Promise.race([pending, timedOut]);
    if (buf) return buf;
  }
  return fallbackBuffer(key);
}

// ------------------------------------------------------------ 输出路由
/** 把一个源节点接到总线：dry 为主干，wet 为混响发送量 */
function routeOut(node, { bus, dry = 1, wet = 0, wetNode = null }) {
  const dryGain = ctx.createGain();
  dryGain.gain.value = dry;
  node.connect(dryGain).connect(bus);
  if (wet > 0 && wetNode) {
    const wetGain = ctx.createGain();
    wetGain.gain.value = wet;
    node.connect(wetGain).connect(wetNode);
  }
}

/** 3D 定位：HRTF panner；不传坐标则走平面声 */
function spatial(node, worldPos) {
  if (!worldPos) return node;
  const panner = ctx.createPanner();
  panner.panningModel = 'HRTF';
  panner.distanceModel = 'inverse';
  panner.refDistance = 1;
  panner.maxDistance = 24;
  panner.rolloffFactor = 1.1;
  const pos = worldPos;
  if (panner.positionX) {
    panner.positionX.value = pos.x;
    panner.positionY.value = pos.y;
    panner.positionZ.value = pos.z;
  } else {
    panner.setPosition(pos.x, pos.y, pos.z);
  }
  node.connect(panner);
  return panner;
}

// ------------------------------------------------------------ 基础合成件
function tone({ type = 'sine', freq, to, t = 0, peak = 0.3, attack = 0.005, decay = 0.3, bus = null }) {
  const c = ctx;
  if (!c) return;
  const t0 = c.currentTime + t;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + attack + decay);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  osc.connect(g).connect(bus || sfxBus);
  osc.start(t0);
  osc.stop(t0 + attack + decay + 0.05);
}

function noiseBurst({ t = 0, peak = 0.3, attack = 0.002, decay = 0.2, filter = 'highpass', freq = 3000, q = 0.7, bus = null }) {
  const c = ctx;
  if (!c) return;
  const t0 = c.currentTime + t;
  const src = c.createBufferSource();
  const len = Math.floor(c.sampleRate * 1.2);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i += 1) d[i] = Math.random() * 2 - 1;
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = filter;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  src.connect(f).connect(g).connect(bus || sfxBus);
  src.start(t0);
  src.stop(t0 + attack + decay + 0.05);
}

// ------------------------------------------------------------ 音效（真音频优先）
/** 播放槽位音频：命中真音频用缓冲，否则程序化合成 */
async function playSlot(key, { worldPos = null, wardWet = 0.3, rate = 1, fallback = null } = {}) {
  if (!ensureContext()) return null;
  const buf = await resolveBuffer(key, 2500);
  if (!buf || !hasRealAudio(key)) {
    if (fallback) fallback();
    return null;
  }
  const source = ctx.createBufferSource();
  source.buffer = buf;
  source.playbackRate.value = rate;
  const head = spatial(source, worldPos);
  routeOut(head, { bus: sfxBus, dry: 1, wet: wardWet, wetNode: wardSend });
  source.start();
  return source;
}

// ------------------------------------------------------------ 对外音效接口
/** 1. 医疗呼叫铃：双音清脆“叮—咚” */
export function playBell(worldPos = null) {
  if (!ensureContext()) return;
  if (hasRealAudio('sfx_bell')) {
    playSlot('sfx_bell', { worldPos, wardWet: 0.3 });
    return;
  }
  tone({ freq: 1318.5, peak: 0.28, attack: 0.004, decay: 0.55 });
  tone({ freq: 2637, peak: 0.08, attack: 0.004, decay: 0.3 });
  tone({ freq: 1046.5, t: 0.22, peak: 0.28, attack: 0.004, decay: 0.7 });
  tone({ freq: 2093, t: 0.22, peak: 0.07, attack: 0.004, decay: 0.35 });
}

/** 2. 坠床：低频短促沉闷撞击声 */
export function playFallThud(worldPos = null) {
  if (!ensureContext()) return;
  if (hasRealAudio('sfx_fall')) {
    playSlot('sfx_fall', { worldPos, wardWet: 0.26 });
    return;
  }
  tone({ freq: 110, to: 38, peak: 0.9, attack: 0.004, decay: 0.32 });
  tone({ type: 'triangle', freq: 70, to: 30, peak: 0.5, attack: 0.004, decay: 0.25 });
  noiseBurst({ peak: 0.35, decay: 0.09, filter: 'lowpass', freq: 420 });
}

/** 3. 双拍低频心跳（fast = 窒息 / 昏迷加速）：直连 masterBus，绕过发闷滤波 */
export function playHeartbeat(fast = false) {
  if (!ensureContext()) return;
  const gap = fast ? 0.11 : 0.16;
  const peak = fast ? 0.75 : 0.55;
  tone({ freq: fast ? 74 : 62, to: 36, peak, attack: 0.006, decay: 0.12, bus: masterBus });
  tone({ freq: fast ? 66 : 54, to: 32, t: gap, peak: peak * 0.7, attack: 0.006, decay: 0.14, bus: masterBus });
}

/** 4. 金属护栏敲击：每次微调播放速率防机械感 */
export function playRailClang(worldPos = null) {
  if (!ensureContext()) return;
  const rate = 0.93 + Math.random() * 0.14;
  if (hasRealAudio('sfx_rail_hit')) {
    playSlot('sfx_rail_hit', { worldPos, wardWet: 0.32, rate });
    return;
  }
  const partials = [
    [1180, 0.22, 0.35],
    [1870, 0.16, 0.28],
    [2640, 0.12, 0.22],
    [3520, 0.08, 0.16],
    [4410, 0.05, 0.12],
  ];
  for (const [freq, peak, decay] of partials) {
    tone({ freq: freq * rate, peak, attack: 0.002, decay });
  }
  noiseBurst({ peak: 0.25, decay: 0.05, filter: 'highpass', freq: 2500 });
}

/** 5. 妈妈口袋手机：双拍震动 + 轻柔来电铃 */
export function playPhoneRing(worldPos = null) {
  if (!ensureContext()) return;
  if (hasRealAudio('sfx_phone_ring')) {
    playSlot('sfx_phone_ring', { worldPos, wardWet: 0.28 });
    return;
  }
  const buzz = () => {
    tone({ type: 'square', freq: 62, to: 48, peak: 0.16, attack: 0.004, decay: 0.12 });
    tone({ type: 'square', freq: 58, to: 46, t: 0.16, peak: 0.13, attack: 0.004, decay: 0.12 });
  };
  buzz();
  buzz();
  // 轻柔来电铃（两声）
  for (let i = 0; i < 2; i += 1) {
    const t = 0.9 + i * 0.55;
    tone({ freq: 880, peak: 0.09, t, attack: 0.01, decay: 0.22 });
    tone({ freq: 1320, peak: 0.05, t, attack: 0.01, decay: 0.2 });
  }
}

/** 6. 陶瓷碎裂：多层瞬态爆裂 + 错落瓷片弹跳 */
export function playCeramicShatter(worldPos = null) {
  if (!ensureContext()) return;
  if (hasRealAudio('sfx_cup_shatter')) {
    playSlot('sfx_cup_shatter', { worldPos, wardWet: 0.34 });
    return;
  }
  noiseBurst({ peak: 0.6, decay: 0.28, filter: 'highpass', freq: 3200 });
  noiseBurst({ t: 0.03, peak: 0.35, decay: 0.45, filter: 'bandpass', freq: 5200, q: 1.2 });
  for (let i = 0; i < 7; i += 1) {
    tone({
      freq: 2600 + Math.random() * 3400,
      t: 0.02 + i * 0.045 + Math.random() * 0.02,
      peak: 0.15,
      attack: 0.002,
      decay: 0.07 + Math.random() * 0.1,
    });
  }
}

/** 7. 破晓和弦（真钢琴缺失时的补充铺底） */
export function playDawnChord() {
  if (!ensureContext()) return;
  const notes = [261.63, 329.63, 392.0, 523.25];
  notes.forEach((freq, i) => {
    tone({
      type: i === 3 ? 'sine' : 'triangle',
      freq,
      t: i * 0.35,
      peak: i === 3 ? 0.08 : 0.13,
      attack: 0.02,
      decay: 1.6,
      bus: bgmBus,
    });
  });
}

/** 8. 耳鸣：3600Hz 渐强正弦，直连 masterBus 绕过发闷滤波 */
export function playTinnitus(durationSec = 8) {
  if (!ensureContext()) return { stop() {} };
  stopTinnitus();
  const t0 = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = 3600;
  const g = ctx.createGain();
  const level = 0.045;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(level, t0 + Math.min(1.6, durationSec * 0.3));
  g.gain.setValueAtTime(level, t0 + durationSec);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + durationSec + 0.4);
  osc.connect(g).connect(masterBus);
  osc.start(t0);
  osc.stop(t0 + durationSec + 0.5);
  tinnitusHandle = { osc, g };
  return { stop: stopTinnitus };
}

export function stopTinnitus() {
  if (!tinnitusHandle || !ctx) return;
  const { osc, g } = tinnitusHandle;
  tinnitusHandle = null;
  const t = ctx.currentTime;
  try {
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    osc.stop(t + 0.3);
  } catch {
    /* 已自然结束 */
  }
}

// ------------------------------------------------------------ 濒死滤波
/** 濒死发闷：1.4s 拉低到 720Hz；解除时 0.1s 弹回 20000Hz */
export function setCrisisMuffle(on) {
  if (!ensureContext()) return;
  crisisMuffled = !!on;
  const t = ctx.currentTime;
  const target = on ? MUFFLE_FREQ : OPEN_FREQ;
  const dur = on ? 1.4 : 0.1;
  crisisFilter.frequency.cancelScheduledValues(t);
  crisisFilter.frequency.setValueAtTime(crisisFilter.frequency.value, t);
  crisisFilter.frequency.linearRampToValueAtTime(target, t + dur);
  applyLevels();
}

// ------------------------------------------------------------ BGM
function stopBgmKey(key, fade = 0) {
  const player = bgmPlayers.get(key);
  if (!player) return;
  bgmPlayers.delete(key);
  const t = ctx.currentTime;
  try {
    player.gain.gain.cancelScheduledValues(t);
    player.gain.gain.setValueAtTime(player.gain.gain.value, t);
    player.gain.gain.linearRampToValueAtTime(0.0001, t + Math.max(0.05, fade));
    player.source.stop(t + Math.max(0.05, fade) + 0.05);
  } catch {
    /* 已停止 */
  }
}

/** 淡入 BGM：真音频优先，程序化兜底；真音频带极轻混响胶水 */
export async function fadeInBgm(key, fade = 2.5) {
  if (!ensureContext()) return;
  const cfg = AUDIO_KEYS[key];
  if (!cfg) return;
  // 同名先停，避免叠加
  stopBgmKey(key, fade);
  const buf = await resolveBuffer(key);
  if (!buf || !ctx) return;
  const isReal = !!bufferCache.get(key);
  const source = ctx.createBufferSource();
  source.buffer = buf;
  source.loop = true;
  const gain = ctx.createGain();
  const t = ctx.currentTime;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(cfg.gain ?? 0.2, t + fade);
  source.connect(gain).connect(bgmBus);
  // 真音乐自带室感，只给极轻胶水；程序化钢琴需要更明显一点
  const wet = isReal ? 0.08 : 0.38;
  const wetGain = ctx.createGain();
  wetGain.gain.value = wet;
  gain.connect(wetGain).connect(memorySend);
  source.start();
  bgmPlayers.set(key, { source, gain });
}

/** 淡出 BGM */
export function fadeOutBgm(key, fade = 2.5) {
  if (!ctx) return;
  stopBgmKey(key, fade);
}

/** 环境底噪（病房空调）淡入 */
export async function fadeInAmbience(key = 'amb_ward', fade = 2.0) {
  if (!ensureContext()) return;
  const buf = await resolveBuffer(key);
  if (!buf || !ctx) return;
  if (ambPlayer) {
    try {
      ambPlayer.source.stop();
    } catch {
      /* 已停止 */
    }
    ambPlayer = null;
  }
  const source = ctx.createBufferSource();
  source.buffer = buf;
  source.loop = true;
  const gain = ctx.createGain();
  const t = ctx.currentTime;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(1, t + fade);
  source.connect(gain).connect(ambienceBus);
  source.start();
  ambPlayer = { source, gain };
}

export function fadeOutAmbience(fade = 1.5) {
  if (!ctx || !ambPlayer) return;
  const player = ambPlayer;
  ambPlayer = null;
  const t = ctx.currentTime;
  try {
    player.gain.gain.cancelScheduledValues(t);
    player.gain.gain.setValueAtTime(player.gain.gain.value, t);
    player.gain.gain.linearRampToValueAtTime(0.0001, t + fade);
    player.source.stop(t + fade + 0.05);
  } catch {
    /* 已停止 */
  }
}

// ------------------------------------------------------------ 人声
/**
 * 播放长辈人声：vo_mom_fruit 走病房混响 + 3D 定位；
 * vo_nag_* 走记忆混响专线（耳边回响），并自动切掉上一句防重叠。
 */
export async function playVoice(key, { worldPos = null } = {}) {
  if (!ensureContext()) return null;
  const buf = await resolveBuffer(key, 2500);
  if (!buf || !hasRealAudio(key)) return null; // 没有真音频就静默跳过
  if (currentVoice) {
    try {
      currentVoice.source.stop();
    } catch {
      /* 已停止 */
    }
    currentVoice = null;
  }
  const source = ctx.createBufferSource();
  source.buffer = buf;
  const gain = ctx.createGain();
  gain.gain.value = 1;
  const head = spatial(source, worldPos);
  const isNag = key.startsWith('vo_nag');
  if (isNag) {
    routeOut(head, { bus: voMemoryBus, dry: 0.85, wet: 0.42, wetNode: memorySend });
  } else {
    routeOut(head, { bus: voBus, dry: 1, wet: 0.28, wetNode: wardSend });
  }
  source.start();
  currentVoice = { source, gain };
  applyLevels();
  source.onended = () => {
    if (currentVoice && currentVoice.source === source) {
      currentVoice = null;
      applyLevels();
    }
  };
  return source;
}

// ------------------------------------------------------------ 静音
export function setMuted(on) {
  muted = !!on;
  if (!ctx) return muted;
  const t = ctx.currentTime;
  masterMute.gain.cancelScheduledValues(t);
  masterMute.gain.setTargetAtTime(muted ? 0.0001 : 1, t, 0.03);
  return muted;
}

export function isMuted() {
  return muted;
}

export function toggleMuted() {
  return setMuted(!muted);
}

// ------------------------------------------------------------ 生命周期
/** 单关重来：立刻切断耳鸣 / 未播完人声 / 手机铃，并恢复滤波 */
export function stopTransient() {
  if (!ctx) return;
  stopTinnitus();
  if (currentVoice) {
    try {
      currentVoice.source.stop();
    } catch {
      /* 已停止 */
    }
    currentVoice = null;
  }
  if (activeRing) {
    try {
      activeRing.stop();
    } catch {
      /* 已停止 */
    }
    activeRing = null;
  }
  crisisMuffled = false;
  const t = ctx.currentTime;
  crisisFilter.frequency.cancelScheduledValues(t);
  crisisFilter.frequency.setValueAtTime(crisisFilter.frequency.value, t);
  crisisFilter.frequency.linearRampToValueAtTime(OPEN_FREQ, t + 0.1);
  applyLevels();
}

/** 整局重玩：平滑淡出所有 BGM 与环境音，回到 08:00 寂静底噪 */
export function reset() {
  if (!ctx) return;
  stopTransient();
  [...bgmPlayers.keys()].forEach((k) => stopBgmKey(k, 0.8));
  fadeOutAmbience(0.8);
}

/**
 * 运行态自检（开发调试用）：返回总线 / 混响 / 滤波 / BGM 的关键状态快照。
 */
export function debugState() {
  if (!ctx) return { ready: false };
  return {
    ready: true,
    ctxState: ctx.state,
    crisisFreq: Math.round(crisisFilter.frequency.value),
    muffled: crisisMuffled,
    buses: {
      ambience: +ambienceBus.gain.value.toFixed(3),
      bgm: +bgmBus.gain.value.toFixed(3),
      sfx: +sfxBus.gain.value.toFixed(3),
      vo: +voBus.gain.value.toFixed(3),
      voMemory: +voMemoryBus.gain.value.toFixed(3),
    },
    reverb: {
      wardLen: wardConv.buffer ? +wardConv.buffer.duration.toFixed(3) : 0,
      memoryLen: memoryConv.buffer ? +memoryConv.buffer.duration.toFixed(3) : 0,
    },
    bgm: [...bgmPlayers.keys()],
    muted,
  };
}

/** 预取：静音按钮 / 开场阶段提前把真音频缓冲拉进来 */
export async function preload() {
  if (!ensureContext()) return;
  if (!manifestEntries) await loadManifest();
  const keys = Object.keys(AUDIO_KEYS);
  await Promise.all(keys.map((k) => loadBuffer(k)));
}
