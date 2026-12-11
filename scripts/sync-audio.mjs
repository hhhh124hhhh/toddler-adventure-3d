/**
 * 音频同步入库脚本（零新增依赖，仅用 Node 原生模块）。
 *
 * 扫描 public/audio/ 下所有 .mp3 / .ogg / .wav / .flac，
 * 按 AUDIO_KEYS 槽位表匹配，生成 public/audio/manifest.json，
 * 并打印管线状态表与体积体检报告。
 *
 * 退出码恒为 0：本地 ACE 服务没开、音频缺失都不影响离线打包。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(ROOT, 'public', 'audio');
const MANIFEST = path.join(AUDIO_DIR, 'manifest.json');

const EXT = ['.mp3', '.ogg', '.wav', '.flac'];

/** 完整槽位表：键名 → { kind, max KB } */
const AUDIO_KEYS = {
  bgm_day_soft: { kind: 'bgm', maxKB: 1800 },
  bgm_dusk: { kind: 'bgm', maxKB: 1800 },
  bgm_dawn: { kind: 'bgm', maxKB: 1800 },
  amb_ward: { kind: 'amb', maxKB: 1800 },
  sfx_bell: { kind: 'sfx', maxKB: 300 },
  sfx_fall: { kind: 'sfx', maxKB: 300 },
  sfx_rail_hit: { kind: 'sfx', maxKB: 300 },
  sfx_phone_ring: { kind: 'sfx', maxKB: 300 },
  sfx_cup_shatter: { kind: 'sfx', maxKB: 300 },
  vo_mom_fruit: { kind: 'vo', maxKB: 900 },
  vo_nag_08: { kind: 'vo', maxKB: 900 },
  vo_nag_10_choke: { kind: 'vo', maxKB: 900 },
  vo_nag_10_allergy: { kind: 'vo', maxKB: 900 },
  vo_nag_17: { kind: 'vo', maxKB: 900 },
};

function fmtKB(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}

function main() {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  // ---- 扫描目录 ----
  const files = fs.existsSync(AUDIO_DIR)
    ? fs.readdirSync(AUDIO_DIR).filter((f) => EXT.includes(path.extname(f).toLowerCase()))
    : [];

  const entries = {};
  const sizes = {};
  for (const key of Object.keys(AUDIO_KEYS)) {
    const hit = files.find((f) => path.basename(f, path.extname(f)) === key);
    if (hit) {
      entries[key] = hit;
      sizes[key] = fs.statSync(path.join(AUDIO_DIR, hit)).size;
    }
  }

  // ---- 写 manifest ----
  const manifest = {
    updatedAt: new Date().toISOString(),
    entries,
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // ---- 管线状态表 ----
  console.log('');
  console.log('=== 音频管线状态表 ===');
  console.log('槽位'.padEnd(18) + '来源'.padEnd(22) + '体积');
  console.log('-'.repeat(58));
  for (const [key, cfg] of Object.entries(AUDIO_KEYS)) {
    const real = entries[key];
    const source = real ? '真音频 ' + real : '程序化兜底';
    console.log(key.padEnd(18) + source.padEnd(22) + (real ? fmtKB(sizes[key]) : '—'));
  }
  const extra = files.filter((f) => !Object.keys(AUDIO_KEYS).includes(path.basename(f, path.extname(f))));
  if (extra.length) {
    console.log('');
    console.log('未被槽位表认领（不影响运行）：' + extra.join(', '));
  }

  // ---- 体积体检 ----
  const warnings = [];
  let total = 0;
  for (const [key, size] of Object.entries(sizes)) {
    total += size;
    const limit = AUDIO_KEYS[key].maxKB * 1024;
    if (size > limit) {
      warnings.push(
        key + ' 体积 ' + fmtKB(size) + ' 超过上限 ' + AUDIO_KEYS[key].maxKB + ' KB，建议用 ffmpeg 压制后再入库'
      );
    }
  }
  if (total > 4 * 1024 * 1024) {
    warnings.push('音频总包 ' + fmtKB(total) + ' 超过 4 MB，建议整体压缩（mp3 96~128kbps）');
  }

  console.log('');
  console.log('=== 体积体检 ===');
  console.log('文件数：' + files.length + '，已接管槽位：' + Object.keys(entries).length + '，总大小：' + fmtKB(total));
  if (warnings.length) {
    console.log('');
    console.log('⚠ 告警：');
    warnings.forEach((w) => console.log('  - ' + w));
  } else {
    console.log('✅ 体积全部达标。');
  }
  console.log('');
  console.log('manifest 已写入：' + path.relative(ROOT, MANIFEST));
  console.log('');
}

try {
  main();
} catch (err) {
  console.error('[audio:sync] 同步失败：' + (err?.message ?? err));
  console.error('[audio:sync] 已保留原有 manifest，继续执行后续构建。');
}
process.exitCode = 0;
