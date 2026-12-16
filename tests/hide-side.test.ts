// Hiding one side of a part of the uploaded model (e.g. one side of a pedestal) and finding it again.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { hideSides, sideTriangles, withoutTriangles } from "@/lib/design/hide-side";

test("one side of a box: its two triangles, and only those go", () => {
  const g = new THREE.BoxGeometry(1, 1, 1); // 12 triangles, +x side at x = 0.5
  const t = sideTriangles(g, [1, 0, 0], [0.5, 0.1, -0.2]);
  assert.equal(t.length, 2);
  const out = withoutTriangles(g, t);
  assert.equal(out.getIndex()!.count / 3, 10);
  assert.equal(out.groups.reduce((s, x) => s + x.count, 0) / 3, 10, "the material groups still cover every triangle");
  assert.equal(sideTriangles(g, [1, 0, 0], [0.3, 0, 0]).length, 0, "a plane inside the box is no side");
});

test("two pedestals in one part: only the one clicked loses its side", () => {
  const a = new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), b = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  b.translate(0, 0, 3); // same +x plane, another pedestal
  const pos = [...a.getAttribute("position").array, ...b.getAttribute("position").array];
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  assert.equal(sideTriangles(g, [1, 0, 0], [0.5, 0, 3.1]).length, 2);
  const m = new THREE.Mesh(g); m.userData.basePath = "0.1";
  const root = new THREE.Group(); root.add(m);
  assert.equal(hideSides(root, [{ path: "0.1", n: [1, 0, 0], p: [0.5, 0, 3.1] }]), 1);
  assert.equal(m.geometry.getIndex()!.count / 3, 22);
  assert.notEqual(m.geometry, g, "the loaded model's geometry is not changed");
});
