import assert from 'node:assert/strict';
import { BoxGeometry, Euler, Group, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three';
import { createGestures } from '../src/xr/gestures.js';
import { createSeatedRig } from '../src/xr/seatedRig.js';
import { createTrackedHands } from '../src/xr/hands.js';
import { createSceneInteractions, sceneTargetIds } from '../src/xr/interactions.js';
import { createXRLighting } from '../src/xr/lighting.js';

const mug = new Vector3(0.9, 0.775, 0.14);
const bell = new Vector3(0.8, 0.745, 0.25);
const source = {};
const hand = {
  source,
  joints: new Map(['thumb-tip', 'index-finger-tip', 'middle-finger-tip'].map((name) => [name, {
    valid: true, position: new Vector3(3, 3, 3),
  }])),
};
const index = hand.joints.get('index-finger-tip');
const middle = hand.joints.get('middle-finger-tip');
const thumb = hand.joints.get('thumb-tip');
const gestures = createGestures();

index.position.copy(mug);
for (let i = 0; i < 7; i++) assert.equal(gestures.update([hand], mug, bell, i / 72, true), null);
assert.equal(gestures.update([hand], mug, bell, 7 / 72, true), 'fall');
gestures.reset();
for (let i = 0; i < 7; i++) gestures.update([hand], mug, bell, i / 90, true);
index.valid = false;
assert.equal(gestures.update([hand], mug, bell, 1, true), null);
index.valid = true;
assert.equal(gestures.update([hand], mug, bell, 2, true), null);
// Alternating fingers cannot pool their consecutive-frame counters.
gestures.reset();
for (let i = 0; i < 20; i++) {
  index.position.copy(i % 2 ? mug : new Vector3(3, 3, 3));
  middle.position.copy(i % 2 ? new Vector3(3, 3, 3) : mug);
  assert.equal(gestures.update([hand], mug, bell, i, true), null);
}
gestures.reset();
index.position.copy(bell);
thumb.position.copy(bell).add(new Vector3(0.019, 0, 0));
assert.equal(gestures.update([hand], mug, bell, 1, true), 'bell');
assert.equal(gestures.update([hand], mug, bell, 1.29, true), null);
assert.equal(gestures.update([hand], mug, bell, 1.31, true), 'bell');
assert.equal(gestures.update([hand], mug, bell, 2, false), null);
thumb.position.copy(bell).add(new Vector3(0.021, 0, 0));
assert.equal(gestures.update([hand], mug, bell, 3, true), null);
index.position.set(3, 3, 3);
thumb.position.copy(index.position);
assert.equal(gestures.update([hand], mug, bell, 4, true), null);

const camera = new PerspectiveCamera(70, 1.5, 0.05, 60);
const playerRig = new Group();
playerRig.position.set(0, 1.08, 0.45);
playerRig.add(camera);
const rig = createSeatedRig({ camera, playerRig });
const initialRotation = new Quaternion().setFromEuler(new Euler(0, 0.7, 0, 'YXZ'));
const pose = { transform: { position: new Vector3(0.3, 1.6, -0.2), orientation: initialRotation } };
rig.begin();
assert.equal(rig.update(pose), 0);
const expectedEye = new Vector3(0, 1.08, 0.45);
assert.ok(new Vector3().copy(pose.transform.position).applyMatrix4(playerRig.matrixWorld).distanceTo(expectedEye) < 1e-8);
// Tracked translation and scripted falling/roll must both be cancelled.
playerRig.position.set(6, 0.2, -8);
playerRig.rotation.z = 0.3;
pose.transform.position.set(-0.7, 1.1, 0.4);
rig.update(pose);
assert.ok(new Vector3().copy(pose.transform.position).applyMatrix4(playerRig.matrixWorld).distanceTo(expectedEye) < 1e-8);
assert.ok(Math.abs(playerRig.rotation.z) < 1e-8);
pose.transform.orientation = new Quaternion().setFromEuler(new Euler(0, 0.7 + 120 * Math.PI / 180, 0, 'YXZ'));
assert.ok(rig.update(pose) > 0);
pose.transform.orientation = initialRotation;
assert.equal(rig.update(pose), 0);
rig.end();
assert.deepEqual(playerRig.position.toArray(), [0, 1.08, 0.45]);
assert.deepEqual(camera.position.toArray(), [0, 0, 0]);

const tracked = createTrackedHands(new Scene());
const joints = tracked.hands[0].joints;
const inputSource = { handedness: 'left', hand: new Map([...joints.keys()].map((name) => [name, name])) };
const frame = { getJointPose: (name) => ({
  transform: { position: new Vector3(name === 'thumb-tip' ? 0.119 : 0.1, 1.2, -0.4) },
  radius: 0.008,
}) };
const worldMatrix = new Matrix4().makeTranslation(0, -0.52, 0.45);
for (let i = 0; i < 12; i++) tracked.update(frame, {}, [inputSource], worldMatrix, 1 / 72);
assert.equal(tracked.hands[0].validCount, 25);
assert.ok(joints.get('wrist').position.distanceTo(new Vector3(0.15, 0.68, -0.15)) < 1e-8);
assert.ok(Math.abs(joints.get('thumb-tip').position.distanceTo(joints.get('index-finger-tip').position) - 0.019) < 1e-8);
const opacity = tracked.hands[0].opacity;
tracked.update(frame, {}, [], worldMatrix, 1 / 72);
assert.ok(tracked.hands[0].opacity > 0 && tracked.hands[0].opacity < opacity);
assert.equal(joints.get('index-finger-tip').valid, false);
for (let i = 0; i < 12; i++) tracked.update(frame, {}, [], worldMatrix, 1 / 72);
assert.equal(tracked.hands[0].group.visible, false);
tracked.update(frame, {}, [inputSource], worldMatrix, 1 / 72);
assert.ok(tracked.hands[0].opacity > 0 && tracked.hands[0].opacity < 1);
tracked.update({ getJointPose: () => null }, {}, [inputSource], worldMatrix, 1 / 72);
assert.equal(tracked.hands[0].validCount, 0);
assert.equal(joints.get('index-finger-tip').valid, false);
tracked.reset();
assert.equal(tracked.hands[0].group.visible, false);

assert.deepEqual(sceneTargetIds({ phase: '10:00', sub: 'choke' }), ['bedrail']);
assert.deepEqual(sceneTargetIds({ phase: '17:00', sub: 'idle', medVerified: true }), ['pill_spoon']);
assert.deepEqual(sceneTargetIds({ phase: '17:00', sub: 'acting' }), []);
assert.deepEqual(sceneTargetIds({ phase: '06:00', sub: 'ending', cupBroken: true }), ['mug_shards']);

const pickRoot = new Group();
const fruit = new Group();
fruit.name = 'fruit_grape';
fruit.position.set(0.3, 1, -0.5);
pickRoot.add(fruit);
const rail = new Group();
rail.name = 'bedrail';
rail.position.set(0.5, 0.9, 0);
const proxy = new Mesh(new BoxGeometry(0.06, 0.4, 1), new MeshBasicMaterial());
proxy.userData.noShadow = true;
rail.add(proxy);
pickRoot.add(rail);
pickRoot.updateMatrixWorld(true);
const interactionScene = new Scene();
const interactions = createSceneInteractions({ scene: interactionScene, camera, world: { pickRoot } });
const chooseState = { phase: '10:00', sub: 'idle' };
const setPinch = (closed, location) => {
  index.position.copy(location);
  thumb.position.copy(location).add(new Vector3(closed ? 0.01 : 0.04, 0, 0));
};
setPinch(true, fruit.position);
assert.equal(interactions.update([hand], chooseState, 10, true, null).action, null);
setPinch(false, fruit.position);
interactions.update([hand], chooseState, 10.1, true, null);
setPinch(true, fruit.position);
assert.equal(interactions.update([hand], chooseState, 10.2, true, null).action, 'fruit_grape');
const marker = interactionScene.getObjectByName('xr-selection');
assert.equal(marker.material.color.getHex(), 0x80e6b0);
interactions.reset({ preserveFeedback: true });
interactions.update([], { phase: '10:00', sub: 'acting' }, 10.3, true, null);
assert.equal(marker.visible, true);
interactions.update([], { phase: '10:00', sub: 'acting' }, 10.5, true, null);
assert.equal(marker.visible, false);
assert.equal(interactions.update([hand], chooseState, 11, true, null).action, null);
index.valid = false;
interactions.update([hand], chooseState, 12, true, null);
index.valid = true;
assert.equal(interactions.update([hand], chooseState, 13, true, null).action, null);
setPinch(false, fruit.position);
interactions.update([hand], chooseState, 14, true, 'retry');
setPinch(true, fruit.position);
assert.equal(interactions.update([hand], chooseState, 15, true, 'retry').action, 'retry');
interactions.reset();
const chokeState = { phase: '10:00', sub: 'choke' };
for (let i = 0; i < 5; i++) {
  setPinch(false, new Vector3(0, 1, 1));
  assert.equal(interactions.update([hand], chokeState, 20 + i, true, null).action, null);
  setPinch(false, new Vector3(0.5, 0.9, 0));
  assert.equal(interactions.update([hand], chokeState, 20.5 + i, true, null).action, 'bedrail');
  assert.equal(interactions.update([hand], chokeState, 20.6 + i, true, null).action, null);
}

playerRig.position.set(0, 1.08, 0.45);
playerRig.quaternion.identity();
pose.transform.position.set(0.3, 1.6, -0.2);
pose.transform.orientation = initialRotation;
rig.begin();
const thirdPerson = new Vector3(1.85, 2.2, 1.15);
const keepsake = new Vector3(1.05, 0.1, 0.45);
for (let i = 0; i < 400; i++) {
  rig.prepare();
  playerRig.position.lerp(thirdPerson, 1 - Math.exp(-2.2 / 72));
  rig.update(pose, { cinematic: true, aimPoint: keepsake, dt: 1 / 72 });
}
const eye = new Vector3().copy(pose.transform.position).applyMatrix4(playerRig.matrixWorld);
assert.ok(eye.distanceTo(thirdPerson) < 0.001);
const beforeTurn = playerRig.quaternion.clone().multiply(pose.transform.orientation);
pose.transform.orientation = new Quaternion().setFromEuler(new Euler(0, 0.9, 0, 'YXZ'));
rig.prepare();
rig.update(pose, { cinematic: true, aimPoint: keepsake, dt: 1 / 72 });
const afterTurn = playerRig.quaternion.clone().multiply(pose.transform.orientation);
assert.ok(Math.abs(beforeTurn.angleTo(afterTurn) - 0.2) < 0.001);
pose.transform.position.add(new Vector3(0.5, -0.2, 0.3));
rig.prepare();
rig.update(pose, { cinematic: true, aimPoint: keepsake, dt: 1 / 72 });
assert.ok(new Vector3().copy(pose.transform.position).applyMatrix4(playerRig.matrixWorld).distanceTo(thirdPerson) < 0.001);
rig.end({ currentStory: true });
assert.ok(playerRig.position.distanceTo(thirdPerson) < 0.001);

rig.begin();
const authoredPush = new Vector3(1.05, 0.95, -0.45);
for (let i = 0; i < 400; i++) {
  rig.prepare();
  playerRig.position.copy(authoredPush);
  rig.update(pose, { cinematic: true, aimPoint: keepsake, girlPosition: new Vector3(0.78, 0.95, 0.62), dt: 1 / 72 });
}
const framedEye = new Vector3().copy(pose.transform.position).applyMatrix4(playerRig.matrixWorld);
assert.ok(framedEye.distanceTo(new Vector3(1.75, 1.7, 0.9)) < 0.001);
for (let i = 0; i < 400; i++) {
  rig.prepare();
  playerRig.position.copy(authoredPush);
  rig.update(pose, { cinematic: true, aimPoint: keepsake, closeup: true, dt: 1 / 72 });
}
const closeupEye = new Vector3().copy(pose.transform.position).applyMatrix4(playerRig.matrixWorld);
assert.ok(closeupEye.distanceTo(new Vector3(1.8, 1.45, 1.1)) < 0.001);
rig.end();

const lightScene = new Scene();
const beamGroup = new Group();
beamGroup.name = 'vfxBeams';
const beam = new Mesh();
beam.material = { uniforms: { uOpacity: { value: 0.5 } } };
beamGroup.add(beam);
lightScene.add(beamGroup);
const renderer = { toneMappingExposure: 1.2 };
const lighting = createXRLighting({ renderer, scene: lightScene });
lighting.begin();
lighting.update('08:00');
assert.equal(renderer.toneMappingExposure, 1.2 * 0.75);
assert.equal(beam.material.uniforms.uOpacity.value, 0.5 * 0.45);
lighting.update('10:00');
assert.equal(beam.material.uniforms.uOpacity.value, 0.5 * 0.45);
beam.material.uniforms.uOpacity.value = 0.3;
lighting.update('17:00');
assert.equal(renderer.toneMappingExposure, 1.2);
assert.equal(beam.material.uniforms.uOpacity.value, 0.3 * 0.45);
lighting.restore();
assert.equal(beam.material.uniforms.uOpacity.value, 0.3);
assert.equal(renderer.toneMappingExposure, 1.2);
console.log('XR checks passed — 08:00 gestures, all-scene selections, modal pinch, rail retraction, pose loss, seated anchor and third-person head rotation.');
