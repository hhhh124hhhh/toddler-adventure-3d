import { Box3, Mesh, MeshBasicMaterial, Raycaster, SphereGeometry, Vector3 } from 'three';

export function sceneTargetIds(state) {
  if (state.sub === 'dead' || state.phase === 'intro') return [];
  if (state.phase === '10:00' && state.sub === 'idle') {
    return ['push_away_zone', 'fruit_watermelon', 'fruit_grape', 'fruit_mango'];
  }
  if (state.phase === '10:00' && state.sub === 'choke') return ['bedrail'];
  if (state.phase === '17:00' && state.sub === 'idle') {
    return state.medVerified ? ['pill_spoon'] : ['med_bottle', 'pill_spoon'];
  }
  if (state.phase === '17:00' && state.sub === 'poison') return ['bear_mug'];
  if (state.phase === '06:00' && state.sub === 'ending') {
    return [state.cupBroken ? 'mug_shards' : 'bear_mug'];
  }
  return [];
}

function shown(object) {
  for (let item = object; item; item = item.parent) if (!item.visible) return false;
  return true;
}

/** Later scenes use a fresh pinch near a target or on the gaze-selected target. */
export function createSceneInteractions({ scene, camera, world }) {
  const raycaster = new Raycaster();
  raycaster.camera = camera;
  const midpoint = new Vector3();
  const point = new Vector3();
  const center = new Vector3();
  const bounds = new Box3();
  const latches = new Map();
  const railContacts = new Map();
  let lastAction = -Infinity;
  let feedbackUntil = -Infinity;
  const feedbackPoint = new Vector3();
  const marker = new Mesh(new SphereGeometry(0.009, 12, 8), new MeshBasicMaterial({
    color: 0xffe3a8, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  marker.name = 'xr-selection';
  marker.renderOrder = 1001;
  marker.visible = false;
  scene.add(marker);

  function gazeTarget(ids) {
    camera.getWorldPosition(raycaster.ray.origin);
    camera.getWorldDirection(raycaster.ray.direction);
    for (const hit of raycaster.intersectObjects(world.pickRoot.children, true)) {
      if (!shown(hit.object)) continue;
      for (let object = hit.object; object; object = object.parent) {
        if (ids.includes(object.userData.pickId)) return { id: object.userData.pickId, point: hit.point };
      }
    }
    return null;
  }

  function nearTarget(ids, position) {
    let nearest = null;
    let best = Infinity;
    for (const id of ids) {
      const object = world.pickRoot.getObjectByName(id);
      if (!object || !shown(object)) continue;
      if (id === 'bedrail') {
        const proxy = object.children.find((item) => item.userData.noShadow && item.isMesh);
        bounds.setFromObject(proxy ?? object);
        bounds.clampPoint(position, center);
      } else {
        const model = object.children.find((item) => item.userData.modelSize);
        (model ?? object).getWorldPosition(center);
      }
      const distance = center.distanceTo(position);
      const radius = id.startsWith('fruit_') ? 0.065 : 0.13;
      if (distance < radius && distance < best) {
        best = distance;
        nearest = { id, point: center.clone() };
      }
    }
    return nearest;
  }

  function reset({ preserveFeedback = false } = {}) {
    latches.clear();
    railContacts.clear();
    lastAction = -Infinity;
    if (!preserveFeedback) feedbackUntil = -Infinity;
    marker.visible = false;
  }

  function update(hands, state, time, enabled, modal, controls = []) {
    const ids = enabled && !modal ? sceneTargetIds(state) : [];
    const gaze = gazeTarget(ids);
    let selected = gaze;
    let action = null;
    for (const hand of hands) {
      const thumb = hand.joints.get('thumb-tip');
      const index = hand.joints.get('index-finger-tip');
      if (!thumb?.valid || !index?.valid) {
        latches.set(hand.source, true);
        railContacts.delete(hand.source);
        continue;
      }
      const distance = thumb.position.distanceTo(index.position);
      const previous = latches.get(hand.source) ?? true;
      const pinched = distance < (previous ? 0.028 : 0.02);
      latches.set(hand.source, pinched);
      midpoint.copy(thumb.position).add(index.position).multiplyScalar(0.5);
      const near = nearTarget(ids, midpoint);
      if (near) selected = near;
      if (enabled && pinched && !previous && time - lastAction >= 0.3) {
        const control = controls.find((item) => midpoint.distanceTo(item.position) < item.radius);
        if (control) action = { id: control.action };
        else if (modal) action = { id: modal };
        else if (near ?? gaze) action = near ?? gaze;
      }
      // A new approach to the rail counts once. Retract before the next strike.
      const rail = ids.includes('bedrail') ? nearTarget(['bedrail'], index.position) : null;
      const touching = railContacts.get(hand.source) ?? false;
      if (rail && !touching && time - lastAction >= 0.22 && enabled) action = rail;
      railContacts.set(hand.source, !!rail);
    }
    for (const source of latches.keys()) {
      if (!hands.some((hand) => hand.source === source)) {
        latches.delete(source);
        railContacts.delete(source);
      }
    }
    marker.visible = !!selected;
    if (selected) {
      marker.position.copy(selected.point);
      marker.material.color.setHex(0xffe3a8);
      marker.scale.setScalar(1);
    }
    if (action) {
      lastAction = time;
      point.copy(action.point ?? midpoint);
      feedbackPoint.copy(point);
      feedbackUntil = time + 0.25;
    }
    if (time < feedbackUntil) {
      marker.visible = true;
      marker.position.copy(feedbackPoint);
      marker.material.color.setHex(0x80e6b0);
      marker.scale.setScalar(1.6);
    }
    if (action) {
      return { action: action.id, point, selected: selected?.id ?? null };
    }
    return { action: null, selected: selected?.id ?? null };
  }

  return { update, reset };
}
