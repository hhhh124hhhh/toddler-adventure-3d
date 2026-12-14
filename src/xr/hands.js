import {
  CapsuleGeometry, Group, InstancedMesh, MeshBasicMaterial, MeshStandardMaterial, Object3D,
  SphereGeometry, Vector3, Quaternion,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PLAYER } from '../game/storyData.js';
import { assetUrl } from '../core/basePath.js';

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
  const worldRotation = new Quaternion();
  const localPosition = new Vector3();
  const parentRotation = new Quaternion();
  const jointRotation = new Quaternion();
  const worldRotationInverse = new Quaternion();
  const referenceReachOffset = new Vector3();
  // 旧自定义手模需要绕 Y 轴转 180°；WebXR 官方 generic-hand 直接使用 joint quaternion。
  const legacyModelCorrection = new Quaternion().setFromAxisAngle(up, Math.PI);
  const officialModelCorrection = new Quaternion();
  const officialBoneMapping = new Map(NAMES.map((name) => [name, name]));
  const loader = new GLTFLoader();

  const boneNames = (side) => {
    const prefix = `${side}_`;
    const names = new Map([
      ['wrist', 'wrist'], ['palm', 'palm'],
      ['thumb-metacarpal', 'thumb_metacarpal'], ['thumb-phalanx-proximal', 'thumb_proximal'],
      ['thumb-phalanx-distal', 'thumb_distal'], ['thumb-tip', 'thumb_tip'],
    ]);
    for (const finger of ['index', 'middle', 'ring', 'pinky']) {
      const source = finger === 'pinky' ? 'little' : finger;
      names.set(`${finger}-finger-metacarpal`, `${source}_metacarpal`);
      names.set(`${finger}-finger-phalanx-proximal`, `${source}_proximal`);
      names.set(`${finger}-finger-phalanx-intermediate`, `${source}_intermediate`);
      names.set(`${finger}-finger-phalanx-distal`, `${source}_distal`);
      names.set(`${finger}-finger-tip`, `${source}_tip`);
    }
    return new Map([...names].map(([joint, bone]) => [joint, prefix + bone]));
  };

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
      model: null, modelMaterial: null, modelBones: new Map(), boneMapping: boneNames(side),
      modelCorrection: legacyModelCorrection,
      officialModel: false,
      joints: new Map(NAMES.map((name) => [name, {
        position: new Vector3(), quaternion: new Quaternion(),
        referencePosition: new Vector3(), referenceQuaternion: new Quaternion(),
        radius: 0.007, valid: false,
      }])),
    };
  }

  const hands = [makeHand('left', 0x8fd5ff), makeHand('right', 0xffcca0)];

  for (const hand of hands) {
    loader.load(assetUrl(`/models/xr_hand_${hand.side}.glb`), (gltf) => {
      hand.model = gltf.scene;
      hand.model.visible = false;
      hand.model.traverse((object) => {
        if (object.isMesh) {
          object.frustumCulled = false;
          object.material = new MeshStandardMaterial({
            color: 0xf7d3c1, roughness: 0.88, metalness: 0,
            emissive: 0x4a3228, emissiveIntensity: 0.22,
            transparent: true, opacity: 0, depthWrite: true, depthTest: true,
          });
          hand.modelMaterial = object.material;
        }
        if (object.isBone) hand.modelBones.set(object.name, object);
      });
      // 官方 generic-hand 的骨骼名与 WebXR joint 名完全一致（无 left_/right_ 前缀）。
      if (hand.modelBones.has('wrist') && hand.modelBones.has('thumb-metacarpal')) {
        hand.boneMapping = officialBoneMapping;
        hand.modelCorrection = officialModelCorrection;
        hand.officialModel = true;
        // 官方实现：模型根节点承担 reference-space → world 的变换，
        // 骨骼本身直接复制 XRJoint 的 reference-space position/quaternion。
        hand.group.matrixAutoUpdate = false;
      }
      hand.group.add(hand.model);
      hand.balls.visible = hand.bones.visible = false;
    }, undefined, () => {
      // The procedural joint display remains active when the optional local hand mesh is absent.
    });
  }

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

  function updateModel(hand) {
    if (!hand.model) return;
    for (const [jointName, sourceName] of hand.boneMapping) {
      const bone = hand.modelBones.get(sourceName);
      // WebXR omits the palm joint. Derive its centre from wrist and middle knuckle.
      const joint = hand.joints.get(jointName === 'palm' ? 'wrist' : jointName);
      if (!bone || !joint?.valid) continue;
      if (hand.officialModel) {
        bone.position.copy(joint.referencePosition).add(referenceReachOffset);
        bone.quaternion.copy(joint.referenceQuaternion);
        continue;
      }
      bone.parent.updateWorldMatrix(true, false);
      localPosition.copy(joint.position);
      if (jointName === 'palm') {
        const knuckle = hand.joints.get('middle-finger-phalanx-proximal');
        if (knuckle.valid) localPosition.lerp(knuckle.position, 0.5);
      }
      bone.parent.worldToLocal(localPosition);
      bone.position.copy(localPosition);
      bone.parent.getWorldQuaternion(parentRotation).invert();
      jointRotation.copy(joint.quaternion).multiply(hand.modelCorrection);
      bone.quaternion.copy(parentRotation).multiply(jointRotation);
    }
  }

  function update(frame, referenceSpace, sources, worldMatrix, dt, eyePosition = home) {
    worldRotation.setFromRotationMatrix(worldMatrix);
    worldRotationInverse.copy(worldRotation).invert();
    referenceReachOffset.set(0, 0, 0);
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
        joint.referencePosition.copy(pose.transform.position);
        joint.referenceQuaternion.copy(pose.transform.orientation);
        joint.position.copy(pose.transform.position).applyMatrix4(worldMatrix);
        joint.quaternion.copy(pose.transform.orientation).premultiply(worldRotation);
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
        // 视觉模型在 reference space 中驱动：把世界空间的伸手辅助偏移旋回 reference space。
        referenceReachOffset.copy(reachOffset).applyQuaternion(worldRotationInverse);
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
      if (hand.modelMaterial) hand.modelMaterial.opacity = hand.opacity;
      if (hand.model) hand.model.visible = hand.opacity > 0.001;
      if (tracked) {
        if (hand.officialModel) {
          hand.group.matrix.copy(worldMatrix);
          hand.group.matrixWorldNeedsUpdate = true;
        }
        if (hand.model) updateModel(hand);
        else updateInstances(hand);
      }
    }
    return hands;
  }

  function reset() {
    for (const hand of hands) {
      hand.source = null;
      hand.opacity = hand.validCount = 0;
      hand.material.opacity = 0;
      hand.group.visible = false;
      if (hand.model) hand.model.visible = false;
      for (const joint of hand.joints.values()) joint.valid = false;
    }
  }

  return { hands, update, reset };
}
