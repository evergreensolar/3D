// Makes a fixed-pose human model (one static mesh, no skeleton and no animation — e.g. an AI-generated .glb) walk:
// the mesh is baked into one frame (feet at y = 0), its hips, knees and shoulders are found from the shape, and a few
// lines added to the vertex shader swing the legs (with a knee bend) and the arms from those joints. Pure three.js.
import * as THREE from "three";

export interface WalkRig {
  root: THREE.Group;
  /** Call every frame with the gait phase (radians; one stride = 2π). */
  setPhase: (phase: number) => void;
}

const VERT = /* glsl */ `
  {
    float lat = (uLatX > 0.5 ? transformed.x : transformed.z) - uCx;
    float side = lat >= 0.0 ? 1.0 : -1.0;
    // legs: below the hip, each side swings with its own phase; the shin bends back at the knee on the swing
    if (transformed.y < uHip + 0.06) {
      float p = uPhase + (side > 0.0 ? 0.0 : 3.14159265);
      float w = 1.0 - smoothstep(uHip - 0.14, uHip + 0.06, transformed.y);
      float a = sin(p) * 0.42 * w;
      float kb = max(0.0, cos(p + 0.6)) * 0.65 * (1.0 - smoothstep(uKnee - 0.04, uKnee + 0.06, transformed.y));
      float f = uLatX > 0.5 ? transformed.z : transformed.x;
      float y = transformed.y;
      // knee first (about the knee), then the whole leg (about the hip)
      float dy = y - uKnee, df = f - uCf;
      y = uKnee + dy * cos(kb) - df * sin(kb);
      f = uCf + dy * sin(kb) + df * cos(kb);
      dy = y - uHip; df = f - uCf;
      y = uHip + dy * cos(a) - df * sin(a);
      f = uCf + dy * sin(a) + df * cos(a);
      transformed.y = y;
      if (uLatX > 0.5) transformed.z = f; else transformed.x = f;
    }
    // arms: the parts beside the chest, opposite to the leg of the same side
    if (abs(lat) > uArm && transformed.y > uHip && transformed.y < uShoulder + 0.05) {
      float p = uPhase + (side > 0.0 ? 3.14159265 : 0.0);
      float w = smoothstep(uArm, uArm + 0.05, abs(lat));
      float a = sin(p) * 0.3 * w;
      float f = uLatX > 0.5 ? transformed.z : transformed.x;
      float dy = transformed.y - uShoulder, df = f - uCf;
      transformed.y = uShoulder + dy * cos(a) - df * sin(a);
      f = uCf + dy * sin(a) + df * cos(a);
      if (uLatX > 0.5) transformed.z = f; else transformed.x = f;
    }
  }
`;

/** `model` must already be scaled and placed with its feet at y = 0 (its matrixWorld is used). Null when it is skinned. */
export function makeWalkRig(model: THREE.Object3D): WalkRig | null {
  model.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  let skinned = false;
  model.traverse((m) => { if ((m as THREE.SkinnedMesh).isSkinnedMesh) skinned = true; else if ((m as THREE.Mesh).isMesh) meshes.push(m as THREE.Mesh); });
  if (skinned || !meshes.length) return null;
  const root = new THREE.Group();
  const pts: THREE.Vector3[] = [];
  const geos = meshes.map((m) => {
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const pos = g.getAttribute("position");
    const step = Math.max(1, Math.floor(pos.count / 20000));
    for (let i = 0; i < pos.count; i += step) pts.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
    return g;
  });
  if (pts.length < 50) return null;
  const H = Math.max(...pts.map((p) => p.y));
  const band = (lo: number, hi: number) => pts.filter((p) => p.y >= lo * H && p.y <= hi * H);
  const ext = (list: THREE.Vector3[], k: "x" | "z") => (list.length ? Math.max(...list.map((p) => p[k])) - Math.min(...list.map((p) => p[k])) : 0);
  const chest = band(0.62, 0.78);
  const latX = ext(chest, "x") >= ext(chest, "z"); // shoulders are wider than the chest is deep
  const lk = latX ? "x" : "z", fk = latX ? "z" : "x";
  const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
  const feet = band(0, 0.12);
  const cx = median(feet.map((p) => p[lk]));
  const cf = median(band(0.4, 0.55).map((p) => p[fk]));
  const torso = band(0.6, 0.66);
  const half = torso.length ? Math.max(...torso.map((p) => Math.abs(p[lk] - cx))) : 0.2;
  const uniforms = {
    uPhase: { value: 0 }, uHip: { value: 0.5 * H }, uKnee: { value: 0.28 * H }, uShoulder: { value: 0.8 * H },
    uCx: { value: cx }, uCf: { value: cf }, uLatX: { value: latX ? 1 : 0 }, uArm: { value: Math.max(0.12, half * 0.72) },
  };
  const rig = (mat: THREE.Material) => {
    const m = mat.clone();
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = `uniform float uPhase, uHip, uKnee, uShoulder, uCx, uCf, uLatX, uArm;\n${sh.vertexShader}`
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERT}`);
    };
    m.customProgramCacheKey = () => "cq-walk-rig";
    return m;
  };
  meshes.forEach((m, i) => {
    const mat = Array.isArray(m.material) ? m.material.map(rig) : rig(m.material);
    const n = new THREE.Mesh(geos[i], mat);
    n.castShadow = true; n.frustumCulled = false;
    root.add(n);
  });
  return { root, setPhase: (p) => { uniforms.uPhase.value = p; } };
}
