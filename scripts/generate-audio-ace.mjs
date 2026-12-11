/**
 * 本地 ACE-Step 1.5 自动出曲脚本（零新增依赖，仅用 Node 原生模块）。
 *
 * 用法：
 *   node scripts/generate-audio-ace.mjs                 # 批量生成缺失的曲目
 *   node scripts/generate-audio-ace.mjs --force         # 全部重抽
 *   node scripts/generate-audio-ace.mjs --only=bgm_dawn,bgm_dusk
 *   node scripts/generate-audio-ace.mjs --seed=42
 *
 * 环境变量：
 *   ACESTEP_API_URL   默认 http://127.0.0.1:8001
 *   ACESTEP_API_KEY   可选，存在时附带 Authorization: Bearer <key>
 *   ACESTEP_MODEL     可选，存在时作为 model 字段提交
 *
 * 退出码：0 = 正常结束（含“服务未启动，优雅退出”）；非 0 = 生成失败。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'audio');

const API_URL = (process.env.ACESTEP_API_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
const API_KEY = process.env.ACESTEP_API_KEY || '';
const MODEL = process.env.ACESTEP_MODEL || '';
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 900000;

/** 内置曲目清单：精准贴合《24小时自救》三幕情绪 */
const TRACKS = [
  {
    key: 'bgm_dawn',
    file: 'bgm_dawn.mp3',
    duration: 50,
    bpm: 68,
    key_scale: 'C major',
    prompt:
      'Minimalist emotional solo piano with delicate warm music box sparkle, slow breathing tender melody, golden morning sunrise sunlight feeling, bittersweet relief after surviving a fragile night, intimate cozy Pixar cinematic soundtrack, soft dynamic touch, no drums, no bass, no vocals',
  },
  {
    key: 'bgm_dusk',
    file: 'bgm_dusk.mp3',
    duration: 36,
    bpm: 60,
    key_scale: 'D minor',
    prompt:
      'Ultra minimal dark warm cinematic ambient drone, subtle low cello sustain and very faint distant soft clock pulse, quiet dusk exhaustion atmosphere, fragile uneasy silence, very sparse and understated, no heavy melody, no drums, no vocals',
  },
  {
    key: 'bgm_day_soft',
    file: 'bgm_day_soft.mp3',
    duration: 32,
    bpm: 76,
    key_scale: 'F major',
    prompt:
      'Very quiet gentle warm lullaby acoustic celesta and soft felt piano chords, sparse innocent pediatric room warmth, delicate airy minimal background score, extremely calm and unobtrusive, no drums, no percussion, no vocals',
  },
];

// ------------------------------------------------------------ 参数解析
function parseArgs(argv) {
  const out = { force: false, only: [], seed: null };
  for (const arg of argv) {
    if (arg === '--force') out.force = true;
    else if (arg.startsWith('--only=')) {
      out.only = arg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--seed=')) {
      const n = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isFinite(n)) out.seed = n;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

// ------------------------------------------------------------ 工具
function log(...parts) {
  console.log(...parts);
}

/** 定位 ffmpeg：优先 FFMPEG_PATH 环境变量，其次 PATH，最后常见安装目录 */
function findFfmpeg() {
  const candidates = [];
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  candidates.push('ffmpeg');
  candidates.push(
    'D:\\Program Files\\EVCapture\\ffmpeg.exe',
    'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    'D:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe'
  );
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['-version'], { stdio: 'ignore', windowsHide: true });
      if (r.status === 0) return c;
    } catch {
      /* 忽略 */
    }
  }
  return null;
}

async function apiFetch(pathname, { method = 'POST', body = null } = {}) {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (API_KEY) headers.Authorization = 'Bearer ' + API_KEY;
  const res = await fetch(API_URL + pathname, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

/** 服务可达性探测：任何 HTTP 响应都算“服务在跑” */
async function pingServer() {
  try {
    const res = await fetch(API_URL + '/', { method: 'GET' });
    return res.status > 0;
  } catch {
    try {
      const res = await fetch(API_URL + '/health', { method: 'GET' });
      return res.status > 0;
    } catch {
      return false;
    }
  }
}

// ------------------------------------------------------------ ACE-Step 异步任务流
function pickAudioPath(payload) {
  // 兼容多种返回结构：data 为数组 / 对象；result 为 JSON 字符串 / 对象
  const candidates = [];
  const collect = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach(collect);
      return;
    }
    for (const key of ['audio_path', 'audioPath', 'file', 'path', 'url', 'audio_url', 'audio']) {
      if (typeof obj[key] === 'string' && obj[key]) candidates.push(obj[key]);
    }
    for (const key of ['data', 'result', 'output', 'audios', 'files']) {
      const v = obj[key];
      if (Array.isArray(v)) v.forEach(collect);
      else if (typeof v === 'string' && (key === 'result' || key === 'audio')) {
        try {
          collect(JSON.parse(v));
        } catch {
          /* 不是 JSON，忽略 */
        }
      } else if (v && typeof v === 'object') collect(v);
    }
  };
  collect(payload);
  return candidates.find((c) => c) || null;
}

async function submitTask(track) {
  const body = {
    prompt: track.prompt,
    lyrics: '[Instrumental]',
    audio_duration: track.duration,
    bpm: track.bpm,
    key_scale: track.key_scale,
    thinking: true,
    inference_steps: 8,
  };
  if (MODEL) body.model = MODEL;
  if (args.seed !== null) body.seed = args.seed;
  const res = await apiFetch('/release_task', { body });
  if (!res.ok) {
    throw new Error('提交任务失败 HTTP ' + res.status + '：' + (res.text || '').slice(0, 300));
  }
  const taskId =
    res.json?.task_id ?? res.json?.taskId ?? res.json?.id ?? res.json?.data?.task_id ?? null;
  if (!taskId) throw new Error('未取得 task_id：' + (res.text || '').slice(0, 300));
  return taskId;
}

async function pollTask(taskId) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await apiFetch('/query_result', { body: { task_id_list: [taskId] } });
    const payload = res.json ?? {};
    const items = Array.isArray(payload.data) ? payload.data : payload.data ? [payload.data] : [];
    for (const item of items) {
      const st = item?.status;
      if (st === 1 || st === '1') {
        // 成功：item.result 通常是 JSON 字符串，内含 file/url
        let inner = item.result;
        if (typeof inner === 'string') {
          try {
            inner = JSON.parse(inner);
          } catch {
            /* 保持原样 */
          }
        }
        return { ...item, result: inner, inner };
      }
      if (st === 2 || st === '2') {
        throw new Error('ACE-Step 任务失败：' + (item.message || item.error || '未知错误'));
      }
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  throw new Error('轮询超时（' + POLL_TIMEOUT_MS / 1000 + 's）');
}

async function downloadAudio(audioPath) {
  let url;
  if (/^https?:\/\//i.test(audioPath)) url = audioPath;
  else if (audioPath.startsWith('/v1/audio')) url = API_URL + audioPath;
  else url = API_URL + '/v1/audio?path=' + encodeURIComponent(audioPath);
  const headers = {};
  if (API_KEY) headers.Authorization = 'Bearer ' + API_KEY;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error('下载音频失败 HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

// ------------------------------------------------------------ 后处理
/** ffmpeg 响度统一 + 淡入淡出 + 压成 112kbps mp3 */
function postprocess(rawBuf, track, ffmpegPath) {
  const tmpRaw = path.join(OUT_DIR, '_tmp_' + track.key + '.raw');
  const tmpOut = path.join(OUT_DIR, '_tmp_' + track.key + '.mp3');
  fs.writeFileSync(tmpRaw, rawBuf);
  const fadeOutStart = Math.max(0.5, track.duration - 2);
  const filter = 'loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=1.2,afade=t=out:st=' + fadeOutStart.toFixed(2) + ':d=2.0';
  const r = spawnSync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-i', tmpRaw, '-af', filter, '-codec:a', 'libmp3lame', '-b:a', '112k', tmpOut],
    { stdio: 'ignore', windowsHide: true }
  );
  fs.rmSync(tmpRaw, { force: true });
  if (r.status !== 0) {
    fs.rmSync(tmpOut, { force: true });
    return null;
  }
  const out = fs.readFileSync(tmpOut);
  fs.rmSync(tmpOut, { force: true });
  return out;
}

// ------------------------------------------------------------ 主流程
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const onlySet = new Set(args.only);
  const targets = TRACKS.filter((t) => {
    if (onlySet.size && !onlySet.has(t.key)) return false;
    const exists = fs.existsSync(path.join(OUT_DIR, t.file));
    return args.force || !exists;
  });

  if (!targets.length) {
    log('[ace] 没有需要生成的曲目（目标文件均已存在）。加 --force 可全部重抽。');
    return 0;
  }

  log('[ace] 目标服务：' + API_URL);
  const alive = await pingServer();
  if (!alive) {
    log('');
    log('[ace] 无法连接本地 ACE-Step 服务（端口 ' + new URL(API_URL).port + ' 无响应）。');
    log('[ace] 请先在 ACE-Step-1.5 目录运行 start_api_server.bat 或 uv run acestep-api 启动 8001 端口服务。');
    log('[ace] 已跳过生成，游戏仍可用程序化兜底音频正常运行。');
    return 0;
  }

  const ffmpegPath = findFfmpeg();
  if (!ffmpegPath) log('[ace] 未检测到 ffmpeg，将直接保存原始音频（体积可能偏大）。');
  else log('[ace] ffmpeg：' + ffmpegPath);

  let failed = 0;
  for (const track of targets) {
    log('');
    log('[ace] ▶ ' + track.key + '（' + track.duration + 's / ' + track.bpm + ' BPM / ' + track.key_scale + '）');
    try {
      const taskId = await submitTask(track);
      log('[ace]   task_id = ' + taskId + '，轮询生成结果…');
      const payload = await pollTask(taskId);
      const audioPath = pickAudioPath(payload) || pickAudioPath(payload.inner);
      if (!audioPath) throw new Error('未能从返回结果解析出音频路径');
      log('[ace]   音频路径：' + audioPath);
      const raw = await downloadAudio(audioPath);
      let final = raw;
      if (ffmpegPath) {
        const compressed = postprocess(raw, track, ffmpegPath);
        if (compressed) {
          final = compressed;
          log('[ace]   已完成响度统一与 112kbps 压缩。');
        } else {
          log('[ace]   ffmpeg 处理失败，保留原始音频。');
        }
      }
      const outPath = path.join(OUT_DIR, track.file);
      fs.writeFileSync(outPath, final);
      log('[ace]   ✔ 已保存 ' + path.relative(ROOT, outPath) + '（' + (final.length / 1024).toFixed(1) + ' KB）');
    } catch (err) {
      failed += 1;
      log('[ace]   ✘ ' + track.key + ' 失败：' + (err?.message ?? err));
    }
  }

  log('');
  log('[ace] 完成：成功 ' + (targets.length - failed) + ' / ' + targets.length + '。');
  if (failed) log('[ace] 有 ' + failed + ' 首失败，可单独重抽：node scripts/generate-audio-ace.mjs --only=' + targets.map((t) => t.key).join(','));
  return failed ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('[ace] 未预期的错误：' + (err?.message ?? err));
    process.exitCode = 0; // 生成失败不阻塞后续流程
  });
