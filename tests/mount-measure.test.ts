// The mounting measured in the 3D model: panels close over any kind of sheet lie on it, panels on a structure are raised,
// and both are measured to the sheet, never to the ground below it. All scenes are made up (tests/mount-models.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";
import { measureLayout, panelHeights } from "@/lib/scene/layout";
import { panelHeights as heatHeights } from "@/lib/scene/shade-area";
import { BACKED, backedTable, MODULES, module, shed, SHEETS, sheet } from "./mount-models";

const GAPS = [-0.015, 0, 0.01, 0.02, 0.05, 0.08, 0.12, 0.2, 0.3, 0.34], RAISED = [0.5, 1, 2, 3];

function measure(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const panels = detectPanels(root), engine = new ShadingEngine(root, panels);
  return { panels, engine, l: measureLayout(panels, engine, 0), hs: panelHeights(panels, engine) };
}
function check(o: Parameters<typeof shed>[0]) {
  const id = JSON.stringify(o), { panels, engine, l, hs } = measure(shed(o)), want = Math.max(0, o.gap);
  assert.equal(panels.length, 16, id);
  assert.equal(l.mount, o.raised ? "structure" : "flush", `${id}: ${l.structureType}, heights ${hs.join(" ")}`);
  for (const h of hs) assert.ok(h !== null && Math.abs(h - want) < 0.03, `${id}: heights ${hs.join(" ")}`);
  if (o.raised) {
    assert.match(l.structureType, o.gap < 1 ? /Low-rise/ : /Elevated|Low-rise/);
    assert.ok(Math.abs(l.frontClearM! - want) < 0.05 && Math.abs(l.backClearM! - want) < 0.05, `${id}: ${l.frontClearM} ${l.backClearM}`);
  } else {
    assert.match(l.structureType, /Flush/);
    assert.deepEqual([l.frontClearM, l.backClearM, l.frontRangeM, l.backRangeM, l.heightMarks], [null, null, null, null, []], id);
  }
  return { engine, l };
}

for (const kind of SHEETS) test(`panels over a ${kind} sheet: flush close to it, raised above it`, () => {
  for (const gap of GAPS) for (const rails of [false, true]) check({ gap, slope: 10, sheet: kind, module: "frame", rails });
  for (const gap of RAISED) check({ gap, slope: 10, sheet: kind, module: "frame", raised: true });
  // panels covering the whole slope, up to its edges
  for (const gap of [0, 0.05, 0.3]) check({ gap, slope: 10, sheet: kind, module: "frame", rails: true, roof: [4.66, 4.66] });
  check({ gap: 1, slope: 10, sheet: kind, module: "frame", raised: true, roof: [4.66, 4.66] });
});

test("the same for every way a module is drawn, at 3, 10 and 20 degrees", () => {
  for (const slope of [3, 10, 20]) for (const m of MODULES) for (const kind of ["plane", "corrugated"] as const) {
    for (const gap of [0, 0.02, 0.12, 0.34]) check({ gap, slope, sheet: kind, module: m, rails: true });
    for (const gap of [0.5, 3]) check({ gap, slope, sheet: kind, module: m, raised: true });
  }
});

test("the heat map's own heights agree, also on corrugated and photographed sheets covered to the edge", async () => {
  for (const kind of ["plane", "corrugated", "tiles", "scan"] as const) for (const [gap, raised] of [[-0.015, false], [0, false], [0.05, false], [0.3, false], [1, true]] as const) {
    const { engine } = check({ gap, slope: 10, sheet: kind, module: "frame", rails: !raised, raised, roof: [4.66, 4.66] });
    const h = (await heatHeights({ engine, lat: 22.57, lng: 88.36, northOffsetDeg: 0 }))!.filter((x) => x.panels);
    assert.equal(h.length, 2, `${kind} ${gap}`); // (it never goes below 10 cm)
    for (const x of h) assert.ok(Math.abs(x.atM - Math.max(0.1, gap)) < 0.06, `${kind} ${gap}: ${x.atM}`);
  }
});

test("each direction with its own tilt and number of panels, not the average of all", () => {
  const { l } = measure(shed({ gap: 0.05, slope: 10, sheet: "plane", module: "box", west: 2 }));
  assert.deepEqual(l.directions, [{ tiltDeg: 10, azimuthDeg: 90, panels: 8 }, { tiltDeg: 10, azimuthDeg: 270, panels: 4 }]);
});

const mat = new THREE.MeshStandardMaterial();
const slab = (w: number, h: number, d: number, x: number, top: number, z: number, m: THREE.Material = mat) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, top - h / 2, z); return o; };
/** A row of panels, tilted to the south, the middle of the row at `y` above a flat roof with rooms below. */
function terrace(y: number, tilt: number, o: { x?: number; n?: number } = {}) {
  const root = new THREE.Group();
  root.add(slab(60, 0.1, 60, 0, -9, 0), slab(12, 0.15, 10, 0, 0, 0), slab(12, 0.15, 10, 0, -3, 0));
  for (let i = 0; i < (o.n ?? 4); i++) {
    const p = module("frame", `Solar Panel ${i}`), t = new THREE.Group();
    p.rotation.y = Math.PI / 2;
    t.add(p); t.rotation.x = (tilt * Math.PI) / 180; t.position.set((o.x ?? 0) + (i - 1.5) * 1.15, y, 0);
    root.add(t);
  }
  return root;
}

test("panels lying on a flat RCC roof are flush, a low tilted rack is not", () => {
  for (const y of [0, 0.035, 0.1, 0.3]) assert.equal(measure(terrace(y, 0)).l.mount, "flush", `${y}`);
  const low = measure(terrace(0.5, 15)).l; // front edge 20 cm, back edge 80 cm
  assert.equal(low.mount, "structure");
  assert.ok(Math.abs(low.frontClearM! - 0.2) < 0.03 && Math.abs(low.backClearM! - 0.8) < 0.03, `${low.frontClearM} ${low.backClearM}`);
});

test("a raised table reaching past the roof's edge is measured to the roof, not to the ground", () => {
  const { l, hs } = measure(terrace(2, 10, { x: 5.2 }));
  assert.ok(hs.every((h) => Math.abs(h! - 2) < 0.05), hs.join(" "));
  assert.ok(l.frontClearM! < 2, `${l.frontClearM}`);
});

test("a walkway or a deck under a part of a raised table does not count as its roof", () => {
  const root = terrace(2, 10);
  root.add(slab(5, 0.05, 0.6, 0, 1.5, 0), slab(5, 0.05, 0.3, 0, 1.2, 0.7));
  const { l, hs } = measure(root);
  assert.ok(hs.every((h) => Math.abs(h! - 2) < 0.05), hs.join(" "));
  assert.equal(l.mount, "structure");
});

test("a raised design with only some of its panels tagged stays raised", () => {
  const root = terrace(1.8, 0, { n: 6 });
  const all = detectPanels(root), engine = new ShadingEngine(root, all.slice(0, 3).map((p, index) => ({ ...p, index })));
  const l = measureLayout(engine.panels, engine, 0);
  assert.equal(l.mount, "structure");
  assert.ok(Math.abs(l.frontClearM! - 1.8) < 0.03);
});

test("a south table standing on an east-west shed is measured to the shed", () => {
  const root = shed({ gap: 0.05, slope: 10, sheet: "corrugated", module: "box", cols: 4, rows: 3 });
  for (const o of [...root.children]) if (o.children.length) for (const p of [...o.children]) if (p.name.startsWith("Solar Panel")) o.remove(p);
  const s = (10 * Math.PI) / 180, w = 3 * 2.3 + 1.4, x = (w / 2) * Math.cos(s), y = 4 + (w / 2) * Math.sin(s);
  for (let i = 0; i < 4; i++) { const p = module("frame", `Solar Panel ${i}`), t = new THREE.Group(); p.rotation.y = Math.PI / 2; t.add(p); t.rotation.x = (15 * Math.PI) / 180; t.position.set(x + (i - 1.5) * 1.15, y + 1, 0); root.add(t); }
  const { l, hs } = measure(root);
  assert.equal(l.mount, "structure");
  assert.ok(hs.every((h) => h! > 0.6 && h! < 1.4), hs.join(" "));
});

test("a module's body wider than its glass, or one body under a whole table, is no roof", async () => {
  for (const tilt of [0, 10, 20]) for (const y of [1.6, 2.5]) for (const kind of ["rim", "rim back", "halves", "body"] as const) for (const rim of kind.startsWith("rim") ? [0.02, 0.03, 0.04, 0.045, 0.05, 0.07, 0.1] : [0]) {
    const id = `${kind} ${rim} at ${y} m, ${tilt}°`, { panels, engine, l, hs } = measure(backedTable(kind, { y, rim, tilt }));
    assert.equal(panels.length, kind === "halves" ? 16 : 8, id);
    assert.equal(l.mount, "structure", id);
    assert.equal(l.mountUnsure, undefined, id);
    assert.ok(Math.abs((l.frontClearM! + l.backClearM!) / 2 - y) < 0.05 && hs.every((h) => h! > y - 1.3), `${id}: ${l.frontClearM} ${l.backClearM} ${hs.join(" ")}`);
    if (tilt) continue;
    const heat = (await heatHeights({ engine, lat: 22.57, lng: 88.36, northOffsetDeg: 0 }))!.filter((x) => x.panels);
    assert.ok(heat.length === 1 && Math.abs(heat[0].atM - y) < 0.06, `${id}: heat map ${heat.map((x) => x.atM)}`);
  }
  // a single one too
  assert.equal(measure(backedTable("rim", { count: 1 })).l.mount, "structure");
  // turned to any direction
  for (const turn of [0.4, 1]) for (const kind of ["rim", "body"] as const) { const root = backedTable(kind, { rim: 0.12, tilt: 5 }); root.rotation.y = turn; assert.equal(measure(root).l.mount, "structure", `${kind} turned ${turn}`); }
});

test("the same modules on a tin sheet are flush, measured to the sheet", () => {
  for (const kind of BACKED) for (const gap of [0.08, 0.15, 0.3]) for (const rim of [0.02, 0.05]) {
    const id = `${kind} ${rim} ${gap}`, { l, hs } = measure(backedTable(kind, { y: 4, rim, sheet: gap }));
    assert.equal(l.mount, "flush", id);
    if (kind !== "back") assert.ok(hs.every((h) => Math.abs(h! - gap) < 0.03) && !l.mountUnsure, `${id}: ${hs.join(" ")} ${l.mountUnsure}`);
  }
});

test("a thin surface that ends where the table ends: the model does not tell, and says so", () => {
  for (const y of [1.2, 2.5]) for (const tilt of [0, 15]) assert.equal(measure(backedTable("back", { y, tilt })).l.mountUnsure, true);
  // sheets that go on beyond the panels, on any side, leave no doubt; nor does a roof with nothing below
  for (const kind of SHEETS) for (const gap of [0, 0.05, 0.3]) assert.equal(measure(shed({ gap, slope: 10, sheet: kind, module: "frame", rails: true })).l.mountUnsure, undefined, `${kind} ${gap}`);
  assert.equal(measure(shed({ gap: 0.05, slope: 20, sheet: "box", module: "frame", roof: [4.66, 4.66] })).l.mountUnsure, undefined, "the other slope begins at the ridge");
  assert.equal(measure(terrace(0.05, 0)).l.mountUnsure, undefined);
});

test("a sheet of its own is never taken for a panel", () => {
  const root = new THREE.Group(); root.add(sheet("plane", 6, 6));
  assert.equal(measure(root).l.structureType, "No panels found");
});
