import { readFileSync, writeFileSync } from 'node:fs';
const ROOT = 'D:/three child/toddler-adventure-3d';
const BASE = process.env.V2FUN_API_BASE || 'https://api.v2fun.art';
const KEY = process.env.V2FUN_API_KEY;
const STATE = ROOT + '/tools/.v2fun-character-tasks.json';
const REF = ROOT + '/assets_src/character_refs';
const dataUrl = (p) => 'data:image/png;base64,' + readFileSync(p).toString('base64');
const HAND_PROMPT = '一只3岁幼童的肉嘟嘟右手与半截前臂，手指短小圆润自然微张（掌心略朝内），手腕处穿着宽松柔和的浅蓝白色细条纹棉质病号服袖口，前臂中段平整干净截断，柔和皮克斯Q版3D盲盒渲染风格，微哑光柔和材质，均匀白光，1:1正方形构图，纯白背景（#FFFFFF），45度角完整居中展示，无阴影，无文字杂物。';
const JOBS = {
  mom: { model: 'pro', input_images: { front: dataUrl(REF+'/mom_front.png'), left: dataUrl(REF+'/mom_left.png'), back: dataUrl(REF+'/mom_back.png') }, with_texture: true, pbr_texture: true },
  girl: { model: 'pro', input_images: { front: dataUrl(REF+'/girl_front.png'), left: dataUrl(REF+'/girl_left.png'), back: dataUrl(REF+'/girl_back.png') }, with_texture: true, pbr_texture: true },
  toddler_hand_r: { model: 'pro', prompt: HAND_PROMPT, with_texture: true, pbr_texture: true },
};
async function api(path, init = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json', ...(init.headers||{}) } });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(res.status + ' ' + text.slice(0, 300));
  return json;
}
let state = JSON.parse(readFileSync(STATE, 'utf8'));
for (const [id, body] of Object.entries(JOBS)) {
  try {
    const task = await api('/api/v1/3d_models/meshes', { method: 'POST', body: JSON.stringify(body) });
    state[id] = { task_uuid: task.task_uuid, submitted_at: Date.now(), status: task.status, model: body.model, multiview: !!body.input_images };
    console.log('[提交]', id, task.task_uuid, task.status, 'queue', task.queue_position);
  } catch (e) { console.error('[失败]', id, e.message); }
  writeFileSync(STATE, JSON.stringify(state, null, 2));
}
