import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { computeShadeArea, SHADE_CLASSES, type ShadeArea, type ShadeClassArea, type ShadeSurface } from "@/lib/scene/shade-area";
import { areaByType, ft2Of, m2Text, readShadeArea, shownTypes, storedShadeArea, surfaceType, surveyKind, withCheckedShadeArea } from "@/lib/scene/shade-area-result";
import { kindInName, markMerged } from "@/lib/scene/roof-names";
import { ShadingEngine } from "@/lib/scene/shading";
import { detectPanels, deserializePanels, serializePanels } from "@/lib/scene/panels";
import { SIM_YEAR, sunState } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { buildDesignScene } from "@/lib/design/build3d";
import { newDesign, newParamBlock, OBSTACLE_PRESETS, type Design, type Pt } from "@/lib/design/types";
import { rectangle } from "@/lib/design/outline";
import { polygonArea } from "@/lib/design/layout";

const LAT = 22.6, LNG = 88.4;
const M = new THREE.MeshStandardMaterial({ name: "Color_A02" }); // a name that says nothing about the roof

/** A box by its plan rectangle and its bottom and top height. */
function box(x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, name = "Box") {
  const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), M);
  m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  m.name = name;
  return m;
}
/** A row of raised panels on legs with purlins across, standing at height y. */
function array(x: number, z: number, y: number, n = 4, up = 2, tiltDeg = 10) {
  const g = new THREE.Group();
  const tilt = (tiltDeg * Math.PI) / 180;
  for (let i = 0; i < n; i++) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(1.134, 0.035, 2.278), M);
    p.name = `Solar Panel 550W#${i + 1}`;
    p.rotation.x = tilt;
    p.position.set(x + (i - (n - 1) / 2) * 1.154, y + up, z);
    g.add(p);
  }
  const w = (n * 1.154) / 2;
  for (const s of [-1, 1]) {
    const yy = y + up - s * 0.9 * Math.sin(tilt) - 0.08;
    if (up > 0.5) {
      g.add(box(x - w, x + w, z + s * 0.9 - 0.03, z + s * 0.9 + 0.03, yy - 0.06, yy, "Purlin"));
      for (const e of [-1, 1]) g.add(box(x + e * (w - 0.1) - 0.04, x + e * (w - 0.1) + 0.04, z + s * 0.9 - 0.04, z + s * 0.9 + 0.04, y, yy - 0.06, "Leg"));
    }
  }
  return g;
}
const scene = (...o: THREE.Object3D[]) => { const g = new THREE.Group(); g.add(...o); g.updateMatrixWorld(true); return g; };

async function measure(root: THREE.Object3D, o: { north?: number; sliceMs?: number; lat?: number } = {}) {
  root.updateMatrixWorld(true);
  const engine = new ShadingEngine(root, detectPanels(root));
  return computeShadeArea({ engine, lat: o.lat ?? LAT, lng: LNG, northOffsetDeg: o.north ?? 0, sliceMs: o.sliceMs ?? 1e9 });
}
/** The result, with all its surfaces added up. */
interface Added extends ShadeArea { on: "roof" | "ground"; totalM2: number; classes: ShadeClassArea[]; atM: number }
async function area(root: THREE.Object3D, o: Parameters<typeof measure>[1] = {}): Promise<Added> {
  const r = await measure(root, o);
  assert.ok(r && r.kind !== "none", `a surface was found (${JSON.stringify(r)})`);
  for (const l of [...r.surfaces, r.panels!]) {
    assert.deepEqual(l.classes.map((c) => c.pct), [100, 95, 90, 85, 80, 75]);
    l.classes.forEach((c, i) => assert.ok(c.m2 <= l.totalM2 + 0.05 && (!i || c.m2 >= l.classes[i - 1].m2), `cumulative: ${JSON.stringify(l.classes)}`));
  }
  assert.deepEqual(readShadeArea(JSON.parse(JSON.stringify(r))), r, "the stored shape is in order");
  const sum = (f: (s: ShadeSurface) => number) => Math.round(r.surfaces.reduce((t, s) => t + f(s), 0) * 10) / 10;
  return { ...r, on: r.surfaces.every((s) => s.type !== "ground") ? "roof" : "ground", totalM2: sum((s) => s.totalM2), classes: SHADE_CLASSES.map((pct, i) => ({ pct, m2: sum((s) => s.classes[i].m2) })), atM: r.surfaces[0].atM };
}
/** Area by type, e.g. { rcc: 120, tin: 63 }. */
const types = (r: Added) => { const out: Record<string, number> = {}; for (const s of r.surfaces) out[s.type] = Math.round(((out[s.type] ?? 0) + s.totalM2) * 10) / 10; return out; };
const near = (got: number, want: number, share: number, what: string) => assert.ok(Math.abs(got - want) <= want * share, `${what}: ${got} m², worked out by hand ${want.toFixed(1)} m²`);
const at = (r: { classes: ShadeClassArea[] }, pct: number) => r.classes.find((c) => c.pct === pct)!.m2;

/** Share of the year's direct sun, every 10 minutes of all 12 months: the check on the sampling. */
function year(blocked: (d: [number, number, number]) => boolean) {
  let lost = 0, all = 0;
  for (let m = 1; m <= 12; m++) for (let h = 5; h <= 19; h += 1 / 6) {
    const s = sunState(istDate(SIM_YEAR, m, 21, h), LAT, LNG);
    if (s.altitudeDeg < 3) continue;
    all += s.direction[1];
    if (blocked(s.direction)) lost += s.direction[1];
  }
  return lost / all;
}

test("open flat roof: the whole roof is 100 % shade-free, also where the panels stand", async () => {
  const r = await area(scene(box(-5, 5, -6, 6, 0, 9), array(0, 0, 9)));
  assert.equal(r.on, "roof");
  near(r.totalM2, 120, 0.015, "roof");
  assert.equal(at(r, 100), r.totalM2, "the panels' own shade on the roof below does not count");
  assert.ok(Math.abs(r.atM - 2) < 0.1, `measured at the panels' height (${r.atM} m)`);
  near(r.panels!.totalM2, 4 * 1.134 * 2.278, 0.02, "panels");
  assert.equal(r.panels!.classes[0].m2, r.panels!.totalM2);
});

test("small, turned and L-shaped roofs come out right", async () => {
  near((await area(scene(box(-2.5, 2.5, -2, 2, 0, 6), array(0, 0, 6, 2)))).totalM2, 20, 0.03, "4 × 5 m roof");
  const g = scene(box(-5, 5, -6, 6, 0, 9), array(0, 0, 9));
  g.rotation.y = 0.4; // building and panels turned together
  near((await area(g)).totalM2, 120, 0.015, "turned roof");
  const h = array(0, 0, 9);
  h.rotation.y = 0.55; // only the panels turned
  near((await area(scene(box(-5, 5, -6, 6, 0, 9), h))).totalM2, 120, 0.015, "panels across the roof");
  near((await area(scene(box(-5, 5, -6, 0, 0, 9), box(-5, 0, 0, 6, 0, 9), array(0, -3, 9)))).totalM2, 90, 0.02, "L-shaped roof");
});

test("a long wall to the south: every class is a strip whose width can be worked out", async () => {
  // roof 30 × 12 m, on its south edge a wall 2 m higher than the panels stand (4 m), far longer than the roof
  const r = await area(scene(box(-15, 15, -12, 0, 0, 9), box(-200, 200, 0, 0.3, 0, 13), array(0, -9, 9)));
  near(r.totalM2, 360, 0.01, "roof");
  const H = 4 - r.atM;
  // a spot y metres north of the wall is in shade while the sun, seen across the wall, is lower than H / y
  const loss = (y: number) => year(([, up, z]) => z > 0 && (up / z) * y < H);
  for (const pct of [95, 90, 85, 80, 75]) {
    let y = 0.01;
    while (loss(y) > (100 - pct) / 100 && y < 12) y += 0.02;
    const want = 30 * (12 - y);
    near(at(r, pct), want, 0.03, `${pct} %`);
  }
  assert.ok(at(r, 100) < at(r, 95));
});

test("parapet, stair room and tank: their own spots do not count; what they shade is in a lower class", async () => {
  const roof = [box(-6, 6, -7, 7, 0, 6), box(-6, 6, -7, -6.8, 6, 7), box(-6, 6, 6.8, 7, 6, 7), box(-6, -5.8, -7, 7, 6, 7), box(5.8, 6, -7, 7, 6, 7)];
  const inner = 11.6 * 13.6;
  const plain = await area(scene(...roof, array(0, 3, 6)));
  near(plain.totalM2, inner, 0.015, "inside the parapet");
  assert.equal(at(plain, 100), plain.totalM2, "a 1 m parapet does not reach panels 2 m up");
  const low = await area(scene(...roof, array(0, 3, 6, 4, 0.12, 0)));
  near(low.totalM2, inner, 0.015, "inside the parapet, panels lying low");
  assert.ok(at(low, 95) < at(low, 75) && at(low, 100) < 0.8 * low.totalM2, "on the roof itself it does");
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 3, 32), M);
  tank.position.set(-3, 7.5, -4);
  const full = await area(scene(...roof, box(2, 5, -6, -2.5, 6, 8.7, "Stair room"), tank, array(0, 3, 6)));
  near(full.totalM2, inner - 3 * 3.5 - Math.PI, 0.015, "less stair room and tank");
  assert.ok(at(full, 100) < full.totalM2 && at(full, 75) > 0.9 * full.totalM2, JSON.stringify(full));
});

test("a tank under a raised structure takes its place away; the structure itself does not", async () => {
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 1.4, 32), M);
  tank.position.set(0.6, 6.7, 0.1);
  const r = await area(scene(box(-5, 5, -6, 6, 0, 6), tank, array(0, 0, 6, 6, 2.5)));
  near(r.totalM2, 120 - Math.PI * 0.64, 0.01, "roof less tank");
  assert.equal(at(r, 100), r.totalM2);
});

test("a stair room that is only walls and a slab, with an open door, is not roof", async () => {
  const room = [box(1, 4, -5, -4.85, 6, 8.5), box(1, 1.15, -5, -2, 6, 8.5), box(3.85, 4, -5, -2, 6, 8.5), box(1, 2, -2.15, -2, 6, 8.5), box(3, 4, -2.15, -2, 6, 8.5), box(1, 4, -5, -2, 8.5, 8.62)];
  const r = await area(scene(box(-5, 5, -6, 6, 0, 6), ...room, array(0, 3, 6, 4, 1)));
  near(r.totalM2, 120 - 9, 0.02, "roof without the room");
});

test("a tree beside the roof: less full sun near it, the roof area stays", async () => {
  const d = design();
  const plain = await area(buildDesignScene(d, {}));
  d.obstacles.push({ ...OBSTACLE_PRESETS.tree, id: "t", species: "aam", x: -9, z: 9, w: 8, d: 8, h: 16 });
  const r = await area(buildDesignScene(d, {}));
  near(r.totalM2, plain.totalM2, 0.005, "roof");
  assert.ok(at(plain, 100) === plain.totalM2 && at(r, 100) < 0.4 * r.totalM2 && at(r, 75) < r.totalM2, JSON.stringify(r.classes));
});

/** A studio roof of 12 × 14 m with a 1 m parapet and one structure. */
function design(outline: Pt[] = rectangle(12, 14)): Design {
  const d = newDesign(LAT, LNG, 550);
  d.building.outline = outline;
  d.blocks = [newParamBlock(d.array, 0, 3, 1, 5)];
  return d;
}

test("Design Studio designs: the roof found in the 3D is the outline less parapet and obstacles", async () => {
  const L: Pt[] = [[-6, -7], [6, -7], [6, 7], [-1, 7], [-1, 2], [-6, 2]];
  for (const [outline, name] of [[rectangle(12, 14), "rectangle"], [L, "L"], [[[-7, -5], [6, -6], [8, 5], [-5, 7]] as Pt[], "crooked"]] as [Pt[], string][]) {
    const d = design(outline);
    d.blocks = [newParamBlock(d.array, 2, 0, 2, 3)];
    d.obstacles.push({ ...OBSTACLE_PRESETS.stair, id: "s", x: 3, z: -4 }, { ...OBSTACLE_PRESETS.neighbour, id: "n", x: 14, z: 2 });
    const round = outline.reduce((s, p, i) => { const q = outline[(i + 1) % outline.length]; return s + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);
    // the parapet is 0.2 m wide on the outline: half of it stands on the roof
    near((await area(buildDesignScene(d, {}))).totalM2, polygonArea(outline) - 0.1 * round - 3 * 3.5, 0.02, name);
  }
});

test("sloped tin shed: panels lying on it; the area of the sheet, measured close above it", async () => {
  const d = design();
  d.building.roof = { type: "mono", slopeDeg: 12, downBearing: 180 };
  d.blocks = [{ ...newParamBlock(d.array, 0, 0, 2, 4), height: 0.15, tilt: 12 }];
  const r = await area(buildDesignScene(d, {}));
  near(r.totalM2, (12 * 14) / Math.cos((12 * Math.PI) / 180), 0.015, "sheet");
  assert.ok(at(r, 95) > 0.98 * r.totalM2, JSON.stringify(r));
});

/** Trapezoid ribs every 25 cm, 4 cm high, running down from the ridge at z = 0 to z = ±d. */
function sheet(x0: number, x1: number, d: number, ridge: number, slopeDeg: number, sides = [1, -1], name = "Sheet") {
  const t = Math.tan((slopeDeg * Math.PI) / 180), pos: number[] = [];
  const rib = [[0, 0], [0.05, 0.04], [0.1, 0.04], [0.15, 0], [0.25, 0]];
  for (const s of sides) for (let x = x0; x < x1 - 1e-6; x += 0.25) for (let k = 0; k < 4; k++) {
    const [a, ya] = rib[k], [b, yb] = rib[k + 1];
    const P = (dx: number, y: number, z: number) => [x + dx, ridge - Math.abs(z) * t + y, z];
    pos.push(...P(a, ya, 0), ...P(b, yb, 0), ...P(b, yb, d * s), ...P(a, ya, 0), ...P(b, yb, d * s), ...P(a, ya, d * s));
  }
  return soup(pos, name);
}
function soup(pos: number[], name: string, material: THREE.MeshStandardMaterial = M) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, material);
  m.name = name;
  return m;
}
/** A smooth rectangle over x0…x1, z0…z1 with its height at z0 and at z1. */
const plane = (x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, name = "Sheet", material: THREE.MeshStandardMaterial = M) =>
  soup([x0, y0, z0, x1, y0, z0, x1, y1, z1, x0, y0, z0, x1, y1, z1, x0, y1, z1], name, material);
/** Panels lying on a sheet that falls to the south (+z) by `slopeDeg`; (x, z) their middle, y the sheet's height there. */
const flushOn = (x: number, z: number, y: number, slopeDeg: number, n = 6) => { const a = array(0, 0, 0, n, 0, slopeDeg); a.position.set(x, y + 0.13, z); return a; };
const cos = (deg: number) => Math.cos((deg * Math.PI) / 180), tan = (deg: number) => Math.tan((deg * Math.PI) / 180);

test("corrugated sheet and a gable: both sides of the ridge are the tin shed", async () => {
  const r = await area(scene(sheet(-8, 8, 7, 8, 12), box(-8, 8, -7, 7, 0, 0.1, "Floor"), flushOn(0, 3, 8 - 3 * tan(12), 12)));
  assert.deepEqual(r.surfaces.map((s) => [s.type, s.by, s.panels, s.waves, Math.round(s.slopeDeg), s.flush]), [["tin", "shape", 6, true, 12, true], ["tin", "shape", 0, true, 12, null]]);
  for (const s of r.surfaces) near(s.totalM2, (16 * 7) / cos(12), 0.03, "one side");
  assert.ok(at(r, 95) > 0.97 * r.totalM2, JSON.stringify(r));
});

const mat = (name: string) => new THREE.MeshStandardMaterial({ name });
const RCC = mat("RCC_Concrete_Light"), TIN = mat("Metal_Corrugated_Shiny");
/** A box with one material. */
const boxOf = (m: THREE.MeshStandardMaterial, ...b: Parameters<typeof box>) => { const x = box(...b); x.material = m; return x; };

test("RCC roof only: by its shape, by a name, and with a slight fall to the drain", async () => {
  const plain = await area(scene(box(-5, 5, -6, 6, 0, 6), array(0, 0, 6)));
  assert.deepEqual(plain.surfaces.map((s) => [s.type, s.by, s.flush, s.waves]), [["rcc", "shape", false, false]]);
  const named = await area(scene(boxOf(RCC, -5, 5, -6, 6, 0, 6), array(0, 0, 6)));
  assert.deepEqual([named.surfaces[0].type, named.surfaces[0].by, named.totalM2], ["rcc", "name", plain.totalM2]);
  // 1.5° down to a gully in the middle from both sides, the walls below
  const h = 6 * tan(1.5);
  const r = await area(scene(plane(-5, 5, -6, 0, 6 + h, 6), plane(-5, 5, 0, 6, 6, 6 + h), box(-5, 5, -6, 6, 0, 5.8), array(0, 3, 6 + h / 2), array(0, -3, 6 + h / 2)));
  assert.deepEqual(r.surfaces.map((s) => [s.type, s.panels]), [["rcc", 8]], "one level roof, not two sloped ones");
  near(r.totalM2, 120, 0.015, "roof");
});

test("tin shed only: 12°, a low 5°, modelled waves on a level frame, panels lying on a slight slope", async () => {
  for (const deg of [12, 5, 3.5]) {
    const r = await area(scene(plane(-8, 8, -5, 5, 6 + 5 * tan(deg), 6 - 5 * tan(deg)), box(-8, 8, -5, 5, 0, 4), flushOn(0, 0, 6, deg)));
    assert.deepEqual(r.surfaces.map((s) => [s.type, s.by, s.panels, s.flush]), [["tin", "shape", 6, true]], `${deg}°`);
    assert.ok(Math.abs(r.surfaces[0].slopeDeg - deg) < 0.2);
    near(r.totalM2, 160 / cos(deg), 0.015, `${deg}° sheet`);
  }
  // panels on a raised structure over a 5° shed
  const up = await area(scene(plane(-8, 8, -5, 5, 6 + 5 * tan(5), 6 - 5 * tan(5)), box(-8, 8, -5, 5, 0, 4), array(0, 0, 6, 4, 1.5)));
  assert.deepEqual([up.surfaces[0].type, up.surfaces[0].flush], ["tin", false]);
  // real waves, nearly level (1.5°), a raised structure on it
  const w = await area(scene(sheet(-8, 8, 8, 6, 1.5, [1]), box(-8, 8, 0, 8, 0, 4), array(0, 4, 6 - 4 * tan(1.5), 4, 1)));
  assert.deepEqual([w.surfaces[0].type, w.surfaces[0].waves], ["tin", true]);
  near(w.totalM2, 128, 0.02, "corrugated sheet");
});

test("an RCC terrace and a tin shed apart, panels on both: each type has its own figures", async () => {
  const shed = [plane(8, 18, -5, 5, 4 + 5 * tan(10), 4 - 5 * tan(10)), box(8, 18, -5, 5, 0, 2.5)];
  const r = await area(scene(box(-5, 5, -6, 6, 0, 4), array(0, 0, 4), ...shed, flushOn(13, 0, 4, 10, 5)));
  assert.deepEqual(r.surfaces.map((s) => [s.type, s.panels]).sort(), [["rcc", 4], ["tin", 5]]);
  near(types(r).rcc, 120, 0.015, "RCC");
  near(types(r).tin, 100 / cos(10), 0.015, "tin");
  const { roofs, all } = areaByType(r, shownTypes(r.surfaces));
  assert.deepEqual(roofs.map((g) => g.label), ["RCC roof", "Tin shed"]);
  assert.equal(all.totalM2, roofs[0].totalM2 + roofs[1].totalM2);
  SHADE_CLASSES.forEach((_, i) => assert.equal(all.classes[i].m2, roofs[0].classes[i].m2 + roofs[1].classes[i].m2));
});

test("a terrace running into a sloped shed at the same height: split at the joint, whichever carries the panels", async () => {
  for (const deg of [5, 8, 15, 25]) {
    // terrace x −9…0, shed x 0…9 (16 m long), falling away from the joint to the east
    const shed = () => soup([0, 6, -8, 0, 6, 8, 9, 6 - 9 * tan(deg), 8, 0, 6, -8, 9, 6 - 9 * tan(deg), 8, 9, 6 - 9 * tan(deg), -8], "Sheet");
    const house = () => [box(-9, 0, -8, 8, 0, 6), box(0, 9, -8, 8, 0, 1.6)];
    const pv = () => { const a = array(0, 0, 0, 5, 0, deg); a.rotation.y = Math.PI / 2; a.position.set(4.5, 6 - 4.5 * tan(deg) + 0.13, 0); return a; };
    for (const [name, on] of [["both", [array(-4.5, 0, 6), pv()]], ["terrace", [array(-4.5, 0, 6)]], ["shed", [pv()]]] as [string, THREE.Object3D[]][]) {
      const r = await area(scene(shed(), ...house(), ...on));
      assert.deepEqual(r.surfaces.map((s) => s.type).sort(), ["rcc", "tin"], `${deg}° ${name}: ${JSON.stringify(r.surfaces.map((s) => [s.type, s.panels, s.totalM2]))}`);
      near(types(r).rcc, 144, 0.035, `${deg}° ${name}, terrace`);
      near(types(r).tin, 144 / cos(deg), 0.035, `${deg}° ${name}, shed`);
    }
  }
});

test("a shed on posts on the terrace: both counted, the terrace without what the shed covers", async () => {
  const posts = [[-4, -5], [4, -5], [-4, 0], [4, 0]].map(([x, z]) => box(x - 0.05, x + 0.05, z - 0.05, z + 0.05, 3, 5.4, "Post"));
  const shed = plane(-4.2, 4.2, -5.2, 0.2, 5.5 + 2.7 * tan(10), 5.5 - 2.7 * tan(10), "Tin shed");
  const parts = () => [box(-6, 6, -7, 7, 0, 3), ...posts.map((p) => p.clone()), shed.clone()];
  const covered = 8.4 * 5.4;
  for (const [name, on] of [["shed", [flushOn(0, -2.5, 5.5, 10, 6)]], ["terrace", [array(0, 4, 3)]], ["both", [flushOn(0, -2.5, 5.5, 10, 6), array(0, 4, 3)]]] as [string, THREE.Object3D[]][]) {
    const r = await area(scene(...parts(), ...on));
    assert.deepEqual(r.surfaces.map((s) => s.type).sort(), ["rcc", "tin"], `${name}: ${JSON.stringify(r.surfaces.map((s) => [s.type, s.panels, s.totalM2]))}`);
    near(types(r).tin, covered / cos(10), 0.03, `panels on ${name}, shed`);
    near(types(r).rcc, 168 - covered, 0.03, `panels on ${name}, terrace`);
  }
});

test("a neighbour's roof is never counted: lower, touching, sloped, or named", async () => {
  const own = [box(-5, 5, -6, 6, 0, 6), array(0, 0, 6)];
  for (const [name, n] of [
    ["a lower house wall to wall", [box(5, 15, -6, 6, 0, 3)]],
    ["a lower shed wall to wall", [plane(5, 15, -6, 6, 4, 3), box(5, 15, -6, 6, 0, 2.5)]],
    ["a shed 1 m higher", [plane(5, 15, -6, 6, 8, 7), box(5, 15, -6, 6, 0, 6.5)]],
  ] as [string, THREE.Object3D[]][]) near((await area(scene(...own.map((o) => o.clone()), ...n))).totalM2, 120, 0.015, name);
  // sloping on from the edge, but named
  const g = scene(plane(-5, 5, 6, 14, 6, 6 - 8 * tan(10)), box(-5, 5, 6, 14, 0, 4));
  const yes = await area(scene(...own.map((o) => o.clone()), g.clone()));
  assert.equal(yes.surfaces.length, 2);
  g.name = "Neighbouring_house";
  assert.equal((await area(scene(...own.map((o) => o.clone()), g))).surfaces.length, 1);
});

test("panels lying flat on a level roof: a name in the model tells, the shape alone does not", async () => {
  const on = (m: THREE.MeshStandardMaterial) => area(scene(boxOf(m, -5, 5, -6, 6, 0, 6), array(0, 0, 6, 4, 0.1, 0)));
  assert.deepEqual([(await on(RCC)).surfaces[0].type, (await on(RCC)).surfaces[0].flush], ["rcc", true]);
  assert.equal((await on(TIN)).surfaces[0].type, "tin");
  const plain = await on(M);
  assert.deepEqual([plain.surfaces[0].type, plain.surfaces[0].by], ["roof", null]);
  assert.deepEqual(shownTypes(plain.surfaces, { survey: "RCC_FLAT" }), [{ type: "rcc", fixed: false }], "then the survey does");
  assert.deepEqual(shownTypes(plain.surfaces, { survey: "TIN_SHED" })[0].type, "tin");
  assert.deepEqual(shownTypes(plain.surfaces, { survey: "OTHER" })[0].type, "roof");
});

test("names against the shape: just \"Roof\"", async () => {
  const level = await area(scene(boxOf(TIN, -5, 5, -6, 6, 0, 6), array(0, 0, 6)));
  assert.deepEqual([level.surfaces[0].type, level.surfaces[0].by], ["roof", null], "called tin, but level with a raised structure");
  const sloped = await area(scene(plane(-8, 8, -5, 5, 7, 5, "Roof", RCC), box(-8, 8, -5, 5, 0, 4), flushOn(0, 0, 6, (Math.atan(0.2) * 180) / Math.PI)));
  assert.deepEqual([sloped.surfaces[0].type, sloped.surfaces[0].by], ["roof", null], "called concrete, but sloped 11°");
  const both = plane(-8, 8, -5, 5, 7, 5, "Tin shed roof", RCC);
  assert.equal((await area(scene(both, box(-8, 8, -5, 5, 0, 4), flushOn(0, 0, 6, (Math.atan(0.2) * 180) / Math.PI)))).surfaces[0].type, "roof", "two names that disagree");
});

test("names: which words tell the roof, and the name of the whole model does not", async () => {
  for (const [name, kind] of [["Tin_Shed", "tin"], ["TinShedRoof#2", "tin"], ["Metal_Corrugated_Shiny", "tin"], ["GI sheet", "tin"], ["Roofing_Metal_Standing_Seam_Blue", "tin"], ["Concrete_Scored_Jointless", "rcc"], ["RCC-slab", "rcc"], ["Roof terrace", "rcc"],
    ["Metal deck", "tin"], ["Galvanised iron sheet", "tin"], ["Aluminium sheet", "tin"], ["PCC", "rcc"], ["Asbestos cement corrugated", "asbestos"], ["AC sheet", "asbestos"], ["Cement sheet", "asbestos"], ["Roofing_Tile_Spanish", "tiled"], ["Tin shed on concrete", "mixed"], ["GI_Structure", null], ["Color_M05", null], ["Tinted glass", null], ["Rooftop", null], ["Tiles_Ceramic_White", null], ["Group#12", null]] as const) assert.equal(kindInName(name), kind, name);
  const g = scene(box(-5, 5, -6, 6, 0, 6), array(0, 0, 6));
  g.name = "Tin shed Howrah 10kW";
  assert.deepEqual((await area(scene(g))).surfaces.map((s) => [s.type, s.by]), [["rcc", "shape"]]);
  const roof = new THREE.Group();
  roof.name = "Tin shed";
  roof.add(box(-5, 5, -6, 6, 0, 6));
  assert.equal((await area(scene(roof, array(0, 0, 6, 4, 0.1, 0)))).surfaces[0].type, "tin", "the group the roof is in does");
});

test("Design Studio: the drawing says RCC or tin; a shed block on the roof; the drawn roof without panels", async () => {
  const flat = design();
  flat.blocks = [{ ...newParamBlock(flat.array, 0, 0, 2, 3), height: 0.12, tilt: 0 }];
  assert.deepEqual((await area(buildDesignScene(flat, {}))).surfaces.map((s) => [s.type, s.by]), [["rcc", "design"]], "also with panels lying flat");
  const d = design();
  d.building.roof = { type: "mono", slopeDeg: 3, downBearing: 180 };
  assert.deepEqual((await area(buildDesignScene(d, {}))).surfaces.map((s) => [s.type, s.by]), [["tin", "design"]], "also below 4°");
  // a room with a sloped roof drawn on the terrace; the panels on it, or on the terrace
  const e = design();
  const outline: Pt[] = [[-5, -6], [3, -6], [3, 0], [-5, 0]];
  e.sketch = { lines: [], faces: [], solids: [{ id: "s", outline, holes: [], h: 2.6, onRoof: true, name: "Room", roof: { slopeDeg: 10, downBearing: 180 } }] } as unknown as Design["sketch"];
  for (const z of [3.5, -3]) {
    e.blocks = [z > 0 ? newParamBlock(e.array, 0, z, 1, 4) : { ...newParamBlock(e.array, -1, z, 1, 4), height: 0.12, tilt: 10 }];
    const r = await area(buildDesignScene(e, {}));
    assert.deepEqual(r.surfaces.map((s) => [s.type, s.by]).sort(), [["rcc", "design"], ["tin", "design"]], JSON.stringify(r.surfaces));
    near(types(r).tin, 48 / cos(10), 0.03, "room's roof");
    near(types(r).rcc, 11.8 * 13.8 - 48, 0.03, "terrace beside it");
  }
});

test("the survey's word: only for one type of roof, never against the shape", () => {
  const s = (o: Partial<ShadeSurface>): ShadeSurface => ({ type: "roof", by: null, panels: 4, at: [0, 6, 0], slopeDeg: 0, waves: false, flush: false, totalM2: 50, atM: 2, classes: SHADE_CLASSES.map((pct) => ({ pct, m2: 50 })), ...o });
  const say = (l: ShadeSurface[], survey: string | null) => shownTypes(l, { survey }).map((t) => t.type);
  const shed = s({ type: "tin", by: "shape", slopeDeg: 12, flush: true }), rcc = s({ type: "rcc", by: "shape" });
  assert.deepEqual(say([shed], "ASBESTOS"), ["asbestos"], "named as surveyed, not tin");
  assert.deepEqual(say([shed], "TILED"), ["tiled"]);
  assert.deepEqual(say([shed], "TIN_SHED"), ["tin"]);
  assert.deepEqual(say([shed], "RCC"), ["roof"], "the survey and the shape disagree");
  assert.deepEqual(say([rcc], "TIN_SHED"), ["roof"]);
  assert.deepEqual(say([rcc], "RCC"), ["rcc"]);
  assert.deepEqual(say([s({ type: "tin", by: "name", slopeDeg: 12 })], "ASBESTOS"), ["tin"], "a name in the model is about this roof");
  assert.deepEqual(say([s({ type: "rcc", by: "design" })], "TIN_SHED"), ["rcc"]);
  assert.deepEqual(say([s({ slopeDeg: 11 })], "RCC"), ["roof"], "names and shape disagreed, and so does the survey");
  assert.deepEqual(say([shed, rcc], "ASBESTOS"), ["tin", "rcc"], "two types: the survey's one word does not fit");
  assert.deepEqual(say([s({ type: "ground" })], "RCC"), ["ground"]);
  assert.deepEqual(["RCC", "RCC_FLAT", "TIN_SHED", "METAL_SHEET", "ASBESTOS", "TILED", "OTHER", "RCC + TIN SHED", "", null].map(surveyKind), ["rcc", "rcc", "tin", "tin", "asbestos", "tiled", null, null, null, null]);
  // a correction by the team comes first, and finds its surface by its place
  const two = [s({ at: [0, 6, 0] }), s({ type: "tin", by: "shape", slopeDeg: 9, at: [12, 6, 0] })];
  assert.deepEqual(shownTypes(two, { fixes: [{ at: [0.4, 6.1, 0], type: "tin" }, { at: [40, 6, 0], type: "rcc" }] }), [{ type: "tin", fixed: true }, { type: "tin", fixed: false }]);
  assert.deepEqual(shownTypes([shed], { fixes: [{ at: [0, 6, 0], type: "rcc" }], survey: "TIN_SHED" }), [{ type: "rcc", fixed: true }]);
  assert.deepEqual(surfaceType({ slopeDeg: 3.2, waves: false, flush: false }, {}), { type: "roof", by: null }, "between level and sloped");
});

test("two roofs with panels on each are added up; a roof without panels is not", async () => {
  const r = await area(scene(box(-5, 5, -6, 6, 0, 9), array(0, 0, 9), box(8, 14, -5, 5, 0, 5), array(11, 0, 5, 3), box(-20, -12, -5, 5, 0, 5)));
  near(r.totalM2, 120 + 60, 0.015, "both roofs");
  assert.ok(at(r, 100) < r.totalM2 && at(r, 100) > 110, "the higher house shades the lower one");
});

test("panels on the roof never bring in the ground, terrain or a neighbour's roof at the same height", async () => {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(300, 300, 12, 12), M);
  ground.rotation.x = -Math.PI / 2;
  const r = await area(scene(ground, box(-5, 5, -6, 6, 0, 3), array(0, 0, 3), box(5.3, 12, -6, 6, 0, 3, "Neighbour")));
  near(r.totalM2, 120, 0.015, "own roof only");
  assert.equal(r.on, "roof");
});

test("a big flat roof beside another at the same height, 40 cm apart; a building of walls and a roof sheet only", async () => {
  const walls = (x0: number, x1: number, z0: number, z1: number, y: number) => scene(
    box(x0, x0 + 0.02, z0, z1, 0, y), box(x1 - 0.02, x1, z0, z1, 0, y), box(x0, x1, z0, z0 + 0.02, 0, y), box(x0, x1, z1 - 0.02, z1, 0, y), box(x0, x1, z0, z1, y, y + 0.01));
  const pv = [-20, 0, 20].flatMap((x) => [-10, 0, 10].map((z) => array(x, z, 8.01, 8, 1)));
  const r = await area(scene(walls(-40, 40, -20, 20, 8), box(40.4, 90, -20, 20, 0, 8.01, "Next shed"), ...pv));
  assert.equal(r.on, "roof");
  near(r.totalM2, 80 * 40, 0.01, "big roof");
  near(at(r, 100), 80 * 40, 0.01, "all of it in the sun");
});

test("ground-mounted: only the area close around the panels, called area", async () => {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(300, 300, 12, 12), M);
  ground.rotation.x = -Math.PI / 2;
  const house = box(-4.5, 4.5, -14, -6.5, 0, 6);
  const r = await area(scene(ground, house, array(0, 0, 0, 8, 1)));
  assert.equal(r.on, "ground");
  // 8 panels in a row and 3 m around them
  const w = 8 * 1.154 - 0.02, d = 2.278 * Math.cos((10 * Math.PI) / 180);
  near(r.totalM2, w * d + 2 * 3 * (w + d) + Math.PI * 9, 0.03, "around the panels");
  // the same in a studio design, whose ground is not part of the model
  const s = await area(scene(house.clone(), array(0, 0, 0, 8, 1)));
  assert.equal(s.on, "ground");
  near(s.totalM2, r.totalM2, 0.02, "without a drawn ground");
});

test("no panels, only panels, or nothing under them: no figure at all", async () => {
  const none = { rev: 1, kind: "none" as const };
  assert.deepEqual(await measure(scene(box(-5, 5, -6, 6, 0, 9))), none);
  assert.deepEqual(await measure(scene(array(0, 0, 0))), none, "a structure on its own: nothing around it is drawn");
  assert.deepEqual(await measure(scene(box(-5, 5, -6, 6, 0, 9), array(30, 0, 9))), none, "panels in the air beside the house");
});

test("a model turned from north gives the same figures", async () => {
  const mk = () => scene(box(-5, 5, -6, 6, 0, 9), box(-9, -6, -6, 6, 0, 15, "Neighbour west"), box(2, 4, 3, 5, 9, 12.5), array(-1, -1, 9));
  const a = await area(mk());
  const g = mk();
  g.rotation.y = (40 * Math.PI) / 180; // the model's own north now points 40° east of true north
  const b = await area(scene(g), { north: 40 });
  a.classes.forEach((c, i) => assert.ok(Math.abs(c.m2 - b.classes[i].m2) < 0.02 * a.totalM2, `${c.pct} %: ${c.m2} and ${b.classes[i].m2}`));
  const wrong = await area(scene(g.clone()), { north: 0 });
  assert.ok(Math.abs(at(wrong, 90) - at(a, 90)) > 0.03 * a.totalM2, "and it does matter which way north is");
});

async function sample() {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
  const buf = readFileSync("public/samples/sample-rooftop.glb");
  const load = (b: Uint8Array): Promise<THREE.Group> => new Promise((res, rej) => {
    const l = new GLTFLoader();
    l.setMeshoptDecoder(MeshoptDecoder);
    l.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, "", (g) => res(g.scene as THREE.Group), rej);
  });
  return { buf, load };
}

test("sample house: 9.9 × 11.9 m inside the parapet, less the stair room", async () => {
  const { buf, load } = await sample();
  const r = await area(await load(buf));
  near(r.totalM2, 9.9 * 11.9 - 3.2 * 3.6, 0.015, "roof");
  assert.ok(at(r, 95) > 0.35 * r.totalM2 && at(r, 95) < 0.65 * r.totalM2 && at(r, 100) < 0.05 * r.totalM2, "the taller neighbour takes the late sun everywhere");
});

test("processing and viewer: the same figures, whatever the pace; the viewer's small model agrees", async () => {
  const { buf, load } = await sample();
  const { DesignStage } = await import("@/lib/scene/stage");
  const { optimizeGlb } = await import("@/lib/processing/optimize");
  const o = { lat: LAT, lng: LNG, northOffsetDeg: 0 };
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => {} , set: () => true }) }) };
  // processing: panels found in the original model
  const done = new DesignStage(await load(buf), o);
  const stored = await computeShadeArea({ ...o, engine: done.engine, sliceMs: 50 });
  // viewer: panels.json and the same model, in small slices
  const panels = deserializePanels(JSON.parse(JSON.stringify(serializePanels(done.panels))));
  const shown = await computeShadeArea({ ...o, engine: new DesignStage(await load(buf), { ...o, panels }).engine, sliceMs: 3 });
  assert.deepEqual(shown, stored);
  // the compressed copy the viewer really loads: positions differ by fractions of a millimetre
  const small = await computeShadeArea({ ...o, engine: new DesignStage(await load((await optimizeGlb(buf)).glb), { ...o, panels }).engine }) as ShadeArea;
  const [a, b] = [stored as ShadeArea, small];
  assert.deepEqual(b.surfaces.map((s) => [s.type, s.by, s.panels]), a.surfaces.map((s) => [s.type, s.by, s.panels]));
  a.surfaces[0].classes.forEach((c, i) => assert.ok(Math.abs(c.m2 - b.surfaces[0].classes[i].m2) <= 1, `${c.pct} %: ${c.m2} and ${b.surfaces[0].classes[i].m2}`));
});

test("cancelled: stops and gives nothing; tells when the roof is found", async () => {
  const root = scene(box(-5, 5, -6, 6, 0, 9), array(0, 0, 9));
  const engine = new ShadingEngine(root, detectPanels(root));
  let stop = false, found = 0, longest = 0, t = performance.now();
  const beat = setInterval(() => { longest = Math.max(longest, performance.now() - t); t = performance.now(); }, 0);
  const p = computeShadeArea({ engine, lat: LAT, lng: LNG, northOffsetDeg: 0, sliceMs: 5, cancelled: () => stop, onFound: () => { found++; setTimeout(() => { stop = true; }, 20); } });
  assert.equal(await p, null);
  clearInterval(beat);
  assert.equal(found, 1);
});

test("a stored result is only used when it is in order", () => {
  const sf: ShadeSurface = { type: "rcc", by: "shape", panels: 6, at: [1, 9, -2.5], slopeDeg: 0.4, waves: false, flush: false, totalM2: 100, atM: 2.4, classes: SHADE_CLASSES.map((pct, i) => ({ pct, m2: 50 + i * 10 })) };
  const ok = { rev: 1, kind: "area", surfaces: [sf], panels: null };
  assert.deepEqual(readShadeArea({ ...ok, note: "x", surfaces: [{ ...sf, note: "x" }] }), ok, "unknown fields are dropped");
  assert.deepEqual(storedShadeArea({ shadeArea: ok }), ok);
  assert.equal(storedShadeArea({ shadeArea: { ...ok, rev: 0 } }), null, "made with an older method");
  assert.equal(storedShadeArea({}), null);
  assert.equal(storedShadeArea(null), null);
  const badSurfaces: unknown[] = [null, { ...sf, type: "sea" }, { ...sf, by: "me" }, { ...sf, totalM2: -1 }, { ...sf, totalM2: "100" }, { ...sf, at: [1, 2] }, { ...sf, at: [1, 2, NaN] }, { ...sf, panels: 1.5 }, { ...sf, waves: 1 },
    { ...sf, classes: sf.classes.slice(1) }, { ...sf, classes: [...sf.classes].reverse() }, { ...sf, classes: sf.classes.map((c) => ({ ...c, m2: 150 })) }, { ...sf, classes: sf.classes.map((c, i) => ({ ...c, m2: 60 - i })) }, { ...sf, classes: sf.classes.map((c) => ({ ...c, m2: NaN })) }];
  const bad: unknown[] = [null, "x", [], { ...ok, kind: "sea" }, { ...ok, surfaces: [] }, { ...ok, surfaces: Array(200).fill(sf) }, { ...ok, panels: { totalM2: 5 } }, ...badSurfaces.map((b) => ({ ...ok, surfaces: [b] }))];
  for (const b of bad) assert.equal(readShadeArea(b), null, JSON.stringify(b)?.slice(0, 200));
  const summary = { annualPct: 3, months: [1], shadeArea: { kind: "area" } };
  assert.deepEqual(withCheckedShadeArea(summary), { annualPct: 3, months: [1] }, "the rest of the summary stays");
  assert.deepEqual(withCheckedShadeArea({ annualPct: 3, shadeArea: ok }), { annualPct: 3, shadeArea: ok });
});

test("figures as shown: whole m² and no finer ft²", () => {
  assert.equal(m2Text(107.4), "107");
  assert.equal(m2Text(4.26), "4.3");
  assert.equal(ft2Of(107.4), 1150);
  assert.equal(ft2Of(0), 0);
  assert.equal(m2Text(1234.4), "1,234");
});

// ---------------------------------------------------------------- models that were once measured wrongly

const flatGround = (size: number, y = 0, name = "Map_Tile") => { const g = new THREE.Mesh(new THREE.PlaneGeometry(size, size, 12, 12), M); g.rotation.x = -Math.PI / 2; g.position.y = y; g.name = name; return g; };
/** Panels only, without the structure below them. */
const bare = (a: THREE.Group) => { a.children.filter((c) => !/^Solar/.test(c.name)).forEach((c) => a.remove(c)); return a; };
const said = (r: Added) => JSON.stringify(r.surfaces.map((s) => [s.type, s.panels, s.totalM2, s.atM]));

test("panels reaching past the roof's edge: the roof they stand on, never what lies below", async () => {
  const house = () => box(-5, 5, -6, 6, 0, 9);
  for (const over of [0.6, 0.9, 1.2]) {
    const r = await area(scene(house(), flatGround(100), array(0, 6 + over - 1.12, 9, 6, 2)));
    assert.deepEqual(r.surfaces.map((s) => [s.type, s.panels]), [["rcc", 6]], `${over} m: ${said(r)}`);
    near(r.totalM2, 120, 0.015, `${over} m`);
    assert.ok(Math.abs(r.atM - 2) < 0.2, `measured at the panels' height (${r.atM} m)`);
  }
  near((await area(scene(house(), flatGround(100), bare(array(0, 5.78, 9, 6, 2))))).totalM2, 120, 0.015, "without its legs");
  near((await area(scene(house(), box(-15, 15, 6, 30, 0, 5), array(0, 5.78, 9, 6, 2)))).totalM2, 120, 0.015, "over the neighbour's bigger, lower roof");
  near((await area(scene(house(), box(-5, 5, 5.8, 6, 9, 10), flatGround(100), array(0, 6, 9, 8, 2.2)))).totalM2, 118, 0.015, "over the parapet");
  // panels lying on a shed, past its eaves above the terrace
  const r = await area(scene(box(-6, 6, -7, 7, 0, 3), plane(-4, 4, -5, 0, 5.5 + 2.5 * tan(10), 5.5 - 2.5 * tan(10)), flushOn(0, -0.5, 5.5 - 2 * tan(10), 10, 6)));
  assert.deepEqual(r.surfaces.filter((s) => s.panels).map((s) => [s.type, s.panels]), [["tin", 6]], said(r));
});

test("panels on the ground stay on the ground: terrain below the map, a cellar, a well, a thick plot, a slope", async () => {
  const pv = (up = 1) => array(0, 0, 0, 8, up);
  const slope = plane(-60, 60, -60, 60, 60 * tan(6), -60 * tan(6));
  const well = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 3.3, 24), M);
  well.position.set(12, -0.85, 0);
  for (const [name, parts] of [
    ["a map plane over its terrain", [flatGround(300), flatGround(300, -3, "Relief")]],
    ["a small one", [flatGround(60), flatGround(60, -3, "Relief")]],
    ["a house with a cellar", [flatGround(100), box(-20, -12, -4, 4, -2.5, 6)]],
    ["a well", [flatGround(60), well]],
    ["a plot 2.5 m thick", [box(-15, 15, -15, 15, -2.5, 0)]],
    ["a plot above a retaining wall", [plane(-40, 40, -40, 5, 0, 0), box(-40, 40, 5, 5.3, -3, 0), plane(-40, 40, 5.3, 40, -3, -3)]],
    ["a sloping site, a house sunk into it", [slope, box(-20, -12, -4, 4, -3, 6)]],
  ] as [string, THREE.Object3D[]][]) {
    const r = await area(scene(...parts, pv(1.2)));
    assert.deepEqual(r.surfaces.map((s) => s.type), ["ground"], `${name}: ${said(r)}`);
    near(r.totalM2, 117, 0.03, name);
  }
});

test("a roof drawn without its house is a roof when it is called one, has a parapet or a slope; else no figure", async () => {
  const slab = (name: string) => box(-5, 5, -6, 6, 0, 0.15, name);
  near((await area(scene(slab("RCC_Slab"), array(0, 0, 0.15)))).totalM2, 120, 0.015, "by its name");
  const edged = await area(scene(slab("Box"), box(-5, 5, -6, -5.8, 0.15, 1), box(-5, 5, 5.8, 6, 0.15, 1), array(0, 0, 0.15)));
  assert.deepEqual(types(edged).rcc > 114 && Object.keys(types(edged)), ["rcc"], said(edged));
  const tin = await area(scene(plane(-8, 8, -5, 5, 5 * tan(12), -5 * tan(12)), flushOn(0, 0, 0, 12)));
  assert.deepEqual(Object.keys(types(tin)), ["tin"]);
  near(tin.totalM2, 160 / cos(12), 0.015, "a sloped sheet with panels on it");
  assert.equal((await measure(scene(slab("Box"), array(0, 0, 0.15))))?.kind, "none", "a roof or a pad on the ground: not to be told");
  // low, but with the ground drawn around it
  near((await area(scene(box(-5, 5, -6, 6, 0, 1.7), flatGround(60), array(0, 0, 1.7)))).totalM2, 120, 0.015, "a low house");
  // a hall on columns
  const posts = [-29, -10, 10, 29].flatMap((x) => [-39, -13, 13, 39].map((z) => box(x - 0.15, x + 0.15, z - 0.15, z + 0.15, 0, 7)));
  near((await area(scene(plane(-30, 30, -40, 40, 10, 7), flatGround(300), ...posts, flushOn(0, 0, 8.5, (Math.atan(3 / 80) * 180) / Math.PI, 10)))).totalM2, 4803, 0.015, "a hall on columns");
});

test("a pipe, a cable tray or a low beam from edge to edge does not cut the roof in two; a parapet does", async () => {
  const roof = (...o: THREE.Object3D[]) => area(scene(box(-5, 5, -6, 6, 0, 6), ...o, array(0, 3.5, 6, 4, 1)));
  near((await roof(box(-5, 5, -0.12, 0.12, 6, 6.2, "Beam"))).totalM2, 117.6, 0.015, "upstand beam");
  near((await roof(box(-5, 5, -0.1, 0.1, 6, 6.1, "Tray"))).totalM2, 118, 0.015, "cable tray");
  near((await roof(box(-5, 5, -0.08, 0.08, 6, 6.16, "Pipe"))).totalM2, 118.4, 0.015, "pipe");
  near((await roof(box(-5, 5, -0.05, 0.05, 6.15, 6.25, "Pipe"))).totalM2, 120, 0.015, "pipe on supports");
  near((await roof(box(-5, 5, -0.1, 0.1, 6, 7)))?.totalM2, 59, 0.02, "a 1 m wall");
});

test("a neighbour's roof at the same height is left out when it is called so; terrain level with the roof is no roof", async () => {
  const own = () => [box(-5, 5, -6, 6, 0, 6), array(0, 0, 6)];
  near((await area(scene(...own(), box(5, 15, -6, 6, 0, 6, "Neighbour house")))).totalM2, 120, 0.015, "wall to wall");
  near((await area(scene(...own(), plane(-60, 60, -60, -6, 6, 6, "Terrain"), plane(-60, 60, -6, 60, 6, -20, "Terrain")))).totalM2, 120, 0.015, "a hillside");
});

test("a ramp from the ground to the roof is no shed", async () => {
  const ramp = (x: number, w: number, y: number) => soup([5, y, -w, x, 0, w, x, 0, -w, 5, y, -w, 5, y, w, x, 0, w], "Ramp");
  for (const [name, y, x, w, g] of [["11°", 6, 35, 2, 300], ["8°", 3, 26, 3, 300], ["8°, a small site", 3, 26, 3, 50]] as [string, number, number, number, number][]) {
    const r = await area(scene(box(-5, 5, -6, 6, 0, y), array(0, 0, y), flatGround(g), ramp(x, w, y)));
    assert.deepEqual(r.surfaces.map((s) => s.type), ["rcc"], `${name}: ${said(r)}`);
    near(r.totalM2, 120, 0.02, name);
  }
});

test("solar panels that were there before, a canopy or a stair cover on the terrace are no tin shed; a walled room is", async () => {
  const terrace = () => box(-6, 6, -7, 7, 0, 6);
  const run = async (...o: THREE.Object3D[]) => { const root = scene(terrace(), ...o), pv = array(0, -4, 6, 5, 0.8); root.add(pv); root.updateMatrixWorld(true); return computeShadeArea({ engine: new ShadingEngine(root, detectPanels(pv)), lat: LAT, lng: LNG, northOffsetDeg: 0, sliceMs: 1e9 }) as Promise<Added>; };
  const old = [0, 1, 2].map((k) => array(0, 1 + k * 2.243, 6, 7, 2.6 - k * 0.396, 10)); // three rows, one table
  const posts = [[-4.9, 2.1], [-1.1, 2.1], [-4.9, 5.9], [-1.1, 5.9]].map(([x, z]) => box(x - 0.05, x + 0.05, z - 0.05, z + 0.05, 6, 8.4));
  for (const [name, parts] of [
    ["an old array", old], ["a canopy", [plane(-5, -1, 2, 6, 9, 8.4, "Canopy"), ...posts]], ["a stair cover", [plane(-5, -2, 2, 6, 9.4, 7.2, "Stair cover"), box(-5, -2, 2, 6, 6, 7.1)]],
  ] as [string, THREE.Object3D[]][]) assert.deepEqual((await run(...parts)).surfaces.map((s) => s.type), ["rcc"], name);
  const room = [box(-5, -4.8, 0, 6, 6, 8.4), box(-0.2, 0, 0, 6, 6, 8.4), box(-5, 0, 0, 0.2, 6, 8.4), box(-5, 0, 5.8, 6, 6, 8.4), plane(-5.1, 0.1, -0.1, 6.1, 9.1, 8.45)];
  assert.deepEqual((await run(...room)).surfaces.map((s) => s.type).sort(), ["rcc", "tin"], "a room with a sloped roof");
});

test("a deck or a tank between the panels and the roof is not the roof", async () => {
  const legs = [[-2.2, -0.7], [2.2, -0.7], [-2.2, 0.7], [2.2, 0.7]].map(([x, z]) => box(x - 0.04, x + 0.04, z - 0.04, z + 0.04, 6, 8.4, "Leg"));
  const tank = await area(scene(box(-5, 5, -6, 6, 0, 6), bare(array(0, 0, 6, 4, 2.6)), ...legs, box(-1.8, 1.8, -1.3, 1.3, 6, 7.5, "Tank")));
  assert.deepEqual(tank.surfaces.map((s) => [s.type, s.panels]), [["rcc", 4]], said(tank));
  near(tank.totalM2, 120 - 3.6 * 2.6, 0.015, "roof less the tank");
  assert.ok(Math.abs(tank.atM - 2.6) < 0.1);
  const deck = await area(scene(box(-5, 5, -6, 6, 0, 6), array(0, 0, 6, 8, 2.5), box(-4.6, 4.6, -1.6, 1.6, 7.8, 7.85, "Grating")));
  near(deck.totalM2, 120, 0.015, "the deck belongs to the structure");
  assert.ok(at(deck, 100) === deck.totalM2 && Math.abs(deck.atM - 2.5) < 0.1, said(deck));
});

test("100 %: never more than there is, beside a higher building", async () => {
  // the sun every 5 minutes on two days of each month, from sunrise on; the building is one box
  const suns: { d: THREE.Vector3; w: number }[] = [];
  for (let m = 1; m <= 12; m++) for (const day of [6, 21]) for (let h = 4.5; h <= 19; h += 1 / 12) { const s = sunState(istDate(SIM_YEAR, m, day, h), LAT, LNG); if (s.up) suns.push({ d: new THREE.Vector3(...s.direction), w: s.direction[1] }); }
  const all = suns.reduce((t, s) => t + s.w, 0), ray = new THREE.Ray(), v = new THREE.Vector3();
  for (const [far, tall] of [[6, 14], [8, 14], [10, 14], [15, 14]]) {
    const r = await area(scene(box(-5, 5, -6, 6, 0, 9), box(-11 - far, -5 - far, -6, 6, 0, tall), array(0, 0, 9)));
    const house = new THREE.Box3(new THREE.Vector3(-11 - far, 0, -6), new THREE.Vector3(-5 - far, tall, 6));
    let full = 0, n = 0;
    for (let x = -4.75; x < 5; x += 0.5) for (let z = -5.75; z < 6; z += 0.5) {
      n++;
      ray.origin.set(x, 9 + r.atM, z);
      let lost = 0;
      for (const s of suns) { ray.direction.copy(s.d); if (ray.intersectBox(house, v)) lost += s.w; }
      if (lost / all < 0.005) full++;
    }
    const want = (120 * full) / n;
    assert.ok(Math.abs(at(r, 100) - want) <= 3, `${far} m away: ${at(r, 100)} m², worked out finely ${want.toFixed(1)} m²`);
  }
});

test("an arched tin roof is one surface, as large as the sheet", async () => {
  const pos: number[] = [], P = (t: number, x: number) => [x, 8 + 10 * (Math.cos(t) - 1), 10 * Math.sin(t)];
  for (let i = 0; i < 24; i++) { const a = (i / 24 - 0.5) * 0.4 * Math.PI, b = ((i + 1) / 24 - 0.5) * 0.4 * Math.PI; pos.push(...P(a, -8), ...P(b, -8), ...P(b, 8), ...P(a, -8), ...P(b, 8), ...P(a, 8)); }
  const r = await area(scene(soup(pos, "Arch"), box(-8, 8, -5.8, 5.8, 0, 5), flushOn(-3, 0, 8.02, 0, 3), flushOn(3, 0, 8.02, 0, 3)));
  assert.deepEqual(r.surfaces.map((s) => [s.type, s.panels]), [["tin", 6]], said(r));
  near(r.totalM2, 10 * 0.4 * Math.PI * 16, 0.02, "sheet");
});

test("the viewer's small model: a material's name there may be another one's, so it names no roof on its own", async () => {
  const roofs = () => scene(boxOf(TIN, -5, 5, -6, 6, 0, 6), array(0, 0, 6, 4, 0.1, 0));
  const small = (g: THREE.Object3D) => { markMerged({ scene: g, parser: { json: { extensionsUsed: ["EXT_meshopt_compression"] } } }); return g; };
  assert.equal((await area(roofs())).surfaces[0].type, "tin");
  assert.equal((await area(small(roofs()))).surfaces[0].type, "roof", "panels lying flat, only the material says tin");
  const sloped = (m: THREE.MeshStandardMaterial) => scene(plane(-8, 8, -5, 5, 7, 5, "Sheet", m), box(-8, 8, -5, 5, 0, 4), flushOn(0, 0, 6, (Math.atan(0.2) * 180) / Math.PI));
  assert.deepEqual((await area(small(sloped(TIN)))).surfaces.map((s) => [s.type, s.by]), [["tin", "shape"]], "the shape says the same");
  assert.equal((await area(small(sloped(RCC)))).surfaces[0].type, "roof", "the shape says otherwise");
  assert.equal((await area(small(sloped(M)))).surfaces[0].type, "tin");
  const named = roofs();
  named.children[0].name = "Tin shed";
  assert.equal((await area(small(named))).surfaces[0].type, "tin", "an object keeps its own name");
});

test("a roof whose kind is not known is \"Roof\" alone and \"Other roof\" beside a known one", () => {
  const sf = (m2: number): ShadeSurface => ({ type: "rcc", by: "shape", panels: 6, at: [1, 9, 2], slopeDeg: 0, waves: false, flush: false, totalM2: m2, atM: 2, classes: SHADE_CLASSES.map((pct) => ({ pct, m2: m2 / 2 })) });
  const labels = (...types: ("rcc" | "tin" | "roof")[]) => areaByType({ rev: 1, kind: "area", surfaces: types.map((_, i) => sf(90 - i)), panels: null }, types.map((type) => ({ type }))).roofs.map((g) => g.label);
  assert.deepEqual(labels("roof"), ["Roof"]);
  assert.deepEqual(labels("rcc", "tin", "roof"), ["RCC roof", "Tin shed", "Other roof"]);
});

test("the raised plot a house stands on is no terrace of it", async () => {
  const on = (plot: number) => scene(box(-60, 60, -60, 60, -0.1, 0, "Land"), box(-15, 15, -15, 15, 0, plot, "Plot"), box(-6, 6, -5, 5, plot, plot + 6, "House"), array(0, 0, plot + 6));
  near((await area(on(2.5))).totalM2, 120, 0.02, "the roof alone");
  near((await area(on(1.6))).totalM2, 120, 0.02, "the roof alone");
  // as high as a storey it can be a wide lower part with a roof of its own
  assert.ok((await area(on(4))).totalM2 > 800);
});
