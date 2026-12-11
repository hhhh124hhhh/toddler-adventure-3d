import { Vector3 } from 'three';

const FINGERTIPS = ['index-finger-tip', 'middle-finger-tip'];

/** Frame counts belong to one source and one fingertip. Lost poses reset them. */
export function createGestures() {
  const counts = new Map();
  const midpoint = new Vector3();
  let lastBell = -Infinity;

  function reset() {
    counts.clear();
    lastBell = -Infinity;
  }

  function update(hands, mugCenter, bellCenter, time, enabled) {
    if (!enabled) {
      counts.clear();
      return null;
    }
    // Resolve the safe action first when both thresholds are reached this frame.
    for (const hand of hands) {
      const thumb = hand.joints.get('thumb-tip');
      const index = hand.joints.get('index-finger-tip');
      if (thumb?.valid && index?.valid && thumb.position.distanceTo(index.position) < 0.02) {
        midpoint.copy(thumb.position).add(index.position).multiplyScalar(0.5);
        if (midpoint.distanceTo(bellCenter) <= 0.15 && time - lastBell >= 0.3) {
          lastBell = time;
          counts.clear();
          return 'bell';
        }
      }
    }
    let reached = false;
    for (const hand of hands) {
      let sourceCounts = counts.get(hand.source);
      if (!sourceCounts) {
        sourceCounts = new Map();
        counts.set(hand.source, sourceCounts);
      }
      for (const name of FINGERTIPS) {
        const tip = hand.joints.get(name);
        const inside = tip?.valid && tip.position.distanceTo(mugCenter) <= 0.12;
        const count = inside ? (sourceCounts.get(name) ?? 0) + 1 : 0;
        sourceCounts.set(name, count);
        if (count >= 8) reached = true;
      }
    }
    for (const source of counts.keys()) {
      if (!hands.some((hand) => hand.source === source)) counts.delete(source);
    }
    if (reached) {
      counts.clear();
      return 'fall';
    }
    return null;
  }

  return { update, reset };
}
