import * as THREE from 'three';

/**
 * 幼童手模型的几何解剖。
 *
 * v2fun 导出的 toddler_hand_r.glb 是“斜置的静态网格”：手臂主轴不沿任何世界轴，
 * 指尖朝 -Y、肘部朝 +X+Y，直接按固定欧拉角摆放只会得到一只悬空的断手。
 * 这里从网格本身把三件事量出来：
 *   1) 手臂主轴（肘 → 指尖，单位向量）
 *   2) 哪一端是指尖（肘部是一块平整的圆柱盖，法线几乎平行于主轴；指尖则参差不齐）
 *   3) 手掌（手掌 + 五指）的中心与最大跨度
 * 有了这三项，第一人称视角里的手就能被摆成“手在画面下角、前臂伸出画面外”的正确姿态。
 *
 * 全部基于顶点与法线，不依赖任何骨骼或动画数据。
 */
export function analyzeHandGeometry(root) {
  const pts = [];
  const nrm = [];
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const mat = new THREE.Matrix4();
  const inv = new THREE.Matrix4();

  root.updateMatrixWorld(true);
  inv.copy(root.matrixWorld).invert();

  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    mat.multiplyMatrices(inv, o.matrixWorld);
    const pos = o.geometry.attributes.position;
    const nor = o.geometry.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mat);
      pts.push(v.x, v.y, v.z);
      if (nor) {
        n.fromBufferAttribute(nor, i).transformDirection(mat);
        nrm.push(n.x, n.y, n.z);
      } else {
        nrm.push(0, 0, 0);
      }
    }
  });

  const count = pts.length / 3;
  if (!count) return null;

  // ---------- 质心 ----------
  const center = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    center.x += pts[i * 3];
    center.y += pts[i * 3 + 1];
    center.z += pts[i * 3 + 2];
  }
  center.multiplyScalar(1 / count);

  // ---------- 主轴：协方差矩阵的幂迭代 ----------
  const axis = new THREE.Vector3(1, 1, 0.2).normalize();
  const tmp = new THREE.Vector3();
  for (let it = 0; it < 48; it++) {
    tmp.set(0, 0, 0);
    for (let i = 0; i < count; i++) {
      const dx = pts[i * 3] - center.x;
      const dy = pts[i * 3 + 1] - center.y;
      const dz = pts[i * 3 + 2] - center.z;
      const d = dx * axis.x + dy * axis.y + dz * axis.z;
      tmp.x += dx * d;
      tmp.y += dy * d;
      tmp.z += dz * d;
    }
    if (tmp.lengthSq() < 1e-12) break;
    axis.copy(tmp).normalize();
  }

  // ---------- 沿主轴的投影 ----------
  const ts = new Float64Array(count);
  let tmin = Infinity;
  let tmax = -Infinity;
  for (let i = 0; i < count; i++) {
    const dx = pts[i * 3] - center.x;
    const dy = pts[i * 3 + 1] - center.y;
    const dz = pts[i * 3 + 2] - center.z;
    const t = dx * axis.x + dy * axis.y + dz * axis.z;
    ts[i] = t;
    if (t < tmin) tmin = t;
    if (t > tmax) tmax = t;
  }
  const span = Math.max(tmax - tmin, 1e-6);

  // ---------- 哪一端是指尖：肘部是一段圆柱（端面收得很紧），
  //            指尖端是摊开的手掌 + 五指，横向铺开明显更宽 ----------
  const perp = new THREE.Vector3();
  const spread = (atMax) => {
    let far = 0;
    for (let i = 0; i < count; i++) {
      const t = (ts[i] - tmin) / span;
      const inSlice = atMax ? t >= 0.88 : t <= 0.12;
      if (!inSlice) continue;
      const dx = pts[i * 3] - center.x;
      const dy = pts[i * 3 + 1] - center.y;
      const dz = pts[i * 3 + 2] - center.z;
      perp.set(dx, dy, dz).addScaledVector(axis, -ts[i]);
      far = Math.max(far, perp.length());
    }
    return far;
  };
  const spreadLow = spread(false);
  const spreadHigh = spread(true);
  const elbowAtMin = spreadLow >= spreadHigh;

  // 统一：让 axis 始终由肘部指向指尖
  const dir = elbowAtMin ? 1 : -1;
  const axisToFingers = axis.clone().multiplyScalar(dir);
  for (let i = 0; i < count; i++) ts[i] *= dir;
  const fmin = tmin * (elbowAtMin ? 1 : -1);
  const fmax = tmax * (elbowAtMin ? 1 : -1);
  const fSpan = Math.abs(fmax - fmin);

  // ---------- 手掌区：指尖端 32% 的顶点 ----------
  const handCut = fmax - 0.32 * fSpan;
  const handCenter = new THREE.Vector3();
  let handCount = 0;
  let radius = 0;
  for (let i = 0; i < count; i++) {
    if (ts[i] < handCut) continue;
    const dx = pts[i * 3] - center.x;
    const dy = pts[i * 3 + 1] - center.y;
    const dz = pts[i * 3 + 2] - center.z;
    handCenter.x += pts[i * 3];
    handCenter.y += pts[i * 3 + 1];
    handCenter.z += pts[i * 3 + 2];
    handCount += 1;
    perp.set(dx, dy, dz).addScaledVector(axisToFingers, -ts[i]);
    radius = Math.max(radius, perp.length());
  }
  if (!handCount) return null;
  handCenter.multiplyScalar(1 / handCount);

  return {
    axis: axisToFingers.clone(),
    handCenter,
    handRadius: radius,
    totalLength: fSpan,
    elbowSpread: Math.min(spreadLow, spreadHigh),
    fingerSpread: Math.max(spreadLow, spreadHigh),
    vertexCount: count,
  };
}
