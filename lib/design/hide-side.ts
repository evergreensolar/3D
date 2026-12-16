// One side (a flat face) of a part of the uploaded model can be hidden, e.g. the side of a concrete pedestal, to
// measure inside it, and put back afterwards. The side is kept as a plane and a point on it in the part's own
// coordinates, so it is found again whenever the model is loaded.
import * as THREE from "three";

/** A hidden side: the part's address in the file, and the side's facing and a point on it (the part's coordinates). */
export interface HiddenSide { path: string; n: [number, number, number]; p: [number, number, number] }

const key = (v: THREE.Vector3, q: number) => `${Math.round(v.x / q)},${Math.round(v.y / q)},${Math.round(v.z / q)}`;

/**
 * The triangles of one flat side: those facing `n` on the plane through `p`, joined to the one nearest `p`
 * (so a matching side of another pedestal in the same part stays).
 */
export function sideTriangles(g: THREE.BufferGeometry, n: [number, number, number], p: [number, number, number]): number[] {
  const pos = g.getAttribute("position");
  if (!pos) return [];
  const idx = g.getIndex();
  const count = idx ? idx.count / 3 : pos.count / 3;
  const vi = (t: number, k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  g.computeBoundingSphere();
  const size = Math.max(1e-3, g.boundingSphere?.radius ?? 1);
  const tol = Math.max(1e-5, size * 1e-3), q = Math.max(1e-6, size * 1e-5);
  const N = new THREE.Vector3(...n).normalize(), P = new THREE.Vector3(...p), d = N.dot(P);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), tn = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const on: number[] = [];
  for (let t = 0; t < count; t++) {
    a.fromBufferAttribute(pos, vi(t, 0)); b.fromBufferAttribute(pos, vi(t, 1)); c.fromBufferAttribute(pos, vi(t, 2));
    tn.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
    if (tn.lengthSq() < 1e-20) continue;
    tn.normalize();
    if (tn.dot(N) < 0.995) continue;
    if (Math.abs(N.dot(a) - d) > tol || Math.abs(N.dot(b) - d) > tol || Math.abs(N.dot(c) - d) > tol) continue;
    on.push(t);
  }
  if (on.length <= 1) return on;
  // join the triangles that share a corner, starting from the one nearest the point
  const corners = (t: number) => [0, 1, 2].map((k) => key(a.fromBufferAttribute(pos, vi(t, k)), q));
  const byCorner = new Map<string, number[]>();
  for (const t of on) for (const k of corners(t)) byCorner.set(k, [...(byCorner.get(k) ?? []), t]);
  let seed = on[0], best = Infinity;
  for (const t of on) {
    a.fromBufferAttribute(pos, vi(t, 0)); b.fromBufferAttribute(pos, vi(t, 1)); c.fromBufferAttribute(pos, vi(t, 2));
    const dist = new THREE.Triangle(a, b, c).closestPointToPoint(P, e1).distanceTo(P);
    if (dist < best) { best = dist; seed = t; }
  }
  const seen = new Set([seed]), stack = [seed];
  while (stack.length) for (const k of corners(stack.pop()!)) for (const u of byCorner.get(k) ?? []) if (!seen.has(u)) { seen.add(u); stack.push(u); }
  return [...seen].sort((x, y) => x - y);
}

/** A copy of the geometry without the given triangles (its material groups kept). */
export function withoutTriangles(g: THREE.BufferGeometry, tris: number[]): THREE.BufferGeometry {
  const out = g.clone();
  if (!tris.length) return out;
  const drop = new Set(tris);
  const idx = g.getIndex();
  const count = idx ? idx.count / 3 : g.getAttribute("position").count / 3;
  const groups = g.groups.length ? g.groups : [{ start: 0, count: count * 3, materialIndex: undefined as number | undefined }];
  const keep: number[] = [];
  out.clearGroups();
  for (const gr of groups) {
    const from = keep.length;
    for (let t = Math.floor(gr.start / 3); t < Math.min(count, Math.floor((gr.start + gr.count) / 3)); t++)
      if (!drop.has(t)) for (let k = 0; k < 3; k++) keep.push(idx ? idx.getX(t * 3 + k) : t * 3 + k);
    if (g.groups.length) out.addGroup(from, keep.length - from, gr.materialIndex);
  }
  out.setIndex(keep);
  return out;
}

/** Hide the listed sides in a model whose nodes carry userData.basePath (a clone: its geometries are replaced, not changed). */
export function hideSides(root: THREE.Object3D, sides: HiddenSide[]): number {
  if (!sides.length) return 0;
  let n = 0;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || typeof o.userData.basePath !== "string") return;
    const mine = sides.filter((s) => s.path === o.userData.basePath);
    if (!mine.length) return;
    let g = m.geometry as THREE.BufferGeometry;
    for (const s of mine) { const t = sideTriangles(g, s.n, s.p); if (t.length) { g = withoutTriangles(g, t); n++; } }
    if (g !== m.geometry) m.geometry = g;
  });
  return n;
}
