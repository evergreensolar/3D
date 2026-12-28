// Made-up sheds and terraces with panels on them, for the tests of the mounting measurement (lib/scene/under-panels.ts).
// +X east, -Z north, metres.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const mat = (name: string, color = 0x999999) => Object.assign(new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide }), { name });
const M = { sheet: mat("sheet", 0x2244aa), steel: mat("steel"), alu: mat("aluminium", 0xcccccc), glass: mat("solar cell", 0x101840), back: mat("white"), ground: mat("grass", 0x558844), wall: mat("wall") };

export const SHEETS = ["plane", "box", "corrugated", "fine", "tiles", "loose tiles", "scan"] as const;
export type SheetKind = (typeof SHEETS)[number];
export const MODULES = ["box", "frame", "plane", "thick"] as const;
export type ModuleKind = (typeof MODULES)[number];

const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, name: string) => {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  o.position.set(x, y, z); o.name = name;
  return o;
};

/** A height field over w × d as a mesh of its own. */
function field(w: number, d: number, nx: number, nz: number, y: (x: number, z: number) => number, shift = 0) {
  const pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const inner = i > 0 && i < nx && j > 0 && j < nz ? shift : 0;
    const x = -w / 2 + (w * i) / nx + inner * Math.sin(i * 7.3 + j * 3.1), z = -d / 2 + (d * j) / nz + inner * Math.cos(i * 2.9 + j * 5.7);
    pos.push(x, y(x, z), z);
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + nx + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** One roof slope, w across the slope's fall (x) and d along the ridge (z), its mean surface at y = 0. */
export function sheet(kind: SheetKind, w: number, d: number): THREE.Object3D {
  const one = (g: THREE.BufferGeometry) => Object.assign(new THREE.Mesh(g, M.sheet), { name: "Roof sheet" });
  if (kind === "plane") return one(field(w, d, 1, 1, () => 0));
  if (kind === "box") return box(w, 0.005, d, 0, -0.0025, 0, M.sheet, "Roof sheet");
  // waves run down the slope: long narrow triangles, 200 mm apart and 28 mm high
  if (kind === "corrugated") return one(field(w, d, 1, Math.round(d / 0.025), (_x, z) => 0.014 * Math.sin((2 * Math.PI * z) / 0.2)));
  if (kind === "fine") return one(field(w, d, Math.round(w / 0.3), Math.round(d / 0.3), () => 0));
  // a photographed roof: uneven triangles, a centimetre up and down
  if (kind === "scan") return one(field(w, d, Math.round(w / 0.22), Math.round(d / 0.22), (x, z) => 0.01 * Math.sin(9 * x + 5 * z) * Math.cos(7 * z), 0.05));
  const g = new THREE.Group(), all: THREE.BufferGeometry[] = [];
  g.name = "Roof tiles";
  for (let x = -w / 2 + 0.2; x < w / 2; x += 0.36) for (let z = -d / 2 + 0.15; z < d / 2; z += 0.3) {
    const t = new THREE.BoxGeometry(0.4, 0.015, 0.295);
    t.rotateZ(-0.03); t.translate(x, -0.0075, z);
    if (kind === "tiles") all.push(t); else g.add(Object.assign(new THREE.Mesh(t, M.sheet), { name: `Tile ${g.children.length}` }));
  }
  if (kind === "tiles") g.add(one(mergeGeometries(all)));
  return g;
}

/** A module 2.28 × 1.13 m, long side along x, the top of its glass at y = 0. */
export function module(kind: ModuleKind, name: string) {
  const L = 2.278, B = 1.134, g = new THREE.Group();
  g.name = name;
  if (kind === "box") g.add(box(L, 0.035, B, 0, -0.0175, 0, M.glass, "panel body"));
  if (kind === "thick") g.add(box(L, 0.12, B, 0, -0.06, 0, M.glass, "panel body"));
  if (kind === "plane") g.add(Object.assign(new THREE.Mesh(field(L, B, 1, 1, () => 0), M.glass), { name: "glass" }));
  if (kind === "frame") {
    g.add(Object.assign(new THREE.Mesh(field(L - 0.02, B - 0.02, 1, 1, () => 0), M.glass), { name: "glass" }));
    const back = field(L - 0.02, B - 0.02, 1, 1, () => 0); back.translate(0, -0.006, 0);
    g.add(Object.assign(new THREE.Mesh(back, M.back), { name: "backsheet" }));
    for (const s of [-1, 1]) g.add(box(L, 0.035, 0.03, 0, -0.0165, s * (B / 2 - 0.015), M.alu, "frame"), box(0.03, 0.035, B, s * (L / 2 - 0.015), -0.0165, 0, M.alu, "frame"));
    g.add(box(0.12, 0.02, 0.08, 0.9, -0.018, 0, M.back, "junction box"));
  }
  return g;
}

/**
 * A pitched shed: slopes facing east and west over an open hall 4 m high, `gap` = the sheet to the glass (straight up from
 * the sheet), panels in one table on each slope. `rails`: mounting rails between them; `raised`: purlins, rafters, legs
 * down to the sheet and a cable tray below the panels.
 */
export function shed(o: { gap: number; slope: number; sheet: SheetKind; module: ModuleKind; rails?: boolean; raised?: boolean; cols?: number; rows?: number; west?: number; roof?: [number, number]; bare?: boolean }) {
  const root = new THREE.Group(), s = (o.slope * Math.PI) / 180, cols = o.cols ?? 4, rows = o.rows ?? 2;
  const [w, d] = o.roof ?? [rows * 2.3 + 1.4, cols * 1.15 + 1.6];
  root.add(box(80, 0.1, 80, 0, -0.05, 0, M.ground, "Ground"));
  let no = 0;
  for (const side of [1, -1]) {
    const slope = new THREE.Group();
    slope.rotation.z = -side * s;
    slope.position.set(side * (w / 2) * Math.cos(s), 4 + (w / 2) * Math.sin(s), 0);
    slope.add(sheet(o.sheet, w, d));
    const n = side > 0 ? cols : o.west ?? cols;
    for (let r = 0; r < rows; r++) for (let c = 0; c < n; c++) {
      const p = module(o.module, `Solar Panel ${++no}`);
      p.position.set((r - (rows - 1) / 2) * 2.3, o.gap, (c - (cols - 1) / 2) * 1.15);
      slope.add(p);
    }
    const len = cols * 1.15 + 0.3;
    if (o.rails) for (let r = 0; r < rows; r++) for (const e of [-0.6, 0.6]) slope.add(box(0.04, 0.04, len, (r - (rows - 1) / 2) * 2.3 + e, o.gap - 0.035 - 0.02, 0, M.alu, "rail"));
    if (o.raised) {
      for (let r = 0; r < rows; r++) for (const e of [-0.6, 0.6]) slope.add(box(0.06, 0.06, len, (r - (rows - 1) / 2) * 2.3 + e, o.gap - 0.15, 0, M.steel, "purlin"));
      for (const z of [-len / 2 + 0.3, 0, len / 2 - 0.3]) {
        slope.add(box(rows * 2.3, 0.08, 0.05, 0, o.gap - 0.22, z, M.steel, "rafter"));
        for (const x of [-rows + 0.3, rows - 0.3]) slope.add(box(0.06, o.gap - 0.22, 0.06, x, (o.gap - 0.22) / 2, z, M.steel, "leg"));
      }
      slope.add(box(0.3, 0.06, len, 0.4, o.gap - 0.3, 0, M.steel, "cable tray"));
    }
    root.add(slope);
  }
  if (!o.bare) for (const z of [-d / 2, d / 2]) root.add(box(2 * w * Math.cos(s), 4 - 0.2, 0.15, 0, 1.9, z, M.wall, "Wall"));
  root.updateMatrixWorld(true);
  return root;
}

/** Ways a module or a whole table is drawn so that its body reaches past the glass that is found. */
export const BACKED = ["rim", "rim back", "halves", "body", "back"] as const;
/**
 * 4 × 2 modules on rails, tilted 10° to the south, the middle `y` above a flat roof, the panels found by the glass alone.
 * "rim": the glass set in by `rim` on a 35 mm body; "rim back": the same on a full-size backsheet with a frame; "halves":
 * two glass pieces on one body; "body": one 35 mm body under the whole table; "back": one thin plate 35 mm under it.
 * `sheet`: a tin sheet lies this far under the glass, far wider than the table.
 */
export function backedTable(kind: (typeof BACKED)[number], o: { y?: number; rim?: number; sheet?: number; count?: number; tilt?: number } = {}) {
  const root = new THREE.Group(), t = new THREE.Group(), y = o.y ?? 2, rim = o.rim ?? 0.045, L = 2.278, B = 1.134;
  root.add(box(60, 0.1, 60, 0, -6, 0, M.ground, "Ground"), box(16, 0.15, 14, 0, -0.075, 0, M.wall, "Roof"));
  const flat = (w: number, d: number, up: number, x: number, z: number, m: THREE.Material, name: string) => { const g = field(w, d, 1, 1, () => 0); g.translate(x, up, z); t.add(Object.assign(new THREE.Mesh(g, m), { name })); };
  const table = kind === "body" || kind === "back", cols = o.count ?? 4, rows = o.count === 1 ? 1 : 2;
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
    const x = (c - (cols - 1) / 2) * 1.154, z = (r - (rows - 1) / 2) * 2.298;
    if (kind === "halves") for (const s of [-1, 1]) flat(B - 0.034, 1.11, 0.001, x, z + s * 0.565, M.glass, "glass");
    else flat(table ? B : B - 2 * rim, table ? L : L - 2 * rim, 0.001, x, z, M.glass, "glass");
    if (kind === "rim" || kind === "halves") t.add(box(B, 0.035, L, x, -0.0175, z, M.alu, "body"));
    if (kind === "rim back") {
      flat(B, L, -0.03, x, z, M.back, "back");
      for (const s of [-1, 1]) t.add(box(0.03, 0.035, L, x + s * (B / 2 - 0.015), -0.0155, z, M.alu, "frame"), box(B, 0.035, 0.03, x, -0.0155, z + s * (L / 2 - 0.015), M.alu, "frame"));
    }
  }
  const w = cols * 1.154, d = rows * 2.298;
  if (kind === "body") t.add(box(w, 0.035, d, 0, -0.0175, 0, M.steel, "table"));
  if (kind === "back") flat(w, d, -0.035, 0, 0, M.steel, "plate");
  for (let r = 0; r < rows; r++) for (const e of [-0.6, 0.6]) t.add(box(w, 0.04, 0.04, 0, -0.056, (r - (rows - 1) / 2) * 2.298 + e, M.alu, "rail"));
  if (o.sheet !== undefined) flat(w + 3, d + 3, -o.sheet, 0, 0, M.sheet, "Roof sheet");
  t.rotation.x = ((o.tilt ?? 10) * Math.PI) / 180; t.position.y = y;
  root.add(t); root.updateMatrixWorld(true);
  return root;
}

/** The model as the GLB file the portal stores. */
export async function glbOf(root: THREE.Object3D): Promise<Buffer> {
  // GLTFExporter writes through FileReader, which Node does not have
  (globalThis as { FileReader?: unknown }).FileReader ??= class {
    result: ArrayBuffer | null = null;
    onloadend: (() => void) | null = null;
    readAsArrayBuffer(b: Blob) { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); }); }
  };
  const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
  return Buffer.from((await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer);
}
