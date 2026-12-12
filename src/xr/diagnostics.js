import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { HORIZONTAL_REACH_GAIN } from './hands.js';

export function createXRDiagnostics(camera) {
  const debug = new URLSearchParams(location.search).get('xrdebug') === '1';
  const element = document.createElement('pre');
  element.dataset.xrDebug = 'panel';
  element.style.cssText = 'position:fixed;left:12px;top:12px;z-index:10000;margin:0;padding:12px;background:#08121ee8;color:#bdefff;font:13px/1.5 monospace;white-space:pre-wrap;max-width:480px;pointer-events:none';
  element.hidden = !debug;
  document.body.appendChild(element);
  const notice = document.createElement('div');
  notice.dataset.xrStatus = 'notice';
  notice.style.cssText = 'position:fixed;left:12px;bottom:58px;z-index:10000;padding:10px;background:#08121ee8;color:white;font:14px sans-serif;max-width:420px';
  notice.hidden = true;
  document.body.appendChild(notice);

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const context = canvas.getContext('2d');
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const panel = new Mesh(new PlaneGeometry(0.64, 0.32), new MeshBasicMaterial({
    map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  panel.name = 'xr-tracking-status';
  panel.position.set(-0.43, 0.40, -1.2);
  panel.renderOrder = 1100;
  panel.frustumCulled = false;
  panel.visible = false;
  camera.add(panel);
  let lastUpdate = -Infinity;

  function showNotice(text) {
    notice.textContent = text;
    notice.hidden = !text;
  }

  function update(state, sources, hands, active, now) {
    panel.visible = active && (debug || !hands.some((hand) => hand.joints.get('wrist').valid));
    if (now - lastUpdate < 100) return;
    lastUpdate = now;
    const tracked = hands.filter((hand) => hand.joints.get('wrist').valid);
    let tracking = '没有 hand 输入源 · 请开启手部追踪';
    if (sources.some((source) => source.hand)) tracking = 'hand 已识别 · 等待有效关节 pose';
    if (tracked.length) tracking = '手部追踪正常 ' + tracked.map((hand) => `${hand.side} ${hand.validCount}/25`).join(' | ');
    const lines = [
      tracking,
      `navigator.xr ${!!navigator.xr} | secure ${window.isSecureContext}`,
      `immersive-vr ${state.supported} | session ${state.session}`,
      `phase ${state.phase} | view ${state.view}`,
      `space ${state.space} | viewer pose ${state.viewerPose} | inputs ${sources.length} | reach ${HORIZONTAL_REACH_GAIN}x`,
    ];
    sources.forEach((source, i) => {
      const hand = hands.find((item) => item.source === source);
      const wrist = hand?.joints.get('wrist');
      const coordinates = wrist?.valid ? wrist.position.toArray().map((value) => value.toFixed(3)).join(', ') : '无有效 pose';
      lines.push(`#${i} ${source.handedness} hand=null ${!source.hand} joints ${hand?.validCount ?? 0}/${source.hand?.size ?? 0}`);
      lines.push(`wrist world (${coordinates})`);
    });
    lines.push(`CPU render ${state.renderMs.toFixed(2)} ms | frame ${state.frameMs.toFixed(2)} ms`);
    if (state.error) lines.push(state.error);
    element.textContent = lines.join('\n');
    const display = debug ? lines : [tracking, '请放下手柄，让双手进入视野', `水平伸展 ${HORIZONTAL_REACH_GAIN} 倍`];
    context.clearRect(0, 0, 1024, 512);
    context.fillStyle = 'rgba(8,18,30,0.9)';
    context.fillRect(0, 0, 1024, 512);
    context.fillStyle = tracked.length ? '#b8ffdb' : '#ffe2a1';
    context.font = `${debug ? 25 : 32}px monospace`;
    display.forEach((line, i) => context.fillText(line, 20, 42 + i * (debug ? 39 : 68), 984));
    texture.needsUpdate = true;
  }

  return { update, showNotice };
}
