import { readFileSync } from 'node:fs';
for (const f of process.argv.slice(2)) {
  const buf = readFileSync(f);
  const jsonLen = buf.readUInt32LE(12);
  const j = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  console.log(f.split('/').pop(), '节点', j.nodes?.length ?? 0, '皮肤', j.skins?.length ?? 0, '动画', j.animations?.length ?? 0, '关节', j.skins?.[0]?.joints?.length ?? 0);
  if (j.nodes) console.log('  节点名:', j.nodes.slice(0, 12).map(n => n.name).join(' | '));
  if (j.animations?.length) console.log('  动画名:', j.animations.map(a => a.name).join(' | '));
}
