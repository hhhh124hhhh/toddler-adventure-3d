// V2Fun 幼童手臂（手 + 前臂）多视图生成脚本
//
// 用法:
//   node --env-file=.env tools/v2fun-toddler-arm.mjs --front <url> --side <url> --back <url>
//   node --env-file=.env tools/v2fun-toddler-arm.mjs --status
//
// 目标：生成一个「3 岁幼儿的右手 + 一小截前臂」模型，
//   用于 Web 端第一人称手部（toddler_hand_r.glb 的替代品）。
//
// 为什么需要重做（2026-12-13）：
//   现有 toddler_hand_r.glb 是**成人写实手**（v2fun 单图生 3D 的产物），
//   原始包围盒 ±32767（大量野几何），骨节粗大、指节分明。
//   缩放到幼儿手掌尺寸后，手掌仍保留成人比例，
//   补出来的小臂直径（3.75cm）比手掌还宽 → 渲染成横在画面上的肉色棒槌。
//   正确解法是用「幼童手臂」直接建模，模型自带正确的幼儿比例与前臂。
//
// 参数说明：
//   POST /api/v1/3d_models/meshes
//     input_image      单图生 3D 的参考图 URL
//     reference_images 多视图（正/侧/背）参考图 URL 数组
//     with_texture     是否烘焙贴图
//     pbr_texture      PBR 贴图
//     model            pro / fast
//   GET  /api/v1/3d_models/meshes/{task_uuid}  轮询任务

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.V2FUN_API_BASE || 'https://api.v2fun.art';
const KEY = process.env.V2FUN_API_KEY;
const OUT_DIR = join(ROOT, 'public', 'models');
const STATE_FILE = join(ROOT, 'tools', '.v2fun-toddler-arm.json');
const POLL_MS = 15000;
const MAX_WAIT_MS = 40 * 60 * 1000;

const OUT_ID = 'toddler_arm_r';
const OPTIONS = { with_texture: true, pbr_texture: true, hd_texture: false, model: 'pro' };

// 幼童手臂多视图参考图（正面 / 侧面 / 背面）。
//
// 这组图是专门为「幼童比例 + 细前臂」生成的：
//   原始 toddler_hand_r.glb 是成人写实手，补出来的小臂直径比手掌还宽；
//   这组参考图要求前臂约为手掌宽度的一半，肘端干净平切，
//   图生 3D 出来的模型自带正确的幼儿比例与细前臂。
const REFERENCE_IMAGES = {
  front: 'https://tuanjie-ai-prd.tos-cn-shanghai.volces.com/aigc/image/680078952e469a858ad6546dd645fe3a_imgv2.png',
  side: 'https://tuanjie-ai-prd.tos-cn-shanghai.volces.com/aigc/image/a920f8642f755ae33589c3412d00e184_imgv2.png',
  back: 'https://tuanjie-ai-prd.tos-cn-shanghai.volces.com/aigc/image/14d227f6b9a2c594c27e1ee6bf3c3ad9_imgv2.png',
};

if (!KEY) {
  console.error('缺少 V2FUN_API_KEY（.env 里配置，或用 --env-file=.env 启动）');
  process.exit(1);
}

const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
// 默认用内置的幼童手臂三视图；命令行可覆盖
const front = argOf('--front') || REFERENCE_IMAGES.front;
const side = argOf('--side') || REFERENCE_IMAGES.side;
const back = argOf('--back') || REFERENCE_IMAGES.back;

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 400)}`);
  return json;
}

const loadState = () => {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
};
const saveState = (s) => writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));

function glbUrl(task) {
  const metas = task.metadata || task.metadata_list || [];
  for (const m of metas) {
    for (const d of m.downloads || []) {
      if (d.asset_path && d.asset_path.endsWith('.glb')) return d.download_url;
    }
  }
  return null;
}

async function download(url, outPath) {
  mkdirSync(OUT_DIR, { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(outPath, buf);
  console.log(`[完成] ${outPath} (${(buf.length / 1024).toFixed(1)} KB)`);
}

async function submit() {
  // 多视图优先（三张：正/侧/背），退化到单图
  const body = { ...OPTIONS };
  if (front && side && back) {
    // V2Fun 官方文档：input_images 是对象，键为 front/left/back/right/...，
    // 值可为 HTTP/HTTPS URL。side2.png 是右手侧视图，映射到 right。
    body.input_images = { front, right: side, back };
  } else if (front) {
    body.input_image = front;
  } else {
    throw new Error('至少需要 --front <参考图 URL>');
  }
  const task = await api('/api/v1/3d_models/meshes', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  console.log(`[提交] task_uuid=${task.task_uuid} 队列=${task.queue_position ?? '?'}`);
  return task.task_uuid;
}

// ---- --status ----
if (argv.includes('--status')) {
  const state = loadState();
  if (!state.task_uuid) {
    console.log('没有任务记录');
    process.exit(0);
  }
  const task = await api(`/api/v1/3d_models/meshes/${state.task_uuid}`);
  console.log(`${task.status} ${task.progress ?? ''} ${task.stage ?? ''}`);
  process.exit(0);
}

// ---- 提交 + 轮询 ----
const state = loadState();
if (!state.task_uuid) {
  try {
    state.task_uuid = await submit();
    state.submitted_at = Date.now();
    saveState(state);
  } catch (e) {
    console.error(`[提交失败] ${e.message}`);
    process.exit(1);
  }
} else {
  console.log(`[续跑] task_uuid=${state.task_uuid}`);
}

const outPath = join(OUT_DIR, `${OUT_ID}.glb`);
const started = Date.now();
while (Date.now() - started < MAX_WAIT_MS) {
  let task;
  try {
    task = await api(`/api/v1/3d_models/meshes/${state.task_uuid}`);
  } catch (e) {
    console.error(`[轮询出错] ${e.message}`);
    await new Promise((r) => setTimeout(r, POLL_MS));
    continue;
  }
  console.log(`[状态] ${task.status} ${task.progress ?? ''} ${task.stage ?? ''}`);
  if (task.status === 'COMPLETED') {
    const url = glbUrl(task);
    if (!url) {
      console.error('任务完成但没有 GLB 下载链接');
      process.exit(3);
    }
    await download(url, outPath);
    saveState({ ...state, done: true, completed_at: Date.now() });
    console.log('全部完成。');
    process.exit(0);
  }
  if (task.status === 'FAILED') {
    console.error('任务失败:', JSON.stringify(task).slice(0, 500));
    process.exit(4);
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}

console.error('超时，仍未完成');
process.exit(2);
