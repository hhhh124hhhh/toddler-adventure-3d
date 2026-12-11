import { Mesh, PlaneGeometry, ShaderMaterial } from 'three';

/** A transparent scene mesh renders once for each eye, without a postprocess pass. */
export function createNeckVignette(scene) {
  const material = new ShaderMaterial({
    uniforms: { amount: { value: 0 } },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `
      varying vec2 screenUv;
      void main() {
        screenUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform float amount;
      varying vec2 screenUv;
      void main() {
        float radius = length((screenUv - 0.5) * 2.0);
        gl_FragColor = vec4(0.0, 0.0, 0.0, amount * smoothstep(0.35, 1.05, radius));
      }
    `,
  });
  const mesh = new Mesh(new PlaneGeometry(2, 2), material);
  mesh.name = 'xr-neck-vignette';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1000;
  mesh.visible = false;
  scene.add(mesh);
  return {
    set(amount) {
      material.uniforms.amount.value = amount;
      mesh.visible = amount > 0;
    },
  };
}
