import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
const ROOT = 'D:/three child/toddler-adventure-3d';
const BASE = process.env.V2FUN_API_BASE || 'https://api.v2fun.art';
const KEY = process.env.V2FUN_API_KEY;
const STATE = ROOT + '/tools/.v2fun-character-tasks.json';
const OUT = ROOT + '/public/models';
const PREV = ROOT + '/assets_src/character_previews';
mkdirSync(OUT, { recursive: true });
mkdirSync(PREV, { recursive: true });

async function api(path) {
  const res = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + KEY } });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(res.status + ' ' + text.slice(0, 300));
  return json;
}
async function download(url, out) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('下载失败 ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(out, buf);
  return buf.length;
}

const state = JSON.parse(readFileSync(STATE, 'utf8'));
for (const [id, info] of Object.entries(state)) {
  try {
    const task = await api('/api/v1/3d_models/meshes/' + info.task_uuid);
    console.log('[' + id + ']', task.status, 'progress', task.progress ?? '-', 'stage', task.stage ?? '-');
    if (task.status === 'COMPLETED') {
      const metas = task.metadata || [];
      const dl = [];
      for (const m of metas) for (const d of (m.downloads || [])) dl.push(d);
      for (const d of dl) {
        const path = String(d.asset_path || '');
        if (path.endsWith('.glb')) {
          const isTpose = /t_pose|tpose/i.test(path);
          const out = OUT + '/' + id + (isTpose ? '_tpose.glb' : '.glb');
          if (!existsSync(out)) {
            const bytes = await download(d.download_url, out);
            console.log('   下载', out, (bytes / 1048576).toFixed(2), 'MB');
          } else console.log('   已存在', out);
        }
      }
      for (const m of metas) {
        if (m.preview_image) {
          try {
            const url = typeof m.preview_image === 'string' ? m.preview_image : m.preview_image.url;
            if (url) { const bytes = await download(url, PREV + '/' + id + '_preview.png'); console.log('   预览图', (bytes/1024).toFixed(0), 'KB'); }
          } catch (e) { console.log('   预览图失败', e.message); }
        }
        if (m.t_pose_model) console.log('   t_pose:', typeof m.t_pose_model === 'string' ? m.t_pose_model : JSON.stringify(m.t_pose_model).slice(0,200));
      }
      state[id].status = 'COMPLETED';
      state[id].result = JSON.stringify(task.metadata || []).slice(0, 4000);
    } else if (task.status === 'FAILED') {
      console.log('   失败', JSON.stringify(task).slice(0, 300));
      state[id].status = 'FAILED';
    } else {
      state[id].status = task.status;
    }
  } catch (e) {
    console.log('[' + id + '] 查询出错', e.message);
  }
}
writeFileSync(STATE, JSON.stringify(state, null, 2));
