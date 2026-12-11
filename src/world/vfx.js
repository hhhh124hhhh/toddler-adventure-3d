import * as THREE from 'three';

/**
 * 轻量特效层（VFX）：生理危机着色器罩 + 假体积光束 + 漂浮微尘 + 交互反馈粒子 + 破晓聚光。
 *
 * 架构红线：
 *   - 绝不使用 EffectComposer / UnrealBloomPass / SSAO 等全屏后处理，保住原生抗锯齿与未来 VR 72fps；
 *   - 只读 camera 与 playerRig，绝不改写 camera.position；
 *   - 所有时间步进统一 Math.min(dt, 0.05)；
 *   - 临时对象用完即从场景移除并 dispose，整局重玩零泄漏。
 *
 * 对外接口（语义化，玩法层不碰 Three.js 细节）：
 *   setPhase(phase)            四时段联动：光束颜色 / 角度 / 微尘 / 雾效
 *   setEyelid(v)               立刻设定眼睑开合（0 全闭 ~ 1 全睁）
 *   openEyes(duration)         平滑睁眼（08:00 苏醒）
 *   closeEyes(duration)        平滑闭眼（08:00 坠床切黑）
 *   setVignette(v, colorHex)   隧道暗角目标值 + 边缘颜色
 *   setFlicker(on)             暗角边缘微弱明暗闪烁（17:00 昏迷）
 *   flash(strength, seconds)   瞬时白暖闪光脉冲
 *   setMugGhost(on)            3D 水杯半透明重影（VR 下也能看见“眼前发花”）
 *   pulseCallBell()            呼叫铃光环脉冲
 *   spawnRailRipple(pos)       拍打护栏的白色声波环
 *   spawnCeramicBurst(pos)     水杯碎裂爆散（瓷片 + 白雾 + 闪光）
 *   focusDawnKeepsake(pos)     破晓信物聚光
 *   reset()                    整局重玩：清空全部粒子与状态
 */

/** ---------- 贴脸生理罩着色器 ---------- */
const OVERLAY_VERT = [
  'varying vec2 vUv;',
  'void main() {',
  '  vUv = uv;',
  '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
  '}',
].join('\n');

const OVERLAY_FRAG = [
  'varying vec2 vUv;',
  'uniform float uEyelidOpen;',   // 0 全闭 ~ 1 全睁
  'uniform float uVignette;',     // 隧道暗角强度
  'uniform vec3  uVignetteColor;',
  'uniform float uFlash;',        // 瞬时白暖闪光
  'uniform float uFlicker;',      // 暗角边缘微弱明暗闪烁
  'uniform float uTime;',
  'uniform float uAspect;',
  '',
  'void main() {',
  '  vec2 uv = vUv;',
  '',
  '  // 上下眼睑：半椭圆弧线开合（中心开合最大，靠近眼角逐渐收窄）',
  '  float closed = clamp(1.0 - uEyelidOpen, 0.0, 1.0);',
  '  float cx = (uv.x - 0.5) * 2.0;',
  '  float arc = sqrt(max(0.0, 1.0 - cx * cx * 0.85));',
  '  float topEdge = 1.0 - closed * 0.58 * arc;',
  '  float botEdge = closed * 0.42 * arc;',
  '  float aa = 0.007;',
  '  float topMask = smoothstep(topEdge - aa, topEdge + aa, uv.y);',
  '  float botMask = 1.0 - smoothstep(botEdge - aa, botEdge + aa, uv.y);',
  '  float lid = clamp(max(topMask, botMask), 0.0, 1.0);',
  '',
  '  // 隧道暗角：按屏幕等比做径向衰减',
  '  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);',
  '  float r = length(p) / 0.5;',
  '  float vig = smoothstep(1.02 - uVignette * 0.95, 1.05, r) * uVignette;',
  '  vig = clamp(vig, 0.0, 1.0);',
  '',
  '  vec3 col = vec3(0.0);',
  '  float a = 0.0;',
  '',
  '  // 眼睑：暖黑，闭眼即切黑',
  '  col = mix(col, vec3(0.05, 0.035, 0.035), lid);',
  '  a = max(a, lid);',
  '',
  '  // 暗角（昏迷时边缘微弱明暗闪烁）',
  '  vec3 vcol = uVignetteColor * (1.0 + uFlicker * (0.35 * sin(uTime * 19.0) + 0.18));',
  '  col = mix(col, vcol, vig);',
  '  a = max(a, vig);',
  '',
  '  // 瞬时白暖闪光',
  '  float fl = clamp(uFlash, 0.0, 1.0);',
  '  col = mix(col, vec3(1.0, 0.97, 0.92), fl);',
  '  a = max(a, fl);',
  '',
  '  if (a <= 0.002) discard;',
  '  gl_FragColor = vec4(col, a);',
  '}',
].join('\n');

/** ---------- 假体积光束着色器 ---------- */
const BEAM_VERT = OVERLAY_VERT;

const BEAM_FRAG = [
  'varying vec2 vUv;',
  'uniform vec3 uColor;',
  'uniform float uOpacity;',
  'uniform float uTime;',
  'void main() {',
  '  vec2 uv = vUv;',
  '  // 四周柔和羽化，绝不出现生硬矩形切片边',
  '  float edge = smoothstep(0.0, 0.45, uv.x) * (1.0 - smoothstep(0.55, 1.0, uv.x));',
  '  float along = smoothstep(0.0, 0.24, uv.y) * (1.0 - smoothstep(0.48, 1.0, uv.y));',
  '  // 百叶窗透光条纹 + 极缓慢呼吸',
  '  float stripe = 0.72 + 0.28 * sin(uv.x * 24.0 + uTime * 0.4);',
  '  float breathe = 0.9 + 0.1 * sin(uTime * 0.6 + uv.y * 2.2);',
  '  float a = edge * along * stripe * breathe * uOpacity;',
  '  if (a <= 0.002) discard;',
  '  gl_FragColor = vec4(uColor, a);',
  '}',
].join('\n');

/**
 * 四时段的光束 / 微尘 / 雾效预设。
 * 光束 from = 病窗内侧起点（窗在 -Z 墙，玻璃中心 (0, 1.55, -2.07)），to = 落点（病床或地面）。
 */
const PHASE_PRESETS = {
  '08:00': {
    beam: { color: 0xeaf5ff, opacity: 0.44 },
    dust: { color: 0xdfeeff, size: 0.02, drift: 0.22, rise: 0.0 },
    fog: null,
    beams: [
      { from: [0.62, 2.06, -2.04], to: [-0.28, 0.03, 0.28], width: 0.52 },
      { from: [-0.3, 2.04, -2.04], to: [-1.05, 0.03, 0.52], width: 0.66 },
      { from: [1.04, 1.9, -2.04], to: [0.24, 0.5, -0.32], width: 0.46 },
    ],
  },
  '10:00': {
    beam: { color: 0xfff2d8, opacity: 0.34 },
    dust: { color: 0xffeed2, size: 0.018, drift: 0.3, rise: 0.01 },
    fog: null,
    beams: [
      { from: [0.78, 2.08, -2.04], to: [-0.1, 0.03, 0.34], width: 0.5 },
      { from: [-0.12, 2.06, -2.04], to: [-0.88, 0.03, 0.6], width: 0.6 },
      { from: [1.1, 1.86, -2.04], to: [0.34, 0.52, -0.3], width: 0.44 },
    ],
  },
  '17:00': {
    beam: { color: 0xd9854e, opacity: 0.16 },
    dust: { color: 0xd9a070, size: 0.017, drift: 0.14, rise: 0.0 },
    fog: { color: 0x2e262c, density: 0.09 },
    beams: [
      { from: [0.9, 1.94, -2.04], to: [0.1, 0.03, 0.3], width: 0.44 },
      { from: [-0.2, 1.9, -2.04], to: [-0.86, 0.03, 0.5], width: 0.52 },
      { from: [1.16, 1.74, -2.04], to: [0.42, 0.5, -0.3], width: 0.4 },
    ],
  },
  '06:00': {
    beam: { color: 0xffc27a, opacity: 0.58 },
    dust: { color: 0xffd79a, size: 0.022, drift: 0.18, rise: 0.045 },
    fog: null,
    beams: [
      { from: [1.16, 1.86, -2.04], to: [0.62, 0.06, -0.46], width: 0.5 },
      { from: [0.66, 1.96, -2.04], to: [-0.16, 0.6, 0.02], width: 0.62 },
      { from: [-0.06, 2.0, -2.04], to: [-0.82, 0.2, 0.34], width: 0.46 },
    ],
  },
};

const DUST_COUNT = 100;

/** 程序化柔和圆点贴图：严禁方块噪点 */
function softDotTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.32, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.12)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 把光束平面摆到 from → to 的连线上，并让长轴沿光束方向 */
function orientBeam(mesh, from, to, width) {
  const dir = new THREE.Vector3().subVectors(to, from);
  const len = Math.max(0.001, dir.length());
  dir.normalize();
  const up = dir.clone();
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), up);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  const normal = new THREE.Vector3().crossVectors(right, up).normalize();
  mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, normal));
  mesh.position.copy(from).addScaledVector(dir, len / 2);
  mesh.scale.set(width, len, 1);
}

export function createVFX({ scene, camera, renderer }) {
  const state = {
    time: 0,
    phase: '08:00',
    eyelid: 1,
    eyelidTween: null,
    vignette: 0,
    vignetteTarget: 0,
    vignetteColor: new THREE.Color(0x201234),
    flicker: 0,
    flickerTarget: 0,
    flash: 0,
    flashDecay: 1,
    dustDrift: 0.22,
    dustRise: 0,
    bellPulse: 0,
  };

  // ---------- 贴脸生理危机罩 ----------
  const overlayUniforms = {
    uEyelidOpen: { value: 1 },
    uVignette: { value: 0 },
    uVignetteColor: { value: new THREE.Color(0x201234) },
    uFlash: { value: 0 },
    uFlicker: { value: 0 },
    uTime: { value: 0 },
    uAspect: { value: 1.6 },
  };
  const overlay = new THREE.Mesh(
    new THREE.PlaneGeometry(1.2, 1.2),
    new THREE.ShaderMaterial({
      uniforms: overlayUniforms,
      vertexShader: OVERLAY_VERT,
      fragmentShader: OVERLAY_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );
  overlay.name = 'vfxOverlay';
  overlay.position.set(0, 0, -0.15);
  overlay.frustumCulled = false;
  overlay.renderOrder = 999;
  camera.add(overlay);

  // ---------- 假体积光束（3 片交错） ----------
  const beamGroup = new THREE.Group();
  beamGroup.name = 'vfxBeams';
  scene.add(beamGroup);
  const beams = [];
  for (let i = 0; i < 3; i += 1) {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xeaf5ff) },
        uOpacity: { value: 0.5 },
        uTime: { value: 0 },
      },
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    beamGroup.add(mesh);
    beams.push({ mesh, material });
  }

  // ---------- 漂浮微尘 ----------
  const dotTexture = softDotTexture();
  const dustGeometry = new THREE.BufferGeometry();
  const dustPositions = new Float32Array(DUST_COUNT * 3);
  const dustBase = new Float32Array(DUST_COUNT * 3);
  const dustPhase = new Float32Array(DUST_COUNT * 2);
  for (let i = 0; i < DUST_COUNT; i += 1) {
    const x = -1.5 + Math.random() * 3.0;
    const y = 0.18 + Math.random() * 2.2;
    const z = -2.0 + Math.random() * 2.6;
    dustBase[i * 3] = x;
    dustBase[i * 3 + 1] = y;
    dustBase[i * 3 + 2] = z;
    dustPositions[i * 3] = x;
    dustPositions[i * 3 + 1] = y;
    dustPositions[i * 3 + 2] = z;
    dustPhase[i * 2] = Math.random() * Math.PI * 2;
    dustPhase[i * 2 + 1] = 0.4 + Math.random() * 0.9;
  }
  dustGeometry.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dustMaterial = new THREE.PointsMaterial({
    map: dotTexture,
    color: 0xdfeeff,
    size: 0.02,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const dust = new THREE.Points(dustGeometry, dustMaterial);
  dust.name = 'vfxDust';
  dust.frustumCulled = false;
  dust.renderOrder = 3;
  scene.add(dust);

  // ---------- 呼叫铃光环 ----------
  const bellHalo = new THREE.Mesh(
    new THREE.RingGeometry(0.036, 0.058, 40),
    new THREE.MeshBasicMaterial({
      color: 0xffd7c0,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );
  bellHalo.name = 'vfxBellHalo';
  bellHalo.rotation.x = -Math.PI / 2;
  bellHalo.renderOrder = 5;
  bellHalo.visible = false;
  scene.add(bellHalo);

  // ---------- 动态对象池：声波环 / 瓷片 / 白雾 ----------
  const ripples = [];
  const shards = [];
  const puffs = [];
  let shardGeometry = null;
  let shardMaterial = null;

  // ---------- 破晓信物聚光 ----------
  const keepsakeLight = new THREE.SpotLight(0xffd79a, 0, 7, 0.5, 0.8, 1.1);
  keepsakeLight.castShadow = false; // 零性能开销
  scene.add(keepsakeLight, keepsakeLight.target);
  const keepsakeDustCount = 34;
  const keepsakeGeometry = new THREE.BufferGeometry();
  const keepsakePositions = new Float32Array(keepsakeDustCount * 3);
  const keepsakeSeeds = [];
  for (let i = 0; i < keepsakeDustCount; i += 1) {
    keepsakeSeeds.push({
      angle: Math.random() * Math.PI * 2,
      radius: 0.18 + Math.random() * 0.42,
      height: Math.random() * 0.5,
      speed: 0.3 + Math.random() * 0.5,
    });
  }
  keepsakeGeometry.setAttribute('position', new THREE.BufferAttribute(keepsakePositions, 3));
  const keepsakeMaterial = new THREE.PointsMaterial({
    map: dotTexture,
    color: 0xffd79a,
    size: 0.028,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const keepsakeDust = new THREE.Points(keepsakeGeometry, keepsakeMaterial);
  keepsakeDust.frustumCulled = false;
  keepsakeDust.visible = false;
  scene.add(keepsakeDust);
  let keepsakeTarget = null;
  let keepsakeAmount = 0;

  // ---------- 水杯重影（VR 下的“眼前发花”） ----------
  let mugGhost = null;

  // ---------- 场景引用（房间与道具） ----------
  let world = null;
  let bellHolder = null;
  let mugHolder = null;

  // ---------- 雾效（常驻对象，只改密度，避免材质重编译） ----------
  const fog = new THREE.FogExp2(0x2e262c, 0);
  scene.fog = fog;

  /** 把光束平面摆到 from → to 的连线上 */
  function setPhase(phase) {
    const preset = PHASE_PRESETS[phase] ?? PHASE_PRESETS['10:00'];
    state.phase = phase;
    beams.forEach((beam, i) => {
      const def = preset.beams[i];
      if (!def) {
        beam.mesh.visible = false;
        return;
      }
      beam.mesh.visible = true;
      orientBeam(
        beam.mesh,
        new THREE.Vector3(def.from[0], def.from[1], def.from[2]),
        new THREE.Vector3(def.to[0], def.to[1], def.to[2]),
        def.width
      );
      beam.material.uniforms.uColor.value.setHex(preset.beam.color);
      beam.material.uniforms.uOpacity.value = preset.beam.opacity;
    });
    dustMaterial.color.setHex(preset.dust.color);
    dustMaterial.size = preset.dust.size;
    state.dustDrift = preset.dust.drift;
    state.dustRise = preset.dust.rise;
    if (preset.fog) {
      fog.color.setHex(preset.fog.color);
      fog.density = preset.fog.density;
    } else {
      fog.color.setHex(0x2e262c);
      fog.density = 0;
    }
  }

  /** 绑定房间：拿到呼叫铃与水杯的挂点 */
  function bindWorld(w) {
    world = w;
    bellHolder = w.props.get('call_bell')?.holder ?? null;
    mugHolder = w.props.get('bear_mug')?.holder ?? null;
  }

  /** 眼睑：立即设定（0 全闭 ~ 1 全睁）。已有同目标补间时不打断，保证睁眼动画完整播完 */
  function setEyelid(v) {
    const target = THREE.MathUtils.clamp(v, 0, 1);
    if (state.eyelidTween && Math.abs(state.eyelidTween.to - target) < 0.001) {
      state.eyelidTween.to = target;
      return;
    }
    state.eyelidTween = null;
    state.eyelid = target;
    overlayUniforms.uEyelidOpen.value = state.eyelid;
  }

  /** 平滑睁眼（08:00 苏醒） */
  function openEyes(duration = 0.9) {
    state.eyelidTween = { from: state.eyelid, to: 1, t: 0, dur: Math.max(0.01, duration) };
  }

  /** 平滑闭眼（08:00 坠床切黑） */
  function closeEyes(duration = 0.14) {
    state.eyelidTween = { from: state.eyelid, to: 0, t: 0, dur: Math.max(0.01, duration) };
  }

  /** 隧道暗角：v 目标强度，color 边缘颜色 */
  function setVignette(v, colorHex) {
    state.vignetteTarget = THREE.MathUtils.clamp(v, 0, 1.4);
    if (colorHex !== undefined) {
      state.vignetteColor.setHex(colorHex);
      overlayUniforms.uVignetteColor.value.copy(state.vignetteColor);
    }
  }

  /** 暗角边缘微弱明暗闪烁（17:00 昏迷） */
  function setFlicker(on) {
    state.flickerTarget = on ? 1 : 0;
  }

  /** 瞬时白暖闪光脉冲 */
  function flash(strength = 0.8, seconds = 0.15) {
    state.flash = Math.max(state.flash, THREE.MathUtils.clamp(strength, 0, 1));
    state.flashDecay = 1 / Math.max(0.01, seconds);
  }

  /** 呼叫铃光环脉冲：strength 越大脉冲越明显 */
  function pulseCallBell(strength = 1) {
    state.bellPulse = Math.max(state.bellPulse, strength);
    if (bellHolder) bellHalo.visible = true;
  }

  /** 拍打护栏：白色声波环（0.35s 从 0.04m 扩到 0.38m） */
  function spawnRailRipple(pos) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.13, 48),
      new THREE.MeshBasicMaterial({
        color: 0xfff6e8,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      })
    );
    mesh.name = 'vfxRailRipple';
    mesh.position.copy(pos);
    mesh.renderOrder = 6;
    scene.add(mesh);
    ripples.push({ mesh, t: 0, dur: 0.35 });
  }

  /** 水杯碎裂：14 块陶瓷碎片 + 一小团白瓷灰雾 + 一次闪光 */
  function spawnCeramicBurst(pos) {
    if (!shardGeometry) {
      shardGeometry = new THREE.IcosahedronGeometry(0.022, 0);
      shardMaterial = new THREE.MeshStandardMaterial({ color: 0xf2ead9, roughness: 0.62, metalness: 0 });
    }
    for (let i = 0; i < 14; i += 1) {
      const mesh = new THREE.Mesh(shardGeometry, shardMaterial);
      mesh.position.copy(pos);
      mesh.position.x += (Math.random() - 0.5) * 0.04;
      mesh.position.z += (Math.random() - 0.5) * 0.04;
      mesh.scale.set(
        0.6 + Math.random() * 0.9,
        0.25 + Math.random() * 0.5,
        0.6 + Math.random() * 0.9
      );
      mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      mesh.castShadow = false;
      scene.add(mesh);
      const dir = new THREE.Vector3(
        Math.random() - 0.5,
        0.55 + Math.random() * 0.8,
        Math.random() - 0.5
      ).normalize();
      shards.push({
        mesh,
        vel: dir.multiplyScalar(1.0 + Math.random() * 1.6),
        spin: new THREE.Vector3(
          (Math.random() - 0.5) * 16,
          (Math.random() - 0.5) * 16,
          (Math.random() - 0.5) * 16
        ),
        bounces: 0,
        rest: false,
      });
    }
    spawnPuff(pos);
    flash(0.85, 0.15);
  }

  /** 瓷雾：柔和白瓷灰小团，快速扩散淡出 */
  function spawnPuff(pos) {
    const count = 26;
    const positions = new Float32Array(count * 3);
    const velocities = [];
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = pos.x + (Math.random() - 0.5) * 0.06;
      positions[i * 3 + 1] = pos.y + Math.random() * 0.05;
      positions[i * 3 + 2] = pos.z + (Math.random() - 0.5) * 0.06;
      velocities.push(
        new THREE.Vector3(
          (Math.random() - 0.5) * 0.5,
          0.12 + Math.random() * 0.3,
          (Math.random() - 0.5) * 0.5
        )
      );
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      map: dotTexture,
      color: 0xe9e5dc,
      size: 0.07,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = 6;
    scene.add(points);
    puffs.push({ points, geometry, material, velocities, t: 0, dur: 0.85 });
  }

  /** 破晓信物聚光：暖金聚光 + 金尘聚集（不投阴影，零额外开销） */
  function focusDawnKeepsake(pos) {
    keepsakeTarget = pos.clone();
    keepsakeLight.position.set(pos.x + 1.05, pos.y + 1.5, pos.z - 1.45);
    keepsakeLight.target.position.copy(pos);
    keepsakeLight.target.updateMatrixWorld();
    keepsakeDust.visible = true;
  }

  function clearKeepsake() {
    keepsakeTarget = null;
    keepsakeAmount = 0;
    keepsakeLight.intensity = 0;
    keepsakeMaterial.opacity = 0;
    keepsakeDust.visible = false;
  }

  /** 水杯重影：半透明微偏移副本，VR 下也能看见“眼前发花” */
  function setMugGhost(on) {
    if (!on) {
      if (mugGhost) {
        mugGhost.group.traverse((o) => {
          if (o.isMesh && o.material) o.material.dispose();
        });
        scene.remove(mugGhost.group);
        mugGhost = null;
      }
      return;
    }
    if (!mugHolder || mugGhost) return;
    const group = new THREE.Group();
    group.name = 'vfxMugGhost';
    const pairs = [];
    mugHolder.updateWorldMatrix(true, true);
    mugHolder.traverse((o) => {
      if (!o.isMesh || o.userData.noShadow || !o.visible) return;
      const material = o.material.clone();
      material.transparent = true;
      material.opacity = 0.28;
      material.depthWrite = false;
      if (material.emissive) material.emissive.setHex(0xfff4e0);
      const clone = new THREE.Mesh(o.geometry, material);
      clone.matrixAutoUpdate = false;
      clone.matrix.copy(o.matrixWorld);
      clone.frustumCulled = false;
      clone.renderOrder = 7;
      group.add(clone);
      pairs.push({ src: o, dst: clone });
    });
    if (!pairs.length) {
      return;
    }
    scene.add(group);
    mugGhost = { group, pairs };
  }

  /** 整局重玩：清空粒子与状态 */
  function reset() {
    ripples.forEach((r) => {
      scene.remove(r.mesh);
      r.mesh.geometry.dispose();
      r.mesh.material.dispose();
    });
    ripples.length = 0;
    shards.forEach((s) => scene.remove(s.mesh));
    shards.length = 0;
    if (shardGeometry) {
      shardGeometry.dispose();
      shardGeometry = null;
    }
    if (shardMaterial) {
      shardMaterial.dispose();
      shardMaterial = null;
    }
    puffs.forEach((p) => {
      scene.remove(p.points);
      p.geometry.dispose();
      p.material.dispose();
    });
    puffs.length = 0;
    setMugGhost(false);
    clearKeepsake();
    setEyelid(1);
    setVignette(0);
    setFlicker(false);
    state.flash = 0;
    state.bellPulse = 0;
    bellHalo.visible = false;
  }

  const tmpVec = new THREE.Vector3();
  const tmpVec2 = new THREE.Vector3();

  /** 每帧推进：所有时间步进统一 Math.min(dt, 0.05) */
  function update(rawDt) {
    const dt = Math.min(rawDt, 0.05);
    state.time += dt;

    // 眼睑补间（睁眼 / 闭眼）
    if (state.eyelidTween) {
      const tw = state.eyelidTween;
      tw.t += dt;
      const k = Math.min(1, tw.t / tw.dur);
      const eased = k * k * (3 - 2 * k);
      state.eyelid = tw.from + (tw.to - tw.from) * eased;
      if (k >= 1) state.eyelidTween = null;
    }
    overlayUniforms.uEyelidOpen.value = state.eyelid;

    // 暗角：攻击快、消退慢
    const vLambda = state.vignetteTarget > state.vignette ? 6 : 3.2;
    state.vignette = THREE.MathUtils.damp(state.vignette, state.vignetteTarget, vLambda, dt);
    overlayUniforms.uVignette.value = state.vignette;
    state.flicker = THREE.MathUtils.damp(state.flicker, state.flickerTarget, 5, dt);
    overlayUniforms.uFlicker.value = state.flicker;

    // 闪光衰减
    if (state.flash > 0) {
      state.flash = Math.max(0, state.flash - state.flashDecay * dt);
    }
    overlayUniforms.uFlash.value = state.flash;
    overlayUniforms.uTime.value = state.time;

    // 生理罩始终精确贴合屏幕（VR 下用足够大的覆盖范围）
    if (renderer.xr.isPresenting) {
      // VR：用 XR 相机投影矩阵反推水平 / 垂直半角，保证罩体铺满视野（不靠拍脑袋的固定缩放）
      let halfW = 0.9;
      let halfH = 0.9;
      const xrCam = renderer.xr.getCamera?.();
      const el = xrCam && xrCam.projectionMatrix ? xrCam.projectionMatrix.elements : null;
      if (el && el[0] > 0 && el[5] > 0) {
        halfW = 0.15 / el[0];
        halfH = 0.15 / el[5];
      }
      overlay.scale.set((halfW * 2) / 1.2, (halfH * 2) / 1.2, 1);
    } else {
      const fov = camera.fov * (Math.PI / 180);
      const h = 2 * 0.15 * Math.tan(fov / 2) * 1.04;
      const w = h * camera.aspect;
      overlay.scale.set(w / 1.2, h / 1.2, 1);
      overlayUniforms.uAspect.value = camera.aspect;
    }

    // 光束呼吸
    beams.forEach((beam) => {
      beam.material.uniforms.uTime.value = state.time;
    });

    // 微尘漂浮：轻缓三维正弦 + 时段化上升
    const drift = state.dustDrift;
    const rise = state.dustRise;
    for (let i = 0; i < DUST_COUNT; i += 1) {
      const px = dustPhase[i * 2];
      const py = dustPhase[i * 2 + 1];
      const t = state.time;
      dustPositions[i * 3] = dustBase[i * 3] + Math.sin(t * 0.32 * py + px) * 0.09 * drift * 4;
      dustPositions[i * 3 + 1] =
        dustBase[i * 3 + 1] + Math.sin(t * 0.21 * py + px * 1.7) * 0.05 * drift * 4 + rise * ((t * 0.1 + px) % 1);
      dustPositions[i * 3 + 2] = dustBase[i * 3 + 2] + Math.cos(t * 0.27 * py + px * 0.8) * 0.08 * drift * 4;
    }
    dustGeometry.attributes.position.needsUpdate = true;

    // 呼叫铃光环：常态低频脉冲 + 被按下时的一次强脉冲
    if (bellHolder) {
      bellHolder.getWorldPosition(tmpVec);
      bellHalo.position.set(tmpVec.x, tmpVec.y + 0.036, tmpVec.z);
      bellHalo.visible = bellHolder.visible; // 呼叫铃在场时才做低调引导
      state.bellPulse = Math.max(0, state.bellPulse - dt * 1.6);
      const base = 0.26 + 0.16 * Math.sin(state.time * 2.1);
      const boost = state.bellPulse * 0.38;
      bellHalo.material.opacity = Math.min(0.85, base + boost);
      const s = 1 + 0.22 * Math.sin(state.time * 2.1) + state.bellPulse * 0.5;
      bellHalo.scale.setScalar(s);
    }

    // 声波环
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      const r = ripples[i];
      r.t += dt;
      const k = Math.min(1, r.t / r.dur);
      const s = 0.31 + (2.92 - 0.31) * k; // 外径 0.04m → 0.38m
      r.mesh.scale.set(s, s, s);
      r.mesh.material.opacity = 0.95 * Math.pow(1 - k, 1.4);
      r.mesh.lookAt(camera.getWorldPosition(tmpVec2));
      if (k >= 1) {
        scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        r.mesh.material.dispose();
        ripples.splice(i, 1);
      }
    }

    // 瓷片：重力 + 地面反弹衰减 + 1~2 次后静止
    for (let i = shards.length - 1; i >= 0; i -= 1) {
      const s = shards[i];
      if (s.rest) continue;
      s.vel.y -= 9.8 * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      s.mesh.rotation.x += s.spin.x * dt;
      s.mesh.rotation.y += s.spin.y * dt;
      s.mesh.rotation.z += s.spin.z * dt;
      if (s.mesh.position.y < 0.012) {
        s.mesh.position.y = 0.012;
        if (s.bounces >= 2 || s.vel.lengthSq() < 0.12) {
          s.rest = true;
          s.vel.set(0, 0, 0);
        } else {
          s.vel.y = -s.vel.y * 0.34;
          s.vel.x *= 0.6;
          s.vel.z *= 0.6;
          s.bounces += 1;
        }
      }
    }

    // 瓷雾扩散淡出
    for (let i = puffs.length - 1; i >= 0; i -= 1) {
      const p = puffs[i];
      p.t += dt;
      const k = Math.min(1, p.t / p.dur);
      const arr = p.geometry.attributes.position.array;
      for (let j = 0; j < p.velocities.length; j += 1) {
        const v = p.velocities[j];
        arr[j * 3] += v.x * dt;
        arr[j * 3 + 1] += v.y * dt;
        arr[j * 3 + 2] += v.z * dt;
        v.multiplyScalar(1 - 1.4 * dt);
      }
      p.geometry.attributes.position.needsUpdate = true;
      p.material.opacity = 0.55 * (1 - k);
      p.material.size = 0.07 + k * 0.08;
      if (k >= 1) {
        scene.remove(p.points);
        p.geometry.dispose();
        p.material.dispose();
        puffs.splice(i, 1);
      }
    }

    // 水杯重影：跟随杯子并加一点抖动偏移
    if (mugGhost && mugHolder) {
      const ox = Math.sin(state.time * 6.3) * 0.006;
      const oy = Math.cos(state.time * 5.1) * 0.005;
      mugGhost.pairs.forEach(({ src, dst }) => {
        src.updateWorldMatrix(true, false);
        dst.matrix.copy(src.matrixWorld);
        dst.matrix.elements[12] += ox;
        dst.matrix.elements[13] += oy;
      });
    }

    // 破晓聚光：金尘向信物聚集
    if (keepsakeTarget) {
      keepsakeAmount = Math.min(1, keepsakeAmount + dt * 0.8);
      keepsakeLight.intensity = 26 * keepsakeAmount;
      keepsakeMaterial.opacity = 0.7 * keepsakeAmount;
      const arr = keepsakeGeometry.attributes.position.array;
      keepsakeSeeds.forEach((seed, i) => {
        const a = seed.angle + state.time * seed.speed;
        const r = seed.radius * (1 - 0.55 * keepsakeAmount);
        arr[i * 3] = keepsakeTarget.x + Math.cos(a) * r;
        arr[i * 3 + 1] = keepsakeTarget.y + 0.02 + Math.sin(seed.height * 3.1 + state.time * 0.6) * 0.06 + keepsakeAmount * 0.12;
        arr[i * 3 + 2] = keepsakeTarget.z + Math.sin(a) * r;
      });
      keepsakeGeometry.attributes.position.needsUpdate = true;
    }
  }

  setPhase('08:00');

  return {
    overlay,
    setPhase,
    bindWorld,
    setEyelid,
    openEyes,
    closeEyes,
    setVignette,
    setFlicker,
    flash,
    pulseCallBell,
    spawnRailRipple,
    spawnCeramicBurst,
    focusDawnKeepsake,
    clearKeepsake,
    setMugGhost,
    reset,
    update,
  };
}
