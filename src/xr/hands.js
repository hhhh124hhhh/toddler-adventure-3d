import {
  CapsuleGeometry, Group, InstancedMesh, MeshBasicMaterial, Object3D,
  SphereGeometry, Vector3,
} from 'three';
import { PLAYER } from '../game/storyData.js';

// Seated reach assistance. Translate each whole hand to preserve pinch distances.
export const HORIZONTAL_REACH_GAIN = 1.5;

const CHAINS = [
  ['wrist', 'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'],
  ...['index', 'middle', 'ring', 'pinky'].map((finger) => [
    'wrist', `${finger}-finger-metacarpal`, `${finger}-finger-phalanx-proximal`,
    `${finger}-finger-phalanx-intermediate`, `${finger}-finger-phalanx-distal`, `${finger}-finger-tip`,
  ]),
];
const NAMES = [...new Set(CHAINS.flat())];
const BONES = CHAINS.flatMap((chain) => chain.slice(1).map((name, i) => [chain[i], name]));

export function createTrackedHands(scene) {
  const sphere = new SphereGeometry(1, 8, 6);
  const capsule = new CapsuleGeometry(0.0035, 0.02, 3, 6);
  const transform = new Object3D();
  const direction = new Vector3();
  const reachOffset = new Vector3();
  const home = new Vector3(...PLAYER.position);
  const up = new Vector3(0, 1, 0);

  function makeHand(side, color) {
    const group = new Group();
    group.name = `xr-${side}-hand`;
    group.visible = false;
    const material = new MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false });
    const balls = new InstancedMesh(sphere, material, NAMES.length);
    const bones = new InstancedMesh(capsule, material, BONES.length);
    balls.frustumCulled = bones.frustumCulled = false;
    group.add(balls, bones);
    scene.add(group);
    return {
      side, source: null, group, material, balls, bones, opacity: 0, validCount: 0,
      joints: new Map(NAMES.map((name) => [name, { position: new Vector3(), radius: 0.007, valid: false }])),
    };
  }

  const hands = [makeHand('left', 0x8fd5ff), makeHand('right', 0xffcca0)];

  function updateInstances(hand) {
    NAMES.forEach((name, i) => {
      const joint = hand.joints.get(name);
      transform.position.copy(joint.position);
      transform.quaternion.identity();
      transform.scale.setScalar(joint.valid ? joint.radius * 0.65 : 0);
      transform.updateMatrix();
      hand.balls.setMatrixAt(i, transform.matrix);
    });
    BONES.forEach(([from, to], i) => {
      const a = hand.joints.get(from);
      const b = hand.joints.get(to);
      direction.subVectors(b.position, a.position);
      const length = direction.length();
      transform.position.copy(a.position).add(b.position).multiplyScalar(0.5);
      transform.quaternion.setFromUnitVectors(up, direction.normalize());
      transform.scale.set(1, length / 0.027, 1);
      if (!a.valid || !b.valid || length < 0.001) transform.scale.setScalar(0);
      transform.updateMatrix();
      hand.bones.setMatrixAt(i, transform.matrix);
    });
    hand.balls.instanceMatrix.needsUpdate = true;
    hand.bones.instanceMatrix.needsUpdate = true;
  }

  function update(frame, referenceSpace, sources, worldMatrix, dt, eyePosition = home) {
    for (const hand of hands) {
      const source = sources.find((item) => item.handedness === hand.side && item.hand);
      const sourceChanged = hand.source !== source;
      hand.source = source;
      hand.validCount = 0;
      for (const [name, joint] of hand.joints) {
        joint.valid = false;
        const space = source?.hand.get(name);
        const pose = space && frame && referenceSpace ? frame.getJointPose(space, referenceSpace) : null;
        if (!pose) continue;
        joint.position.copy(pose.transform.position).applyMatrix4(worldMatrix);
        joint.radius = Math.max(0.004, Math.min(0.012, pose.radius ?? 0.007));
        joint.valid = true;
        hand.validCount += 1;
      }
      const tracked = hand.joints.get('wrist').valid && hand.validCount > 1;
      if (tracked) {
        const wrist = hand.joints.get('wrist').position;
        reachOffset.set(
          (wrist.x - eyePosition.x) * (HORIZONTAL_REACH_GAIN - 1),
          0,
          (wrist.z - eyePosition.z) * (HORIZONTAL_REACH_GAIN - 1),
        );
        for (const joint of hand.joints.values()) {
          if (joint.valid) joint.position.add(reachOffset);
        }
      }
      if (!tracked) {
        // Frozen visual poses can fade, but cannot participate in gestures.
        for (const joint of hand.joints.values()) joint.valid = false;
      }
      if (source && sourceChanged) hand.opacity = 0;
      const target = tracked ? 1 : 0;
      const step = Math.min(Math.max(dt, 0), 0.05) / 0.15;
      hand.opacity += Math.max(-step, Math.min(step, target - hand.opacity));
      hand.material.opacity = hand.opacity;
      hand.group.visible = hand.opacity > 0.001;
      if (tracked) updateInstances(hand);
    }
    return hands;
  }

  function reset() {
    for (const hand of hands) {
      hand.source = null;
      hand.opacity = hand.validCount = 0;
      hand.material.opacity = 0;
      hand.group.visible = false;
      for (const joint of hand.joints.values()) joint.valid = false;
    }
  }

  return { hands, update, reset };
}
