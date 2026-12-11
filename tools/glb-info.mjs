// 打印 GLB 的结构信息：节点、网格、材质、贴图、包围盒
// 用法: node tools/glb-info.mjs public/models/xxx.glb
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const buf = readFileSync(file);
if (buf.toString('ascii', 0, 4) !== 'glTF') {
  console.error('不是 GLB 文件');
  process.exit(1);
}
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));

console.log('文件字节数', buf.length);
console.log('generator', json.asset?.generator, 'version', json.asset?.version);
console.log(
  '节点', json.nodes?.length ?? 0,
  '网格', json.meshes?.length ?? 0,
  '材质', json.materials?.length ?? 0,
  '贴图', json.textures?.length ?? 0,
  '图片', json.images?.length ?? 0,
);

let verts = 0;
let tris = 0;
const min = [1e9, 1e9, 1e9];
const max = [-1e9, -1e9, -1e9];
for (const m of json.meshes ?? []) {
  for (const p of m.primitives) {
    const a = json.accessors[p.attributes.POSITION];
    verts += a.count;
    if (p.indices !== undefined) tris += json.accessors[p.indices].count / 3;
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], a.min[i]);
      max[i] = Math.max(max[i], a.max[i]);
    }
  }
}
const r = (v) => +v.toFixed(4);
console.log('顶点数', verts, '三角形数', Math.round(tris));
console.log('原始包围盒 min', min.map(r), 'max', max.map(r));
console.log('原始尺寸(x,y,z)', max.map((v, i) => r(v - min[i])));
console.log('节点变换', JSON.stringify((json.nodes ?? []).map((n) => ({
  name: n.name,
  t: n.translation,
  r: n.rotation,
  s: n.scale,
  mesh: n.mesh,
}))));
console.log('材质', JSON.stringify((json.materials ?? []).map((m) => ({
  name: m.name,
  baseColorFactor: m.pbrMetallicRoughness?.baseColorFactor,
  baseColorTexture: m.pbrMetallicRoughness?.baseColorTexture ? 'yes' : 'no',
  metallicRoughnessTexture: m.pbrMetallicRoughness?.metallicRoughnessTexture ? 'yes' : 'no',
  normalTexture: m.normalTexture ? 'yes' : 'no',
  roughness: m.pbrMetallicRoughness?.roughnessFactor,
  metallic: m.pbrMetallicRoughness?.metallicFactor,
}))));
console.log('图片', JSON.stringify((json.images ?? []).map((i) => ({
  name: i.name,
  mime: i.mimeType,
  bytes: i.bufferView !== undefined ? json.bufferViews[i.bufferView].byteLength : null,
}))));
