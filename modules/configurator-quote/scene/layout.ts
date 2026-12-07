// Pure scene layout for the procedural house: where every component sits, derived from the priced result.
// Kept free of three.js so it can be unit-tested and reused for the 2D fallback / PDF snapshot later.
// Units: metres, Y up, the front of the house (door) faces +Z, panels face south = +Z.
import type { PriceResult } from "../engine/types";

export type Vec3 = [number, number, number];

export interface PanelBox { pos: Vec3; tiltDeg: number; w: number; h: number }
export interface Leg { pos: Vec3; height: number }
export interface Anchor { target: Vec3; camera: Vec3; tag: Vec3 }

export interface SceneLayout {
  house: { w: number; d: number; h: number; floorH: number; storeys: number; parapet: number; sloped: boolean };
  panels: PanelBox[];
  legs: Leg[];
  walkways: { pos: Vec3; size: Vec3 }[];
  inverter: Vec3;
  boxes: { acdb: Vec3; dcdb: Vec3; meter: Vec3 };
  cable: Vec3[];
  cableLabel: Vec3;
  earthPits: Vec3[];
  la: { base: Vec3; height: number };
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
  /** Panel rows of the structure design (1 = single tier, all panels side by side east–west). */
  tiers?: number | null;
}

const PANEL_W = 1.13; // portrait width
const PANEL_L = 2.28; // length along the slope

export function layoutScene(i: LayoutInput): SceneLayout {
  const storeys = Math.max(1, i.floors + 1);
  const floorH = 3;
  const sloped = i.roofType === "TIN_SHED" || i.roofType === "ASBESTOS";
  // Rows follow the structure design when there is one; otherwise a compact block.
  const cols = i.tiers && i.tiers > 0 ? Math.max(1, Math.ceil(i.panelCount / i.tiers)) : Math.max(3, Math.min(8, Math.ceil(Math.sqrt(i.panelCount * 2))));
  const rows = Math.max(1, Math.ceil(i.panelCount / cols));
  const front = i.structure?.heightFrontM ?? 1;
  const rear = i.structure?.heightRearM ?? 1.5;
  const flushish = rear < 0.5;
  const tiltDeg = flushish ? (sloped ? 0 : 5) : Math.round((Math.atan2(rear - front, PANEL_L * 0.9) * 180) / Math.PI);
  const rowPitch = flushish ? PANEL_L + 0.05 : PANEL_L + 1.2 + (i.walkway ? 0.6 : 0);
  const w = Math.max(8, cols * (PANEL_W + 0.03) + 3);
  const d = Math.max(7, rows * rowPitch + 2.5);
  const h = storeys * floorH;
  const roofY = h + (sloped ? 0.6 : 0);
  const midH = flushish ? Math.max(0.12, (front + rear) / 2) : (front + rear) / 2;

  const panels: PanelBox[] = [];
  const legs: Leg[] = [];
  const arrayW = cols * (PANEL_W + 0.03);
  const x0 = -arrayW / 2 + PANEL_W / 2;
  const z0 = -((rows - 1) * rowPitch) / 2;
  for (let n = 0; n < i.panelCount; n++) {
    const r = Math.floor(n / cols), c = n % cols;
    const x = x0 + c * (PANEL_W + 0.03);
    const z = z0 + r * rowPitch;
    panels.push({ pos: [x, roofY + midH, z], tiltDeg, w: PANEL_W, h: PANEL_L });
    if (!flushish && c % 2 === 0) {
      legs.push({ pos: [x, roofY, z + PANEL_L * 0.42], height: front });
      legs.push({ pos: [x, roofY, z - PANEL_L * 0.42], height: rear });
    }
  }
  const walkways = i.walkway ? Array.from({ length: rows }, (_, r) => ({
    pos: [0, roofY + 0.08, z0 + r * rowPitch + PANEL_L / 2 + 0.45] as Vec3, size: [arrayW, 0.05, 0.5] as Vec3,
  })) : [];

  const side = w / 2 + 0.06;
  const inverter: Vec3 = [side, 1.6, 0.6];
  const acdb: Vec3 = [side, 1.6, 1.5];
  const dcdb: Vec3 = [side, 1.6, -0.3];
  const meter: Vec3 = [-w / 4, 1.5, d / 2 + 0.06];
  const edge: Vec3 = [arrayW / 2, roofY + midH, z0];
  const cable: Vec3[] = [edge, [side, roofY + 0.1, z0], [side, roofY + 0.1, -0.3], [side, 2.0, -0.3], [dcdb[0], dcdb[1] + 0.3, dcdb[2]]];
  const earthPits: Vec3[] = [[side + 1.2, 0, -1.5], [side + 1.2, 0, 0.8], [side + 1.2, 0, 2.6]];
  const laBase: Vec3 = [-w / 2 + 0.4, roofY, -d / 2 + 0.4];

  const look = (target: Vec3, dist: number, dir: Vec3 = [1, 0.6, 1]): Anchor => {
    const len = Math.hypot(...dir);
    return { target, camera: [target[0] + (dir[0] / len) * dist, target[1] + (dir[1] / len) * dist, target[2] + (dir[2] / len) * dist], tag: [target[0], target[1] + 0.6, target[2]] };
  };
  const arrayCenter: Vec3 = [0, roofY + midH, 0];
  const anchors: Record<string, Anchor> = {
    panels: look(arrayCenter, Math.max(7, w * 0.8), [0.3, 1, 1]),
    structure: { ...look([x0, roofY + midH / 2, z0], 4.5, [1, 0.3, 1]), tag: [x0 - 0.6, roofY + midH + 0.3, z0 + 0.8] },
    walkway: look([0, roofY + 0.1, z0 + PANEL_L / 2 + 0.45], 5, [0.4, 1, 0.8]),
    inverter: look(inverter, 3.5, [1, 0.2, 0.4]),
    acdb_dcdb: look(acdb, 3.2, [1, 0.2, 0.2]),
    dc_cable: { ...look([side, h * 0.6, -0.3], Math.max(6, h * 0.9), [1, 0.1, 0.3]), tag: [side + 0.2, h * 0.6, -0.3] },
    ac_cable: { ...look(meter, 4, [0.2, 0.3, 1]), tag: [meter[0] + 0.8, meter[1] + 0.8, meter[2]] },
    earthing: look(earthPits[1], 4, [1, 0.6, 0.6]),
    la: { ...look([laBase[0], laBase[1] + 1.5, laBase[2]], 5, [-0.6, 0.4, -1]), tag: [laBase[0], laBase[1] + 3.3, laBase[2]] },
    building: { ...look([-w / 2, h / 2, d / 2], Math.max(10, h * 1.4), [-1, 0.3, 1]), tag: [-w / 2 - 0.2, h * 0.7, d / 2] },
    hardware: { ...look([x0 + 0.5, roofY + 0.2, z0 + 0.6], 3, [1, 0.6, 1]), tag: [x0 + 1.4, roofY + 0.4, z0 + 1.4] },
    net_meter: look(meter, 3.5, [0, 0.3, 1]),
  };
  const size = Math.max(w, d, h);
  return {
    house: { w, d, h, floorH, storeys, parapet: sloped ? 0 : 0.9, sloped },
    panels, legs, walkways, inverter, boxes: { acdb, dcdb, meter }, cable, cableLabel: [side + 0.3, h / 2, -0.3], earthPits,
    la: { base: laBase, height: 3 }, anchors,
    // Looks down onto the roof so the panels and their hotspot tags are in view, with the whole house below.
    overview: { camera: [size * 1.2, h + size * 1.15, size * 1.45], target: [0, h * 0.72, 0] },
  };
}
