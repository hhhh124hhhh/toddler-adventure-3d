/**
 * 模型同步入库脚本（零新增依赖，仅用 Node 原生模块）。
 *
 * 扫描 public/models/ 下所有 .glb，解析每个 GLB 内嵌的 JSON chunk，
 * 得出「动画片段名 / 是否带骨骼 / 骨骼节点名」，再据此生成
 * public/models/mom_anims.json —— 妈妈「一主多动」动画清单。
 *
 * 铁律：
 *   - 只登记本地真实存在的文件；清单里没有的文件运行时绝不发起请求（零 404）。
 *   - 兼容两种产出方式：
 *       ① 单文件多轨：一个 GLB 里含多条动画 → 全部登记到同一 file；
 *       ② 多文件分轨：每个 GLB 一条动作 → 各自登记。
 *   - 退出码恒为 0：GLB 缺失 / 解析失败都不影响离线打包。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MODELS_DIR = path.join(ROOT, 'public', 'models');
const MANIFEST = path.join(MODELS_DIR, 'mom_anims.json');
/** 运行时索引（ESM 模块，供 src/ 静态 import，避免运行期 fetch 清单造成 404） */
const RUNTIME_INDEX = path.join(ROOT, 'src', 'world', 'modelIndex.gen.js');

/**
 * 动作槽位关键词表（与 src/world/characters.js 的 SLOT_KEYWORDS 保持一致）。
 * 匹配对象：GLB 文件名 + GLB 内部动画片段名，两者任一命中即算该槽。
 */
const SLOT_KEYWORDS = {
  idle_tired: ['idle', 'stand', 'breath', 'tired'],
  lean_feed: ['feed', 'offer', 'fruit', 'give'],
  turn_phone: ['phone', 'call', 'talk'],
  panic_hug: ['panic', 'hug', 'alarm', 'surprised'],
};

/** 期望的 4 个 P0 妈妈 GLB（缺失时只在报告里提示，不影响运行） */
const EXPECTED = [
  'mom_idle_stand.glb',
  'mom_offer_fruit.glb',
  'mom_phone_hand_ear.glb',
  'mom_alarm_hug.glb',
];

/** 主模型优先级：带骨骼的 idle 优先，其次 mom.glb */
const PRIMARY_PREFERENCE = ['mom_idle_stand.glb', 'mom.glb'];

function fmtKB(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}

/** 归一化名字：小写 + 去掉空格 / 下划线 / 连字符 */
function norm(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

/** 名字是否命中该槽位的任意关键词 */
function matchSlot(name, slot) {
  const n = norm(name);
  if (!n) return false;
  return SLOT_KEYWORDS[slot].some((k) => n.includes(k));
}

/**
 * 解析 GLB 内嵌的 JSON chunk：
 *   返回 { animations:[名字], hasSkin:boolean, boneNames:[...] }
 * 失败一律返回 null（不抛错）。
 */
function parseGlb(file) {
  try {
    const buf = fs.readFileSync(file);
    if (buf.length < 20) return null;
    if (buf.toString('ascii', 0, 4) !== 'glTF') return null;
    const jsonLength = buf.readUInt32LE(12);
    const jsonType = buf.readUInt32LE(16);
    const JSON_CHUNK = 0x4e4f534a; // 'JSON'
    if (jsonType !== JSON_CHUNK) return null;
    const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLength));
    const animations = (json.animations ?? []).map((a) => a.name ?? '');
    const hasSkin = Array.isArray(json.skins) && json.skins.length > 0;
    const nodeNames = (json.nodes ?? []).map((n) => n.name ?? '');
    const boneNames = nodeNames.filter((n) => /right.?hand|hand_?r$|rhand/i.test(n));
    return { animations, hasSkin, boneNames };
  } catch {
    return null;
  }
}

/**
 * 为某个槽位挑一个来源：
 *   ① 主模型自身的片段（单文件多轨）
 *   ② 文件名命中的其它 GLB（多文件分轨，优先取槽位同名片段，否则 animations[0]）
 *   ③ 其它 GLB 内部片段名命中（兜底）
 */
function pickSlot(slot, files, primary) {
  const keys = SLOT_KEYWORDS[slot];

  if (primary) {
    const idx = primary.animations.findIndex((n) => matchSlot(n, slot));
    if (idx >= 0) {
      return {
        file: primary.name,
        clip: primary.animations[idx],
        clipIndex: idx,
        source: 'primary',
      };
    }
  }

  for (const f of files) {
    if (f.name === primary?.name) continue;
    const base = f.name.replace(/\.glb$/i, '');
    if (!matchSlot(base, slot)) continue;
    const idx = f.animations.findIndex((n) => matchSlot(n, slot));
    return {
      file: f.name,
      clip: idx >= 0 ? f.animations[idx] : f.animations[0] ?? null,
      clipIndex: idx >= 0 ? idx : 0,
      source: 'file',
    };
  }

  for (const f of files) {
    if (f.name === primary?.name) continue;
    const idx = f.animations.findIndex((n) => matchSlot(n, slot));
    if (idx >= 0) {
      return {
        file: f.name,
        clip: f.animations[idx],
        clipIndex: idx,
        source: 'file',
      };
    }
  }

  return null;
}

function main() {
  fs.mkdirSync(MODELS_DIR, { recursive: true });

  // ---- 扫描目录 ----
  const names = fs.existsSync(MODELS_DIR)
    ? fs.readdirSync(MODELS_DIR).filter((f) => f.toLowerCase().endsWith('.glb')).sort()
    : [];

  const files = [];
  for (const name of names) {
    const full = path.join(MODELS_DIR, name);
    let stat = null;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    const info = parseGlb(full);
    files.push({
      name,
      bytes: stat.size,
      animations: info?.animations ?? [],
      hasSkin: info?.hasSkin ?? false,
      boneNames: info?.boneNames ?? [],
    });
  }

  // ---- 选主模型：优先带骨骼的 idle 文件，其次 mom.glb，最后任意带骨骼的 mom 文件 ----
  const momFiles = files.filter((f) => /^mom/i.test(f.name));
  let primary = null;
  for (const pref of PRIMARY_PREFERENCE) {
    const hit = momFiles.find((f) => f.name.toLowerCase() === pref.toLowerCase());
    if (hit) {
      primary = hit;
      break;
    }
  }
  if (!primary) {
    primary = momFiles.find((f) => f.hasSkin) ?? momFiles[0] ?? null;
  }

  // ---- 槽位映射 ----
  const slots = {};
  for (const slot of Object.keys(SLOT_KEYWORDS)) {
    const hit = pickSlot(slot, momFiles, primary);
    if (hit) slots[slot] = hit;
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    generator: 'scripts/sync-models.mjs',
    expected: EXPECTED,
    models: files.map((f) => ({
      name: f.name,
      bytes: f.bytes,
      animations: f.animations,
      hasSkin: f.hasSkin,
      boneNames: f.boneNames,
    })),
    mom: {
      primary: primary?.name ?? null,
      primarySkinned: primary?.hasSkin ?? false,
      slots,
    },
  };

  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // ---- 同步产出一份可静态 import 的运行时清单 ----
  // 为什么要有它：运行期如果去 fetch manifest.json，清单本身缺失就会产生一个 404。
  // 生成成 ESM 模块后，characters.js / modelSource.js 直接静态 import，
  // 「文件在不在」由构建期决定，运行期只对真实存在的 GLB 发起请求 —— 零 404。
  const runtimeIndex = {
    // 文件名 → 该文件的动画片段 / 骨骼信息（供 characters.js 判定右手骨骼）
    files: Object.fromEntries(
      files.map((f) => [
        f.name,
        { bytes: f.bytes, animations: f.animations, hasSkin: f.hasSkin, boneNames: f.boneNames },
      ])
    ),
    // 妈妈「一主多动」映射：槽位 → { file, clip, clipIndex }
    mom: manifest.mom,
  };
  const genModule = [
    '/**',
    ' * 自动生成文件 —— 请勿手工编辑。',
    ' * 由 scripts/sync-models.mjs 在构建前生成。',
    ' * 静态 import 的好处：运行期不需要 fetch 任何清单文件，零 404。',
    ' */',
    '',
    'export const MODEL_INDEX = ' + JSON.stringify(runtimeIndex, null, 2) + ';',
    '',
    'export const MODEL_FILE_NAMES = Object.keys(MODEL_INDEX.files);',
    '',
    '/** 该文件是否真实存在于 public/models/（清单外 = 绝不发起请求） */',
    'export function hasModelFile(name) {',
    '  return Object.prototype.hasOwnProperty.call(MODEL_INDEX.files, name);',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(RUNTIME_INDEX, genModule, 'utf8');

  // ---- 状态表 ----
  console.log('');
  console.log('=== 妈妈动画管线状态表 ===');
  console.log('槽位'.padEnd(14) + '来源文件'.padEnd(26) + '片段');
  console.log('-'.repeat(64));
  for (const slot of Object.keys(SLOT_KEYWORDS)) {
    const hit = slots[slot];
    console.log(
      slot.padEnd(14) +
      (hit ? hit.file : '—').padEnd(26) +
      (hit ? hit.clip ?? '(animations[0])' : '未就绪')
    );
  }
  console.log('');
  console.log('主模型：' + (primary ? primary.name + '（带骨骼：' + (primary.hasSkin ? '是' : '否') + '）' : '无'));
  console.log('已登记 GLB：' + files.length + ' 个');

  // ---- 期望文件体检 ----
  const missing = EXPECTED.filter((e) => !files.some((f) => f.name.toLowerCase() === e.toLowerCase()));
  console.log('');
  if (missing.length) {
    console.log('ℹ 待放入的 P0 妈妈 GLB（缺失不影响运行，只是暂无对应动作）：');
    missing.forEach((m) => console.log('  - public/models/' + m));
  } else {
    console.log('✅ 4 个 P0 妈妈 GLB 全部就位。');
  }

  const noSkin = files.filter((f) => f.animations.length && !f.hasSkin);
  if (noSkin.length) {
    console.log('');
    console.log('ℹ 下列 GLB 含动画但不带骨骼（跨文件注入需与主模型同骨架，否则不会生效）：');
    noSkin.forEach((f) => console.log('  - ' + f.name));
  }

  console.log('');
  console.log('manifest 已写入：' + path.relative(ROOT, MANIFEST));
  console.log('');
}

try {
  main();
} catch (err) {
  console.error('[models:sync] 同步失败：' + (err?.message ?? err));
  console.error('[models:sync] 已保留原有 manifest，继续执行后续构建。');
}
process.exitCode = 0;
