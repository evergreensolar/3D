// Ray-traced shading: for each sample point on each panel, cast a ray towards the sun and
// check whether any geometry in the model (parapets, water tanks, neighbouring buildings,
// trees, other panel rows ...) blocks it. Accelerated with a BVH so it runs per frame on phones.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { isHelper, pushMeshTriangles, SAMPLES_PER_PANEL, type Panel } from "./panels";
import { sunState, SUMMARY_HOURS, MONTH_DAY, SIM_YEAR } from "./sun";
import { istDate } from "@/lib/time";
import type { ShadeAreaResult } from "./shade-area-result";

export interface ShadingSummary {
  year: number;
  /** IST hours sampled each day (9:00–16:00, every 30 min). */
  hours: number[];
  /** Day of month sampled. */
  day: number;
  /** % of total panel area shaded, averaged over the sampled hours. */
  months: { month: number; shadedPct: number }[];
  /** matrix[month-1][hourIndex] = % panel area shaded. */
  matrix: number[][];
  annualPct: number;
  panelCount: number;
  panelAreaM2: number;
  samplesPerPanel: number;
  method: string;
  /** Roof (and panel) area by how much of the year's direct sun it gets; missing on designs processed before it existed. */
  shadeArea?: ShadeAreaResult;
}

/** Occluders closer than this along the sun ray are thin panel parts (frame lip, clamp), not shade. */
export const NEAR_SKIP_M = 0.15;

/** Is a material see-through enough to ignore for shading (window glass etc.)? */
export function isSeeThrough(m: THREE.Material | THREE.Material[]) {
  const arr = Array.isArray(m) ? m : [m];
  return arr.every((x) => x.transparent && x.opacity < 0.5);
}

export class ShadingEngine {
  private bvh: MeshBVH | null = null;
  private geometry = new THREE.BufferGeometry();
  readonly totalArea: number;
  /** Which mesh the triangles belong to (from ≤ number < to), in the order of the model. */
  readonly parts: { mesh: THREE.Mesh; from: number; to: number }[] = [];

  constructor(root: THREE.Object3D, readonly panels: Panel[]) {
    const tris: number[] = [];
    root.updateMatrixWorld(true);
    root.traverseVisible((o) => { // not what stands in a hidden group either
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || isHelper(mesh) || !mesh.visible || isSeeThrough(mesh.material)) return;
      const from = tris.length / 9;
      pushMeshTriangles(mesh, tris);
      if (tris.length / 9 > from) this.parts.push({ mesh, from, to: tris.length / 9 });
    });
    if (tris.length) {
      this.geometry.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
      this.bvh = new MeshBVH(this.geometry);
    }
    this.totalArea = panels.reduce((s, p) => s + p.area, 0);
  }

  /** Fraction (0..1) of each panel's sample points that do not receive direct sun. */
  panelShading(sunDir: ArrayLike<number>): Float32Array {
    return this.panelShadingDetail(sunDir).fractions;
  }

  /**
   * Same, plus each panel's shade on its three bypass-diode sections (3 digits 0–4 per panel, see
   * PanelsFile.bypass). A half of a section loses its current when a cell in it is shaded, so one shaded
   * sample counts half, two or more count fully; the two halves of a half-cut module are in parallel.
   */
  panelShadingDetail(sunDir: ArrayLike<number>): { fractions: Float32Array; codes: string[] } {
    const out = new Float32Array(this.panels.length);
    const codes: string[] = new Array(this.panels.length).fill("000");
    const d = new THREE.Vector3(sunDir[0], sunDir[1], sunDir[2]).normalize();
    if (d.y <= 0) return { fractions: out.fill(1), codes };
    const ray = new THREE.Ray(new THREE.Vector3(), d);
    const per = new Uint8Array(6);
    for (const p of this.panels) {
      let shaded = 0;
      per.fill(0);
      for (let s = 0; s < SAMPLES_PER_PANEL; s++) {
        const nx = p.sampleNormals[s * 3], ny = p.sampleNormals[s * 3 + 1], nz = p.sampleNormals[s * 3 + 2];
        let dark = false;
        if (nx * d.x + ny * d.y + nz * d.z <= 0.01) dark = true; // sun behind the panel plane
        else {
          ray.origin.set(p.samples[s * 3] + nx * 0.02, p.samples[s * 3 + 1] + ny * 0.02, p.samples[s * 3 + 2] + nz * 0.02);
          dark = this.blocked(ray);
        }
        if (dark) { shaded++; if (p.sampleGroups) per[p.sampleGroups[s]]++; }
      }
      out[p.index] = shaded / SAMPLES_PER_PANEL;
      if (p.sampleGroups) {
        const h = (k: number) => Math.min(2, per[k]); // 0, 1 (half) or 2 (full) per half-section
        codes[p.index] = [0, 1, 2].map((st) => String(h(st * 2) + h(st * 2 + 1))).join("");
      } else {
        // no section data: spread the panel's shade evenly
        codes[p.index] = String(Math.round(out[p.index] * 4)).repeat(3);
      }
    }
    return { fractions: out, codes };
  }

  /**
   * Does anything block this ray towards the sun? Thin parts right at the panel surface — the module's own
   * frame lip, clamps, the next module's frame — are passed through: in a 3D model the frame often stands
   * a few cm above the glass, which made one sample point near the edge of every panel read as "shaded"
   * (1 of 64 points → "N of N panels have shade · 1.6 %"), while on a real module the lip is a few mm and the
   * cells start inside it. A solid object (wall, tank, neighbour) is still hit after the skip.
   */
  blocked(ray: THREE.Ray): boolean {
    if (!this.bvh) return false;
    let travelled = 0;
    for (let i = 0; i < 8; i++) {
      const hit = this.bvh.raycastFirst(ray, THREE.DoubleSide, 0, 2000 - travelled);
      if (!hit) return false;
      travelled += hit.distance;
      if (travelled >= NEAR_SKIP_M) return true;
      ray.origin.copy(hit.point).addScaledVector(ray.direction, 0.005);
      travelled += 0.005;
    }
    return true;
  }

  /**
   * Distance along a ray to the first surface, skipping thin members within `skip` metres of the
   * start (purlins/rails right under the panels). Returns null when nothing is hit.
   */
  distanceTo(origin: THREE.Vector3, dir: THREE.Vector3, skip = 0.3, max = 100): number | null {
    if (!this.bvh) return null;
    const ray = new THREE.Ray(origin.clone(), dir.clone().normalize());
    let travelled = 0;
    for (let i = 0; i < 6; i++) {
      const hit = this.bvh.raycastFirst(ray, THREE.DoubleSide, 0, max - travelled);
      if (!hit) return null;
      travelled += hit.distance;
      if (travelled >= skip) return travelled;
      ray.origin.copy(hit.point).addScaledVector(ray.direction, 0.01);
      travelled += 0.01;
    }
    return null;
  }

  /** World-space triangles of everything that casts shade, 9 floats each (numbered as `castRay` reports them). */
  get triangles(): ArrayLike<number> {
    return this.geometry.getAttribute("position")?.array ?? [];
  }

  /** First surface along a ray (direction of length 1) within `far` metres, passing through the triangles marked in `skip`. */
  castRay(ray: THREE.Ray, far: number, skip?: Uint8Array | null, near = 0): { distance: number; tri: number } | null {
    if (!this.bvh) return null;
    for (let i = 0; i < 200; i++) {
      const hit = this.bvh.raycastFirst(ray, THREE.DoubleSide, near, far);
      if (!hit || !hit.face) return null;
      const tri = Math.floor(hit.face.a / 3); // the BVH sorts the triangles; the corner number still tells which one it is
      if (!skip || !skip[tri]) return { distance: hit.distance, tri };
      // a surface can lie exactly on a skipped one: a sheet drawn at the height of the glass
      const same = this.castAll(ray, Math.min(far, hit.distance + 1e-4), skip, Math.max(near, hit.distance - 1e-6))[0];
      if (same) return same;
      near = hit.distance + 1e-4;
      if (near >= far) return null;
    }
    return null;
  }

  /** Every surface along a ray within `far` metres, nearest first, without the triangles marked in `skip`: also one that lies exactly on a marked one. */
  castAll(ray: THREE.Ray, far: number, skip?: Uint8Array | null, near = 0): { distance: number; tri: number }[] {
    if (!this.bvh) return [];
    return this.bvh.raycast(ray, THREE.DoubleSide, near, far).flatMap((h) => { const tri = h.face ? Math.floor(h.face.a / 3) : -1; return tri < 0 || skip?.[tri] ? [] : [{ distance: h.distance, tri }]; })
      .sort((a, b) => a.distance - b.distance);
  }

  /**
   * "Does anything but the marked triangles block this ray?", for very many rays: the same tree, with the marked
   * triangles shrunk to a point, so a ray need not pass through them one after the other.
   */
  without(skip: Uint8Array): (ray: THREE.Ray, near: number, far: number) => boolean {
    const { bvh } = this;
    if (!bvh) return () => false;
    const pos = new Float32Array(this.triangles);
    skip.forEach((s, k) => { if (s) for (let c = k * 9 + 3; c < k * 9 + 9; c++) pos[c] = pos[c - 3]; });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(this.geometry.index);
    const rest = MeshBVH.deserialize(MeshBVH.serialize(bvh, { cloneBuffers: false }), g, { setIndex: false });
    return (ray, near, far) => !!rest.raycastFirst(ray, THREE.DoubleSide, near, far);
  }

  /** Area-weighted % of total panel area shaded. */
  areaShadedPct(fractions: Float32Array) {
    if (!this.totalArea) return 0;
    let s = 0;
    for (const p of this.panels) s += p.area * fractions[p.index];
    return (100 * s) / this.totalArea;
  }

  yearlySummary(lat: number, lng: number, northOffsetDeg: number): ShadingSummary {
    const matrix: number[][] = [];
    for (let month = 1; month <= 12; month++) {
      matrix.push(
        SUMMARY_HOURS.map((h) => {
          const sun = sunState(istDate(SIM_YEAR, month, MONTH_DAY, h), lat, lng, northOffsetDeg);
          return round1(this.areaShadedPct(this.panelShading(sun.direction)));
        }),
      );
    }
    const months = matrix.map((row, i) => ({ month: i + 1, shadedPct: round1(row.reduce((a, b) => a + b, 0) / row.length) }));
    return {
      year: SIM_YEAR,
      hours: SUMMARY_HOURS,
      day: MONTH_DAY,
      months,
      matrix,
      annualPct: round1(months.reduce((a, m) => a + m.shadedPct, 0) / 12),
      panelCount: this.panels.length,
      panelAreaM2: round1(this.totalArea),
      samplesPerPanel: SAMPLES_PER_PANEL,
      method: `Ray-traced direct-beam shading on the ${MONTH_DAY}st of each month, 9:00 AM–4:00 PM IST every 30 min, ${SAMPLES_PER_PANEL} points per panel.`,
    };
  }

  /**
   * Visits the shade casters in boxes the caller lets through (`box`: may this box hold something that matters?).
   * `tri` gets the nine corner coordinates' array, the three corner numbers and the triangle's number in the model
   * (as `parts` counts them).
   */
  walk(box: (b: THREE.Box3) => boolean, tri: (pos: ArrayLike<number>, a: number, b: number, c: number, n: number) => void) {
    if (!this.bvh) return;
    const pos = this.geometry.getAttribute("position").array, idx = this.geometry.index!.array;
    this.bvh.shapecast({
      intersectsBounds: (b) => box(b),
      intersectsRange: (offset, count) => {
        for (let i = offset; i < offset + count; i++) tri(pos, idx[i * 3] * 3, idx[i * 3 + 1] * 3, idx[i * 3 + 2] * 3, Math.floor(idx[i * 3] / 3));
        return false;
      },
    });
  }

  /** Releases GPU-side resources only; the BVH stays usable (safe under React StrictMode re-mounts). */
  dispose() {
    this.geometry.dispose();
  }
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * `count` directions spread evenly over the sky hemisphere (equal solid angle each, Fibonacci spiral), unit vectors
 * in model space (y up). Used for each panel's view of the sky.
 */
export function skyDirections(count = 33): [number, number, number][] {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_, k) => {
    const y = (k + 0.5) / count; // uniform in sin(elevation) = uniform in solid angle
    const r = Math.sqrt(1 - y * y), phi = k * golden;
    return [r * Math.cos(phi), y, r * Math.sin(phi)] as [number, number, number];
  });
}

/**
 * Each panel's sky-view loss for isotropic diffuse light (0..1): the share of the sky in front of the panel,
 * weighted by the cosine to the panel (n·d > 0, above the horizon only, normalised by the same weights), that the
 * 3D model blocks. Uses the same ray test as the sun (parapets, tanks, neighbours, the next row of panels).
 * Indexed by Panel.index.
 */
export function panelSkyShade(engine: ShadingEngine, count = 33): number[] {
  const num = new Array<number>(engine.panels.length).fill(0), den = new Array<number>(engine.panels.length).fill(0);
  for (const d of skyDirections(count)) {
    const f = engine.panelShadingDetail(d).fractions;
    for (const p of engine.panels) {
      const w = p.normal.x * d[0] + p.normal.y * d[1] + p.normal.z * d[2];
      if (w <= 0) continue;
      num[p.index] += w * f[p.index];
      den[p.index] += w;
    }
  }
  return num.map((x, i) => (den[i] > 0 ? Math.round((x / den[i]) * 1000) / 1000 : 0));
}
