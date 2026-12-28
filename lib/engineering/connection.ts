// Connection diagram of the on-grid plant (Evergreen Solar house style): solar panels → DCDB → inverter → ACDB →
// generation meter → MCB → AC busbar box (home load) ← main switch ← consumption (net) meter ← DISCOM.
// Pictorial, with this project's equipment, ratings and cables on it. Built from plain shapes so the same
// drawing renders as SVG on screen and with pdfkit in the report (no SVG library needed in the PDF).
import type { EngineeringDesign, EngineeringResult } from "./types";
import { BATTERY_CHEM_LABEL } from "./types";
import { allStringsText, breakerOf, earthSize, siteWords, stringLengths } from "./ratings";

export type Shape =
  | { t: "rect"; x: number; y: number; w: number; h: number; r?: number; fill?: string; stroke?: string; sw?: number }
  | { t: "circle"; cx: number; cy: number; r: number; fill?: string; stroke?: string; sw?: number }
  | { t: "path"; d: string; fill?: string; stroke?: string; sw?: number }
  | { t: "text"; x: number; y: number; text: string; size: number; bold?: boolean; fill?: string; anchor?: "start" | "middle" | "end" };

export interface Diagram { w: number; h: number; shapes: Shape[] }

const GREEN = "#14532d", CREAM = "#fef3c7", INK = "#0f1e45", MUTED = "#475569", RED = "#dc2626", BLACK = "#111827";

export interface ConnectionOpts { code?: string; customer?: string; discom?: string; unitsYear?: number | null }

/** DISCOM name from the location (West Bengal: WBSEDCL / CESC), else generic. */
export function discomFor(lat: number, lng: number) {
  return lat > 21.4 && lat < 27.4 && lng > 85.8 && lng < 89.95 ? "WBSEDCL / CESC" : "DISCOM";
}

export function buildConnection(d: EngineeringDesign, r: EngineeringResult, o: ConnectionOpts = {}): Diagram {
  const S: Shape[] = [];
  const WIRES: Shape[] = []; // drawn first, under the devices and labels
  const rect = (x: number, y: number, w: number, h: number, fill?: string, stroke?: string, rr = 0, sw = 1.5) => S.push({ t: "rect", x, y, w, h, r: rr, fill, stroke, sw });
  const text = (x: number, y: number, t: string, size = 12, extra: Partial<Extract<Shape, { t: "text" }>> = {}) => S.push({ t: "text", x, y, text: t, size, fill: INK, ...extra });
  const path = (dd: string, stroke?: string, sw = 1.5, fill?: string) => S.push({ t: "path", d: dd, stroke, sw, fill });
  const circle = (cx: number, cy: number, rr: number, fill?: string, stroke?: string, sw = 1.5) => S.push({ t: "circle", cx, cy, r: rr, fill, stroke, sw });

  const inv = d.inverter, ph1 = inv.phase === 1;
  const used = r.mppts.filter((m) => m.strings > 0);
  const br = breakerOf(r.protection.acMcb), brMain = r.protection.acMain ? breakerOf(r.protection.acMain) : br;
  // the ACDB holds one breaker for each inverter; the breaker after the generation meter carries them all
  const acdb = `${brMain !== br ? `${d.inverterCount} × ` : ""}${br.kind} ${br.a} A`;
  const residual = /RCCB/.test(r.protection.rccb) ? "RCCB" : "Earth-leakage relay";
  const poles = ph1 ? "2P" : "4P";
  const listStrings = (x: string) => allStringsText(d, used, x, r.oldRatings);
  const words = siteWords(inv, r);
  // many strings do not fit on one line of the drawing: how many there are and how long they are
  const stringsLine = (x: string, max: number) => {
    const all = listStrings(x);
    if (r.rules !== undefined || all.length <= max) return all;
    const lens = used.flatMap((m) => stringLengths(d, m)), lo = Math.min(...lens), hi = Math.max(...lens);
    return `${lens.length} strings of ${lo === hi ? lo : `${lo}–${hi}`} panels`;
  };
  const isoA = r.protection.dcIsolator.match(/isolator (\d+) A/)?.[1] ?? "";
  const spdDcV = r.protection.dcSpd.match(/use (\d+) V/)?.[1] ?? "1000";
  // hybrid / off-grid with a battery: a battery & backup row at the bottom (an on-grid drawing is unchanged)
  const bat = r.battery && d.battery ? { res: r.battery, des: d.battery } : null;
  const offGrid = !!bat && d.systemType === "OFF_GRID";
  const H = bat ? 1190 : 900;

  // ---------------------------------------------------------------- title band
  rect(0, 0, 1400, H, "#ffffff");
  path("M20 18 H900 L870 72 H20 Z", undefined, 0, GREEN);
  text(40, 55, "EverGreen Solar", 30, { bold: true, fill: "#ffffff" });
  text(330, 53, !bat ? "ON-GRID SOLAR POWER PLANT · CONNECTION DIAGRAM" : offGrid ? "OFF-GRID SOLAR + BATTERY · CONNECTION DIAGRAM" : "HYBRID SOLAR + BATTERY · CONNECTION DIAGRAM", 17, { bold: true, fill: "#facc15" });
  text(1380, 40, o.code ? `${o.code}${o.customer ? ` · ${o.customer}` : ""}` : "", 13, { bold: true, anchor: "end" });
  text(1380, 60, `${r.dcKwp.toFixed(2)} kWp DC · ${r.acKw} kW AC · ${ph1 ? "single" : "three"} phase`, 12, { anchor: "end", fill: MUTED });

  const pill = (cx: number, y: number, w: number, label: string, sub?: string) => {
    rect(cx - w / 2, y, w, 30, GREEN, "#166534", 15, 1);
    text(cx, y + (sub ? 14 : 20), label, sub ? 10.5 : 12.5, { bold: true, fill: CREAM, anchor: "middle" });
    if (sub) text(cx, y + 25, sub, 8.5, { fill: CREAM, anchor: "middle" });
  };
  const caption = (cx: number, y: number, lines: string[]) => {
    const w = Math.max(...lines.map((l) => l.length)) * 5.9 + 14;
    rect(cx - w / 2, y - 13, w, lines.length * 14 + 6, "#ffffff", undefined, 6, 0);
    lines.forEach((l, i) => text(cx, y + i * 14, l, i ? 10 : 10.5, { anchor: "middle", fill: i ? MUTED : INK, bold: !i }));
  };

  // wires: red (+ / line) and black (− / neutral) side by side; black runs `side` px to the right of the direction of travel
  const wire = (pts: [number, number][], side: number) => {
    const off = offsetPolyline(pts, side);
    WIRES.push({ t: "path", d: toD(pts), stroke: RED, sw: 3.2 }, { t: "path", d: toD(off), stroke: BLACK, sw: 3.2 });
  };
  const tag = (x: number, y: number, t: string, anchor: "start" | "middle" | "end" = "start") => {
    const w = t.length * 5.6 + 12;
    const x0 = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
    rect(x0, y - 11, w, 16, "#ffffff", "#cbd5e1", 8, 0.8);
    text(x0 + w / 2, y + 1, t, 9.5, { anchor: "middle", fill: MUTED });
  };

  // ---------------------------------------------------------------- row 1: panels, DCDB, inverter, ACDB
  const Y1 = 150;
  pill(180, 100, 170, "SOLAR PANELS");
  pill(470, 100, 150, "DCDB BOX");
  pill(705, 100, 150, !bat ? "INVERTER" : d.inverter.topology === "off-grid-pcu" ? "SOLAR PCU" : "HYBRID INVERTER");
  pill(940, 100, 150, "ACDB BOX");

  // solar array: 2 × 4 tilted panels
  for (let row = 0; row < 2; row++) for (let c = 0; c < 4; c++) {
    const x = 62 + c * 56 + row * 22, y = Y1 + 18 + row * 46;
    path(`M${x} ${y + 40} L${x + 14} ${y} L${x + 66} ${y} L${x + 52} ${y + 40} Z`, "#1e3a8a", 1.2, "#1d4ed8");
    path(`M${x + 7} ${y + 20} L${x + 59} ${y + 20} M${x + 31} ${y} L${x + 24} ${y + 40}`, "#93c5fd", 0.6);
  }
  path(`M84 ${Y1 + 104} V${Y1 + 140} M150 ${Y1 + 104} V${Y1 + 140} M216 ${Y1 + 104} V${Y1 + 140} M282 ${Y1 + 104} V${Y1 + 140}`, "#94a3b8", 3);
  path(`M70 ${Y1 + 140} H300`, "#94a3b8", 3);
  caption(180, Y1 + 160, [`${r.panelsUsed} × ${d.module.wp} Wp · ${r.dcKwp.toFixed(2)} kWp`, `${d.module.make}`.slice(0, 32), `${stringsLine("×", 34)} on ${used.length} MPPT`]);

  // enclosure helper (grey box, clear cover, yellow name plate)
  const enclosure = (x: number, y: number, w: number, h: number, name: string) => {
    rect(x, y, w, h, "#e2e8f0", "#64748b", 8, 1.5);
    rect(x + 8, y + 8, w - 16, h - 36, "#f8fafc", "#cbd5e1", 4, 1);
    [[x + 4, y + 4], [x + w - 4, y + 4], [x + 4, y + h - 4], [x + w - 4, y + h - 4]].forEach(([cx, cy]) => circle(cx, cy, 2.5, "#94a3b8"));
    rect(x + w / 2 - 34, y + h - 24, 68, 16, "#facc15", "#a16207", 3, 0.8);
    text(x + w / 2, y + h - 12, name, 10, { bold: true, anchor: "middle" });
  };
  const breaker = (x: number, y: number, n: number, body = "#ffffff", lever = BLACK) => {
    for (let i = 0; i < n; i++) {
      rect(x + i * 15, y, 15, 46, body, "#64748b", 2, 1);
      rect(x + i * 15 + 4, y + 16, 7, 12, lever, undefined, 1, 0);
    }
  };
  const spd = (x: number, y: number, n: number) => { for (let i = 0; i < n; i++) { rect(x + i * 13, y, 13, 46, "#16a34a", "#14532d", 2, 1); rect(x + i * 13 + 3, y + 6, 7, 7, "#bbf7d0", undefined, 1, 0); } };

  // DCDB
  enclosure(400, Y1, 140, 150, "DCDB");
  breaker(414, Y1 + 30, 2, "#ffffff", RED);
  if (r.protection.fuses) { rect(450, Y1 + 30, 12, 46, "#fde68a", "#a16207", 2, 1); }
  spd(474, Y1 + 30, 3);
  caption(470, Y1 + 175, [`Isolator ${isoA} A DC${used.length > 1 ? ` × ${used.length}` : ""}`, `SPD Type II ${spdDcV} V DC`, r.protection.fuses ? `String fuses ${used.find((m) => m.fuseA)?.fuseA ?? ""} A gPV` : "IP65"]);

  // inverter
  rect(625, Y1 - 2, 160, 140, "#ffffff", "#94a3b8", 12, 1.5);
  rect(625, Y1 + 120, 160, 18, "#f1f5f9", "#94a3b8", 0, 1);
  circle(705, Y1 + 42, 20, "#fef9c3", "#facc15", 2);
  text(705, Y1 + 47, "EG", 13, { bold: true, anchor: "middle", fill: GREEN });
  rect(680, Y1 + 76, 50, 18, "#1f2937", "#111827", 3, 1);
  text(705, Y1 + 89, `${inv.acKw} kW`, 9.5, { anchor: "middle", fill: "#86efac", bold: true });
  caption(705, Y1 + 175, [`${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${inv.make}`, `${inv.model}`.slice(0, 30), `${inv.acKw} kW · ${ph1 ? "1-ph" : "3-ph"} · ${inv.mpptCount} MPPT`]);

  // ACDB
  enclosure(870, Y1, 140, 150, "ACDB");
  breaker(882, Y1 + 30, ph1 ? 2 : 4);
  rect(ph1 ? 916 : 946, Y1 + 30, ph1 ? 30 : 22, 46, "#e5e7eb", "#64748b", 2, 1);
  text(ph1 ? 931 : 957, Y1 + 58, "RC", 8, { anchor: "middle", bold: true });
  spd(ph1 ? 952 : 972, Y1 + 30, ph1 ? 2 : 2);
  caption(940, Y1 + 175, [`${acdb} ${poles}`, `${residual} · SPD Type II ${ph1 ? "1P+N" : "3P+N"}`, "IP65"]);

  // row-1 wires
  wire([[250, Y1 + 140], [250, Y1 + 230], [430, Y1 + 230], [430, Y1 + 150]], 7);
  tag(340, Y1 + 252, `${r.cables[0].mm2} mm² Cu DC (red +, black −) · ${d.dcRunM} m`, "middle");
  wire([[515, Y1 + 150], [515, Y1 + 230], [655, Y1 + 230], [655, Y1 + 138]], 7);
  wire([[760, Y1 + 138], [760, Y1 + 230], [900, Y1 + 230], [900, Y1 + 150]], 7);
  tag(830, Y1 + 248, `${r.cables[1].spec.split(",")[0]} · ${d.acRunM} m`.replace(" XLPE armoured", " armoured").replace(" PVC", ""), "middle");

  // ---------------------------------------------------------------- system card (right)
  rect(1060, 92, 320, bat ? 340 : 330, "#f0fdf4", "#86efac", 14, 1.2);
  text(1080, 120, "THIS SYSTEM", 13, { bold: true, fill: GREEN });
  const rows: [string, string][] = [
    ["Size", `${r.dcKwp.toFixed(2)} kWp DC / ${r.acKw} kW AC`],
    ["Panels", `${r.panelsUsed} × ${d.module.wp} Wp ${d.module.dcr ? "DCR" : "non-DCR"}`],
    ["Strings", stringsLine(" × ", 34)],
    ["Inverter", `${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${inv.make} ${inv.acKw} kW ${ph1 ? "1-ph" : "3-ph"}`],
    ["DC cable", `${r.cables[0].mm2} mm² Cu solar`],
    ["AC cable", r.cables[1].spec.split(",")[0].replace(" XLPE armoured", " armoured").replace(" PVC", "")],
    ["DCDB", `Isolator ${isoA} A · SPD ${spdDcV} V`],
    ["ACDB", `${acdb} ${poles} · ${residual === "RCCB" ? "RCCB" : "ELR"} · SPD`],
    ["Earthing", `3 pits · ${r.cables[2].spec.split(" ")[0] === "19" ? "GI strip" : `${r.cables[2].mm2}${!r.oldRatings && r.cables[3].mm2 !== r.cables[2].mm2 ? ` / ${earthSize(r.cables[3])}` : " mm²"} Cu`}`],
    ...(o.unitsYear ? [["Generation", `≈ ${o.unitsYear.toLocaleString("en-IN")} units / year`] as [string, string]] : []),
    ...(bat ? [
      ["Battery", `${bat.res.nomKwh.toFixed(2)} kWh ${bat.des.spec.chem === "LFP" ? "LFP" : "lead-acid"} · ${bat.des.series}×${bat.des.parallel}`] as [string, string],
      ["Backup", `${bat.res.backupHoursGuaranteed.toFixed(1)}–${bat.res.backupHoursFull.toFixed(1)} h at ${bat.res.backup.criticalKw.toFixed(1)} kW`] as [string, string],
    ] : []),
  ];
  const rowH = rows.length > 10 ? 24 : 26;
  rows.forEach(([k, v], i) => {
    const y = 148 + i * rowH;
    text(1080, y, k, 10.5, { fill: MUTED });
    text(1160, y, v.length > 34 ? `${v.slice(0, 33)}…` : v, 10.5, { bold: true });
    if (i < rows.length - 1) path(`M1080 ${y + 9} H1362`, "#dcfce7", 1);
  });

  // ---------------------------------------------------------------- row 2: meters, switches, busbar
  const Y2 = 520;
  pill(140, 440, 190, "CONSUMPTION METER", "(Bi-directional / net)");
  pill(375, 440, 150, "MAIN SWITCH");
  pill(640, 440, 190, "AC BUSBAR BOX");
  pill(890, 440, 110, brMain.kind);
  pill(1100, 440, 190, "GENERATION METER");

  const meter = (x: number, y: number) => {
    rect(x, y, 150, 150, "#e2e8f0", "#64748b", 10, 1.5);
    rect(x + 16, y + 14, 118, 34, "#bbf7d0", "#15803d", 4, 1.2);
    text(x + 75, y + 37, "8 8 8 8 8 8", 13, { anchor: "middle", bold: true, fill: "#14532d" });
    circle(x + 118, y + 72, 9, "#ffffff", "#94a3b8");
    rect(x + 16, y + 64, 70, 6, "#94a3b8", undefined, 2, 0);
    rect(x, y + 104, 150, 46, "#1e40af", "#1e3a8a", 10, 1.5);
    text(x + 40, y + 132, "Input", 10, { anchor: "middle", fill: "#ffffff", bold: true });
    text(x + 110, y + 132, "Output", 10, { anchor: "middle", fill: "#ffffff", bold: true });
  };
  // consumption (net) meter
  meter(65, Y2);
  caption(140, Y2 + 175, offGrid ? ["No net meter (off-grid)", "not connected to a grid"] : ["Net meter (import / export)", `${ph1 ? "1-phase" : "3-phase"} · by the DISCOM`]);
  // main switch
  rect(320, Y2 + 10, 110, 140, "#cbd5e1", "#64748b", 8, 1.5);
  rect(332, Y2 + 24, 86, 110, "#e2e8f0", "#94a3b8", 6, 1);
  path(`M430 ${Y2 + 70} h14 v26 h-14`, "#334155", 4);
  caption(375, Y2 + 175, ["Main switch", "Existing (building)"]);
  // AC busbar box
  rect(530, Y2, 220, 150, "#ffffff", "#94a3b8", 8, 1.5);
  path(`M690 ${Y2 + 18} l20 34 h-40 z`, "#111827", 1.5, "#ffffff");
  text(690, Y2 + 47, "!", 14, { bold: true, anchor: "middle" });
  circle(580, Y2 + 36, 18, "#fef9c3", "#facc15", 2);
  text(580, Y2 + 41, "EG", 11, { bold: true, anchor: "middle", fill: GREEN });
  rect(610, Y2 + 84, 100, 34, "#1f2937", undefined, 3, 0);
  text(660, Y2 + 98, "BUS BAR CHAMBER", 8, { anchor: "middle", fill: "#ffffff", bold: true });
  text(660, Y2 + 111, `${ph1 ? "230" : "415"} V · ${Math.max(32, brMain.a)} A`, 8, { anchor: "middle", fill: "#ffffff" });
  caption(640, Y2 + 175, ["AC busbar box", `Solar meets the ${words.supply} here`]);
  // MCB
  breaker(ph1 ? 875 : 860, Y2 + 30, ph1 ? 2 : 4);
  rect(ph1 ? 870 : 855, Y2 + 20, ph1 ? 40 : 70, 70, undefined, "#94a3b8", 4, 1);
  caption(890, Y2 + 175, [`${brMain.kind} ${brMain.a} A ${poles}`, "Solar isolation"]);
  // generation meter
  meter(1025, Y2);
  caption(1100, Y2 + 175, ["Generation (solar) meter", `${ph1 ? "1-phase" : "3-phase"}`]);

  // ACDB → generation meter input (left terminal), in the gap before the system card
  wire([[985, Y1 + 150], [985, Y1 + 205], [1036, Y1 + 205], [1036, 495], [1065, 495], [1065, Y2]], -7);
  // generation meter output (bottom) → MCB (bottom)
  wire([[1140, Y2 + 150], [1140, Y2 + 222], [895, Y2 + 222], [895, Y2 + 90]], 7);
  // MCB (top) → busbar (top)
  wire([[880, Y2 + 20], [880, 495], [720, 495], [720, Y2]], 7);
  // busbar ↔ main switch ↔ consumption meter
  wire([[560, Y2], [560, 495], [405, 495], [405, Y2 + 10]], 7);
  wire([[345, Y2 + 10], [345, 495], [180, 495], [180, Y2]], 7);
  // consumption meter ↔ grid
  wire([[100, Y2 + 150], [100, Y2 + 230]], 7);
  // busbar → home load
  wire([[620, Y2 + 150], [620, Y2 + 228]], 7);

  // DISCOM
  if (offGrid) {
    circle(105, Y2 + 290, 58, "#f1f5f9", "#cbd5e1", 2);
    text(105, Y2 + 287, "NO GRID", 15, { bold: true, anchor: "middle", fill: MUTED });
    text(105, Y2 + 304, "off-grid system", 10, { anchor: "middle", fill: MUTED });
  } else {
    circle(105, Y2 + 290, 58, "#eff6ff", "#93c5fd", 2);
    text(105, Y2 + 283, (o.discom ?? "DISCOM").split(" / ")[0], 15, { bold: true, anchor: "middle", fill: "#1e3a8a" });
    text(105, Y2 + 301, o.discom?.includes("/") ? `/ ${o.discom.split(" / ")[1]} · grid` : "LT grid", 10, { anchor: "middle", fill: "#1e3a8a" });
  }

  // home load
  rect(470, Y2 + 228, 340, 140, "#ffffff", INK, 16, 2);
  pill(640, Y2 + 213, words.load.length * 9 + 39, words.load.toUpperCase());
  // bulb
  circle(530, Y2 + 296, 18, "#fde68a", "#ca8a04");
  rect(522, Y2 + 312, 16, 12, "#94a3b8", undefined, 2, 0);
  // fridge
  rect(585, Y2 + 268, 38, 74, "#6b21a8", "#3b0764", 4, 1);
  path(`M585 ${Y2 + 294} H623 M617 ${Y2 + 276} v10 M617 ${Y2 + 302} v14`, "#e9d5ff", 1.5);
  // fan
  circle(690, Y2 + 300, 6, "#78350f");
  path(`M690 ${Y2 + 300} l-44 10 l2 -8 z M690 ${Y2 + 300} l40 18 l-6 6 z M690 ${Y2 + 300} l6 -40 l6 4 z`, "#78350f", 1, "#b45309");
  // TV / computer
  rect(738, Y2 + 272, 54, 38, "#1e293b", "#0f172a", 3, 1);
  rect(742, Y2 + 276, 46, 30, "#7c3aed", undefined, 2, 0);
  path(`M765 ${Y2 + 310} v12 M752 ${Y2 + 322} h26`, "#0f172a", 3);

  // legend & notes
  rect(1040, 768, 340, 116, "#f8fafc", "#e2e8f0", 12, 1);
  path("M1058 790 H1092", RED, 3.2); text(1100, 794, "Red: DC + / AC line (R, Y, B)", 10.5);
  path("M1058 810 H1092", BLACK, 3.2); text(1100, 814, "Black: DC − / AC neutral", 10.5);
  text(1058, 836, "Earthing: 3 separate pits (DC, AC, LA) — see SLD.", 10, { fill: MUTED });
  text(1058, 852, "Switch OFF: AC side first, then DC.", 10, { fill: MUTED, bold: true });
  text(1058, 868, "Indicative; ratings as per this design.", 10, { fill: MUTED });
  if (bat) batteryRow(bat.res, bat.des, { rect, text, path, circle, pill, caption, wire, tag, enclosure, breaker, grid: !offGrid, inDb: words.inDb, switchMs: d.inverter.backup?.switchMs ?? null, port: d.inverter.backup?.port ?? null });
  return { w: 1400, h: H, shapes: [S[0], ...WIRES, ...S.slice(1)] };
}

type Draw = {
  rect: (x: number, y: number, w: number, h: number, fill?: string, stroke?: string, rr?: number, sw?: number) => void;
  text: (x: number, y: number, t: string, size?: number, extra?: Partial<Extract<Shape, { t: "text" }>>) => void;
  path: (dd: string, stroke?: string, sw?: number, fill?: string) => void;
  circle: (cx: number, cy: number, rr: number, fill?: string, stroke?: string, sw?: number) => void;
  pill: (cx: number, y: number, w: number, label: string, sub?: string) => void;
  caption: (cx: number, y: number, lines: string[]) => void;
  wire: (pts: [number, number][], side: number) => void;
  tag: (x: number, y: number, t: string, anchor?: "start" | "middle" | "end") => void;
  enclosure: (x: number, y: number, w: number, h: number, name: string) => void;
  breaker: (x: number, y: number, n: number, body?: string, lever?: string) => void;
  grid: boolean; inDb: string; switchMs: number | null; port: string | null;
};

const ORANGE = "#ea580c";

/**
 * Battery & backup row of a hybrid / off-grid plant (y 900–1170): numbered markers 1 and 2 continue the cables from the
 * inverter's battery and backup ports above; battery DC breaker → battery cabinet; backup (EPS) DB → bypass changeover →
 * critical loads.
 */
function batteryRow(B: NonNullable<EngineeringResult["battery"]>, des: NonNullable<EngineeringDesign["battery"]>, g: Draw) {
  const { rect, text, path, circle, pill, caption, wire, tag } = g;
  const spec = des.spec;
  const marker = (cx: number, cy: number, n: string) => { circle(cx, cy, 12, ORANGE, "#9a3412", 1); text(cx, cy + 5, n, 13, { bold: true, anchor: "middle", fill: "#ffffff" }); };
  // stubs from the inverter (row 1) to markers 1 (battery port, left) and 2 (backup port, right)
  const Y1 = 150;
  wire([[625, Y1 + 46], [600, Y1 + 46]], 7); marker(586, Y1 + 50, "1");
  wire([[785, Y1 + 46], [810, Y1 + 46]], -7); marker(824, Y1 + 50, "2");
  text(586, Y1 + 76, "battery", 9, { anchor: "middle", fill: ORANGE, bold: true });
  text(824, Y1 + 76, "backup", 9, { anchor: "middle", fill: ORANGE, bold: true });

  const Y = 975; // middle of the row's devices
  path("M20 905 H1380", "#e2e8f0", 1.5);
  text(20, 928, "BATTERY & BACKUP", 13, { bold: true, fill: GREEN });
  // 1 → DC breaker → battery cabinet
  marker(50, Y + 20, "1");
  const breakerA = B.breaker.match(/(\d+) A/)?.[1] ?? "";
  wire([[62, Y + 16], [100, Y + 16]], 7);
  rect(100, Y - 10, 34, 60, "#ffffff", "#64748b", 4, 1.2);
  rect(110, Y + 6, 14, 16, ORANGE, undefined, 2, 0);
  text(117, Y + 44, "DC", 8, { anchor: "middle", bold: true });
  wire([[134, Y + 16], [175, Y + 16]], 7);
  pill(245, 918, 170, "BATTERY");
  rect(175, Y - 15, 140, 130, "#334155", "#0f172a", 10, 1.5);
  const n = Math.max(1, Math.min(4, des.series * des.parallel));
  for (let i = 0; i < n; i++) {
    const y = Y - 5 + i * (110 / n);
    rect(185, y, 120, 110 / n - 6, "#e2e8f0", "#94a3b8", 4, 1);
    circle(200, y + (110 / n - 6) / 2, 3.5, "#22c55e");
    text(250, y + (110 / n - 6) / 2 + 4, spec.chem === "LFP" ? "LFP" : "Pb-acid", 9, { anchor: "middle", bold: true, fill: INK });
  }
  const comm = spec.bms ? spec.bmsComm.filter((c) => c !== "NONE") : [];
  caption(245, Y + 140, [
    `${B.nomKwh.toFixed(2)} kWh ${BATTERY_CHEM_LABEL[spec.chem]}`,
    `${des.series}×${des.parallel} × ${spec.nomV} V ${spec.ah} Ah${comm.length ? ` · BMS ${comm.join("/")}` : ""}`,
    `${breakerA} A DC breaker · ${B.cable.mm2} mm² · ${des.runM} m`,
  ]);

  // 2 → backup DB → changeover → critical loads
  const eps = B.eps;
  if (eps) {
    marker(420, Y + 20, "2");
    wire([[432, Y + 16], [480, Y + 16]], 7);
    pill(550, 918, 170, "BACKUP DB (EPS)");
    g.enclosure(480, Y - 15, 140, 130, "EPS DB");
    g.breaker(494, Y + 15, 2);
    rect(526, Y + 15, 30, 46, "#e5e7eb", "#64748b", 2, 1);
    text(541, Y + 43, "RC", 8, { anchor: "middle", bold: true });
    caption(550, Y + 140, [`${eps.dev ?? "MCB"} ${eps.mcbA} A · RCCB 30 mA`, `${eps.cable.mm2} mm² Cu · ${eps.cable.lengthM} m`]);
    let x0 = 620;
    if (g.grid) {
      wire([[620, Y + 16], [700, Y + 16]], 7);
      rect(700, Y - 10, 90, 80, "#f1f5f9", "#64748b", 8, 1.5);
      circle(745, Y + 30, 22, "#ffffff", "#334155", 2);
      path(`M745 ${Y + 30} L760 ${Y + 15}`, "#dc2626", 4);
      text(722, Y + 4, "I", 9, { bold: true, anchor: "middle" }); text(768, Y + 4, "II", 9, { bold: true, anchor: "middle" });
      text(745, Y + 64, "0", 9, { bold: true, anchor: "middle" });
      path(`M745 ${Y - 10} V940`, "#111827", 3.2);
      tag(745, 935, `Bypass: from the ${g.inDb}`, "middle");
      caption(745, Y + 140, ["Bypass changeover", "I = inverter backup · II = grid"]);
      x0 = 790;
    }
    wire([[x0, Y + 16], [900, Y + 16]], 7);
    // critical loads
    rect(900, Y - 15, 420, 130, "#ffffff", INK, 16, 2);
    pill(1110, 945, 200, "CRITICAL LOADS");
    circle(960, Y + 40, 18, "#fde68a", "#ca8a04"); rect(952, Y + 56, 16, 12, "#94a3b8", undefined, 2, 0);
    circle(1050, Y + 44, 6, "#78350f");
    path(`M1050 ${Y + 44} l-44 10 l2 -8 z M1050 ${Y + 44} l40 18 l-6 6 z M1050 ${Y + 44} l6 -40 l6 4 z`, "#78350f", 1, "#b45309");
    rect(1125, Y + 8, 38, 74, "#6b21a8", "#3b0764", 4, 1);
    path(`M1125 ${Y + 34} H1163`, "#e9d5ff", 1.5);
    rect(1205, Y + 50, 70, 24, "#1e293b", "#0f172a", 4, 1);
    circle(1220, Y + 62, 3, "#22c55e"); circle(1232, Y + 62, 3, "#22c55e");
    path(`M1225 ${Y + 50} l-8 -26 M1255 ${Y + 50} l8 -26`, "#0f172a", 2.5);
    caption(1110, Y + 140, [
      `${B.backup.criticalKw.toFixed(1)} kW: lights, fans, fridge, router`,
      `${B.backupHoursGuaranteed.toFixed(1)} h kept for cuts · ${B.backupHoursFull.toFixed(1)} h from full`,
    ]);
  } else {
    text(420, Y + 24, "This inverter has no backup output: the battery cannot run loads in a power cut.", 11, { fill: "#b91c1c", bold: true });
  }
  if (g.grid && g.switchMs !== null && g.port !== "none") text(700, 1160, `Power cut -> the inverter switches the critical loads to the battery in ${g.switchMs} ms.`, 12, { anchor: "middle", bold: true, fill: ORANGE });
  else if (!g.grid) text(700, 1160, "No grid: solar and the battery supply the loads; the battery is the only night supply.", 12, { anchor: "middle", bold: true, fill: ORANGE });
  text(20, 1182, "1, 2: the cables continue from the inverter's battery and backup ports above.", 9.5, { fill: MUTED });
}

const toD = (pts: [number, number][]) => pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");

/** Parallel copy of an axis-aligned polyline, `d` px to the right of the direction of travel. */
function offsetPolyline(pts: [number, number][], d: number): [number, number][] {
  const n = (a: [number, number], b: [number, number]): [number, number] => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [-dy / L, dx / L]; // right-hand normal in screen coords (y down)
  };
  return pts.map((p, i) => {
    const n1 = i > 0 ? n(pts[i - 1], p) : null, n2 = i < pts.length - 1 ? n(p, pts[i + 1]) : null;
    if (n1 && n2) return [p[0] + (n1[0] + n2[0]) * d, p[1] + (n1[1] + n2[1]) * d];
    const k = (n1 ?? n2)!;
    return [p[0] + k[0] * d, p[1] + k[1] * d];
  });
}
