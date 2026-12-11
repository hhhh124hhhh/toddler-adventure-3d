import { readFileSync, writeFileSync } from 'node:fs';
const ROOT = 'D:/three child/toddler-adventure-3d';
const BASE = process.env.V2FUN_API_BASE || 'https://api.v2fun.art';
const KEY = process.env.V2FUN_API_KEY;
const STATE = ROOT + '/tools/.v2fun-character-tasks.json';
const REF = ROOT + '/assets_src/character_refs';
const dataUrl = (p) => 'data:image/png;base64,' + readFileSync(p).toString('base64');
const body = {
  model: 'max',
  input_images: { front: dataUrl(REF+'/mom_front.png'), left: dataUrl(REF+'/mom_left.png'), back: dataUrl(REF+'/mom_back.png') },
  with_texture: true, pbr_texture: true,
};
const res = await fetch(BASE + '/api/v1/3d_models/meshes', { method:'POST', headers:{Authorization:'Bearer '+KEY,'Content-Type':'application/json'}, body: JSON.stringify(body) });
const task = await res.json();
console.log('mom_max', res.status, JSON.stringify(task).slice(0,300));
const state = JSON.parse(readFileSync(STATE,'utf8'));
state.mom_max = { task_uuid: task.task_uuid, submitted_at: Date.now(), status: task.status, model:'max', multiview:true };
writeFileSync(STATE, JSON.stringify(state, null, 2));
