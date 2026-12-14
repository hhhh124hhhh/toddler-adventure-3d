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
export function analyzeHandGeometry(root, opts = {}) {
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
  let elbowAtMin = spreadLow >= spreadHigh;

  // ---------- 用「半径突变」复核哪端是肘部 ----------
  //
  // spread 启发式（哪端横向铺得更开）会被长前臂骗到：
  // 新模型（toddler_arm_r.glb）的手指端顶点稀疏、横向半径反而不占优，
  // 判定会把前臂当成指尖端 → handCenter 落在前臂中段，手掌定位全错。
  //
  // 解剖上更硬的特征是**半径的突变**：前臂是一根等半径细圆柱，
  // 手腕处半径突然变大（手掌铺开）。沿主轴分箱比较平均半径，
  // 半径更平稳（方差小）的那一端才是前臂。
  const BINS = 20;
  const binR = Array.from({ length: BINS }, () => ({ sum: 0, n: 0 }));
  for (let i = 0; i < count; i++) {
    const t = (ts[i] - tmin) / span;
    const bi = Math.max(0, Math.min(BINS - 1, Math.floor(t * BINS)));
    const dx = pts[i * 3] - center.x;
    const dy = pts[i * 3 + 1] - center.y;
    const dz = pts[i * 3 + 2] - center.z;
    perp.set(dx, dy, dz).addScaledVector(axis, -ts[i]);
    binR[bi].sum += perp.length();
    binR[bi].n += 1;
  }
  const binAvg = binR.map((b) => (b.n > 0 ? b.sum / b.n : 0));
  // 低 1/3 箱 vs 高 1/3 箱的平均半径：更小且更平稳的是前臂
  const lowThird = binAvg.slice(0, Math.floor(BINS / 3));
  const highThird = binAvg.slice(Math.ceil((BINS * 2) / 3));
  const mean = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  const variance = (a) => {
    const m = mean(a);
    return a.reduce((s, x) => s + (x - m) * (x - m), 0) / Math.max(1, a.length);
  };
  const lowScore = mean(lowThird) + Math.sqrt(variance(lowThird));
  const highScore = mean(highThird) + Math.sqrt(variance(highThird));
  // 前臂 = 更细更稳的一端（score 更低）
  const forearmAtMin = lowScore <= highScore;
  // 若两种判据一致才采信 radius 判据；不一致时以 radius 为准
  // （spread 是启发式，radius 是解剖硬特征）
  if (forearmAtMin !== elbowAtMin) {
    elbowAtMin = forearmAtMin;
  }

  // 个别模型的手端几何比前臂断面更密，半径启发式会把两端判反。
  // 允许模型配置显式翻转；翻转后手掌区、handCenter 与截断方向会一起重算。
  if (opts?.flipAxis) elbowAtMin = !elbowAtMin;

  // 统一：让 axis 始终由肘部指向指尖
  const dir = elbowAtMin ? 1 : -1;
  const axisToFingers = axis.clone().multiplyScalar(dir);
  for (let i = 0; i < count; i++) ts[i] *= dir;
  // 翻转后 ts 的取值范围：elbowAtMin=true 时仍是 [tmin, tmax]；
  // false 时变成 [-tmax, -tmin] —— 肘部在最小值 -tmax，指尖在最大值 -tmin。
  // （早先这里写成 tmin * -1 / tmax * -1，两个符号都反了，
  //   fmax 落到了肘部端 → handCut 极小 → 全部顶点被算进手掌区。
  //   旧模型恒走 elbowAtMin=true，所以一直没暴露。）
  const fmin = elbowAtMin ? tmin : -tmax;
  const fmax = elbowAtMin ? tmax : -tmin;
  const fSpan = Math.abs(fmax - fmin);

  // ---------- 手掌区：指尖端 handFraction 的顶点 ----------
  //
  // handFraction 的含义 = 「手掌 + 手指」占总长的比例。
  //   旧模型（toddler_hand_r.glb，成人手 + 粗前臂）：0.32，
  //     成人前臂占比小，32% 正好落在手掌区。
  //   新模型（toddler_arm_r.glb，幼童手 + 细长前臂）：前臂占 60%+，
  //     沿用 0.32 会把整条前臂算进手掌 → handCenter 跑到前臂中部，
  //     手掌定位全错。幼童模型要小得多（约 0.16）。
  const handFraction = opts?.handFraction ?? 0.32;
  const handCut = fmax - handFraction * fSpan;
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
