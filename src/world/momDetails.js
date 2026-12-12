import * as THREE from 'three';

// Coordinates below belong to the quantized bind pose of the shipped V2Fun mesh.
export function attachMomDetails(root) {
  let body;
  root.traverse(node => {
    if (node.isSkinnedMesh && (node.userData.momStyle === 'teal-v4' ||
        node.geometry.attributes.position.count === 126230)) body = node;
  });
  if (!body || body.skeleton.bones[58]?.name !== 'LeftUpLeg') return;
  const teal = body.userData.momStyle === 'teal-v4';
  if (!teal) addSkirtInset(body);
  const face = teal
    ? { eyes: [-.054, .912, .053, .912], size: [.028, .016], mouth: [0, .045, .83], slope: .11 }
    : { eyes: [-.035, .844, .043, .847], size: [.023, .0165], mouth: [.003, .036, .782], slope: .16 };
  const eyeShader = `
    uniform vec4 eyeCenters;
    uniform vec2 eyeSize;
    vec2 eyeOffset(vec2 p) {
      return (p - (p.x < 0. ? eyeCenters.xy : eyeCenters.zw)) / eyeSize;
    }
  `;

  const blink = { value: 0 };
  const concern = { value: 0 };
  body.material = body.material.clone();
  body.material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { blink, concern });
    shader.uniforms.eyeCenters = { value: new THREE.Vector4(...face.eyes) };
    shader.uniforms.eyeSize = { value: new THREE.Vector2(...face.size) };
    shader.uniforms.mouth = { value: new THREE.Vector3(...face.mouth) };
    shader.uniforms.eyeSlope = { value: face.slope };
    shader.vertexShader = eyeShader + `
      uniform vec3 mouth;
      varying vec3 restPosition;
      uniform float concern;
      uniform float blink;
    ` + shader.vertexShader.replace('#include <beginnormal_vertex>', `
      #include <beginnormal_vertex>
      vec2 offset = eyeOffset(position.xy);
      float lid = (1. - smoothstep(.72, 1.48, length(offset))) * smoothstep(.085,.105,position.z);
      vec3 lidNormal = normalize(vec3(position.x * 6., offset.y * .24, 1.));
      objectNormal = mix(objectNormal, lidNormal, lid * blink * .93);
    `).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      restPosition = position;
      // Relax the upturned corners without moving the jaw or the teeth.
      vec2 corner = (vec2(abs(position.x - mouth.x), position.y) - mouth.yz) / vec2(.025, .018);
      transformed.y -= (.004 + .008 * concern) * exp(-dot(corner, corner)) * smoothstep(.08, .115, position.z);
    `);
    shader.fragmentShader = eyeShader + `
      uniform float eyeSlope;
      varying vec3 restPosition;
      uniform float blink;
    ` + shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      if (blink > 0. && restPosition.z > .085 && restPosition.y > .82) {
        // Asymmetric painted eyes, measured in the original front projection.
        bool leftSide = restPosition.x < .0;
        vec2 q = eyeOffset(restPosition.xy);
        q.x *= leftSide ? -1. : 1.;
        q.y -= eyeSlope * q.x;
        float arch = sqrt(max(0., 1. - q.x*q.x));
        float lash = mix(arch, -.67 * arch, blink);
        float mask = (1. - smoothstep(.88, 1.25, length(q))) * smoothstep(0., .16, blink);
        float cover = smoothstep(lash - .12, lash + .04, q.y);
        cover = max(cover, blink * (1. - smoothstep(-arch, -.64 * arch + .001, q.y)));
        vec3 lid = mix(vec3(.63,.295,.165), vec3(.46,.174,.085), smoothstep(-.45,.95,q.y));
        float line = (1. - smoothstep(.025, .145, abs(q.y - lash))) * smoothstep(0., .55, arch);
        lid = mix(lid, vec3(.068,.023,.013), line);
        diffuseColor.rgb = mix(diffuseColor.rgb, lid, mask * max(line,cover));
      }
    `);
  };

  let untilBlink = 1.8;
  return (dt, action) => {
    untilBlink -= dt;
    if (untilBlink < -.22) untilBlink = 2.3 + Math.random() * 2.9;
    const elapsed = -untilBlink;
    blink.value = THREE.MathUtils.smoothstep(elapsed, 0, .075)
      * (1 - THREE.MathUtils.smoothstep(elapsed, .095, .22));
    const tense = action === 'panic_hug' || action === 'turn_phone';
    concern.value = THREE.MathUtils.damp(concern.value, tense ? 1 : 0, 5, dt);
  };
}

// A folded insert between the two open fabric edges. Blend both thighs into
// the pelvis at the waistband so the inset follows the original capture.
function addSkirtInset(body) {
  const geometry = new THREE.CylinderGeometry(1, 1, 1, 48, 12, false);
  const points = geometry.attributes.position;
  const joints = [], weights = [];
  for (let i = 0; i < points.count; i++) {
    const t = .5 - points.getY(i);
    const x = points.getX(i) * (.112 + .014 * t);
    const fold = .003 * Math.cos(x * 140);
    const depth = (.149 + .023 * t + fold) * points.getZ(i);
    points.setXYZ(i, x, .155 - .305 * t, depth);
    const hips = .18 + .27 * (1 - THREE.MathUtils.smoothstep(t, 0, .52));
    const left = .5 + .28 * THREE.MathUtils.clamp(x / .066, -1, 1);
    joints.push(0, 58, 55, 0);
    weights.push(hips, left * (1 - hips), (1 - left) * (1 - hips), 0);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  geometry.computeVertexNormals();
  const inset = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({
    color: 0x393638, roughness: .94, side: THREE.DoubleSide,
  }));
  inset.name = 'MomSkirtInset';
  body.add(inset);
  inset.bind(body.skeleton, body.bindMatrix);
  inset.frustumCulled = false;
}
