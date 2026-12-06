import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { autoStrings, evaluate, orientationGroups, rankInverters, stringLimits, suggestDesign } from "@/lib/engineering/calc";
import { buildSld } from "@/lib/engineering/sld";

const D2R = Math.PI / 180;
// model frame: x = east, y = up, z = south
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const invs = defaultInverters();
const single = invs.find((i) => i.model === "MIC 3000TL-X")!;
const dual = invs.find((i) => i.model === "MIN 5000TL-X")!;
const ctx = (n: number) => ({ lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: n });

test("orientation groups: south array is one group, east-west tent is two", () => {
  const south = orientationGroups(Array.from({ length: 8 }, () => facing(180, 15)), 0);
  assert.equal(south.groups.length, 1);
  assert.equal(south.groups[0].tilt, 15);
  assert.equal(south.groups[0].azimuth, 180);
  assert.match(south.groups[0].label, /^South 15°/);
  const ew = orientationGroups([...Array(6)].map(() => facing(90, 10)).concat([...Array(6)].map(() => facing(270, 10))), 0);
  assert.deepEqual(ew.groups.map((g) => [g.label, g.count]), [["East 10°", 6], ["West 10°", 6]]);
});

test("string limits for 550 Wp PERC on a 550 V inverter stay inside the voltage window", () => {
  const L = stringLimits(mod, dual);
  assert.ok(L.nMax * L.vocCold <= dual.maxDcV, "cold Voc within limit");
  assert.ok(L.nMin * L.vmpHot >= dual.mpptMinV, "hot Vmp above MPPT minimum");
  assert.equal(L.nMax, 10); // 49.9 V × (1 + 0.0027 × 20) ≈ 52.6 V → 10 panels ≤ 539 V
});

test("east-west: dual MPPT puts each side on its own MPPT with no mismatch; single string mixing is flagged", () => {
  const normals = [...Array(5)].map(() => facing(90, 10)).concat([...Array(5)].map(() => facing(270, 10)));
  const { groups } = orientationGroups(normals, 0);
  const dDual = suggestDesign(groups, mod, dual);
  assert.deepEqual(dDual.mppts.map((m) => m.strings.map((s) => s.segments.map((x) => `${x.group}${x.count}`).join("+"))), [["A5"], ["B5"]]);
  const rDual = evaluate(dDual, ctx(10));
  assert.ok(rDual.mismatchPct < 0.1, `dual mismatch ${rDual.mismatchPct}`);
  assert.equal(rDual.panelsUsed, 10);

  const dSingle = suggestDesign(groups, mod, single);
  // single MPPT, 1 string per MPPT → 10 panels in one series string across both sides
  assert.equal(dSingle.mppts[0].strings.length, 1);
  assert.equal(dSingle.mppts[0].strings[0].segments.length, 2);
  const rSingle = evaluate(dSingle, ctx(10));
  assert.ok(rSingle.mismatchPct > 3, `series east-west mismatch should be large, got ${rSingle.mismatchPct.toFixed(2)} %`);
  assert.ok(rSingle.checks.some((c) => c.title.includes("different directions in one string")));
});

test("checks catch too many panels in series and pick protection ratings", () => {
  const { groups } = orientationGroups([...Array(12)].map(() => facing(180, 15)), 0);
  const d = suggestDesign(groups, mod, dual);
  d.mppts = [{ strings: [{ segments: [{ group: "A", count: 12 }] }] }, { strings: [] }];
  const r = evaluate(d, ctx(12));
  assert.equal(r.score, "fail");
  assert.ok(r.checks.some((c) => c.level === "fail" && c.title.includes("voltage too high")));
  const ok = evaluate(suggestDesign(groups, mod, dual), ctx(12));
  assert.notEqual(ok.score, "fail", JSON.stringify(ok.checks.filter((c) => c.level === "fail")));
  assert.match(ok.protection.acMcb, /^2-pole MCB 32 A/); // 22.7 A × 1.25 = 28.4 → 32 A
  assert.equal(ok.earthing.length, 3);
  assert.ok(ok.bom.find((b) => b.item === "Solar PV module")!.qty === 12);
});

test("inverter ranking prefers a dual-MPPT inverter of the right size for two directions", () => {
  const ranked = rankInverters(invs.map((spec, i) => ({ id: String(i), spec })), 5.5, 2);
  assert.equal(ranked[0].spec.mpptCount, 2);
  assert.ok(ranked[0].spec.acKw >= 4 && ranked[0].spec.acKw <= 6, ranked[0].spec.model);
});

test("SLD has one PV block per used MPPT, the DCDB/ACDB chain and three earth pits", () => {
  const normals = [...Array(6)].map(() => facing(90, 10)).concat([...Array(6)].map(() => facing(270, 10)));
  const { groups } = orientationGroups(normals, 0);
  const d = suggestDesign(groups, mod, dual);
  const r = evaluate(d, ctx(12));
  const sld = buildSld(d, r);
  const titles = sld.items.filter((x) => x.type === "box").map((x) => (x as { title: string }).title);
  assert.ok(titles.filter((t) => t.startsWith("PV array")).length === 2, titles.join(", "));
  for (const t of ["DCDB", "Inverter", "ACDB", "Grid"]) assert.ok(titles.some((x) => x.startsWith(t)), t);
  const syms = sld.items.filter((x) => x.type === "sym").map((x) => (x as { kind: string; label?: string }));
  assert.ok(syms.some((s) => s.kind === "meter" && s.label === "Net meter"));
  assert.equal(syms.filter((s) => s.kind === "switch").length, 2); // one DC isolator per MPPT
  assert.equal(sld.items.filter((x) => x.type === "earth").length, 3);
  assert.ok(autoStrings(groups, mod, dual).length === 2);
});

test("east-west tent block: odd rows face the other way and pairs sit back to back", async () => {
  const { paramPanels, paramGeometry, EW_RIDGE_GAP } = await import("@/lib/design/layout");
  const b = { id: "b", kind: "param" as const, x: 0, z: 0, facing: 90, rows: 4, cols: 3, orientation: "landscape" as const, tilt: 10, height: 0.3, wp: 550, panelL: 2.278, panelW: 1.134, rowGap: 0.6, colGap: 0.02, removed: [], eastWest: true };
  const ps = paramPanels(b);
  assert.equal(ps.filter((p) => p.flip).length, 6);
  const g = paramGeometry(b);
  assert.ok(Math.abs(g.D - (4 * g.depth + 2 * EW_RIDGE_GAP + 0.6)) < 1e-9);
  assert.ok(Math.abs(g.front[1] - (g.front[0] - g.depth - EW_RIDGE_GAP)) < 1e-9);
  const flat = paramGeometry({ ...b, eastWest: false });
  assert.ok(Math.abs(flat.D - (4 * flat.depth + 3 * 0.6)) < 1e-9);
});

test("PDF report includes the electrical design pages", async () => {
  const { buildReportPdf } = await import("@/lib/report/pdf");
  const normals = [...Array(5)].map(() => facing(90, 10)).concat([...Array(5)].map(() => facing(270, 10)));
  const { groups } = orientationGroups(normals, 0);
  const d = suggestDesign(groups, mod, dual);
  const r = evaluate(d, { ...ctx(10), shadingPct: 1 });
  const months = [...Array(12)].map(() => ({ shadedPct: 1 }));
  const pdf = await buildReportPdf({
    project: { code: "T-1", customerName: "Test", customerMobile: "9", address: "Kolkata", latitude: 22.5, longitude: 88.3, systemSizeKw: 5.5, shareToken: "x", panelMake: null, panelModel: null, panelWattage: 550 } as never,
    version: { number: 1, processedAt: new Date() } as never, images: [],
    summary: { annualPct: 1, months, hours: [9, 12], matrix: months.map(() => [1, 1]), method: "m", panelAreaM2: 20 } as never,
    liveUrl: "http://x", detectedPanelCount: 10,
    energy: { annual: { clean: 1400, dirty: 1300, noShade: 1420 }, months: [...Array(12)].map(() => ({ clean: 117, dirty: 110, poa: 150, days: 30 })), assumptions: { soilingCleanPct: 2, soilingDirtyPct: [3, 6], tempCoeffPctPerC: -0.35, inverterEffPct: 97, otherLossPct: 8 }, performanceRatio: 0.78, method: "m" } as never,
    layout: { tiltDeg: 10, azimuthDeg: 90, structureHeightM: 0.3, structureType: "East-west" } as never,
    engineering: { design: d, result: r },
  });
  const pages = (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
  assert.ok(pages >= 8, `pages ${pages}`);
});
