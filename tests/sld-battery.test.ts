// Hybrid + battery, WP4: the single line diagram and the connection diagram draw the battery bank, its DC breaker, the
// BMS link, the backup (EPS) DB and the bypass changeover only for a hybrid / off-grid design with a battery; an on-grid
// drawing is exactly what it was before (hashes taken from HEAD a3c4ced with the same designs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { estimateEnergy } from "@/lib/energy/model";
import { buildSld, sldSvgString, wireStyle, type SldItem } from "@/lib/engineering/sld";
import { buildConnection } from "@/lib/engineering/connection";
import type { EngineeringDesign } from "@/lib/engineering/types";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const hy = defaultHybridInverters();
const hyb5 = hy.find((i) => i.acKw === 5 && i.topology === "hybrid")!;
const pcu = hy.find((i) => i.topology === "off-grid-pcu")!;
const lfp100 = defaultBatteries().find((b) => b.model.startsWith("LFP 48 V 100"))!;
const tub150 = defaultBatteries().find((b) => b.model.includes("150"))!;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function onGrid(n: number, inv: string, dirs: readonly number[]) {
  const panels = Array.from({ length: n }, (_, i) => facing(dirs[i % dirs.length], 15));
  const E = estimateEnergy({ ...KOL, panels: panels.map((normal) => ({ normal, uc: 29 })), shadeAt: () => panels.map(() => 0.03) });
  const iv = defaultInverters().find((x) => x.model === inv) ?? defaultInverters()[5];
  const d = suggestDesign(orientationGroups(panels, 0).groups, mod, iv);
  return { d, r: evaluate(d, { ...KOL, energy: E, panelsAvailable: n }), E, panels };
}
const south10 = Array.from({ length: 10 }, () => facing(180, 15));
const E10 = estimateEnergy({ ...KOL, panels: south10.map((normal) => ({ normal, uc: 29 })), shadeAt: () => south10.map(() => 0.03) });
function withBattery(kind: "HYBRID" | "OFF_GRID") {
  const d = suggestDesign(orientationGroups(south10, 0).groups, mod, kind === "HYBRID" ? hyb5 : pcu, 1, undefined,
    { systemType: kind, battery: kind === "HYBRID" ? lfp100 : tub150, supply: { phase: 1, sanctionedKw: 5, monthlyUnits: 300, backup: null } });
  return { d, r: evaluate(d, { ...KOL, energy: E10, panelsAvailable: 10 }) };
}
const boxes = (items: SldItem[]) => items.filter((x): x is Extract<SldItem, { type: "box" }> => x.type === "box");
const syms = (items: SldItem[], kind: string) => items.filter((x): x is Extract<SldItem, { type: "sym" }> => x.type === "sym" && x.kind === kind);
const texts = (items: SldItem[]) => items.filter((x): x is Extract<SldItem, { type: "text" }> => x.type === "text").map((x) => x.text);

test("on-grid SLD and connection diagram are byte-for-byte what they were before the battery work", () => {
  const want = {
    a: { sld: "0de8616c672ed9f1f4a142ab2aef5f981d7f7b42847ac656879bbd4c6828e280", conn: "d2337c393ce320138ee5d82e1793e41742413cded1564624a70c877f7b724281" },
    b: { sld: "316e770133912e96eeaa7a612d69f1ede6e491a29bdf3107944a35751418d5bd", conn: "3b472fd6bac492396af5348a46be8e0d15cfbc695cc9509fb9c9e2085f1268ea" },
  };
  for (const [k, n, inv, dirs] of [["a", 10, "MIN 5000TL-X", [180]], ["b", 24, "MOD 10KTL3-X", [90, 270]]] as const) {
    const { d, r } = onGrid(n, inv, dirs);
    const sld = buildSld(d, r, { code: "X", customer: "C", date: "2026-01-01" });
    assert.equal(sha(sldSvgString(sld)), want[k].sld, `SLD ${k}`);
    assert.equal(sha(JSON.stringify(buildConnection(d, r, { code: "X", customer: "C", discom: "WBSEDCL / CESC", unitsYear: 7000 }))), want[k].conn, `connection ${k}`);
    assert.ok(!sld.items.some((x) => (x.type === "box" && x.tone === "bat") || (x.type === "sym" && (x.kind === "dcbreaker" || x.kind === "changeover")) || (x.type === "wire" && x.kind === "comm")));
  }
});

test("on-grid with a battery in the design (ignored, 'Battery not used'): the SLD and connection diagram are the plain on-grid ones", () => {
  const { d, r } = onGrid(10, "MIN 5000TL-X", [180]);
  const h = withBattery("HYBRID");
  const d2: EngineeringDesign = { ...d, systemType: "ON_GRID", battery: h.d.battery, backup: h.d.backup };
  const r2 = evaluate(d2, { ...KOL, energy: onGrid(10, "MIN 5000TL-X", [180]).E, panelsAvailable: 10 });
  assert.equal(r2.battery, undefined);
  assert.deepEqual(buildSld(d2, r2, { code: "X" }), buildSld(d, r, { code: "X" }));
  assert.deepEqual(buildConnection(d2, r2, { code: "X" }), buildConnection(d, r, { code: "X" }));
});

test("hybrid SLD: battery bank, DC breaker, BMS link, EPS MCB + RCCB, bypass changeover and backup DB; grid kept", () => {
  const { d, r } = withBattery("HYBRID");
  const B = r.battery!;
  const sld = buildSld(d, r, { code: "H" });
  const og = buildSld({ ...d, systemType: undefined, battery: undefined }, { ...r, battery: undefined }, { code: "H" });
  assert.equal(sld.h, og.h + 155, "a battery band under the earth pits");
  const bat = boxes(sld.items).find((b) => b.tone === "bat" && b.title.startsWith("Battery bank"))!;
  assert.ok(bat, "battery box");
  assert.equal(bat.title, "Battery bank · LFP");
  assert.deepEqual(bat.lines, ["1×2 × 51.2 V 100 Ah · 51.2 V", "10.24 kWh (8.70 kWh usable)", "BMS CAN / RS485"]);
  assert.deepEqual(syms(sld.items, "dcbreaker").map((s) => s.label), [`${B.breaker.match(/(\d+) A/)![1]} A DC`]);
  assert.equal(syms(sld.items, "dcbreaker")[0].label, "160 A DC");
  assert.equal(syms(sld.items, "changeover").length, 1);
  assert.ok(syms(sld.items, "mcb").some((s) => s.label === "32 A"), "EPS MCB");
  assert.equal(syms(sld.items, "rccb").length, 2, "ACDB RCCB + backup RCCB");
  assert.ok(sld.items.some((x) => x.type === "wire" && x.kind === "comm"), "BMS data cable");
  assert.ok(sld.items.some((x) => x.type === "wire" && x.kind === "dc" && x.label === "35 mm² Cu · 2 m"), "battery DC cable");
  const db = boxes(sld.items).find((b) => b.title === "Backup DB · critical loads")!;
  assert.match(db.lines[0], /^1\.0 kW for 4 h wanted$/);
  assert.match(db.lines[1], /^4\.0 h kept · 8\.1 h from full$/);
  assert.ok(sld.items.some((x) => x.type === "earth" && x.label === "Rack → E2"));
  assert.ok(boxes(sld.items).some((b) => b.title === "Hybrid inverter"));
  assert.ok(boxes(sld.items).some((b) => b.title === "Grid"), "the grid stays");
  assert.ok(boxes(sld.items).some((b) => b.lines[0]?.includes("hybrid PV + battery")));
  assert.ok(texts(sld.items).includes("BMS data"), "legend");
  // the renderers know the new kinds
  const svg = sldSvgString(sld);
  assert.ok(svg.includes('stroke-dasharray="2 3"') && svg.includes(">DC</text>") && svg.includes(`#0e7490`));
  assert.deepEqual(wireStyle("earth"), { color: "#16a34a", width: 1.3, dash: [5, 4] });
  assert.deepEqual(wireStyle("dc"), { color: "#d97706", width: 2, dash: null });
});

test("off-grid SLD: no net meter, main switch or grid; no bypass changeover; PCU title", () => {
  const { d, r } = withBattery("OFF_GRID");
  assert.ok(r.battery);
  const sld = buildSld(d, r);
  assert.ok(!boxes(sld.items).some((b) => b.title === "Grid"));
  assert.ok(!syms(sld.items, "meter").some((s) => s.label?.startsWith("Net meter")));
  assert.equal(syms(sld.items, "changeover").length, 0);
  assert.ok(texts(sld.items).includes("No grid connection (off-grid)"));
  assert.ok(boxes(sld.items).some((b) => b.title === "Solar PCU"));
  assert.ok(boxes(sld.items).some((b) => b.title === "Battery bank · lead-acid"));
  assert.ok(boxes(sld.items).some((b) => b.lines[0]?.includes("off-grid PV + battery")));
});

test("connection diagram: a battery & backup row for hybrid, with markers, ratings and the change-over time", () => {
  const { d, r } = withBattery("HYBRID");
  const dia = buildConnection(d, r, { code: "H", discom: "WBSEDCL / CESC" });
  assert.equal(dia.h, 1190);
  const t = dia.shapes.filter((s) => s.t === "text").map((s) => (s as { text: string }).text);
  for (const want of ["HYBRID SOLAR + BATTERY · CONNECTION DIAGRAM", "HYBRID INVERTER", "BATTERY & BACKUP", "BATTERY", "BACKUP DB (EPS)", "CRITICAL LOADS", "Bypass changeover", "10.24 kWh Lithium (LFP)", "MCB 32 A · RCCB 30 mA", "Battery", "Backup"])
    assert.ok(t.includes(want), want);
  assert.ok(t.includes("Power cut -> the inverter switches the critical loads to the battery in 4 ms."));
  assert.ok(t.includes("160 A DC breaker · 35 mm² · 2 m"));
  assert.ok(t.includes("4.0–8.1 h at 1.0 kW"), "system card");
  assert.equal(t.filter((x) => x === "1").length, 2, "marker 1 at the inverter and at the battery");
  assert.equal(t.filter((x) => x === "2").length, 2, "marker 2 at the inverter and at the backup DB");
  // off-grid: no grid, no changeover
  const o = withBattery("OFF_GRID");
  const od = buildConnection(o.d, o.r, { discom: "WBSEDCL / CESC" });
  const ot = od.shapes.filter((s) => s.t === "text").map((s) => (s as { text: string }).text);
  assert.ok(ot.includes("NO GRID") && ot.includes("OFF-GRID SOLAR + BATTERY · CONNECTION DIAGRAM") && ot.includes("No net meter (off-grid)"));
  assert.ok(!ot.includes("Bypass changeover") && !ot.includes("WBSEDCL"));
});
