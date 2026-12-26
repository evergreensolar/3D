// Shade heat map of a finished or uploaded model, with no roof outline to go by: it finds the roof itself. Used by
// "Heat map" in the design viewer (customer and team) and by the Design Studio for an uploaded model.
//  1. The roof: a grid of rays straight down, past panels, leaves, pipes and other small parts, to the first broad
//     surface that is not a wall. The building is what stands more than 2 m above the ground around the panels (all
//     of it when there are none); plants that stand on the ground get the ground around the panels.
//  2. The shade: from each spot, at the height of the panels, rays go to the sun through the year. Everything casts
//     shade except the panels and the rails right under them (what matters is where panels can stand). The panels are coloured too, each spot on
//     them on its own surface; there the other rows of panels do count.
import * as THREE from "three";
import { sunState, SIM_YEAR } from "./sun";
import { istDate } from "@/lib/time";
import { minAreaRect } from "./rect";
import { heatColor, type HeatMap } from "./heatmap";
import { NEAR_SKIP_M, type ShadingEngine } from "./shading";
import type { Panel } from "./panels";

export interface RoofHeat extends HeatMap {
  /** Height of the surface at each cell's middle, and how it rises to the east (+x) and south (+z), m per m. */
  y: Float32Array; gx: Float32Array; gz: Float32Array;
  /** The panels' own surface: four corners (12 floats) and the loss of each piece. */
  panels: { quads: Float32Array; loss: Float32Array } | null;
}

export const isRoofHeat = (h: HeatMap | null | undefined): h is RoofHeat => !!h && "gx" in h;

/** The 21st of a month stands for the month and its mirror image (January also for November); every hour, by turns on the half hour. */
function yearSuns(lat: number, lng: number, northOffsetDeg: number) {
  const out: { dir: THREE.Vector3; w: number }[] = [];
  [12, 1, 2, 3, 4, 5, 6].forEach((month, i) => {
    for (let h = 5 + (i % 2) / 2; h < 20; h++) {
      const s = sunState(istDate(SIM_YEAR, month, 21, h), lat, lng, northOffsetDeg);
      if (s.up && s.altitudeDeg >= 2) out.push({ dir: new THREE.Vector3(...s.direction).normalize(), w: month === 12 || month === 6 ? 1 : 2 });
    }
  });
  return out;
}

const LEAFY = /(^|[^a-z])(tree|leaf|leaves|foliage|palm|bush|shrub)/i;
const leafy = (o: THREE.Object3D | null) => { for (; o; o = o.parent) if (LEAFY.test(o.name)) return true; return false; };

/** Sorts the model's triangles: which can be a roof (or the ground) and which belong to a wide terrain; `low` = the lowest point. */
function sortTriangles(engine: ShadingEngine) {
  const t = engine.triangles, n = t.length / 9;
  const slope = new Float32Array(n * 2), key = new Float64Array(n), broad = new Uint8Array(n), terrain = new Uint8Array(n);
  let low = Infinity;
  for (let i = 1; i < t.length; i += 3) if (t[i] < low) low = t[i];
  const area = new Map<number, number>();
  const cx = t[0] ?? 0, cy = t[1] ?? 0, cz = t[2] ?? 0; // planes are told apart by their distance from a point of the model, not from far away
  for (const part of engine.parts) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const isLeafy = leafy(part.mesh);
    for (let k = part.from; k < part.to; k++) {
      const o = k * 9;
      for (let c = o; c < o + 9; c += 3) {
        x0 = Math.min(x0, t[c]); x1 = Math.max(x1, t[c]); y0 = Math.min(y0, t[c + 1]); y1 = Math.max(y1, t[c + 1]); z0 = Math.min(z0, t[c + 2]); z1 = Math.max(z1, t[c + 2]);
      }
      if (isLeafy) continue;
      const ax = t[o + 3] - t[o], ay = t[o + 4] - t[o + 1], az = t[o + 5] - t[o + 2], bx = t[o + 6] - t[o], by = t[o + 7] - t[o + 1], bz = t[o + 8] - t[o + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9 || Math.abs(ny) < len * 0.5) continue; // steeper than 60°: a wall
      const s = ny < 0 ? -1 / len : 1 / len; // SketchUp faces can be turned the wrong way round
      nx *= s; ny *= s; nz *= s;
      slope[k * 2] = -nx / ny; slope[k * 2 + 1] = -nz / ny;
      const off = (t[o] - cx) * nx + (t[o + 1] - cy) * ny + (t[o + 2] - cz) * nz;
      key[k] = 1 + (Math.round(off * 10) + 50000) * 1600 + (Math.round(nx * 18) + 19) * 40 + Math.round(nz * 18) + 19;
      area.set(key[k], (area.get(key[k]) ?? 0) + len / 2);
    }
    const wide = Math.max(x1 - x0, z1 - z0);
    // as DesignStage tells it: wide and flat, and lying at the bottom of the model (a factory's roof is wide and flat too)
    if (wide > 60 && y1 - y0 < Math.max(3, wide * 0.08) && y0 < low + 2) terrain.fill(1, part.from, part.to);
  }
  // a surface counts once 1.5 m² of it lie in one plane: not leaves, pipes, bolts, the steps of a stair
  for (let k = 0; k < n; k++) if (key[k] && (area.get(key[k]) ?? 0) >= 1.5) broad[k] = 1;
  return { slope, broad, terrain, low };
}

/** Marks the triangles that lie at the panels: every corner within `side` m of a panel's edge, at most 15 cm above its plane and `deep` m below it. */
function panelTriangles(engine: ShadingEngine, side: number, deep: number): Uint8Array {
  const t = engine.triangles, n = t.length / 9, out = new Uint8Array(n);
  const boxes = engine.panels.map((p) => {
    const r = rectOf(p);
    return { ...r, n: p.normal, hw: r.w / 2 + side, hh: r.h / 2 + side };
  });
  if (!boxes.length) return out;
  // panels by 3 m squares, so a model with many panels and many triangles stays quick
  const S = 3, cell = new Map<string, number[]>();
  boxes.forEach((b, i) => {
    const reach = Math.hypot(b.hw, b.hh) + deep * 0.9;
    for (let x = Math.floor((b.c.x - reach) / S); x <= Math.floor((b.c.x + reach) / S); x++) for (let z = Math.floor((b.c.z - reach) / S); z <= Math.floor((b.c.z + reach) / S); z++) {
      const k = `${x},${z}`; if (!cell.has(k)) cell.set(k, []); cell.get(k)!.push(i);
    }
  });
  const d = new THREE.Vector3();
  const at = (x: number, y: number, z: number) => (cell.get(`${Math.floor(x / S)},${Math.floor(z / S)}`) ?? []).some((i) => {
    const b = boxes[i];
    d.set(x - b.c.x, y - b.c.y, z - b.c.z);
    const h = d.dot(b.n);
    return h < 0.15 && h > -deep && Math.abs(d.dot(b.u)) < b.hw && Math.abs(d.dot(b.v)) < b.hh;
  });
  for (let k = 0; k < n; k++) {
    const o = k * 9;
    if (at(t[o], t[o + 1], t[o + 2]) && at(t[o + 3], t[o + 4], t[o + 5]) && at(t[o + 6], t[o + 7], t[o + 8])) out[k] = 1;
  }
  return out;
}

/** A panel's top surface as a rectangle: its middle, its two directions and sizes. */
function rectOf(p: Panel): { c: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; w: number; h: number } {
  const e = new THREE.Vector3(1, 0, 0).addScaledVector(p.normal, -p.normal.x).normalize();
  const f = new THREE.Vector3().crossVectors(p.normal, e).normalize();
  const pts: [number, number][] = [], q = new THREE.Vector3();
  for (let i = 0; i < p.tris.length; i += 3) { q.set(p.tris[i], p.tris[i + 1], p.tris[i + 2]).sub(p.center); pts.push([q.dot(e), q.dot(f)]); }
  const r = minAreaRect(pts);
  const [cu, su] = r ? r.ax : [1, 0];
  const u = e.clone().multiplyScalar(cu).addScaledVector(f, su), v = e.clone().multiplyScalar(-su).addScaledVector(f, cu);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [a, b] of pts) { const x = a * cu + b * su, y = -a * su + b * cu; u0 = Math.min(u0, x); u1 = Math.max(u1, x); v0 = Math.min(v0, y); v1 = Math.max(v1, y); }
  return { c: p.center.clone().addScaledVector(u, (u0 + u1) / 2).addScaledVector(v, (v0 + v1) / 2), u, v, w: u1 - u0, h: v1 - v0 };
}

/** Each spot with the ones around it on the same surface: leaves let the sun through here and there, which would leave the map speckled. */
function soften(v: Float32Array, nx: number, same: (a: number, b: number) => boolean): Float32Array {
  const out = new Float32Array(v), nz = v.length / nx;
  for (let k = 0; k < v.length; k++) {
    if (!(v[k] >= 0)) continue;
    const i = k % nx, j = (k - i) / nx;
    let sum = 0, n = 0;
    for (let b = Math.max(0, j - 1); b <= Math.min(nz - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) {
      const q = b * nx + a;
      if (v[q] >= 0 && same(k, q)) { sum += v[q]; n++; }
    }
    out[k] = sum / n;
  }
  return out;
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

export async function buildRoofHeat(o: {
  engine: ShadingEngine; lat: number; lng: number; northOffsetDeg?: number;
  /** Height above the roof to look from; not given: the panels' own (their middle), 0.3 m without panels. */
  at?: number;
  maxCells?: number; cancelled?: () => boolean;
}): Promise<RoofHeat | null> {
  const { engine } = o;
  if (!engine.triangles.length) return null;
  let since = performance.now();
  /** Lets the page breathe; true = stop. */
  const rest = async () => {
    if (performance.now() - since > 14) { await new Promise((r) => setTimeout(r, 0)); since = performance.now(); }
    return !!o.cancelled?.();
  };
  const { slope, broad, terrain, low } = sortTriangles(engine);
  const mine = panelTriangles(engine, 0.06, 0.15);
  if (await rest()) return null;
  const past = new Uint8Array(broad.length), all = new THREE.Box3(), site = new THREE.Box3(), v = new THREE.Vector3();
  const t = engine.triangles;
  let anyTerrain = false;
  for (let k = 0; k < past.length; k++) {
    past[k] = broad[k] && !mine[k] ? 0 : 1;
    if (terrain[k]) anyTerrain = true;
    for (let c = k * 9; c < k * 9 + 9; c += 3) { v.set(t[c], t[c + 1], t[c + 2]); all.expandByPoint(v); if (!terrain[k]) site.expandByPoint(v); }
  }
  if (site.isEmpty()) site.copy(all);
  const top = all.max.y + 1, far = all.max.y - all.min.y + 2, down = new THREE.Vector3(0, -1, 0), ray = new THREE.Ray(new THREE.Vector3(), down);

  // where to look
  const b = site.clone();
  if (engine.panels.length) {
    const pb = new THREE.Box3();
    for (const p of engine.panels) for (let i = 0; i < p.tris.length; i += 3) pb.expandByPoint(v.set(p.tris[i], p.tris[i + 1], p.tris[i + 2]));
    b.set(new THREE.Vector3(Math.max(all.min.x, pb.min.x - 25), 0, Math.max(all.min.z, pb.min.z - 25)), new THREE.Vector3(Math.min(all.max.x, pb.max.x + 25), 0, Math.min(all.max.z, pb.max.z + 25)));
  } else {
    const c = site.getCenter(new THREE.Vector3());
    b.min.max(new THREE.Vector3(c.x - 60, -Infinity, c.z - 60)); b.max.min(new THREE.Vector3(c.x + 60, Infinity, c.z + 60));
  }

  /** The surface under every cell of a grid, and which cells are the roof. */
  const survey = async (x0: number, z0: number, x1: number, z1: number, size: number) => {
    const nx = Math.max(1, Math.ceil((x1 - x0) / size)), nz = Math.max(1, Math.ceil((z1 - z0) / size)), n = nx * nz;
    const y = new Float32Array(n).fill(NaN), gx = new Float32Array(n), gz = new Float32Array(n), up = new Uint8Array(n);
    for (let j = 0; j < nz; j++) {
      if (await rest()) return null;
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        ray.origin.set(x0 + (i + 0.5) * size, top, z0 + (j + 0.5) * size);
        const hit = engine.castRay(ray, far, past);
        if (!hit) continue;
        y[k] = top - hit.distance; gx[k] = slope[hit.tri * 2]; gz[k] = slope[hit.tri * 2 + 1];
        if (terrain[hit.tri]) continue;
        let ground = low;
        if (anyTerrain) { const g = engine.castRay(ray, far, notTerrain); if (g) ground = top - g.distance; }
        if (y[k] - ground > 2) up[k] = 1;
      }
    }
    const under: number[] = [];
    for (const p of engine.panels) {
      for (let s = 0; s < p.samples.length; s += 24) {
        const i = Math.floor((p.samples[s] - x0) / size), j = Math.floor((p.samples[s + 2] - z0) / size);
        if (i >= 0 && j >= 0 && i < nx && j < nz && y[j * nx + i] < p.samples[s + 1] + 0.3) under.push(j * nx + i);
      }
    }
    const raised = under.filter((k) => up[k]).length > under.length * 0.2;
    const on = new Uint8Array(n);
    if (!engine.panels.length || !under.length) {
      const some = up.some((x) => x === 1);
      for (let k = 0; k < n; k++) on[k] = some ? up[k] : y[k] === y[k] ? 1 : 0;
    } else {
      // from the cells under the panels outwards: over the whole building, or (panels on the ground, or only a roof
      // drawn) over the surface they stand on, as far as it goes on without a step
      const queue = under.filter((k) => !raised || up[k]);
      const px = under.map((k) => k % nx), pz = under.map((k) => Math.floor(k / nx)), m = 4 / size;
      const near = [Math.min(...px) - m, Math.max(...px) + m, Math.min(...pz) - m, Math.max(...pz) + m];
      queue.forEach((k) => { on[k] = 1; });
      while (queue.length) {
        const k = queue.pop()!, i = k % nx, j = (k - i) / nx;
        for (const [a, c] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
          const q = c * nx + a;
          if (a < 0 || c < 0 || a >= nx || c >= nz || on[q]) continue;
          if (raised ? !up[q] : !(Math.abs(y[q] - y[k]) < Math.max(0.3, size * 0.8)) || a < near[0] || a > near[1] || c < near[2] || c > near[3]) continue;
          on[q] = 1; queue.push(q);
        }
      }
    }
    return { x0, z0, size, nx, nz, y, gx, gz, on };
  };
  const notTerrain = new Uint8Array(terrain.length);
  for (let k = 0; k < terrain.length; k++) notTerrain[k] = terrain[k] ? 0 : 1;

  // a first look finds the roof, then cells as small as the count allows
  const w = b.max.x - b.min.x, d = b.max.z - b.min.z;
  const first = await survey(b.min.x, b.min.z, b.max.x, b.max.z, Math.max(0.3, Math.sqrt((w * d) / 6000)));
  if (!first) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, count = 0;
  first.on.forEach((q, k) => { if (!q) return; const i = k % first.nx, j = Math.floor(k / first.nx); count++; x0 = Math.min(x0, i); x1 = Math.max(x1, i); z0 = Math.min(z0, j); z1 = Math.max(z1, j); });
  if (!count) return null;
  const size = Math.max(0.2, Math.sqrt((count * first.size ** 2) / (o.maxCells ?? 5000)));
  const g = await survey(first.x0 + (x0 - 1) * first.size, first.z0 + (z0 - 1) * first.size, first.x0 + (x1 + 2) * first.size, first.z0 + (z1 + 2) * first.size, size);
  if (!g) return null;
  // the top of a parapet or a beam: one cell wide with a drop on both sides; it would only hang in the air
  const step = (a: number, k: number) => !(Math.abs(g.y[a] - g.y[k]) < 0.25 + g.size * 1.2);
  const drop: number[] = [];
  g.on.forEach((q, k) => { if (q && ((step(k - 1, k) && step(k + 1, k)) || (step(k - g.nx, k) && step(k + g.nx, k)))) drop.push(k); });
  drop.forEach((k) => { g.on[k] = 0; });

  // the height of the panels above it
  let at = o.at;
  if (at == null) {
    const hs: number[] = [];
    for (const p of engine.panels) {
      const i = Math.floor((p.center.x - g.x0) / g.size), j = Math.floor((p.center.z - g.z0) / g.size), y = g.y[j * g.nx + i];
      if (i >= 0 && j >= 0 && i < g.nx && j < g.nz && p.center.y > y - 0.1) hs.push(p.center.y - y);
    }
    at = hs.length ? Math.min(4, Math.max(0.15, median(hs))) : 0.3;
  }

  const suns = yearSuns(o.lat, o.lng, o.northOffsetDeg ?? 0);
  if (!suns.length) return null;
  const total = suns.reduce((s, x) => s + x.w * x.dir.y, 0);
  const blocked = engine.panels.length ? engine.without(panelTriangles(engine, 0.3, Math.max(0.2, at - 0.1))) : (r: THREE.Ray, near: number, to: number) => !!engine.castRay(r, to, null, near);
  const raw = new Float32Array(g.nx * g.nz).fill(NaN);
  for (let k = 0; k < raw.length; k++) {
    if (!g.on[k]) continue;
    if (k % 8 === 0 && await rest()) return null;
    const i = k % g.nx, j = (k - i) / g.nx;
    let lost = 0;
    ray.origin.set(g.x0 + (i + 0.5) * g.size, g.y[k] + at, g.z0 + (j + 0.5) * g.size);
    for (const s of suns) { ray.direction = s.dir; if (blocked(ray, NEAR_SKIP_M, 2000)) lost += s.w * s.dir.y; }
    raw[k] = lost / total;
  }
  const loss = soften(raw, g.nx, (a, c) => !step(a, c));

  // the panels: pieces of about 40 × 40 cm, larger on a big plant
  let panels: RoofHeat["panels"] = null;
  if (engine.panels.length) {
    const piece = engine.panels.length > 600 ? 1.2 : engine.panels.length > 150 ? 0.8 : 0.4;
    const quads: number[] = [], pl: number[] = [], c = new THREE.Vector3(), r2 = new THREE.Ray();
    for (const p of engine.panels) {
      const r = rectOf(p), na = Math.max(1, Math.round(r.w / piece)), nb = Math.max(1, Math.round(r.h / piece)), a = r.w / na, h = r.h / nb;
      const mineOnly: number[] = [];
      for (let i = 0; i < na; i++) for (let j = 0; j < nb; j++) {
        if (await rest()) return null;
        const u = (i + 0.5) * a - r.w / 2, vv = (j + 0.5) * h - r.h / 2;
        c.copy(r.c).addScaledVector(r.u, u).addScaledVector(r.v, vv).addScaledVector(p.normal, 0.03);
        for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) quads.push(c.x + r.u.x * su * a / 2 + r.v.x * sv * h / 2, c.y + r.u.y * su * a / 2 + r.v.y * sv * h / 2, c.z + r.u.z * su * a / 2 + r.v.z * sv * h / 2);
        let lost = 0, sum = 0;
        for (const s of suns) {
          const q = p.normal.dot(s.dir);
          if (q <= 0.01) continue; // the sun is behind the panel: nothing there to lose
          sum += s.w * q;
          r2.origin.copy(c); r2.direction.copy(s.dir);
          if (engine.blocked(r2)) lost += s.w * q;
        }
        mineOnly.push(sum ? lost / sum : 0);
      }
      pl.push(...soften(Float32Array.from(mineOnly), nb, () => true));
    }
    panels = { quads: Float32Array.from(quads), loss: Float32Array.from(pl) };
  }
  return { x0: g.x0, z0: g.z0, size: g.size, nx: g.nx, nz: g.nz, loss, cause: new Int16Array(loss.length).fill(-1), names: [], at, y: g.y, gx: g.gx, gz: g.gz, panels };
}

/** The map as a coloured skin just above the roof and the panels (never picked, never counted as shade). Dispose its geometry and materials. */
export function roofHeatMesh(h: RoofHeat): THREE.Group {
  const out = new THREE.Group(), c = new THREE.Color();
  out.name = "Shade map";
  const skin = (quads: number[] | Float32Array, loss: ArrayLike<number>, opacity: number) => {
    const n = loss.length, col = new Float32Array(n * 12), idx: number[] = [];
    for (let k = 0; k < n; k++) {
      c.set(heatColor(loss[k]));
      for (let q = 0; q < 4; q++) col.set([c.r, c.g, c.b], k * 12 + q * 3);
      idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(quads), 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    m.userData.evgHelper = true;
    m.raycast = () => {};
    m.renderOrder = 2;
    out.add(m);
  };
  const quads: number[] = [], loss: number[] = [], s = h.size / 2;
  for (let k = 0; k < h.loss.length; k++) {
    if (!(h.loss[k] >= 0)) continue;
    const i = k % h.nx, x = h.x0 + (i + 0.5) * h.size, z = h.z0 + ((k - i) / h.nx + 0.5) * h.size;
    for (const [a, b] of [[-s, -s], [-s, s], [s, s], [s, -s]]) quads.push(x + a, h.y[k] + 0.04 + a * h.gx[k] + b * h.gz[k], z + b);
    loss.push(h.loss[k]);
  }
  skin(quads, loss, 0.6);
  if (h.panels) skin(h.panels.quads, h.panels.loss, 0.7);
  out.userData.evgHelper = true;
  return out;
}

export function disposeHeat(g: THREE.Object3D) {
  g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
}
