// V2Fun 图生 3D 批量工具
// 用法:
//   node --env-file=.env tools/v2fun-generate.mjs            # 生成所有缺失的资产
//   node --env-file=.env tools/v2fun-generate.mjs mug bell   # 只生成指定资产（按 id 前缀匹配）
//   node --env-file=.env tools/v2fun-generate.mjs --force bed # 覆盖已有 GLB
//   node --env-file=.env tools/v2fun-generate.mjs --status   # 只查任务状态
//
// 资产图必须是可以公网访问的 URL。GLB 输出到 public/models/<id>.glb。
// 任务状态记录在 tools/.v2fun-tasks.json，任务中断后重跑会接着轮询。

import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.V2FUN_API_BASE || 'https://api.v2fun.art';
const KEY = process.env.V2FUN_API_KEY;
const OUT_DIR = join(ROOT, 'public', 'models');
const STATE_FILE = join(ROOT, 'tools', '.v2fun-tasks.json');
const POLL_MS = 15000;
const MAX_WAIT_MS = 30 * 60 * 1000;

// 资产 id → 资产图 URL（与 D:\three child\美术资源\资产图 里的文件一一对应）
const ASSETS = {
  hospital_bed: 'https://aka.doubaocdn.com/s/uc8mBXr0Wr',
  nightstand: 'https://aka.doubaocdn.com/s/45SWjwPKiV',
  bedrail: 'https://aka.doubaocdn.com/s/bWsc23IpSu',
  bear_mug: 'https://aka.doubaocdn.com/s/onUhTEEcim',
  mug_shards: 'https://aka.doubaocdn.com/s/94BQRsi5xI',
  call_bell: 'https://aka.doubaocdn.com/s/4CDvojVPbO',
  fruit_tray: 'https://aka.doubaocdn.com/s/qN4mGiPks7',
  fruit_watermelon: 'https://aka.doubaocdn.com/s/UONxkUpS6F',
  fruit_grape: 'https://aka.doubaocdn.com/s/0JXavrUY3B',
  fruit_mango: 'https://aka.doubaocdn.com/s/Xf1WFwZTeL',
  med_bottle: 'https://aka.doubaocdn.com/s/MDzL4LyvPS',
  pill_spoon: 'https://aka.doubaocdn.com/s/TCwqT4mcSS',
};

// 生成参数：带贴图 + PBR，不开 8K（网页游戏用不起那么大的贴图）
const OPTIONS = { with_texture: true, pbr_texture: true, hd_texture: false };

if (!KEY) {
  console.error('缺少 V2FUN_API_KEY，请确认 .env 里有 V2FUN_API_KEY=...');
  process.exit(1);
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const statusOnly = args.includes('--status');
const filters = args.filter((a) => !a.startsWith('--'));

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}
function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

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
  if (!res.ok) {
    throw new Error(`${res.status} ${text.slice(0, 300)}`);
  }
  return json;
}

function pickIds() {
  const all = Object.keys(ASSETS);
  if (filters.length === 0) return all;
  const picked = all.filter((id) => filters.some((f) => id.includes(f)));
  if (picked.length === 0) {
    console.error('没有匹配的资产 id，可用 id:', all.join(', '));
    process.exit(1);
  }
  return picked;
}

async function submit(id) {
  const body = { input_image: ASSETS[id], ...OPTIONS };
  const task = await api('/api/v1/3d_models/meshes', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  console.log(`[提交] ${id} → ${task.task_uuid} (队列 ${task.queue_position})`);
  return task.task_uuid;
}

function glbUrl(task) {
  for (const m of task.metadata || []) {
    for (const d of m.downloads || []) {
      if (d.asset_path && d.asset_path.endsWith('.glb')) return d.download_url;
    }
  }
  return null;
}

async function download(id, url) {
  mkdirSync(OUT_DIR, { recursive: true });
  const out = join(OUT_DIR, `${id}.glb`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(out, buf);
  console.log(`[完成] ${id} → public/models/${id}.glb (${(buf.length / 1048576).toFixed(1)} MB)`);
  return buf.length;
}

const state = loadState();
const ids = pickIds();

if (statusOnly) {
  for (const id of ids) {
    const s = state[id];
    if (!s) {
      console.log(`${id}: 无任务记录`);
      continue;
    }
    const task = await api(`/api/v1/3d_models/meshes/${s.task_uuid}`);
    console.log(`${id}: ${task.status} ${task.progress ?? ''} ${task.stage ?? ''}`);
  }
  process.exit(0);
}

// 1) 提交
for (const id of ids) {
  const out = join(OUT_DIR, `${id}.glb`);
  if (existsSync(out) && !force) {
    console.log(`[跳过] ${id} 已有 GLB（--force 可覆盖）`);
    continue;
  }
  if (state[id]?.task_uuid && !force) {
    console.log(`[续跑] ${id} 已有任务 ${state[id].task_uuid}`);
    continue;
  }
  try {
    state[id] = { task_uuid: await submit(id), submitted_at: Date.now() };
    saveState(state);
  } catch (e) {
    console.error(`[失败] ${id} 提交出错: ${e.message}`);
  }
}

// 2) 轮询 + 下载
const pending = new Set(ids.filter((id) => state[id]?.task_uuid && !(existsSync(join(OUT_DIR, `${id}.glb`)) && !force)));
const started = Date.now();
while (pending.size > 0 && Date.now() - started < MAX_WAIT_MS) {
  for (const id of [...pending]) {
    try {
      const task = await api(`/api/v1/3d_models/meshes/${state[id].task_uuid}`);
      if (task.status === 'COMPLETED') {
        const url = glbUrl(task);
        if (!url) throw new Error('任务完成但没有 GLB 下载链接');
        await download(id, url);
        state[id].done = true;
        saveState(state);
        pending.delete(id);
      } else if (task.status === 'FAILED') {
        console.error(`[失败] ${id} 任务失败: ${JSON.stringify(task).slice(0, 300)}`);
        pending.delete(id);
      }
    } catch (e) {
      console.error(`[出错] ${id}: ${e.message}`);
    }
  }
  if (pending.size > 0) {
    console.log(`[等待] 剩余 ${pending.size} 个: ${[...pending].join(', ')}`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (pending.size > 0) {
  console.error('超时，仍未完成:', [...pending].join(', '));
  process.exit(2);
}
console.log('全部完成。');
