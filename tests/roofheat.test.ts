import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { buildRoofHeat, disposeHeat, roofHeatMesh, type RoofHeat } from "@/lib/scene/roofheat";
import { heatAt } from "@/lib/scene/heatmap";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";
import { siteBox } from "@/lib/design/base";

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

/** A surface given by its height, in nx × nz rectangles. */
const field = (name: string, w: number, d: number, nx: number, nz: number, y: (x: number, z: number) => number) => {
  const p: number[] = [], at = (i: number, j: number) => { const x = (i / nx - 0.5) * w, z = (j / nz - 0.5) * d; return [x, y(x, z), z]; };
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) p.push(...at(i, j), ...at(i, j + 1), ...at(i + 1, j + 1), ...at(i, j), ...at(i + 1, j + 1), ...at(i + 1, j));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
  m.name = name;
  return m;
};
const group = (...o: THREE.Object3D[]) => { const g = new THREE.Group(); g.add(...o); g.updateMatrixWorld(true); return g; };
const heights = (h: RoofHeat) => { const y = [...h.y].filter((_, k) => h.loss[k] >= 0); return [Math.min(...y), Math.max(...y)]; };
const near = (h: RoofHeat, m2: number, part = 0.06) => assert.ok(Math.abs(areaOf(h) - m2) < m2 * part, `${areaOf(h).toFixed(0)} m², not ${m2}`);

test("heat map: a wide low factory is a building, with panels in one corner and without", async () => {
  const factory = (...more: THREE.Object3D[]) => group(box("Land", 200, 0.1, 200, 0, -0.1, 0), box("Factory", 100, 7, 60, 0, 0, 0), ...more);
  for (const g of [factory(), factory(panelAt(1, -40, 8, -20), panelAt(2, -38, 8, -20))]) {
    const h = await heatOf(g);
    near(h, 6000);
    assert.deepEqual(heights(h), [7, 7]);
  }
  const size = siteBox(factory(box("Stair room", 5, 2.6, 4, -46, 7, -27))).getSize(new THREE.Vector3());
  assert.ok(Math.abs(size.x - 100) < 0.01 && Math.abs(size.z - 60) < 0.01, "the studio looks at the whole factory, not at its stair room");
  // the hall's roof is a mesh of its own, wide and flat, on its walls; the land slopes
  const hall = group(field("Terrain", 200, 200, 4, 4, (x) => 0.1 * x), box("Wall", 80, 9, 0.2, 0, -3, 20), box("Wall", 80, 9, 0.2, 0, -3, -20), field("Roof", 80, 40, 1, 2, (_, z) => 8 - Math.abs(z) / 10));
  assert.ok(Math.abs(siteBox(hall).getSize(size).x - 80) < 0.01);
});

test("heat map: a roof longer than 120 m is shown whole", async () => {
  near(await heatOf(group(box("Land", 300, 0.1, 100, 0, -0.1, 0), box("Hall", 200, 12, 30, 0, 0, 0))), 6000);
});

test("heat map: piles, a pit, a basement or land above the floor do not make the land a roof", async () => {
  const land = box("Land", 60, 0.1, 60, 0, -0.1, 0), top = panelAt(1, 0, 7, 0);
  const cases = {
    piles: [land, box("Pile", 0.4, 3, 0.4, 5, -3, 0)],
    pit: [land, box("Lift pit", 2, 2.5, 2, 3, -2.5, 3)],
    basement: [land, box("Basement", 20, 3, 20, 0, -3.1, 0)],
    "high land": [box("Land", 60, 0.1, 60, 0, 1.9, 0)],
    "20 % slope": [field("Land", 60, 60, 10, 10, (_, z) => 0.2 * z), box("Plinth", 12, 3, 10, 0, -3, 0)],
  };
  for (const [name, more] of Object.entries(cases)) for (const g of [house(...more), house(...more, top)]) {
    const h = await heatOf(g);
    assert.ok(Math.abs(areaOf(h) - 120) < 8 && heights(h)[0] === 6, `${name}: ${areaOf(h)} m² from ${heights(h)[0]} m`);
  }
});

test("heat map: land and house in one mesh, the land sloping", async () => {
  const land = field("Model", 120, 120, 12, 12, (_, z) => 0.04 * z - 2.4), b = new THREE.BoxGeometry(12, 7, 10).toNonIndexed().translate(0, 2.5, 0).getAttribute("position");
  land.geometry.setAttribute("position", new THREE.Float32BufferAttribute([...land.geometry.getAttribute("position").array, ...b.array], 3));
  land.geometry.deleteAttribute("normal");
  near(await heatOf(group(land)), 120);
});

test("heat map: profiled sheets, wavy tiles and tiles with joints are whole roofs", async () => {
  const slope = (z: number) => 5 - z * Math.tan(THREE.MathUtils.degToRad(10)), land = box("Land", 40, 0.1, 40, 0, -0.1, 0);
  const pitch = (x: number) => { const u = ((x % 0.25) + 0.25) % 0.25; return u < 0.13 ? 0 : 0.04; }; // a trapezoid sheet: pan, web, crest, web
  const flush = panelAt(1, 0, slope(0) + 0.12, 0);
  flush.rotation.x = THREE.MathUtils.degToRad(10);
  const sheet = group(land, field("Sheet", 16, 12, 16 * 20, 1, (x, z) => slope(z) + pitch(x)));
  near(await heatOf(sheet), 192);
  const h = await heatOf(group(sheet, flush));
  near(h, 192);
  assert.ok(h.at < 0.2, `flush panels: ${h.at} m`);
  const wavy = await heatOf(group(land, box("House", 12, 3, 12, 0, 0, 0), field("Tiles", 12, 12, 60, 120, (x, z) => 7 - Math.abs(x) / 2 + 0.03 * Math.abs(Math.sin((z * Math.PI) / 0.3)))));
  near(wavy, 144);
  assert.ok(heights(wavy)[0] > 3.9, "the tiles, not the ceiling under them");
  const tiles: THREE.Object3D[] = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) tiles.push(box("Tile", 0.39, 0.02, 0.39, (i - 9.5) * 0.4, 4, (j - 9.5) * 0.4));
  near(await heatOf(group(land, ...tiles)), 64);
});

test("heat map: high tables and their legs do not shade the roof, a tank under them does", async () => {
  const table = (x: number, y: number) => [panelAt(x * 10, x, y, 0), box("Leg", 0.08, y - 6, 0.08, x, 6, -1), box("Leg", 0.08, y - 6, 0.08, x, 6, 1), box("Rail", 1.1, 0.06, 0.06, x, y - 0.1, 1)];
  const all = [...table(-4, 6.6), ...table(-2.8, 6.6), ...table(-1.6, 6.6), ...table(3, 9.5), ...table(4.2, 9.5)];
  const h = await heatOf(house(...all));
  assert.ok(Math.abs(h.at - 0.6) < 0.1, `${h.at}`);
  assert.ok([...h.loss].every((v) => !(v > 0.001)), "nothing but structure on this roof");
  assert.ok(heatAt(await heatOf(house(...all, box("Tank", 1, 2.5, 1, 3.6, 6, 0))), [3.6, -0.9]).loss > 0.15);
  const high = await heatOf(house(...table(0, 11.5), ...table(1.2, 11.5)));
  assert.ok(Math.abs(high.at - 5.5) < 0.1, `${high.at}`);
});

test("heat map: a roof drawn alone, with a stair room on it", async () => {
  const roof = [box("Slab", 14, 0.15, 12, 0, -0.15, 0), box("Stair room", 4, 2.6, 4, -5, 0, -4)];
  near(await heatOf(group(...roof)), 168);
  near(await heatOf(group(...roof, panelAt(1, 5, 1, 4))), 168);
});

test("heat map: panels mostly past the edge of the roof stand on the roof", async () => {
  const h = await heatOf(house(box("Land", 40, 0.1, 40, 0, -0.1, 0), ...[-2, 0, 2].flatMap((x, i) => [panelAt(i + 1, x, 8, 5.9), panelAt(i + 4, x, 8, 8.2)])));
  near(h, 120);
  assert.ok(Math.abs(h.at - 2) < 0.1, `${h.at}`);
});

test("heat map: a crown is no roof, by its name or by its shape; a building called Palm Court is one", async () => {
  const ball = (name: string, detail: number) => { const m = new THREE.Mesh(new THREE.IcosahedronGeometry(3, detail), new THREE.MeshStandardMaterial()); m.name = name; m.position.set(-10, 7, 0); return m; };
  const land = box("Land", 40, 0.1, 40, 0, -0.1, 0);
  for (const m of [ball("Group 7", 0), ball("Group 7", 3), box("Tree top", 4, 3, 4, -10, 5, 0)]) near(await heatOf(house(land, m)), 120);
  const court = house();
  court.name = "Palm Court";
  near(await heatOf(group(land, court)), 120);
});

test("heat map: one broken point in the model does no harm", async () => {
  const bad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([NaN, 1, 1, 2, 1, 1, 1, 1, 2], 3)), new THREE.MeshStandardMaterial());
  near(await heatOf(house(bad)), 120);
});
