import assert from 'node:assert/strict';
import { Euler, Group, Matrix4, PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three';
import { createGestures } from '../src/xr/gestures.js';
import { createSeatedRig } from '../src/xr/seatedRig.js';
import { createTrackedHands } from '../src/xr/hands.js';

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
console.log('XR checks passed — gestures, cooldown, pose loss, seated coordinates, vignette, fade and restoration.');
