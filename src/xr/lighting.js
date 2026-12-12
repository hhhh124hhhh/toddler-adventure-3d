// Tune only the headset rendering and restore the current desktop phase on exit.
export function createXRLighting({ renderer, scene }) {
  let exposure = null;
  let beams = [];

  function begin() {
    exposure = renderer.toneMappingExposure;
    const group = scene.getObjectByName('vfxBeams');
    beams = (group?.children ?? []).map((mesh) => ({
      uniform: mesh.material.uniforms.uOpacity,
      value: null,
      applied: null,
    }));
  }

  function update(currentPhase) {
    if (exposure === null) return;
    renderer.toneMappingExposure = exposure * (currentPhase === '17:00' ? 1 : 0.75);
    for (const beam of beams) {
      if (beam.uniform.value !== beam.applied) {
        beam.value = beam.uniform.value;
        beam.applied = beam.value * 0.45;
        beam.uniform.value = beam.applied;
      }
    }
  }

  function restore() {
    if (exposure === null) return;
    renderer.toneMappingExposure = exposure;
    for (const beam of beams) {
      if (beam.uniform.value === beam.applied) beam.uniform.value = beam.value;
    }
    exposure = null;
    beams = [];
  }

  return { begin, update, restore };
}
