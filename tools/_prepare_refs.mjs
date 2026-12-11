import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import sharp from 'sharp';

const ROOT = 'D:/three child/toddler-adventure-3d';
const SRC = 'D:/three child/美术资源/美术资源/';
const OUT = ROOT + '/assets_src/character_refs';
mkdirSync(OUT, { recursive: true });

const GIRL = {
  front: '微信图片_20261210215204_10868_7018.jpg',
  left:  '微信图片_20261210215236_10869_7018.jpg',
  back:  '微信图片_20261210215237_10870_7018.jpg',
};
const MOM_SHEET = '微信图片_20261210234006_10875_7018.jpg';

// 妈妈三视图：图下半部分是 正面 / 侧面 / 背面 的排版，裁出来再裁白边
const momMeta = await sharp(SRC + MOM_SHEET).metadata();
const W = momMeta.width, H = momMeta.height;
const bottomTop = Math.round(H * 0.455);
const bottomBottom = Math.round(H * 0.945);
const cols = [
  { key: 'front', x0: 0.015, x1: 0.305 },
  { key: 'left',  x0: 0.335, x1: 0.625 },
  { key: 'back',  x0: 0.655, x1: 0.985 },
];
for (const c of cols) {
  const raw = await sharp(SRC + MOM_SHEET)
    .extract({ left: Math.round(W * c.x0), top: bottomTop, width: Math.round(W * (c.x1 - c.x0)), height: bottomBottom - bottomTop })
    .png()
    .toBuffer();
  const trimmed = await sharp(raw).trim({ threshold: 12 }).resize({ width: 1024, height: 1024, fit: 'inside', background: '#ffffff' }).png().toBuffer();
  writeFileSync(OUT + '/mom_' + c.key + '.png', trimmed);
  console.log('mom_' + c.key + '.png', trimmed.length);
}

// 女孩三视图：已经是独立整身图，去白边后统一尺寸
for (const [key, file] of Object.entries(GIRL)) {
  const raw = await sharp(SRC + file).trim({ threshold: 12 }).resize({ width: 1024, height: 1024, fit: 'inside', background: '#ffffff' }).png().toBuffer();
  writeFileSync(OUT + '/girl_' + key + '.png', raw);
  console.log('girl_' + key + '.png', raw.length);
}

const toDataUrl = (p) => 'data:image/png;base64,' + readFileSync(p).toString('base64');
console.log('裁切完成');
