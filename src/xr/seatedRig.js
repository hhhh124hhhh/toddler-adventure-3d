import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { PLAYER } from '../game/storyData.js';

export function createSeatedRig({ camera, playerRig }) {
  const anchor = new Vector3(...PLAYER.position);
  const scriptPosition = anchor.clone();
  const scriptRotation = new Quaternion();
  const viewPosition = anchor.clone();
  const cinematicRotation = new Quaternion();
  const lookMatrix = new Matrix4();
  const closeupPosition = new Vector3();
  const framingTarget = new Vector3();
  const position = new Vector3();
  const orientation = new Quaternion();
  const angles = new Euler(0, 0, 0, 'YXZ');
  const up = new Vector3(0, 1, 0);
  let initialYaw = null;
  let saved = null;

  function begin() {
    initialYaw = null;
    scriptPosition.copy(playerRig.position);
    scriptRotation.copy(playerRig.quaternion);
    viewPosition.copy(anchor);
    cinematicRotation.identity();
    saved = {
      position: playerRig.position.clone(),
      rotation: playerRig.quaternion.clone(),
      cameraPosition: camera.position.clone(),
      cameraRotation: camera.quaternion.clone(),
      fov: camera.fov,
      aspect: camera.aspect,
    };
  }

  // Give the story its own transform back before it advances its camera timeline.
  function prepare() {
    if (!saved) return;
    playerRig.position.copy(scriptPosition);
    playerRig.quaternion.copy(scriptRotation);
  }

  function update(pose, { cinematic = false, aimPoint = null, girlPosition = null, closeup = false, dt = 0 } = {}) {
    scriptPosition.copy(playerRig.position);
    scriptRotation.copy(playerRig.quaternion);
    orientation.copy(pose.transform.orientation);
    angles.setFromQuaternion(orientation, 'YXZ');
    if (initialYaw === null) initialYaw = angles.y;
    playerRig.quaternion.setFromAxisAngle(up, -initialYaw);
    if (cinematic && aimPoint) {
      closeupPosition.copy(scriptPosition);
      if (closeup) {
        // 特写沿用开阔侧机位，通过朝向构图，避免把头显移进柜子或人物。
        closeupPosition.x = Math.max(closeupPosition.x, 1.8);
        closeupPosition.y = Math.max(closeupPosition.y, 1.45);
        closeupPosition.z = Math.max(closeupPosition.z, 1.1);
      } else {
        // Keep the authored push outside the mother's position in the ward.
        closeupPosition.x = Math.max(closeupPosition.x, 1.75);
        closeupPosition.y = Math.max(closeupPosition.y, 1.7);
        closeupPosition.z = Math.max(closeupPosition.z, 0.9);
      }
      viewPosition.lerp(closeupPosition, 1 - Math.exp(-5 * Math.min(dt, 0.05)));
      framingTarget.copy(aimPoint);
      if (!closeup && girlPosition) framingTarget.lerp(girlPosition, 0.62);
      lookMatrix.lookAt(viewPosition, framingTarget, up);
      orientation.setFromRotationMatrix(lookMatrix);
      cinematicRotation.slerp(orientation, 1 - Math.exp(-3.2 * Math.min(dt, 0.05)));
      playerRig.quaternion.premultiply(cinematicRotation);
    } else {
      viewPosition.copy(anchor);
      cinematicRotation.identity();
    }
    position.copy(pose.transform.position).applyQuaternion(playerRig.quaternion);
    // Cancel tracked translation while preserving the authored third-person dolly.
    playerRig.position.copy(viewPosition).sub(position);
    playerRig.updateMatrixWorld(true);
    const yaw = Math.atan2(Math.sin(angles.y - initialYaw), Math.cos(angles.y - initialYaw));
    const pitch = angles.x;
    const deg = 180 / Math.PI;
    const excess = Math.max(
      0,
      Math.abs(yaw * deg) - PLAYER.yawLimitDeg,
      PLAYER.pitchMinDeg - pitch * deg,
      pitch * deg - PLAYER.pitchMaxDeg
    );
    return Math.min(0.88, excess / 35);
  }

  function end({ currentStory = false } = {}) {
    if (!saved) return;
    playerRig.position.copy(currentStory ? scriptPosition : saved.position);
    playerRig.quaternion.copy(currentStory ? scriptRotation : saved.rotation);
    camera.position.copy(saved.cameraPosition);
    camera.quaternion.copy(saved.cameraRotation);
    camera.fov = saved.fov;
    camera.aspect = saved.aspect;
    camera.updateProjectionMatrix();
    playerRig.updateMatrixWorld(true);
    saved = null;
  }

  return { begin, prepare, update, end, recenter: () => { initialYaw = null; } };
}
