// Reads a bill of materials of the steel structure straight from an uploaded "structure with modules" model:
// how many legs, purlins, rafters and braces there are, how long each is, its section, and how high the modules
// sit above the base at the front and at the rear. Pure geometry (no rendering), so it runs in the browser and in tests.
import * as THREE from "three";

export type MemberKind = "leg" | "purlin" | "rafter" | "brace" | "plate" | "fixing";
export interface BomItem { kind: MemberKind; count: number; /** length of one piece, metres */ lengthM: number; /** cross-section, millimetres (larger × smaller) */ sectionMm: [number, number] }
export interface StructureBom {
  rev: 1;
  /** lowest and highest module edge above the base of the structure, metres */
  heightFrontM: number;
  heightRearM: number;
  tiltDeg: number;
  legs: number;
  items: BomItem[];
  /** running metres per kind */
  totalM: Partial<Record<MemberKind, number>>;
}

interface Piece { axis: THREE.Vector3; len: number; a: number; b: number }

/** Splits a mesh into its separate solids (SketchUp often merges many members into one mesh) and measures each. */
function pieces(mesh: THREE.Mesh): Piece[] {
  const pos = mesh.geometry.getAttribute("position");
  if (!pos || pos.count > 600_000) return [];
  const n = pos.count;
  const pts = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  const weld = new Map<string, number>();
  const rep = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    pts[i * 3] = v.x; pts[i * 3 + 1] = v.y; pts[i * 3 + 2] = v.z;
    const k = `${Math.round(v.x * 2000)},${Math.round(v.y * 2000)},${Math.round(v.z * 2000)}`;
    const w = weld.get(k);
    if (w === undefined) { weld.set(k, i); rep[i] = i; } else rep[i] = w;
  }
  const par = Int32Array.from({ length: n }, (_, i) => i);
  const find = (x: number) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const join = (p: number, q: number) => { p = find(rep[p]); q = find(rep[q]); if (p !== q) par[p] = q; };
  const idx = mesh.geometry.getIndex();
  const tri = idx ? idx.count / 3 : n / 3;
  for (let t = 0; t < tri; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    join(i0, i1); join(i1, i2);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const g = find(rep[i]); const l = groups.get(g); if (l) l.push(i); else groups.set(g, [i]); }
  const out: Piece[] = [];
  for (const g of groups.values()) { if (g.length >= 4) { const p = measure(pts, g); if (p) out.push(p); } }
  return out;
}

/** Length along the main direction of a solid and its cross-section. */
function measure(pts: Float32Array, ids: number[]): Piece | null {
  const c = [0, 0, 0];
  for (const i of ids) { c[0] += pts[i * 3]; c[1] += pts[i * 3 + 1]; c[2] += pts[i * 3 + 2]; }
  c[0] /= ids.length; c[1] /= ids.length; c[2] /= ids.length;
  const m = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (const i of ids) {
    const x = pts[i * 3] - c[0], y = pts[i * 3 + 1] - c[1], z = pts[i * 3 + 2] - c[2];
    m[0] += x * x; m[1] += x * y; m[2] += x * z; m[3] += y * y; m[4] += y * z; m[5] += z * z;
  }
  // main direction: power iteration on the covariance matrix
  let ax = new THREE.Vector3(1, 0.9, 0.8).normalize();
  for (let k = 0; k < 40; k++) {
    ax = new THREE.Vector3(m[0] * ax.x + m[1] * ax.y + m[2] * ax.z, m[1] * ax.x + m[3] * ax.y + m[4] * ax.z, m[2] * ax.x + m[4] * ax.y + m[5] * ax.z);
    if (ax.lengthSq() < 1e-18) return null;
    ax.normalize();
  }
  // snap an almost axis-aligned member to the axis (box sections pull the direction slightly off)
  for (const e of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]) if (Math.abs(ax.dot(e)) > 0.995) ax = e.clone();
  const u = new THREE.Vector3().crossVectors(ax, Math.abs(ax.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
  const w = new THREE.Vector3().crossVectors(ax, u);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const p = new THREE.Vector3();
  for (const i of ids) {
    p.set(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
    [p.dot(ax), p.dot(u), p.dot(w)].forEach((d, k) => { lo[k] = Math.min(lo[k], d); hi[k] = Math.max(hi[k], d); });
  }
  const s = [hi[1] - lo[1], hi[2] - lo[2]].sort((x, y) => y - x);
  return { axis: ax, len: hi[0] - lo[0], a: s[0], b: s[1] };
}

function kindOf(p: Piece): MemberKind | null {
  if (p.len < 0.15) return "fixing";
  if (p.b < 0.025 && p.a > 0.08 && p.len / p.a < 4) return p.len > 0.8 && p.a > 0.6 ? null : "plate"; // a big thin sheet is a module, not steel
  const ay = Math.abs(p.axis.y), axx = Math.abs(p.axis.x);
  if (ay > 0.9) return "leg";
  if (axx >= 0.8 && ay < 0.3) return "purlin"; // runs east–west under the modules
  if (axx < 0.3 && ay < 0.6) return "rafter"; // runs front to back, along the tilt
  return "brace";
}

/**
 * @param root   the prepared model (world matrices up to date)
 * @param panels the module nodes (left out of the steel) and their triangles in world space
 */
export function structureBom(root: THREE.Object3D, panels: { node?: THREE.Object3D | null; tris: ArrayLike<number> }[]): StructureBom {
  root.updateMatrixWorld(true);
  const skip = new Set<THREE.Object3D>();
  for (const p of panels) p.node?.traverse((o) => skip.add(o));
  const all: { kind: MemberKind; p: Piece }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || skip.has(mesh) || !mesh.visible) return;
    for (const p of pieces(mesh)) { const kind = kindOf(p); if (kind) all.push({ kind, p }); }
  });
  const groups = new Map<string, BomItem>();
  for (const { kind, p } of all) {
    const item: BomItem = { kind, count: 1, lengthM: Math.round(p.len * 100) / 100, sectionMm: [Math.round(p.a * 1000), Math.round(p.b * 1000)] };
    const key = kind === "fixing" ? "fixing" : `${kind}|${item.lengthM}|${item.sectionMm.join("x")}`;
    const g = groups.get(key);
    if (g) g.count++; else groups.set(key, kind === "fixing" ? { ...item, lengthM: 0, sectionMm: [0, 0] } : item);
  }
  const order: MemberKind[] = ["leg", "rafter", "purlin", "brace", "plate", "fixing"];
  const items = [...groups.values()].sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind) || y.lengthM - x.lengthM);
  const totalM: StructureBom["totalM"] = {};
  for (const it of items) if (it.kind !== "fixing" && it.kind !== "plate") totalM[it.kind] = Math.round(((totalM[it.kind] ?? 0) + it.count * it.lengthM) * 100) / 100;
  const base = new THREE.Box3().setFromObject(root).min.y;
  let lo = Infinity, hi = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of panels) for (let i = 0; i < p.tris.length; i += 3) { lo = Math.min(lo, p.tris[i + 1]); hi = Math.max(hi, p.tris[i + 1]); z0 = Math.min(z0, p.tris[i + 2]); z1 = Math.max(z1, p.tris[i + 2]); }
  const has = Number.isFinite(lo);
  return {
    rev: 1,
    heightFrontM: has ? Math.round((lo - base) * 100) / 100 : 0,
    heightRearM: has ? Math.round((hi - base) * 100) / 100 : 0,
    tiltDeg: has && z1 > z0 ? Math.round((Math.atan2(hi - lo, z1 - z0) * 180) / Math.PI * 10) / 10 : 0,
    legs: items.filter((i) => i.kind === "leg").reduce((s, i) => s + i.count, 0),
    items, totalM,
  };
}
