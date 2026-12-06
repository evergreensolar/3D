import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";
import { measureLayout } from "@/lib/scene/layout";

const mat = new THREE.MeshStandardMaterial();
function box(w: number, h: number, d: number, x: number, y: number, z: number, name = "") {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); m.name = name;
  return m;
}
/** A table of `rows` portrait panels up the slope (2.28 × 1.13 m), facing south (+z), lower edge `front` m above a flat roof at y = 0. */
function scene(front: number, tiltDeg: number, cols = 4, rows = 2, purlins = true) {
  const root = new THREE.Group();
  root.add(box(20, 0.2, 20, 0, -0.1, 0));       // roof slab, top at y = 0
  root.add(box(20, 0.2, 20, 0, -3.1, 0));       // floor below (must not be measured)
  const t = (tiltDeg * Math.PI) / 180;
  const table = new THREE.Group();
  // table frame: x across, local -z runs up the slope from the lower edge
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const p = new THREE.Group(); p.name = `Solar Panel ${r}-${c}`;
    p.add(box(1.13, 0.035, 2.28, (c - (cols - 1) / 2) * 1.15, -0.0175, -(r * 2.3 + 1.14)));
    table.add(p);
  }
  if (purlins) for (const zz of [-0.4, -2.0, -2.7, -4.2]) table.add(box(cols * 1.15, 0.06, 0.06, 0, -0.08, zz)); // rails under the panels
  table.rotation.x = t; // lift the back (−z) edge
  table.position.set(0, front, 3);
  root.add(table);
  // legs
  root.add(box(0.05, front, 0.05, 0, front / 2, 3 - 0.3));
  return root;
}

function run(root: THREE.Object3D) {
  const panels = detectPanels(root);
  const engine = new ShadingEngine(root, panels);
  return measureLayout(panels, engine, 0);
}

test("raised structure: front and back heights of the table", () => {
  const l = run(scene(1.5, 15));
  assert.equal(l.panelCount, 8);
  assert.equal(l.mount, "structure");
  assert.equal(l.tables, 1);
  const rise = 2 * 2.3 * Math.sin((15 * Math.PI) / 180) - 0.02;
  assert.ok(Math.abs(l.frontClearM! - 1.5) < 0.06, `front ${l.frontClearM}`);
  assert.ok(Math.abs(l.backClearM! - (1.5 + rise)) < 0.08, `back ${l.backClearM} vs ${1.5 + rise}`);
  assert.equal(l.heightMarks!.length, 2);
});

test("flush / tin-shed mounting: no front/back heights", () => {
  const l = run(scene(0.12, 3, 4, 1, false));
  assert.equal(l.mount, "flush");
  assert.equal(l.frontClearM, null);
  assert.match(l.structureType, /tin shed/);
  assert.equal(l.heightMarks!.length, 0);
});
