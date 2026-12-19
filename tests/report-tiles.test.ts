// Layout of the electrical design pages: the KPI tiles keep every value on one line inside its tile (the hybrid page
// has five tiles), and the single line diagram keeps box text inside its box with no label over another text or symbol,
// for on-grid, hybrid and off-grid designs and for long model / customer names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { estimateEnergy } from "@/lib/energy/model";
import { BOX_TEXT, buildSld, ellipsize, textWidth, wrapLine, type Sld } from "@/lib/engineering/sld";
import { fitFontSize, layoutTiles, pdfText } from "@/lib/report/engineering";
import type { EngineeringDesign } from "@/lib/engineering/types";

const PDFDocument = createRequire(import.meta.url)("pdfkit") as typeof import("pdfkit");
const doc = () => new PDFDocument({ size: "A4", margin: 40, autoFirstPage: true });

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;

function design(kind: "ongrid" | "hybrid" | "offgrid", n = 10, dirs: readonly number[] = [180], invModel?: string) {
  const panels = Array.from({ length: n }, (_, i) => facing(dirs[i % dirs.length], 15));
  const E = estimateEnergy({ ...KOL, panels: panels.map((normal) => ({ normal, uc: 29 })), shadeAt: () => panels.map(() => 0.03) });
  const hy = defaultHybridInverters();
  const inv = kind === "ongrid" ? defaultInverters().find((i) => i.model === (invModel ?? "MIN 5000TL-X"))!
    : kind === "offgrid" ? hy.find((i) => i.topology === "off-grid-pcu")! : hy.find((i) => i.acKw === 5 && i.topology === "hybrid")!;
  const opts = kind === "ongrid" ? undefined : {
    systemType: kind === "offgrid" ? "OFF_GRID" : "HYBRID",
    battery: defaultBatteries().find((b) => kind === "offgrid" ? b.model.includes("150") : b.model.startsWith("LFP 48 V 100"))!,
    supply: { phase: 1 as const, sanctionedKw: 5, monthlyUnits: 300, backup: null },
  };
  const d = suggestDesign(orientationGroups(panels, 0).groups, mod, inv, 1, undefined, opts as never);
  return { d, r: evaluate(d, { ...KOL, energy: E, panelsAvailable: n }) };
}

// ---------------------------------------------------------------- text measures

test("SLD text widths are pdfkit's Helvetica widths", () => {
  const pd = doc();
  for (const bold of [false, true]) {
    pd.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(10);
    for (let c = 32; c <= 126; c++) assert.ok(Math.abs(pd.widthOfString(String.fromCharCode(c)) - textWidth(String.fromCharCode(c), 10, bold)) < 0.01, `char ${c} bold=${bold}`);
    for (const s of ["Hybrid 5 kW 1-ph (48 V battery)", "35 mm² Cu · 2 m", "1×2 × 51.2 V 100 Ah", "Voc(5°C) 262 V – ok…"])
    {
      // pdfkit kerns a few pairs (" V"): the estimate may be a little wider, never narrower
      const a = pd.widthOfString(s), e = textWidth(s, 10, bold);
      assert.ok(e >= a - 0.01 && e <= a * 1.02, `${s} bold=${bold}: ${e} vs ${a}`);
    }
  }
});

test("ellipsize and wrapLine keep a text within the width", () => {
  const long = "Hybrid 5 kW 1-ph (48 V battery)";
  assert.equal(ellipsize("short", 100, 10.5), "short");
  const cut = ellipsize(long, 100, 10.5);
  assert.ok(cut.endsWith("…") && textWidth(cut, 10.5) <= 100);
  // breaks before the bracket when both halves fit
  assert.deepEqual(wrapLine(long, 130, 10.5), ["Hybrid 5 kW 1-ph", "(48 V battery)"]);
  for (const l of wrapLine("A-very-long-single-word-model-name-without-spaces X", 80, 10.5)) assert.ok(textWidth(l, 10.5) <= 80, l);
});

// ---------------------------------------------------------------- KPI tiles

test("fitFontSize steps down to the floor", () => {
  const w = (t: string) => (size: number) => textWidth(t, size, true);
  assert.equal(fitFontSize(w("5 kW"), 100, 15), 15);
  const s = fitFontSize(w("Pass, with notes"), 79, 12);
  assert.ok(s < 12 && s >= 9 && textWidth("Pass, with notes", s, true) <= 79 && textWidth("Pass, with notes", s + 0.5, true) > 79);
  assert.equal(fitFontSize(w("a value far too long for any tile at all"), 40, 15), 9);
});

test("KPI tiles: every value on one line inside its tile, the sub text under it; on-grid keeps its four-tile look", () => {
  const pd = doc();
  const W = pd.page.width - 80;
  const check = (tiles: [string, string, string, string?][]) => {
    const L = layoutTiles(pd, tiles, 40, W);
    L.tiles.forEach((t, i) => {
      const vw = pd.font("Helvetica-Bold").fontSize(t.valueSize).widthOfString(t.value);
      assert.ok(vw <= L.w - 16 + 0.01, `tile ${i} value "${t.value}" ${vw.toFixed(1)} > ${(L.w - 16).toFixed(1)}`);
      assert.ok(t.valueSize >= 9);
      // the value's line (top + font height) ends above the sub text, the sub text ends inside the tile
      assert.ok(t.valueY + pd.currentLineHeight() <= t.subY + 0.5, `tile ${i}: sub under the value`);
      assert.ok(t.subY + t.subH <= L.h, `tile ${i}: sub inside the tile`);
      if (i > 0) assert.ok(t.x - (L.tiles[i - 1].x + L.w) >= 9.99, "a gap between tiles");
    });
    assert.ok(L.tiles.at(-1)!.x + L.w <= 40 + W + 0.01, "the last tile ends at the margin");
    return L;
  };
  // hybrid: five tiles with long values and sub texts (as on the user's report)
  const hy = check([
    ["DC capacity", "5.50 kWp", "10 × 550 Wp"],
    ["AC capacity", "5 kW", "DC/AC ratio 1.10"],
    ["Electrical losses", "6.5 %", "strings 0.0 · cables 2.2 · inverter 5.0 %"],
    ["Battery", "10.24 kWh", "LFP · 4.0-8.1 h backup at 1.0 kW"],
    ["Design check", "Pass, with notes", "0 fail · 1 note", "#d97706"],
  ]);
  assert.ok(hy.tiles.at(-1)!.valueSize < 12, "the check tile shrinks 'Pass, with notes'");
  // even when the value would not fit at the floor size it stays on one line (cut)
  check([["A", "123456789012345.67 kWh lead-acid", "x"], ["B", "1", "y"], ["C", "2", "z"], ["D", "3", "w"], ["Design check", "Needs changes", "2 fail · 3 note", "#dc2626"]]);
  // on-grid: four tiles, values at 15 pt at the old place, the sub text at +40
  const on = check([
    ["DC capacity", "5.50 kWp", "10 × 550 Wp"],
    ["AC capacity", "5 kW", "DC/AC ratio 1.10"],
    ["Electrical losses", "3.3 %", "strings 0.0 · cables 0.9 · inverter 2.4 %"],
    ["Design check", "Pass, with notes", "0 fail · 1 note", "#d97706"],
  ]);
  assert.deepEqual(on.tiles.slice(0, 3).map((t) => [t.valueSize, Math.round(t.valueY * 100) / 100, t.subY]), [[15, 19, 40], [15, 19, 40], [15, 19, 40]]);
  assert.deepEqual([on.tiles[3].valueSize, Math.round(on.tiles[3].valueY * 100) / 100], [12, 22]);
  assert.ok(on.h >= 56);
});

// ---------------------------------------------------------------- single line diagram

type Rect = { x0: number; y0: number; x1: number; y1: number; what: string; inBox?: boolean };
/** The extents of every text and symbol of a drawing (baseline y, as the renderers draw them). */
function extents(s: Sld) {
  const texts: Rect[] = [], bodies: Rect[] = [], boxes: Rect[] = [];
  const t = (text: string, x: number, y: number, size: number, o: { bold?: boolean; anchor?: "start" | "middle" | "end"; inBox?: boolean } = {}) => {
    const w = textWidth(text, size, o.bold);
    const left = o.anchor === "middle" ? x - w / 2 : o.anchor === "end" ? x - w : x;
    texts.push({ x0: left, x1: left + w, y0: y - 0.72 * size, y1: y + 0.21 * size, what: text, inBox: o.inBox });
  };
  for (const it of s.items) {
    if (it.type === "text") t(it.text, it.x, it.y, it.size ?? 11, { bold: it.bold, anchor: it.anchor });
    else if (it.type === "box") {
      t(it.title, it.x + 10, it.y + 19, 12, { bold: true, inBox: true });
      it.lines.forEach((l, i) => t(l, it.x + 10, it.y + 36 + i * 14, 10.5, { inBox: true }));
      // a solid box (not the dashed DCDB / ACDB outlines, which wires and their labels cross)
      if (!it.dashed) boxes.push({ x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.h, what: `box ${it.title}` });
    } else if (it.type === "wire") { if (it.label && it.labelAt) t(it.label, it.labelAt[0], it.labelAt[1], 9.5); }
    else if (it.type === "earth") { t(it.label, it.x, it.y + 26, 11, { bold: true, anchor: "middle" }); t(it.sub, it.x, it.y + 39, 9.5, { anchor: "middle" }); }
    else {
      const { x, y } = it;
      const b = (dx0: number, dy0: number, dx1: number, dy1: number) => bodies.push({ x0: x + dx0, y0: y + dy0, x1: x + dx1, y1: y + dy1, what: `${it.kind} ${it.label ?? ""}` });
      if (it.kind === "fuse") b(-12, -5, 12, 5);
      else if (it.kind === "switch") b(-17, -10, 17, 2.5);
      else if (it.kind === "changeover") b(-17, -18, 17, 2.5);
      else if (it.kind === "spd") b(-8, -12, 8, 12);
      else if (it.kind === "meter") b(-20, -20, 20, 20);
      else b(-15, -9, 15, 9);
      if (it.kind === "meter") t(it.label ?? "", x, y + 36, 9.5, { anchor: "middle" });
      else if (it.label && it.kind !== "rccb") t(it.label, it.vertical ? x + 14 : x, it.vertical ? y + 4 : y - 14, 9.5, { anchor: it.vertical ? "start" : "middle" });
    }
  }
  return { texts, bodies, boxes };
}
/** Closer than `gap` points (a label touching a symbol or another text reads as one). */
const hit = (a: Rect, b: Rect, gap = 2) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;

function sldOk(s: Sld, name: string) {
  for (const b of s.items) {
    if (b.type !== "box") continue;
    const maxW = b.w - 2 * BOX_TEXT.pad;
    assert.ok(textWidth(b.title, 12, true) <= maxW + 0.01, `${name}: title "${b.title}" runs out of its box`);
    for (const l of b.lines) assert.ok(textWidth(l, 10.5) <= maxW + 0.01, `${name}: "${l}" runs out of "${b.title}"`);
    if (b.lines.length) assert.ok(36 + (b.lines.length - 1) * 14 + 4 <= b.h, `${name}: "${b.title}" lines run out of the bottom`);
  }
  const { texts, bodies, boxes } = extents(s);
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) assert.ok(!hit(texts[i], texts[j]), `${name}: "${texts[i].what}" overlaps "${texts[j].what}"`);
    for (const b of bodies) assert.ok(!hit(texts[i], b), `${name}: "${texts[i].what}" overlaps the symbol ${b.what}`);
    // labels and free texts keep clear of the solid boxes
    if (!texts[i].inBox) for (const b of boxes) assert.ok(!hit(texts[i], b), `${name}: "${texts[i].what}" runs into the ${b.what}`);
  }
}

test("SLD: box text stays inside its box and no text sits on another text or symbol (on-grid, hybrid, off-grid)", () => {
  const cases: [string, ReturnType<typeof design>][] = [
    ["on-grid 1-ph", design("ongrid")],
    ["on-grid 3-ph two directions", design("ongrid", 24, [90, 270], "MOD 10KTL3-X")],
    ["hybrid", design("hybrid")],
    ["off-grid", design("offgrid")],
  ];
  for (const [name, { d, r }] of cases) sldOk(buildSld(d, r, { code: "EGS-2026-0001", customer: "Mr. Test Customer", date: "2026-12-19" }), name);
});

test("SLD: a long inverter model wraps inside the inverter box (growing it when it must), a long customer name is cut", () => {
  for (const kind of ["hybrid", "offgrid", "ongrid"] as const) {
    const { d, r } = design(kind);
    const model = "SuperLongBrand UltraHybrid Inverter 5 kW Single-Phase (48 V low-voltage battery, parallel ready)";
    const d2: EngineeringDesign = { ...d, inverter: { ...d.inverter, model } };
    const s = buildSld(d2, r, { code: "EGS-2026-0001", customer: "Mr. Test Customer With A Rather Long Invented Family Name", date: "2026-12-19" });
    sldOk(s, `${kind} long model`);
    const inv = s.items.find((x) => x.type === "box" && x.tone === "inv");
    assert.ok(inv && inv.type === "box" && inv.lines.length > 4, "the model is wrapped onto more lines");
    const tb = s.items.find((x) => x.type === "box" && x.title.startsWith("EGS-2026-0001"));
    assert.ok(tb && tb.type === "box" && tb.title.endsWith("…"));
    // the wires leave the inverter at its (grown) bottom
    const bottom = inv.y + inv.h;
    assert.ok(s.items.some((x) => x.type === "wire" && x.kind === "earth" && x.pts[0][1] === bottom), "the inverter earth starts at the box bottom");
  }
});

test("pdfText keeps the ellipsis the SLD uses", () => assert.equal(pdfText("Hybrid…"), "Hybrid…"));
