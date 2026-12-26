"use client";
// The uploaded model (SketchUp export) a Studio design is drawn on: loaded once, turned to true north,
// stood on the ground (y = 0), parts the designer removed taken out, and the designer-tagged panels
// named so the processing pipeline keeps their rating. Also a top-down picture of it for the plan.
import { hideSides } from "./hide-side";
import * as THREE from "three";
import { loadModel, type ModelFormat } from "@/lib/scene/load";
import { prepareModel } from "@/lib/scene/stage";
import { MeshBVH } from "three-mesh-bvh";
import { detectPanels, isHelper, nodePath, pushMeshTriangles, type PanelTag } from "@/lib/scene/panels";
import { hasRoof, hasWalls, siteOf, type Bulk } from "@/lib/scene/roofheat";
import type { Pt } from "./types";
import type { BaseModel } from "./types";

export interface BaseSource { versionId: string; number: number; url: string; format: ModelFormat; northOffsetDeg: number; tags: PanelTag[] | null; filename: string }

const cache = new Map<string, Promise<THREE.Object3D>>();
/** The model as loaded, every node carrying its address in the file (userData.basePath). */
export function loadBase(src: BaseSource): Promise<THREE.Object3D> {
  if (!cache.has(src.versionId)) {
    cache.set(src.versionId, loadModel(src.url, src.format).then((root) => {
      root.traverse((o) => { o.userData.basePath = nodePath(root, o); });
      prepareModel(root);
      return root;
    }));
  }
  return cache.get(src.versionId)!;
}

/**
 * A placed copy: true north, base on the ground, hidden parts removed, panels named "Solar Panel <Wp>Wp".
 * @returns the group and how many panels it still holds
 */
export function placeBase(loaded: THREE.Object3D, b: BaseModel, tags: PanelTag[] | null, defaultWp: number): { group: THREE.Group; panels: number } {
  const root = loaded.clone(true);
  root.updateMatrixWorld(true);
  hideSides(root, b.hiddenSides ?? []);
  const byPath = new Map<string, THREE.Object3D>();
  root.traverse((o) => { if (typeof o.userData.basePath === "string") byPath.set(o.userData.basePath, o); });
  // panels found the way processing finds them (designer tags first), named with their rating
  const panels = detectPanels(root, tags);
  let n = 0;
  for (const p of panels) {
    const node = p.path != null ? byPath.get(p.path) : null;
    if (node) node.name = `Solar Panel ${p.wp ?? defaultWp}Wp#B${++n}`;
  }
  const hidden = new Set(b.hidden);
  const gone = [...hidden].map((h) => byPath.get(h)).filter((x): x is THREE.Object3D => !!x);
  gone.forEach((o) => o.removeFromParent());
  const left = panels.filter((p) => !p.path || ![...hidden].some((h) => p.path === h || p.path!.startsWith(`${h}.`))).length;
  const turn = new THREE.Group();
  turn.add(root);
  turn.rotation.y = (-b.northOffsetDeg * Math.PI) / 180; // model north → true north
  turn.updateMatrixWorld(true);
  mendBoxes(turn);
  const box = new THREE.Box3().setFromObject(turn);
  const group = new THREE.Group();
  group.name = "Uploaded_Model";
  group.add(turn);
  if (!box.isEmpty()) group.position.y = -box.min.y;
  group.updateMatrixWorld(true);
  return { group, panels: left };
}

/** One broken point (NaN) in a file would make every size measured from the model unknown: such points are left out of its box. */
function mendBoxes(root: THREE.Object3D) {
  root.traverse((o) => {
    const g = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry : null, pos = g?.getAttribute("position");
    if (!g || !pos) return;
    const whole = (b: THREE.Box3 | null) => !!b && Number.isFinite(b.min.x + b.min.y + b.min.z + b.max.x + b.max.y + b.max.z);
    if (whole(g.boundingBox)) return;
    const box = new THREE.Box3(), v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) if (Number.isFinite(v.fromBufferAttribute(pos, i).x + v.y + v.z)) box.expandByPoint(v);
    g.boundingBox = box;
    if (!box.isEmpty()) g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  });
}

/** Has a mesh storey-high walls? Only its high triangles are looked at: land can have millions of others. */
function meshHasWalls(mesh: THREE.Mesh): boolean {
  const g = mesh.geometry, pos = g.getAttribute("position"), idx = g.index, m = mesh.matrixWorld.elements, high: number[] = [];
  const y = (i: number) => { const k = idx ? idx.getX(i) : i; return m[1] * pos.getX(k) + m[5] * pos.getY(k) + m[9] * pos.getZ(k); };
  let next = 900;
  for (let i = 0, n = idx ? idx.count : pos?.count ?? 0; i + 2 < n; i += 3) {
    const a = y(i), b = y(i + 1), c = y(i + 2);
    if (Math.max(a, b, c) - Math.min(a, b, c) < 2.2) continue;
    pushMeshTriangles(mesh, high, i, 3);
    if (high.length < next) continue;
    if (hasWalls(high)) return true;
    next *= 2;
  }
  return hasWalls(high);
}

/** What was found out about a mesh, kept with its geometry: the view asks again at every change of the design. */
const known = new WeakMap<THREE.BufferGeometry, Map<string, boolean>>();
function remember(mesh: THREE.Mesh, what: string, find: () => boolean): boolean {
  const key = what + mesh.matrixWorld.elements.slice(0, 11).map((x) => x.toFixed(4)).join(), had = known.get(mesh.geometry) ?? new Map<string, boolean>();
  known.set(mesh.geometry, had);
  if (!had.has(key)) had.set(key, find());
  return had.get(key)!;
}

/** The building and what stands around it, without the wide land it stands on. */
export function siteBox(group: THREE.Object3D): THREE.Box3 {
  const meshes: Bulk[] = [];
  group.updateMatrixWorld(true);
  mendBoxes(group);
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const box = new THREE.Box3().setFromObject(o);
    if (!box.isEmpty()) meshes.push({
      box, solar: /^Solar Panel /.test(panelAncestorName(o)),
      walled: () => remember(mesh, "walls", () => meshHasWalls(mesh)),
      roofed: () => remember(mesh, "roof", () => { const t: number[] = []; pushMeshTriangles(mesh, t); return hasRoof(t); }),
    });
  });
  return siteOf(meshes);
}

/** Top-down picture of the placed model for the plan (north up, east right), with its extent in metres. */
export function topView(group: THREE.Object3D, maxPx = 2048): { url: string; x0: number; z0: number; x1: number; z1: number; site: { x0: number; z0: number; x1: number; z1: number } } | null {
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return null;
  const site = siteBox(group);
  const pad = 0.5;
  const x0 = box.min.x - pad, x1 = box.max.x + pad, z0 = box.min.z - pad, z1 = box.max.z + pad;
  const w = x1 - x0, h = z1 - z0;
  const k = maxPx / Math.max(w, h);
  const W = Math.max(64, Math.round(w * k)), H = Math.max(64, Math.round(h * k));
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  try {
    renderer.setSize(W, H, false);
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight("#ffffff", "#9ca3af", 1.6));
    const sun = new THREE.DirectionalLight("#ffffff", 1.4);
    sun.position.set(-0.4, 1, -0.3);
    scene.add(sun);
    const holder = new THREE.Group();
    holder.add(group.clone(true));
    scene.add(holder);
    const cam = new THREE.OrthographicCamera(x0, x1, -z0, -z1, 0.1, box.max.y + 1000);
    cam.position.set(0, box.max.y + 50, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    // with up = −z the camera's right is +x and its top is −z (north): left/right = x, top/bottom = −z
    cam.left = x0; cam.right = x1; cam.top = -z0; cam.bottom = -z1;
    cam.updateProjectionMatrix();
    renderer.render(scene, cam);
    return { url: renderer.domElement.toDataURL("image/png"), x0, z0, x1, z1, site: { x0: site.min.x, z0: site.min.z, x1: site.max.x, z1: site.max.z } };
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** Height of the model's surface under a plan point (the roof under the panels), or null. */
export function surfaceHeight(group: THREE.Object3D, x: number, z: number): number | null {
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 10000, z), new THREE.Vector3(0, -1, 0));
  const hits = ray.intersectObject(group, true).filter((h) => !/^Solar Panel /.test(panelAncestorName(h.object)));
  return hits.length ? Math.round(hits[0].point.y * 1000) / 1000 : null;
}

function panelAncestorName(o: THREE.Object3D): string {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) if (/^Solar Panel /.test(n.name)) return n.name;
  return o.name;
}

/** A copy of the placed model without its panels (they are not what shades the roof). The geometry is shared: nothing to dispose. */
export function withoutPanels(group: THREE.Object3D): THREE.Object3D {
  const c = group.clone(true), gone: THREE.Object3D[] = [];
  c.traverse((o) => { if (/^Solar Panel /.test(o.name)) gone.push(o); });
  gone.forEach((o) => o.removeFromParent());
  return c;
}

/**
 * A fast lookup of the placed model's top surface (its panels left out): rays straight down, answers remembered
 * to the centimetre. Used so things put on the model stand on its roof.
 */
export function surfaceProbe(group: THREE.Object3D): (p: Pt) => number | null {
  group.updateMatrixWorld(true);
  const tris: number[] = [];
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || isHelper(m) || /^Solar Panel /.test(panelAncestorName(m))) return;
    pushMeshTriangles(m, tris);
  });
  if (!tris.length) return () => null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
  const bvh = new MeshBVH(g);
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  const memo = new Map<string, number | null>();
  return ([x, z]) => {
    const k = `${Math.round(x * 100)},${Math.round(z * 100)}`;
    if (memo.has(k)) return memo.get(k)!;
    ray.origin.set(x, 100000, z);
    const hit = bvh.raycastFirst(ray, THREE.DoubleSide);
    const y = hit && hit.point.y > 0.05 ? Math.round(hit.point.y * 1000) / 1000 : null; // the ground around it is not "on the model"
    if (memo.size > 200000) memo.clear();
    memo.set(k, y);
    return y;
  };
}
