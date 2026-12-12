import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { structureBom } from "../lib/design/structureBom";

const bar = (len: number, sec: number, at: [number, number, number], rot: [number, number, number] = [0, 0, 0]) => {
  const g = new THREE.BoxGeometry(sec, len, sec); // long side along Y
  const m = new THREE.Mesh(g);
  m.rotation.set(...rot); m.position.set(...at);
  return m;
};

test("structure BOM: legs, purlins, rafters and heights are read from the model", () => {
  const root = new THREE.Group();
  // 4 legs: two 2.0 m at the front (z = +1.5), two 3.0 m at the rear (z = -1.5)
  for (const x of [-2, 2]) { root.add(bar(2, 0.06, [x, 1, 1.5])); root.add(bar(3, 0.06, [x, 1.5, -1.5])); }
  // 3 purlins of 5 m along x, 2 rafters along the slope
  for (const z of [-1.2, 0, 1.2]) root.add(bar(5, 0.04, [0, 2.5 - z / 3, z], [0, 0, Math.PI / 2]));
  const tilt = Math.atan2(1, 3);
  for (const x of [-2, 2]) root.add(bar(Math.hypot(3, 1), 0.05, [x, 2.5, 0], [Math.PI / 2 + tilt, 0, 0]));
  // two legs merged into one mesh still count as two pieces
  const a = new THREE.BoxGeometry(0.06, 2, 0.06).translate(0, 1, 1.5), b = new THREE.BoxGeometry(0.06, 2, 0.06).translate(0.5, 1, 1.5);
  const merged = new THREE.BufferGeometry();
  const pa = a.getAttribute("position").array as Float32Array, pb = b.getAttribute("position").array as Float32Array;
  merged.setAttribute("position", new THREE.BufferAttribute(new Float32Array([...pa, ...pb]), 3));
  merged.setIndex([...(a.getIndex()!.array as Uint16Array), ...Array.from(b.getIndex()!.array as Uint16Array, (i) => i + pa.length / 3)]);
  root.add(new THREE.Mesh(merged));
  // one module, tilted: front edge at 2.1 m, rear edge at 3.1 m
  const panel = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.03, 2.3));
  panel.position.set(0, 2.6, 0);
  root.add(panel);
  const tris = [0, 2.1, 1.5, 1, 2.1, 1.5, 0, 3.1, -1.5];
  const bom = structureBom(root, [{ node: panel, tris }]);
  assert.equal(bom.legs, 6);
  const by = (k: string) => bom.items.filter((i) => i.kind === k);
  assert.deepEqual(by("leg").map((i) => [i.count, i.lengthM]), [[2, 3], [4, 2]]);
  assert.deepEqual(by("purlin").map((i) => [i.count, i.lengthM, i.sectionMm]), [[3, 5, [40, 40]]]);
  assert.equal(by("rafter")[0].count, 2);
  assert.ok(Math.abs(by("rafter")[0].lengthM - 3.16) < 0.06);
  assert.equal(bom.totalM.purlin, 15);
  assert.equal(bom.heightFrontM, 2.1);
  assert.equal(bom.heightRearM, 3.1);
  assert.ok(Math.abs(bom.tiltDeg - 18.4) < 0.2);
});
