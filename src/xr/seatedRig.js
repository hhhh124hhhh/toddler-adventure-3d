import { Euler, Quaternion, Vector3 } from 'three';
import { PLAYER } from '../game/storyData.js';

export function createSeatedRig({ camera, playerRig }) {
  const anchor = new Vector3(...PLAYER.position);
  const position = new Vector3();
  const orientation = new Quaternion();
  const angles = new Euler(0, 0, 0, 'YXZ');
  const up = new Vector3(0, 1, 0);
  let initialYaw = null;
  let saved = null;

  function begin() {
    initialYaw = null;
    saved = {
      position: playerRig.position.clone(),
      rotation: playerRig.quaternion.clone(),
      cameraPosition: camera.position.clone(),
      cameraRotation: camera.quaternion.clone(),
      fov: camera.fov,
      aspect: camera.aspect,
    };
  }

  function update(pose) {
    orientation.copy(pose.transform.orientation);
    angles.setFromQuaternion(orientation, 'YXZ');
    if (initialYaw === null) initialYaw = angles.y;
    playerRig.quaternion.setFromAxisAngle(up, -initialYaw);
    position.copy(pose.transform.position).applyQuaternion(playerRig.quaternion);
    // Cancel all tracked translation and scripted falling translation together.
    // The same matrix maps joint poses into this seated world, with no hand scale.
    playerRig.position.copy(anchor).sub(position);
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

  function end() {
    if (!saved) return;
    playerRig.position.copy(saved.position);
    playerRig.quaternion.copy(saved.rotation);
    camera.position.copy(saved.cameraPosition);
    camera.quaternion.copy(saved.cameraRotation);
    camera.fov = saved.fov;
    camera.aspect = saved.aspect;
    camera.updateProjectionMatrix();
    playerRig.updateMatrixWorld(true);
    saved = null;
  }

  return { begin, update, end, recenter: () => { initialYaw = null; } };
}
