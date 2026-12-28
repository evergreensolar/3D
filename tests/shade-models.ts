// Made-up 3D scenes for the shade tests: a roof with a few panels, and near it nothing, a lattice telecom tower, or a
// tree-like block that shades a little. +X east, -Z north, metres.
import * as THREE from "three";
import { detectPanels, serializePanels, type PanelsFile } from "@/lib/scene/panels";
import { ShadingEngine, panelSkyShade } from "@/lib/scene/shading";
import { panelHeights } from "@/lib/scene/layout";
import { traceYear } from "@/lib/scene/yearshade";
import { sunState, SIM_YEAR } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { ucFor } from "@/lib/energy/losschain";
import { estimateEnergy, PROFILE_HOURS } from "@/lib/energy/model";
import { typicalSeries } from "@/lib/engineering/typical";

export const SITE = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mat = (name: string, color = 0x999999) => Object.assign(new THREE.MeshStandardMaterial({ color }), { name });
const steel = mat("steel"), wall = mat("wall"), glass = mat("solar cell", 0x101840);

function box(w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, name: string) {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  o.position.set(x, y, z); o.name = name;
  return o;
}
/** A straight round bar between two points. */
function bar(a: THREE.Vector3, b: THREE.Vector3, dia: number, name = "bar") {
  const o = new THREE.Mesh(new THREE.CylinderGeometry(dia / 2, dia / 2, a.distanceTo(b), 8), steel);
  o.position.copy(a).add(b).multiplyScalar(0.5);
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  o.name = name;
  return o;
}
/** Three-legged lattice tower: legs 0.22 m thick below to 0.15 m at the top, bracing 5 cm. */
export function tower(x: number, z: number, height = 31) {
  const g = new THREE.Group(); g.name = "Telecom tower";
  const leg = (i: number, y: number) => { const r = 1.5 - 0.95 * (y / height), a = (i * 2 * Math.PI) / 3; return new THREE.Vector3(x + r * Math.cos(a), y, z + r * Math.sin(a)); };
  const n = 14, dy = height / n;
  for (let s = 0; s < n; s++) for (let i = 0; i < 3; i++) {
    const y = s * dy, j = (i + 1) % 3;
    g.add(bar(leg(i, y), leg(i, y + dy), 0.22 - 0.07 * (s / n), "leg"), bar(leg(i, y), leg(j, y + dy), 0.05), bar(leg(i, y + dy), leg(j, y + dy), 0.05));
  }
  return g;
}

/** 4 panels on a 9 m roof and 2 behind them (with the tower: on a 12 m roof room), 15° tilt, facing 210°. */
export function roof(near: "tower" | "nothing" | "block" = "nothing") {
  const root = new THREE.Group();
  root.add(box(10, 9, 9, 0, 4.5, 0, wall, "house"));
  if (near === "tower") root.add(box(4, 3, 4, -2.8, 10.5, -2.3, wall, "roof room"));
  let no = 0;
  const panel = (x: number, y: number, z: number) => {
    const p = box(1.134, 0.035, 2.278, x, y, z, glass, `Solar Panel ${++no}`);
    p.rotation.set((15 * Math.PI) / 180, (-30 * Math.PI) / 180, 0, "YXZ");
    root.add(p);
  };
  const at = (cx: number, cz: number, n: number, y: number) => { for (let i = 0; i < n; i++) { const d = (i - (n - 1) / 2) * 1.16, a = (30 * Math.PI) / 180; panel(cx + d * Math.cos(a), y, cz + d * Math.sin(a)); } };
  at(1.6, 1.2, 4, 10.4); at(-2.8, -2.3, 2, near === "tower" ? 13.4 : 10.4);
  if (near === "tower") root.add(tower(8.2, 8.6));
  if (near === "block") root.add(box(1.2, 14, 1.2, -9, 7, 5, wall, "Neighbour's water tank"));
  root.updateMatrixWorld(true);
  return root;
}

/** What processing does with a model (lib/processing/run.ts), without the pictures and the PDF. `old`: as pipeline 8 did. `heightM`: panel heights as an older measurement read them. */
export async function processed(root: THREE.Object3D, o: { moments?: number; heightM?: number } = {}) {
  const panels = detectPanels(root), engine = new ShadingEngine(root, panels);
  const sky = panelSkyShade(engine), heights = o.heightM === undefined ? panelHeights(panels, engine) : panels.map(() => o.heightM!);
  const codes = panels.map(() => new Array<string>(12 * PROFILE_HOURS.length).fill("000"));
  const groups = panels.map((p, i) => ({ normal: p.normal.toArray() as [number, number, number], weight: 1, skyShade: sky[p.index] ?? 0, uc: ucFor(heights[i]) }));
  const old = estimateEnergy({ ...SITE, panels: groups, shadeAt: (m, h) => {
    const r = engine.panelShadingDetail(sunState(istDate(SIM_YEAR, m, 21, h), SITE.lat, SITE.lng, SITE.northOffsetDeg).direction);
    r.codes.forEach((c, i) => { codes[i][(m - 1) * PROFILE_HOURS.length + PROFILE_HOURS.indexOf(h)] = c; });
    return r.fractions;
  } });
  const traced = await traceYear(engine, { ...SITE, ...(o.moments ? { moments: o.moments } : {}) });
  const file: PanelsFile = serializePanels(panels);
  file.shadeMoments = traced.shade.moments;
  file.panels.forEach((x, i) => { x.bypass = codes[i].join(""); x.shade = traced.shade.encode(i); x.heightM = heights[i]; x.skyShade = sky[i]; });
  const elec = typicalSeries({ ...SITE, panels: file.panels, shade: traced.shade, from: "traced", defaultWp: 550, casters: traced.casters });
  const energy = estimateEnergy({ ...SITE, panels: groups, shadeAt: (m, h) => panels.map((_, i) => traced.shade.area(i, m - 1, PROFILE_HOURS.indexOf(h))), series: elec.series, shade: elec.shade });
  // the panels.json of pipeline 8: codes only
  const oldFile: PanelsFile = { ...file, shadeMoments: undefined, panels: file.panels.map(({ shade: _shade, ...x }) => x) };
  return { panels, engine, heights, groups, traced, elec, energy, old, file, oldFile };
}
