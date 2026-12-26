import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { buildRoofHeat, disposeHeat, roofHeatMesh, type RoofHeat } from "@/lib/scene/roofheat";
import { heatAt } from "@/lib/scene/heatmap";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";

const LAT = 22.6, LNG = 88.4;
const box = (name: string, w: number, h: number, d: number, x: number, y: number, z: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial());
  m.name = name; m.position.set(x, y + h / 2, z);
  return m;
};
/** A 12 × 10 m house 6 m high on the ground, with whatever stands on it. */
const house = (...more: THREE.Object3D[]) => { const g = new THREE.Group(); g.add(box("House", 12, 6, 10, 0, 0, 0), ...more); g.updateMatrixWorld(true); return g; };
const panelAt = (i: number, x: number, y: number, z: number) => box(`Solar Panel 540Wp#${i}`, 1.13, 0.035, 2.27, x, y, z);
const heatOf = async (g: THREE.Object3D, more: { at?: number; northOffsetDeg?: number } = {}) => {
  const h = await buildRoofHeat({ engine: new ShadingEngine(g, detectPanels(g)), lat: LAT, lng: LNG, maxCells: 900, ...more });
  assert.ok(h);
  return h as RoofHeat;
};
const areaOf = (h: RoofHeat) => [...h.loss].filter((v) => v >= 0).length * h.size ** 2;

test("heat map: finds the roof of a model with no outline and no panels, not the ground around it", async () => {
  const h = await heatOf(house(box("Land", 40, 0.1, 40, 0, -0.1, 0)));
  assert.ok(Math.abs(areaOf(h) - 120) < 12, `${areaOf(h)} m²`);
  assert.equal(heatAt(h, [0, 0]).loss, 0);
  assert.ok(Number.isNaN(heatAt(h, [10, 0]).loss), "the ground is not coloured");
});

test("heat map: a stair room shades the side it stands on, west of it in the morning", async () => {
  const h = await heatOf(house(box("Stair room", 3, 3, 3, 0, 6, 0)));
  const west = heatAt(h, [-2, 0]).loss, east = heatAt(h, [2, 0]).loss, north = heatAt(h, [0, -2]).loss, south = heatAt(h, [0, 2.2]).loss, far = heatAt(h, [-5.5, 4.5]).loss;
  assert.ok(west > 0.2 && east > 0.2, `west ${west}, east ${east}`);
  assert.ok(Math.abs(west - east) < 0.06, "morning and afternoon weigh the same");
  assert.ok(north > 0.3 && south < north, `north ${north}, south ${south}`); // India: the sun is mostly in the south
  assert.ok(far < 0.05, `far corner ${far}`);
  assert.equal(heatAt(h, [0, 0]).loss, 0); // the stair room's own roof
});

test("heat map: the model's own north is followed", async () => {
  const h = await heatOf(house(box("Stair room", 3, 3, 3, 0, 6, 0)), { northOffsetDeg: 90 }); // model −z points east
  assert.ok(heatAt(h, [-2, 0]).loss > heatAt(h, [2.2, 0]).loss + 0.05, "north is the model's −x here");
});

test("heat map: panels and their rails do not shade the roof, but are coloured themselves", async () => {
  const panels = [-3, -1.8, -0.6, 0.6, 1.8, 3].map((x, i) => panelAt(i + 1, x, 8, 2));
  const rail = box("Rail", 8, 0.08, 0.05, 0, 7.9, 2);
  const h = await heatOf(house(...panels, rail));
  assert.ok(Math.abs(h.at - 2) < 0.1, `at panel height: ${h.at}`);
  assert.ok(heatAt(h, [0, 2]).loss === 0 && heatAt(h, [0, 0]).loss === 0);
  assert.ok(h.panels && h.panels.loss.length >= 6 * 12 && h.panels.quads.length === h.panels.loss.length * 12);
  assert.ok(h.panels!.loss.every((v) => v < 0.02), "nothing shades the panels");
  const tank = await heatOf(house(...panels, box("Tank", 1.5, 4, 1.5, 0, 6, 4.2)));
  assert.ok(Math.max(...tank.panels!.loss) > 0.15, "the tank in front shades them");
});

test("heat map: a sloped shed is coloured on its slope, plants on the ground only near the panels", async () => {
  const shed = new THREE.Group();
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(10, 8), new THREE.MeshStandardMaterial());
  sheet.rotation.x = -Math.PI / 2 + THREE.MathUtils.degToRad(15); sheet.position.y = 5; sheet.name = "Sheet";
  shed.add(sheet, box("Land", 30, 0.1, 30, 0, -0.1, 0)); shed.updateMatrixWorld(true);
  const h = await heatOf(shed);
  const k = [...h.loss].findIndex((v) => v >= 0);
  assert.ok(Math.abs(h.gz[k] + Math.tan(THREE.MathUtils.degToRad(15))) < 0.01, `slope ${h.gz[k]}`);
  const mesh = roofHeatMesh(h);
  const top = new THREE.Box3().setFromObject(mesh);
  assert.ok(top.max.y > 5.8 && top.min.y < 4.2, "it follows the sheet");
  disposeHeat(mesh);

  const field = new THREE.Group();
  field.add(box("Land", 200, 0.1, 200, 0, -0.1, 0), panelAt(1, 0, 1, 0), panelAt(2, 1.2, 1, 0)); field.updateMatrixWorld(true);
  const f = await heatOf(field);
  assert.ok(areaOf(f) > 40 && areaOf(f) < 200, `${areaOf(f)} m² around the panels`);
});

test("heat map: stops when it is no longer wanted", async () => {
  const g = house();
  assert.equal(await buildRoofHeat({ engine: new ShadingEngine(g, []), lat: LAT, lng: LNG, cancelled: () => true }), null);
});
