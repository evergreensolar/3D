// Pure scene layout for the procedural house: where every component sits, derived from the priced result.
// Kept free of three.js so it can be unit-tested and reused for the 2D fallback / PDF snapshot later.
// Units: metres, Y up, the front of the house (door) faces +Z, panels face south = +Z (low edge at +Z).
import type { PriceResult } from "../engine/types";

export type Vec3 = [number, number, number];

export interface PanelBox { pos: Vec3; tiltDeg: number; w: number; h: number; /** Turn about the vertical (0 = faces south / +z). */ yawDeg?: number }
/** Which way a sheet roof slopes: one slope facing S/N/E/W, or two slopes (EW: east + west, NS: north + south). */
export type RoofFacing = "S" | "N" | "E" | "W" | "EW" | "NS";
export const ROOF_FACINGS: RoofFacing[] = ["S", "N", "EW", "E", "W", "NS"];
const FACING_YAW: Record<RoofFacing, number> = { S: 0, N: 180, E: 90, W: -90, EW: 90, NS: 0 };
/** A sheet roof: slopes (yaw of the "down" side, 0 = south), pitch, eave height, the roof's size along its own axes. */
export interface SheetRoof { facing: RoofFacing; gable: boolean; yawDeg: number; pitchDeg: number; eaveY: number; rise: number; lw: number; ld: number }
export interface Leg { pos: Vec3; height: number }
export interface Anchor { target: Vec3; camera: Vec3; tag: Vec3 }
/** One steel member between two points (square GI section of `size` metres). */
export interface Member { a: Vec3; b: Vec3; size: number; kind: "leg" | "rafter" | "purlin" | "brace" | "tie" | "plate" }

/**
 * An engineered structure as one table: `tiers` panels one above the other along the slope (portrait), on the
 * same rafters, and `cols` columns east–west. Drawn for the design's full capacity, so spare places show empty.
 */
export interface TableSpec {
  cols: number;
  tiers: number;
  /** Panels installed (the rest of the design's places stay empty). */
  filled: number;
  /** Clear height of the low (front) edge above the roof, metres — the number the customer cares about. */
  front: number;
  tiltDeg: number;
  roofY: number;
  /** Table centre (x = 0) along z. */
  zc: number;
}

export interface SceneLayout {
  house: { w: number; d: number; h: number; floorH: number; storeys: number; parapet: number; sloped: boolean; roof: SheetRoof | null };
  panels: PanelBox[];
  legs: Leg[];
  /** Raised structure as a table (null: rails / flush mount on a sheet roof). */
  table: TableSpec | null;
  /** A 5′10″ person walking under (high-rise) or beside (low-rise) the structure, for scale. */
  person: { from: Vec3; to: Vec3; under: boolean } | null;
  walkways: { pos: Vec3; size: Vec3 }[];
  inverter: Vec3;
  /** Battery cabinet on the floor below the inverter (drawn only when a battery is chosen). */
  battery: Vec3;
  boxes: { acdb: Vec3; dcdb: Vec3; meter: Vec3 };
  cable: Vec3[];
  cableLabel: Vec3;
  earthPits: Vec3[];
  la: { base: Vec3; height: number; extensionM: number };
  anchors: Record<string, Anchor>;
  overview: { camera: Vec3; target: Vec3 };
}

export interface LayoutInput {
  panelCount: number;
  floors: number;
  roofType: PriceResult["roofType"];
  /** Structure option spec (heightFrontM / heightRearM); defaults to low-rise. */
  structure?: { heightFrontM?: number; heightRearM?: number };
  walkway: boolean;
  panelWp: number;
  /** Panels one above the other on one frame (1 = single tier, all panels side by side east–west). */
  tiers?: number | null;
  /** Places of the structure design (its max panels); defaults to the panel count. */
  designPanels?: number | null;
  /** Lightning-arrester mast extension, metres. */
  laExtensionM?: number;
  /** Sheet roof: which way it slopes (default south). */
  facing?: RoofFacing | null;
}

export const PANEL_W = 1.13; // portrait width (east–west)
export const PANEL_L = 2.28; // length along the slope
export const PERSON_H = 1.778; // 5′10″
const GAP = 0.02;
const DECK = 0.11; // rafter + purlin depth under the panels

/** Panels, spare places and every steel member of a table, for a given clear front height (animated by the scene). */
/** A bolted joint of the table: where the installer puts nuts and bolts (shown and toured in the 3D view). */
export interface Joint { pos: Vec3; kind: "base" | "legRafter" | "rafterPurlin" | "clamp" }

export function buildTable(t: TableSpec, front = t.front) {
  const th = (t.tiltDeg * Math.PI) / 180;
  const L = t.tiers * PANEL_L + (t.tiers - 1) * GAP;
  const D = L * Math.cos(th);
  const zFront = t.zc + D / 2, zRear = t.zc - D / 2;
  const yFront = t.roofY + front; // underside of the deck at the low edge
  const yRear = yFront + L * Math.sin(th);
  const arrayW = t.cols * (PANEL_W + GAP);
  const xL = -arrayW / 2, xR = arrayW / 2;
  const at = (s: number, lift = 0): [number, number] => [zFront - s * Math.cos(th) + lift * Math.sin(th), yFront + s * Math.sin(th) + lift * Math.cos(th)];

  const panels: PanelBox[] = [];
  const empty: PanelBox[] = [];
  // Fill column by column from the west, bottom tier first — a 2-tier frame holds panels in pairs.
  for (let c = 0; c < t.cols; c++) {
    for (let r = 0; r < t.tiers; r++) {
      const n = c * t.tiers + r;
      const [z, y] = at(r * (PANEL_L + GAP) + PANEL_L / 2, DECK + 0.02);
      const box: PanelBox = { pos: [xL + PANEL_W / 2 + c * (PANEL_W + GAP), y, z], tiltDeg: t.tiltDeg, w: PANEL_W, h: PANEL_L };
      (n < t.filled ? panels : empty).push(box);
    }
  }

  const members: Member[] = [];
  const joints: Joint[] = [];
  const frames = Math.max(2, Math.ceil(arrayW / 2.2) + 1);
  const inset = 0.25;
  const [zF, yF] = at(inset), [zR, yR] = at(L - inset);
  const high = front >= 1.8;
  const sec = high ? 0.075 : 0.06;
  for (let i = 0; i < frames; i++) {
    const x = xL + 0.15 + (i * (arrayW - 0.3)) / (frames - 1);
    members.push({ a: [x, t.roofY, zF], b: [x, yF, zF], size: sec, kind: "leg" });
    members.push({ a: [x, t.roofY, zR], b: [x, yR, zR], size: sec, kind: "leg" });
    const [z0, y0] = at(-0.05), [z1, y1] = at(L + 0.05);
    members.push({ a: [x, y0 + 0.03, z0], b: [x, y1 + 0.03, z1], size: 0.06, kind: "rafter" });
    // diagonal brace front-foot → rear leg at 60 %, and a cross tie between the legs (high-rise at head height)
    members.push({ a: [x, t.roofY + 0.05, zF], b: [x, t.roofY + (yR - t.roofY) * 0.6, zR], size: 0.04, kind: "brace" });
    if (high) members.push({ a: [x, t.roofY + PERSON_H + 0.25, zF], b: [x, t.roofY + PERSON_H + 0.25, zR], size: 0.045, kind: "tie" });
    for (const z of [zF, zR]) members.push({ a: [x - 0.12, t.roofY + 0.005, z], b: [x + 0.12, t.roofY + 0.005, z], size: 0.2, kind: "plate" });
    // anchor bolts on the base plates, and the leg-head bolts through the rafter
    for (const z of [zF, zR]) for (const dx of [-0.08, 0.08]) joints.push({ pos: [x + dx, t.roofY + 0.02, z], kind: "base" });
    joints.push({ pos: [x + 0.05, yF + 0.03, zF], kind: "legRafter" }, { pos: [x + 0.05, yR + 0.03, zR], kind: "legRafter" });
  }
  // two purlins under every tier, east–west
  for (let r = 0; r < t.tiers; r++) {
    for (const f of [0.22, 0.78]) {
      const [z, y] = at(r * (PANEL_L + GAP) + PANEL_L * f, DECK - 0.02);
      members.push({ a: [xL - 0.05, y, z], b: [xR + 0.05, y, z], size: 0.05, kind: "purlin" });
      for (let i = 0; i < frames; i++) joints.push({ pos: [xL + 0.15 + (i * (arrayW - 0.3)) / (frames - 1), y + 0.035, z + 0.03], kind: "rafterPurlin" });
      // panel clamps on the purlin: end clamps at both ends, a mid clamp between every two panels
      const [zc, yc] = at(r * (PANEL_L + GAP) + PANEL_L * f, DECK + 0.06);
      for (let c = 0; c <= t.cols; c++) joints.push({ pos: [xL + c * (PANEL_W + GAP) - (c === t.cols ? GAP : 0), yc, zc], kind: "clamp" });
    }
  }
  // east–west ties at the leg heads (and knee bracing along the rows on high-rise)
  members.push({ a: [xL, yF - 0.05, zF], b: [xR, yF - 0.05, zF], size: 0.045, kind: "tie" });
  members.push({ a: [xL, yR - 0.05, zR], b: [xR, yR - 0.05, zR], size: 0.045, kind: "tie" });
  if (high) {
    const xs = Array.from({ length: frames }, (_, i) => xL + 0.15 + (i * (arrayW - 0.3)) / (frames - 1));
    for (let i = 0; i + 1 < frames; i += 2) {
      members.push({ a: [xs[i], yF - 0.6, zF], b: [xs[i + 1], yF - 0.05, zF], size: 0.04, kind: "brace" });
      members.push({ a: [xs[i], yR - 0.6, zR], b: [xs[i + 1], yR - 0.05, zR], size: 0.04, kind: "brace" });
    }
  }
  return { panels, empty, members, joints, yFront, yRear, zFront, zRear, arrayW, L, D };
}

/** Roof area the structure stands on (frame outline in plan), metres east–west × north–south. */
export function roofFootprint(l: SceneLayout): { ewM: number; nsM: number } | null {
  if (l.table) {
    const g = buildTable(l.table);
    return { ewM: Math.round((g.arrayW + 0.1) * 10) / 10, nsM: Math.round((g.D + 0.1) * 10) / 10 };
  }
  if (!l.panels.length) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of l.panels) {
    const dz = (p.h * Math.cos((p.tiltDeg * Math.PI) / 180)) / 2;
    x0 = Math.min(x0, p.pos[0] - p.w / 2); x1 = Math.max(x1, p.pos[0] + p.w / 2);
    z0 = Math.min(z0, p.pos[2] - dz); z1 = Math.max(z1, p.pos[2] + dz);
  }
  return { ewM: Math.round((x1 - x0 + 0.1) * 10) / 10, nsM: Math.round((z1 - z0 + 0.1) * 10) / 10 };
}

export function layoutScene(i: LayoutInput): SceneLayout {
  const storeys = Math.max(1, i.floors + 1);
  const floorH = 3;
  const sloped = i.roofType === "TIN_SHED" || i.roofType === "ASBESTOS";
  const front = i.structure?.heightFrontM ?? 1;
  const rear = i.structure?.heightRearM ?? 1.5;
  const flushish = rear < 0.5;
  const h = storeys * floorH;
  let roofY = h + (sloped ? 0.6 : 0);
  let roof: SheetRoof | null = null;
  const panels: PanelBox[] = [];
  const legs: Leg[] = [];
  let table: TableSpec | null = null;
  let person: SceneLayout["person"] = null;
  let w: number, d: number, arrayW: number, x0: number, z0: number, midH: number, arrayDepth: number;
  let walkways: SceneLayout["walkways"] = [];

  if (!flushish) {
    // ---- a raised structure: one table, tiers along the slope (two panels one above the other per frame)
    const tiers = Math.max(1, Math.round(i.tiers ?? (i.panelCount > 6 ? 2 : 1)));
    const places = Math.max(i.panelCount, i.designPanels ?? i.panelCount);
    const cols = Math.max(1, Math.ceil(places / tiers));
    const tiltDeg = Math.max(8, Math.min(20, Math.round((Math.atan2(rear - front, PANEL_L * 0.9) * 180) / Math.PI)));
    const L = tiers * PANEL_L + (tiers - 1) * GAP;
    const D = L * Math.cos((tiltDeg * Math.PI) / 180);
    arrayW = cols * (PANEL_W + GAP);
    w = Math.max(8, arrayW + 3.5);
    const walkSpace = front >= 1.8 ? 0 : 1.6; // low-rise: room to walk in front of it
    d = Math.max(7, D + walkSpace + 3);
    const zc = -walkSpace / 2;
    table = { cols, tiers, filled: i.panelCount, front, tiltDeg, roofY, zc };
    const g = buildTable(table);
    panels.push(...g.panels);
    x0 = -arrayW / 2 + PANEL_W / 2;
    z0 = g.zRear + PANEL_L / 2;
    midH = (g.yFront + g.yRear) / 2 - roofY;
    arrayDepth = D;
    const span = Math.max(0.6, arrayW / 2 - 0.6);
    person = front >= 1.8
      ? { from: [-span, roofY, zc], to: [span, roofY, zc], under: true }
      : { from: [-span, roofY, g.zFront + 0.85], to: [span, roofY, g.zFront + 0.85], under: false };
    // No walkway on a slab (RCC) roof: people walk on the slab itself. A raised frame on a sheet roof: nobody
    // can step on the sheet, so the person is shown only on a walkway in front of the frame.
    if (sloped) {
      walkways = i.walkway ? [{ pos: [0, roofY + 0.04, g.zFront + 0.45], size: [arrayW, 0.05, 0.5] }] : [];
      person = i.walkway ? { from: [-span, roofY + 0.07, g.zFront + 0.45], to: [span, roofY + 0.07, g.zFront + 0.45], under: false } : null;
    }
  } else {
    // ---- rails / flush mount on a sheet roof: rows that follow the roof slope(s), laid out in the roof's own
    // frame (columns along x, rows down the slope along z) and turned to the facing
    const facing: RoofFacing = sloped ? (i.facing ?? "S") : "S";
    const gable = sloped && (facing === "EW" || facing === "NS");
    const pitchDeg = sloped ? 10 : 0;
    const tp = Math.tan((pitchDeg * Math.PI) / 180);
    const cols = i.tiers && i.tiers > 0 ? Math.max(1, Math.ceil(i.panelCount / i.tiers)) : Math.max(3, Math.min(8, Math.ceil(Math.sqrt(i.panelCount * (gable ? 1 : 2)))));
    const rows = Math.max(1, Math.ceil(i.panelCount / cols));
    const rowsA = gable ? Math.ceil(rows / 2) : rows; // rows on the first slope (gable: the rest on the other)
    const rowPitch = PANEL_L + 0.05 + (i.walkway ? 0.6 : 0);
    arrayW = cols * (PANEL_W + 0.03);
    const lw = Math.max(8, arrayW + 3);
    const ld = gable ? Math.max(7, 2 * rowsA * rowPitch + 2.5) : Math.max(7, rows * rowPitch + 2.5);
    const yawDeg = FACING_YAW[facing];
    const yaw = (yawDeg * Math.PI) / 180;
    const swap = Math.abs(Math.sin(yaw)) > 0.5;
    w = swap ? ld : lw; d = swap ? lw : ld;
    const eaveY = h + 0.1;
    const rise = sloped ? (gable ? ld / 2 : ld) * tp : 0;
    if (sloped) { roof = { facing, gable, yawDeg, pitchDeg, eaveY, rise, lw, ld }; roofY = eaveY + rise / 2; }
    midH = 0.12;
    const world = (xl: number, zl: number): [number, number] => [xl * Math.cos(yaw) + zl * Math.sin(yaw), -xl * Math.sin(yaw) + zl * Math.cos(yaw)];
    // height of the roof surface at local z (single slope: high at -z; gable: ridge at z = 0)
    const surf = (zl: number) => (sloped ? eaveY + (gable ? ld / 2 - Math.abs(zl) : ld / 2 - zl) * tp : roofY);
    // local z of row r (gable: rows from the ridge outwards, alternate faces)
    const rowZ = (r: number) => {
      if (!gable) return -((rows - 1) * rowPitch) / 2 + r * rowPitch;
      const k = r < rowsA ? r : r - rowsA, sgn = r < rowsA ? 1 : -1;
      return sgn * (0.5 + PANEL_L / 2 + k * rowPitch);
    };
    const tiltDeg = sloped ? pitchDeg : 5;
    for (let n = 0; n < i.panelCount; n++) {
      const r = Math.floor(n / cols), c = n % cols;
      const xl = -arrayW / 2 + PANEL_W / 2 + c * (PANEL_W + 0.03), zl = rowZ(r);
      const [x, z] = world(xl, zl);
      const back = gable && zl < 0; // the far slope of a gable faces the other way
      panels.push({ pos: [x, surf(zl) + midH, z], tiltDeg, w: PANEL_W, h: PANEL_L, yawDeg: yawDeg + (back ? 180 : 0) });
    }
    x0 = panels[0]?.pos[0] ?? 0;
    z0 = panels[0]?.pos[2] ?? 0;
    arrayDepth = rows * rowPitch;
    walkways = i.walkway ? Array.from({ length: rows }, (_, r) => {
      const zl = rowZ(r) + (gable && r >= rowsA ? -1 : 1) * (PANEL_L / 2 + 0.45);
      const [x, z] = world(0, zl);
      return { pos: [x, surf(zl) + 0.08, z] as Vec3, size: (swap ? [0.5, 0.05, arrayW] : [arrayW, 0.05, 0.5]) as Vec3 };
    }) : [];
    // With a walkway, a person walks along it to clean the panels; without one nobody can step on the sheet.
    if (i.walkway && walkways.length) {
      const zl = rowZ(0) + (PANEL_L / 2 + 0.45);
      const span = Math.max(0.5, arrayW / 2 - 0.4);
      const [fx, fz] = world(-span, zl), [tx, tz] = world(span, zl);
      const y = surf(zl) + 0.11;
      person = { from: [fx, y, fz], to: [tx, y, tz], under: false };
    }
  }

  const side = w / 2 + 0.06;
  const inverter: Vec3 = [side, 1.6, 0.6];
  const battery: Vec3 = [side + 0.22, 0.3, 0.6];
  const acdb: Vec3 = [side, 1.6, 1.5];
  const dcdb: Vec3 = [side, 1.6, -0.3];
  const meter: Vec3 = [-w / 4, 1.5, d / 2 + 0.06];
  // DC cable in a conduit: down from the array to the roof, along the roof to the east parapet, up its inner face,
  // over the coping (never through the wall), down the outside wall to the DCDB. A sheet roof has no parapet:
  // the conduit runs down the roof to the eave and over it.
  const parapetH = sloped ? 0 : 0.9;
  const cz = -0.3; // where the run goes down the wall (beside the DCDB)
  const ax = Math.min(arrayW / 2 + 0.15, w / 2 - 0.45);
  const floorY = h + 0.04;
  const cable: Vec3[] = roof
    ? (() => {
        const p0: Vec3 = [x0, (panels[0]?.pos[1] ?? roofY) - 0.06, z0];
        const eave: Vec3 = [w / 2 + 0.08, h + 0.12, cz];
        return [p0, [w / 2 - 0.3, Math.max(h + 0.15, p0[1] - 0.1), cz], eave, [side, h - 0.1, cz], [side, dcdb[1] + 0.25, cz], [dcdb[0], dcdb[1] + 0.21, dcdb[2]]];
      })()
    : [
        [ax, roofY + Math.max(0.3, midH - 0.1), z0], [ax, floorY, z0], [w / 2 - 0.3, floorY, z0], [w / 2 - 0.3, floorY, cz],
        [w / 2 - 0.12, floorY, cz], [w / 2 - 0.12, h + parapetH + 0.06, cz], [w / 2 + 0.12, h + parapetH + 0.06, cz],
        [side + 0.06, h + parapetH - 0.1, cz], [side + 0.06, dcdb[1] + 0.25, cz], [dcdb[0], dcdb[1] + 0.21, dcdb[2]],
      ];
  // LA on the east-north corner of the roof, so all three earth runs come down the same (east) wall
  const laBase: Vec3 = [w / 2 - 0.45, roofY, -d / 2 + 0.45];
  // pits beside the east wall: 1 = DC side (DCDB, panel frames), 2 = AC side (ACDB, inverter), 3 = lightning arrester
  const earthPits: Vec3[] = [[side + 1.1, 0, dcdb[2] - 1.0], [side + 1.1, 0, acdb[2] + 0.8], [side + 1.1, 0, laBase[2]]];
  const laExt = Math.max(0, i.laExtensionM ?? 0);
  const laH = 3 + laExt;

  const look = (target: Vec3, dist: number, dir: Vec3 = [1, 0.6, 1]): Anchor => {
    const len = Math.hypot(...dir);
    return { target, camera: [target[0] + (dir[0] / len) * dist, target[1] + (dir[1] / len) * dist, target[2] + (dir[2] / len) * dist], tag: [target[0], target[1] + 0.6, target[2]] };
  };
  const arrayCenter: Vec3 = [0, roofY + midH, table ? table.zc : 0];
  // Structure: a wide three-quarter view from the front-east, a little above the roof, so the whole frame, its
  // height above the roof and the person walking under / beside it read at once.
  const structView: Anchor = table
    ? { ...look([0, roofY + Math.max(0.9, midH * 0.6), table.zc], Math.max(10, arrayW * 0.85 + arrayDepth + 6), [0.85, 0.42, 1.25]), tag: [-arrayW / 2 - 0.3, roofY + midH + 0.9, table.zc] }
    : { ...look([x0, roofY + midH / 2, z0], 4.5, [1, 0.3, 1]), tag: [x0 - 0.6, roofY + midH + 0.3, z0 + 0.8] };
  const anchors: Record<string, Anchor> = {
    // far enough that the whole array is in the picture, with a margin for the tags
    panels: look(arrayCenter, Math.max(7, w * 0.8, arrayW * 1.1 + 2.5, arrayDepth * 1.5 + 2.5), [0.3, 1, 1]),
    structure: structView,
    walkway: walkways[0]
      ? { ...look([walkways[0].pos[0], walkways[0].pos[1] + 0.6, walkways[0].pos[2]], Math.max(10, arrayW * 1.3 + 6), [0.8, 0.8, 1.2]), tag: [walkways[0].pos[0] + Math.min(2.5, arrayW / 3), walkways[0].pos[1] + 0.9, walkways[0].pos[2] + 0.6] }
      : look([0, roofY + 0.1, z0], Math.max(9, w * 0.8), [0.5, 0.9, 1]),
    inverter: look(inverter, 3.5, [1, 0.2, 0.4]),
    battery: { ...look(battery, 3.4, [1, 0.35, 0.5]), tag: [battery[0] + 0.1, battery[1] + 0.75, battery[2] - 0.35] },
    acdb_dcdb: look(acdb, 3.2, [1, 0.2, 0.2]),
    // from outside and above the east wall: the conduit crossing the parapet and running down to the DCDB
    dc_cable: { ...look([w / 2, h - 0.4, cz], Math.max(6.5, h * 0.85), [1, 0.75, 0.55]), tag: [side + 0.2, h * 0.6, cz] },
    ac_cable: { ...look(meter, 4, [0.2, 0.3, 1]), tag: [meter[0] + 0.8, meter[1] + 0.8, meter[2]] },
    // the east wall from outside: three pits, the runs up the wall to the DCDB, ACDB and (over the parapet) the LA
    earthing: { ...look([side, Math.min(h * 0.45, 2.6), (earthPits[2][2] + earthPits[1][2]) / 2], Math.max(10, d * 1.25 + 3), [1, 0.42, 0.3]), tag: [side + 0.6, 1.0, earthPits[0][2]] },
    la: { ...look([laBase[0], laBase[1] + laH / 2, laBase[2]], 4 + laH * 0.6, [0.8, 0.4, -0.9]), tag: [laBase[0], laBase[1] + laH + 0.3, laBase[2]] },
    building: { ...look([-w / 2, h / 2, d / 2], Math.max(10, h * 1.4), [-1, 0.3, 1]), tag: [-w / 2 - 0.2, h * 0.7, d / 2] },
    hardware: { ...look([x0 + 0.5, roofY + 0.2, z0 + 0.6], 3, [1, 0.6, 1]), tag: [x0 + 1.4, roofY + 0.4, z0 + 1.4] },
    net_meter: look(meter, 3.5, [0, 0.3, 1]),
  };
  const size = Math.max(w, d, h);
  return {
    house: { w, d, h, floorH, storeys, parapet: sloped ? 0 : 0.9, sloped, roof },
    panels, legs, table, person, walkways, inverter, battery, boxes: { acdb, dcdb, meter }, cable, cableLabel: [side + 0.3, h / 2, -0.3], earthPits,
    la: { base: laBase, height: laH, extensionM: laExt }, anchors,
    // Looks down onto the roof so the panels and their hotspot tags are in view, with the whole house below.
    overview: { camera: [size * 1.2, h + size * 1.15, size * 1.45], target: [0, h * 0.72, 0] },
  };
}
