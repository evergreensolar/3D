import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { autoStrings, evaluate, orientationGroups, rankInverters, stringLimits, suggestDesign } from "@/lib/engineering/calc";
import { buildSld } from "@/lib/engineering/sld";
import { estimateEnergy } from "@/lib/energy/model";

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
  assert.ok(syms.some((s) => s.kind === "meter" && s.label === "Generation meter"));
  assert.ok(syms.some((s) => s.kind === "meter" && s.label?.startsWith("Net meter")));
  assert.ok(titles.includes("Home load"));
  assert.equal(syms.filter((s) => s.kind === "switch").length, 3); // one DC isolator per MPPT + main switch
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

test("short strings on a dual-MPPT inverter are flagged with a generation loss and a join suggestion", () => {
  const { groups } = orientationGroups([...Array(6)].map(() => facing(180, 15)), 0);
  const d = suggestDesign(groups, mod, dual);
  d.mppts = [{ strings: [{ segments: [{ group: "A", count: 3 }] }] }, { strings: [{ segments: [{ group: "A", count: 3 }] }] }];
  const r = evaluate(d, ctx(6));
  const v = r.checks.find((c) => c.title.includes("string voltage too low"));
  assert.ok(v, r.checks.map((c) => c.title).join(" | "));
  assert.ok(r.voltageLossPct > 0.3, `voltage loss ${r.voltageLossPct}`);
  assert.ok(r.checks.some((c) => c.title.includes("join the short strings")));
  // the same 6 panels as one string: no voltage loss
  d.mppts = [{ strings: [{ segments: [{ group: "A", count: 6 }] }] }, { strings: [] }];
  const ok = evaluate(d, ctx(6));
  assert.ok(ok.voltageLossPct < r.voltageLossPct - 0.5, `one string of 6: ${ok.voltageLossPct}`);
});

test("module temperature: hotter site and flush mounting lose more; TOPCon loses less than PERC", () => {
  const { groups } = orientationGroups([...Array(10)].map(() => facing(180, 15)), 0);
  const base = suggestDesign(groups, mod, dual);
  const r1 = evaluate(base, ctx(10));
  const r2 = evaluate({ ...base, mounting: "flush" }, ctx(10));
  assert.ok(r1.thermal.annualLossPct > 3 && r1.thermal.annualLossPct < 15, `${r1.thermal.annualLossPct}`);
  assert.ok(r2.thermal.annualLossPct > r1.thermal.annualLossPct);
  const topcon = defaultModules().find((m) => /TOPCon/.test(m.tech))!;
  const r3 = evaluate(suggestDesign(groups, topcon, dual), ctx(10));
  assert.ok(r3.thermal.annualLossPct < r1.thermal.annualLossPct);
  // PVsyst thermal model: Tc = Ta + 0.9 · G · (1 − η) / Uc; height unknown → Uc 25, flush → 20 (NOCT only for comparison)
  const eta = mod.wp / ((mod.lengthMm * mod.widthMm) / 1e6 * 1000);
  assert.ok(Math.abs(r1.thermal.hotDay.cellC - (base.site.maxAmbC + (0.9 * 1000 * (1 - eta)) / 25)) < 0.01, `hot day ${r1.thermal.hotDay.cellC}`);
  assert.ok(r1.thermal.hotDay.cellC > 60, "a 42 °C day still means hot cells");
  assert.ok(r2.thermal.hotDay.cellC > r1.thermal.hotDay.cellC + 5);
  assert.deepEqual([Object.values(r1.thermal.uc!), Object.values(r2.thermal.uc!)], [[25], [20]]);
  assert.ok(r1.thermal.noctLossPct! > 3 && r1.thermal.noctLossPct! < 15, `NOCT comparison ${r1.thermal.noctLossPct}`);
  assert.ok(r1.thermal.modelLossPct > 3 && r1.thermal.modelLossPct < 15, `estimate's own model ${r1.thermal.modelLossPct}`);
  assert.equal(r1.thermal.months.length, 12);
});

test("PVsyst .PAN and .OND files are read into module / inverter specs", async () => {
  const { parsePvsyst } = await import("@/lib/engineering/pvsyst");
  const pan = `PVObject_=pvModule\r\n  Version=7.2\r\n  Flags=$00508043\r\n  PVObject_Commercial=pvCommercial\r\n    Manufacturer=Premier Energies\r\n    Model=PE-620HGB\r\n    Width=1.134\r\n    Height=2.382\r\n    Depth=0.030\r\n    Weight=32.70\r\n  End of PVObject pvCommercial\r\n  Technol=mtSiMono\r\n  NCelS=66\r\n  NCelP=2\r\n  GRef=1000\r\n  TRef=25.0\r\n  PNom=620.0\r\n  Isc=16.000\r\n  Voc=49.30\r\n  Imp=15.150\r\n  Vmp=40.95\r\n  muISC=6.40\r\n  muVocSpec=-123.0\r\n  muPmpReq=-0.290\r\n  VMaxIEC=1500\r\n  BifacialityFactor=0.80\r\nEnd of PVObject pvModule\r\n`;
  const p = parsePvsyst(pan, "PE-620.PAN");
  assert.equal(p.kind, "module");
  const s = p.spec as Record<string, unknown>;
  assert.equal(s.make, "Premier Energies"); assert.equal(s.wp, 620); assert.equal(s.lengthMm, 2382);
  assert.equal(s.tkVoc, -0.249); assert.equal(s.tkIsc, 0.04); assert.equal(s.tkPmax, -0.29); assert.equal(s.cells, "132 half-cut");
  assert.equal(p.missing.length, 0);
  const ond = `PVObject_=pvGInverter\n  PVObject_Commercial=pvCommercial\n    Manufacturer=Microtek\n    Model=GT 5kW\n  End of PVObject pvCommercial\n  Converter=TConverter\n    PNomConv=5.000\n    PMaxOUT=5.500\n    EfficMax=97.60\n    VOutConv=230.0\n    VMppMin=80\n    VMPPMax=500\n    VAbsMax=550\n    VmppNom=360\n    INomDC=13.50\n    IMaxDC=27.00\n    INomAC=21.7\n    IMaxAC=24.0\n    MonoTri=Mono\n    NbMPPT=2\n    NbInputs=2\n  End of TConverter\nEnd of PVObject pvGInverter\n`;
  const o = parsePvsyst(ond, "gt5.OND");
  assert.equal(o.kind, "inverter");
  const v = o.spec as Record<string, unknown>;
  assert.equal(v.acKw, 5); assert.equal(v.phase, 1); assert.equal(v.mpptCount, 2); assert.equal(v.maxInputA, 13.5); assert.equal(v.stringsPerMppt, 1); assert.equal(v.nomDcV, 360);
  assert.ok(o.guessed.some((g) => g.startsWith("Start voltage")));
});

test("PAN without muVocSpec: Voc coefficient from the file's diode model (Waaree BiN-03-700)", async () => {
  const { parsePvsyst } = await import("@/lib/engineering/pvsyst");
  const pan = "PVObject_=pvModule\n  PVObject_Commercial=pvCommercial\n    Manufacturer=Waaree\n    Model=BiN-03-700\n    Width=1.303\n    Height=2.384\n  End of PVObject pvCommercial\n  Technol=mtSiMono\n  NCelS=66\n  NCelP=2\n  PNom=700.0\n  BifacialityFactor=0.771\n  Isc=18.310\n  Voc=48.58\n  Imp=17.290\n  Vmp=40.49\n  muISC=7.40\n  muPmpReq=-0.291\n  RShunt=510\n  RSerie=0.166\n  Gamma=1.040\n  muGamma=-0.0003\n  VMaxIEC=1500\nEnd of PVObject pvModule\n";
  const p = parsePvsyst(pan, "BiN-03-700.PAN");
  const tk = (p.spec as { tkVoc?: number }).tkVoc!;
  assert.equal(p.missing.length, 0);
  assert.ok(tk < -0.22 && tk > -0.27, String(tk)); // TOPCon datasheets: about −0.25 %/°C
  assert.ok(p.guessed.some((g) => g.startsWith("Voc temperature coefficient")));
  // no diode model in the file: estimated from the power coefficient
  const q = parsePvsyst(pan.replace(/  Gamma=.*\n/, ""), "x.PAN");
  assert.equal((q.spec as { tkVoc?: number }).tkVoc, -0.247);
});

test("earthing material: 4 mm² Cu (LA 10 mm² Cu) or 19 × 3 GI strip throughout", () => {
  const { groups } = orientationGroups(Array.from({ length: 10 }, () => facing(180, 15)), 0);
  const d = suggestDesign(groups, mod, dual);
  const cu = evaluate(d, ctx(10));
  assert.match(cu.earthing[0].conductor, /4 mm² Cu/);
  assert.match(cu.earthing[2].conductor, /10 mm² Cu/);
  const gi = evaluate({ ...d, earthing: { ...d.earthing, material: "gi" } }, ctx(10));
  for (const e of gi.earthing) assert.match(e.conductor, /19 × 3 mm GI strip/);
  assert.ok(gi.bom.some((b) => /GI strip/.test(b.spec)));
});

test("string layout numbers every connected panel once, in rows, string by string", async () => {
  const { buildStringPlan } = await import("@/lib/engineering/stringplan");
  // 2 rows × 6 panels facing south
  const panels = Array.from({ length: 12 }, (_, i) => {
    const x = (i % 6) * 1.2, z = Math.floor(i / 6) * 2.5;
    return { center: [x, 3, z], tris: [x - 0.55, 3, z - 1.1, x + 0.55, 3, z - 1.1, x + 0.55, 3, z + 1.1, x - 0.55, 3, z + 1.1, x - 0.55, 3, z - 1.1, x + 0.55, 3, z + 1.1] };
  });
  const { groups, of } = orientationGroups(panels.map(() => facing(180, 15)), 0);
  const d = suggestDesign(groups, mod, dual);
  const plan = buildStringPlan(panels, of, d, 0);
  const used = d.mppts.flatMap((m) => m.strings).reduce((a, s) => a + s.segments.reduce((b, x) => b + x.count, 0), 0);
  assert.equal(plan.panels.filter((p) => p.string).length, used);
  assert.equal(new Set(plan.panels.filter((p) => p.string).map((p) => `${p.string}.${p.pos}`)).size, used);
  assert.ok(plan.w > 6 && plan.h > 4);
  // first string starts in the top-left corner of the top (north) row
  const first = plan.panels.find((p) => p.string === 1 && p.pos === 1)!;
  assert.ok(first.cy < plan.h / 2 && first.cx < 1);
});

test("studio tools: repeat, mirror, walkway and 'panels can go over it' obstructions", async () => {
  const { newDesign, newParamBlock, OBSTACLE_PRESETS } = await import("@/lib/design/types");
  const { repeated, mirrored } = await import("@/lib/design/edit");
  const { layoutPanels } = await import("@/lib/design/layout");
  const d = newDesign(22.5, 88.3, 550);
  d.building.outline = [[-10, -6], [10, -6], [10, 6], [-10, 6]];
  const b = { ...newParamBlock(d.array, 0, 0), id: "b1", facing: 90 };
  const reps = repeated({ kind: "block", b }, 3, "S", 4);
  assert.equal(reps.length, 3);
  assert.deepEqual(reps.map((r) => (r.kind === "block" ? r.b.z : 0)), [4, 8, 12]);
  const m = mirrored({ kind: "block", b }, "E", {});
  assert.ok(m.kind === "block" && m.b.kind === "param" && m.b.facing === 270 && m.b.x > b.x);
  const base = layoutPanels(d).length;
  d.obstacles.push({ ...OBSTACLE_PRESETS.pillar, id: "p", x: 0, z: 0 });
  assert.equal(layoutPanels(d).length, base, "pillars marked 'panels go over' do not block the fill");
  d.obstacles.push({ ...OBSTACLE_PRESETS.walkway, id: "w", x: 0, z: 0, w: 0.8, d: 12 });
  assert.ok(layoutPanels(d).length < base, "a walkway keeps panels out");
});

test("drawing inference: snaps to 90°, lines up with corners, closes on the first corner, typed lengths", async () => {
  const { inferPoint, atLength } = await import("@/lib/design/snap");
  const pts: [number, number][] = [[0, 0], [10, 0], [10, 6]];
  // nearly straight west from (10,6) → snapped to the E–W axis
  const a = inferPoint(pts, [3, 6.2], 20);
  assert.equal(a.p[1], 6);
  assert.ok(a.guides.some((g) => g.kind === "ew"));
  // ends level with x = 0 → lines up with the first corner
  const b = inferPoint(pts, [0.2, 6.1], 20);
  assert.deepEqual(b.p, [0, 6]);
  assert.equal(b.angleTo, 90);
  // near the first corner → close
  assert.ok(inferPoint([...pts, [0, 6]], [0.1, 0.1], 20).close);
  assert.deepEqual(atLength([10, 6], [4, 6], 7.5), [2.5, 6]);
});

test("AC cable: aluminium armoured is sized up for the same current and drop", () => {
  const { groups } = orientationGroups([...Array(12)].map(() => facing(180, 15)), 0);
  const base = suggestDesign(groups, mod, dual);
  assert.equal(base.acCable, "al", "company standard for new designs");
  const al = evaluate({ ...base, acRunM: 30 }, ctx(12));
  const cu = evaluate({ ...base, acRunM: 30, acCable: "cu" }, ctx(12));
  assert.ok(al.cables[1].mm2 >= cu.cables[1].mm2);
  assert.match(al.cables[1].spec, /Al XLPE armoured.*bimetallic/);
  assert.ok(al.cables[1].dropPct <= 1.5 && cu.cables[1].dropPct <= 1.5);
  assert.match(al.losses.find((l) => l.label.startsWith("AC cable"))!.note!, /Al$/);
});

test("cable choices: flexible copper, chosen sizes and cores; too-thin choice fails", async () => {
  const { groups } = orientationGroups([...Array(12)].map(() => facing(180, 15)), 0);
  const base = { ...suggestDesign(groups, mod, dual), acRunM: 20 };
  const auto = evaluate(base, ctx(12));
  assert.ok(auto.cableOptions.ac.some((o) => o.mm2 === auto.cableOptions.acAuto));
  const flex = evaluate({ ...base, acCable: "cu-flex" }, ctx(12));
  assert.match(flex.cables[1].spec, /flexible/);
  const big = evaluate({ ...base, acMm2: 16, acCores: "3C", dcMm2: 6 }, ctx(12));
  assert.equal(big.cables[1].mm2, 16);
  assert.match(big.cables[1].spec, /^3C × 16 mm²/);
  assert.equal(big.cables[0].mm2, 6);
  assert.ok(big.cables[1].dropPct < auto.cables[1].dropPct);
  const thin = evaluate({ ...base, acCable: "cu-flex", acMm2: 1.5 }, ctx(12));
  assert.ok(thin.checks.some((c) => c.level === "fail" && c.title === "AC cable too thin"));
  const { siteExtremes } = await import("@/lib/engineering/climate");
  const kol = siteExtremes(22.58, 88.4);
  assert.ok(kol.minC >= 6 && kol.minC <= 10 && kol.maxAmbC >= 39 && kol.maxAmbC <= 43, JSON.stringify(kol));
  assert.ok(siteExtremes(27.04, 88.27).minC < 0, "Darjeeling is a hill station");
  assert.ok(siteExtremes(23.3, 86.4).maxAmbC >= 45, "Purulia is hot");
});

test("panel size: module must match the panels drawn in the model", async () => {
  const { panelSizeMatch } = await import("@/lib/engineering/calc");
  const model = { longMm: 2382, shortMm: 1134, varies: false, sizes: [] };
  assert.ok(panelSizeMatch({ lengthMm: 2382, widthMm: 1134 }, model).ok);
  assert.ok(panelSizeMatch({ lengthMm: 1134, widthMm: 2380 }, model).ok, "orientation does not matter");
  const r = panelSizeMatch({ lengthMm: 2278, widthMm: 1134 }, model);
  assert.equal(r.ok, false);
  assert.equal(r.dLong, 104);
  assert.ok(panelSizeMatch({ lengthMm: 2000, widthMm: 1000 }, null).ok, "no model size → no check");
  const { modelPanelSize } = await import("@/lib/engineering/store");
  const rect = (l: number, w: number) => ({ tris: [0, 0, 0, l, 0, 0, l, 0, w, 0, 0, 0, l, 0, w, 0, 0, w] });
  const one = modelPanelSize([rect(2.382, 1.134), rect(2.382, 1.134), rect(2.382, 1.134)])!;
  assert.deepEqual([one.longMm, one.shortMm, one.varies], [2382, 1134, false]);
  assert.equal(modelPanelSize([rect(2.382, 1.134), rect(2.382, 1.134), rect(1.722, 1.134)])!.varies, true);
});

test("AC cable cores follow the inverter phase", async () => {
  const { acCoreChoices } = await import("@/lib/engineering/calc");
  assert.deepEqual(acCoreChoices(1), ["2C", "3C"]);
  assert.deepEqual(acCoreChoices(3), ["3.5C", "4C", "5C"]);
  const { groups } = orientationGroups([...Array(12)].map(() => facing(180, 15)), 0);
  const d = suggestDesign(groups, mod, dual);
  const phase = d.inverter.phase;
  const wrong = phase === 1 ? "4C" : "2C";
  const r = evaluate({ ...d, acCores: wrong }, ctx(12));
  assert.ok(r.cables[1].spec.startsWith(phase === 1 ? "2C" : "4C"), r.cables[1].spec);
  assert.deepEqual(r.cableOptions.acCores, acCoreChoices(phase));
});

test("connection diagram: company layout with this design's ratings", async () => {
  const { buildConnection, discomFor } = await import("@/lib/engineering/connection");
  const { groups } = orientationGroups([...Array(12)].map(() => facing(180, 15)), 0);
  const d = suggestDesign(groups, mod, dual);
  const r = evaluate(d, ctx(12));
  const dia = buildConnection(d, r, { code: "EGS-1", discom: discomFor(22.57, 88.36) });
  const texts = dia.shapes.filter((s) => s.t === "text").map((s) => (s as { text: string }).text);
  for (const t of ["SOLAR PANELS", "DCDB BOX", "INVERTER", "ACDB BOX", "CONSUMPTION METER", "MAIN SWITCH", "AC BUSBAR BOX", "MCB", "GENERATION METER", "HOME LOAD", "WBSEDCL"]) assert.ok(texts.includes(t), t);
  const mcbA = r.protection.acMcb.match(/MCB (\d+) A/)![1];
  assert.ok(texts.some((t) => t.startsWith(`MCB ${mcbA} A`)));
  assert.equal(discomFor(19.07, 72.88), "DISCOM");
});

test("bifacial rear gain: height, roof and mounting", async () => {
  const { bifacialResult } = await import("@/lib/engineering/bifacial");
  const topcon = { make: "X", model: "Y", wp: 590, tech: "N-type TOPCon bifacial" } as never;
  const perc = { make: "X", model: "Z", wp: 540, tech: "Mono PERC" } as never;
  const g = (module: never, mounting: "elevated" | "flush", surface: "concrete" | "white", albedo: number, heightM: number | null) =>
    bifacialResult({ module, mounting, rear: { surface, albedo, heightM } });
  const high = g(topcon, "elevated", "concrete", 0.25, 2);
  assert.ok(high.bifacial && high.gainPct >= 4 && high.gainPct <= 6.5, `concrete 2 m: ${high.gainPct}`);
  assert.ok(g(topcon, "elevated", "white", 0.6, 2).gainPct > 10, "white roof");
  assert.ok(g(topcon, "elevated", "concrete", 0.25, 0.4).gainPct < high.gainPct / 1.5, "low structure gains less");
  assert.equal(g(topcon, "flush", "concrete", 0.25, 2).gainPct, 0, "flush: no rear light");
  const mono = g(perc, "elevated", "concrete", 0.25, 2);
  assert.equal(mono.gainPct, 0);
  assert.ok(mono.ifBifacial > 3, "shows what a bifacial module would add");
});

test("PAN extras: IAM, low light, diode model and tolerance feed the losses", async () => {
  const { diodePoint, iamAt, moduleLosses, relEffAt } = await import("@/lib/engineering/module-model");
  const m = {
    make: "T", model: "BiN", wp: 700, tech: "Mono bifacial", cells: "132 half-cut", voc: 48.58, isc: 18.31, vmp: 40.49, imp: 17.29,
    tkVoc: -0.242, tkPmax: -0.291, tkIsc: 0.04, lengthMm: 2384, widthMm: 1303, weightKg: 39, maxSeriesFuseA: 30, maxSystemV: 1500, dcr: false,
    tolUpPct: 2, iam: [[0, 1], [50, 0.996], [60, 0.983], [70, 0.951], [80, 0.793], [90, 0]] as [number, number][],
    lowLight: [[800, -0.51], [600, -0.84], [400, -1.07], [200, -1.81]] as [number, number][],
    diode: { rs: 0.166, rsh: 510, rsh0: 2000, rshExp: 5.5, gamma: 1.04, muGamma: -0.0003, ncs: 66, ncp: 2, muIscMa: 7.4 },
  };
  const stc = diodePoint(m, 25, 1000)!;
  assert.ok(Math.abs(stc.voc - 48.58) < 0.01 && Math.abs(stc.pmp - 700) < 0.1);
  const hot = diodePoint(m, 70, 1000)!;
  assert.ok(hot.vmp < 37 && hot.vmp > 33, `hot Vmp ${hot.vmp}`);
  assert.equal(iamAt(m, 60), 0.983);
  assert.ok(Math.abs(relEffAt(m, 300) - -1.44) < 0.01);
  const g = [{ normal: [0, Math.cos(0.17), Math.sin(0.17)] as [number, number, number], tilt: 10, count: 10 }];
  const l = moduleLosses(m, g, { lat: 22.57, lng: 88.36, northOffsetDeg: 0 });
  assert.ok(l.iamPct > 0.8 && l.iamPct < 3, `iam ${l.iamPct}`);
  assert.ok(l.lowLightPct > 0.3 && l.lowLightPct < 2, `low light ${l.lowLightPct}`);
  assert.equal(l.qualityPct, -0.5);
  assert.equal(l.iamSource, "pan");
  // without a PAN profile: PVsyst's default "Fresnel, AR coating" (not ASHRAE b0 = 0.05)
  assert.equal(iamAt({}, 60), 0.963);
  assert.equal(iamAt({}, 0), 1);
  const typical = moduleLosses({ ...m, iam: undefined, lowLight: undefined, diode: undefined, tolUpPct: undefined }, g, { lat: 22.57, lng: 88.36, northOffsetDeg: 0 });
  assert.equal(typical.iamSource, "typical");
  assert.equal(typical.lowLightSource, "typical");
  assert.ok(typical.iamPct > 2 && typical.iamPct < 4, `Fresnel AR IAM ${typical.iamPct}`);
  assert.ok(l.iamPct < typical.iamPct, "this PAN profile reflects less than the default");
  assert.equal(typical.lidPct, 2, "p-type default LID");
});

test("mixed mounting: tin-shed (flush) and raised panels become their own groups with their own answers", async () => {
  const { detectedMounts, mixedMounts, mountingSummary } = await import("@/lib/engineering/bifacial");
  // 4 panels flush on a tin shed and 4 on a raised structure, all facing south 15°
  const normals = [...Array(8)].map(() => facing(180, 15));
  const heights = [0.12, 0.15, 0.1, 0.14, 1.8, 1.9, 1.7, 1.85];
  const { groups, of } = orientationGroups(normals, 0, heights);
  assert.deepEqual(groups.map((g) => [g.id, g.count, g.mount]), [["A", 4, "flush"], ["B", 4, "elevated"]]);
  assert.match(groups[0].label, /flush/);
  assert.match(groups[1].label, /raised 1\.9 m/);
  assert.deepEqual(of, ["A", "A", "A", "A", "B", "B", "B", "B"]);
  assert.ok(mixedMounts(groups));
  // without heights (older processing) nothing changes
  assert.equal(orientationGroups(normals, 0).groups.length, 1);

  const d = suggestDesign(groups, mod, dual);
  const all = evaluate({ ...d, mounting: "elevated" }, ctx(8));
  const mixed = { ...d, mounts: detectedMounts(groups, d) };
  assert.equal(mixed.mounts.A.mounting, "flush");
  assert.equal(mixed.mounts.A.rear.surface, "tin");
  assert.equal(mixed.mounts.B.mounting, "elevated");
  assert.equal(mixed.mounts.B.rear.heightM, 1.9);
  const rm = evaluate(mixed, ctx(8));
  // the tin-shed half runs hotter: more heat loss than all-raised, less than all-flush
  const allFlush = evaluate({ ...d, mounting: "flush" }, ctx(8));
  assert.ok(rm.thermal.annualLossPct > all.thermal.annualLossPct && rm.thermal.annualLossPct < allFlush.thermal.annualLossPct,
    `${all.thermal.annualLossPct} < ${rm.thermal.annualLossPct} < ${allFlush.thermal.annualLossPct}`);
  assert.match(mountingSummary(mixed)!, /A South 15° \(4 panels\): flush on tin/);

  // bifacial: only the raised half gets rear light → about half the all-raised gain
  const bif = { ...mod, tech: "N-type TOPCon bifacial", bifacial: true };
  const raisedAll = evaluate({ ...d, module: bif, mounting: "elevated", rear: { surface: "concrete", albedo: 0.25, heightM: 1.8 } }, ctx(8)).bifacial.gainPct;
  const half = evaluate({ ...mixed, module: bif, mounts: { ...mixed.mounts, B: { mounting: "elevated", rear: { surface: "concrete", albedo: 0.25, heightM: 1.8 } } } }, ctx(8)).bifacial;
  assert.ok(Math.abs(half.gainPct - raisedAll / 2) <= 0.2, `${half.gainPct} vs ${raisedAll}/2`);
  assert.deepEqual(half.parts!.map((x) => [x.group, x.flush]), [["A", true], ["B", false]]);
});


// ---------------------------------------------------------------- hybrid + battery must not touch on-grid designs

/**
 * Checks, BOM, protection, cables, earthing, losses and result keys of a 10-panel on-grid design, without and with an
 * energy estimate, as produced by the code before the battery engine (commit a3c4ced). Decision 5: byte-for-byte the same.
 */
const ONGRID_SNAPSHOT = [{"score":"warn","checks":[["warn","MPPT 1: close to the voltage limit"],["ok","MPPT 1: hot-day voltage"],["ok","MPPT 1: current"],["ok","Panel temperature"],["ok","DC/AC ratio"],["ok","Inverter: single phase, 230 V"],["ok","Inverter matches the supply"],["ok","Earthing"]],"bom":[{"item":"Solar PV module","spec":"Waaree Mono PERC 550 Wp (DCR) · 550 Wp Mono PERC · DCR","qty":10,"unit":"nos"},{"item":"Grid-tie inverter","spec":"Growatt MIN 5000TL-X · 5 kW · single phase · 2 MPPT","qty":1,"unit":"nos"},{"item":"Mounting structure","spec":"As per the 3D design","qty":1,"unit":"set"},{"item":"DC cable","spec":"4 mm² Cu solar cable (red & black)","qty":50,"unit":"m (approx.)"},{"item":"AC cable","spec":"2C × 10 mm² Aluminium armoured (XLPE) + bimetallic lugs","qty":20,"unit":"m (approx.)"},{"item":"DCDB & ACDB","spec":"With isolator, SPDs, MCB (ratings in Protection)","qty":1,"unit":"set"},{"item":"Earthing","spec":"3 chemical earth pits (DC, AC, LA) · 4 mm² Cu green earth wire, 10 mm² Cu for LA","qty":3,"unit":"pits"},{"item":"Lightning arrester","spec":"Conventional, 1 m spike","qty":1,"unit":"nos"},{"item":"Net meter & solar meter","spec":"As per DISCOM (1-phase)","qty":1,"unit":"set"}],"protection":{"dcIsolator":"2-pole DC isolator 20 A, 600 V DC, one per MPPT","dcSpd":"Type II DC SPD, Ucpv ≥ 630 V (use 1000 V DC), 20/40 kA","fuses":null,"acMcb":"2-pole MCB 32 A, C-curve, 10 kA","acSpd":"Type II AC SPD, 275 V, 1P + N, 20/40 kA","rccb":"2-pole RCCB 40 A, 300 mA (where the DISCOM requires it)"},"cables":[["DC string cable",4,"4 mm² Cu solar cable, 1.5 kV DC, EN 50618 / IS 17293 (red +, black −)"],["AC cable (inverter → ACDB → meter)",10,"2C × 10 mm² Al XLPE armoured, 1.1 kV (IS 7098), Al-Cu bimetallic lugs at the inverter & MCB"],["Equipment earthing (DC side)",4,"4 mm² Cu, green, PVC insulated"],["Equipment earthing (AC side)",4,"4 mm² Cu, green, PVC insulated"],["Lightning arrester down conductor",10,"10 mm² Cu"]],"earthing":[["Module frames (earthing clips / lugs on every module)","Mounting structure (each row bonded)","DCDB enclosure and DC SPD earth terminal"],["Inverter body / PE terminal","ACDB enclosure and AC SPD earth terminal","Meter box / RCCB earth"],["Conventional lightning arrester (spike) at least 1 m above the highest module","Separate down conductor, not run with PV cables"]],"losses":[["Reflection at the glass (incidence angle, IAM)",2.5761678291987944],["Low light (efficiency in weak sun)",1.2283486184281878],["Panel temperature",8.62837336055069],["Light-induced degradation (LID, first months)",2],["Orientation / string mismatch",0],["DC cable (over the year)",0.3585183788326618],["Inverter conversion",2.0999999999999943],["Inverter clipping",0],["String voltage (start-up, MPPT range, efficiency)",0.00021980735567340227],["AC cable (over the year)",0.56]],"keys":["acKw","bifacial","bom","cableOptions","cables","checks","clippingPct","dcAcRatio","dcKwp","earthing","inverters","losses","mismatchPct","moduleLoss","mppts","panelsAvailable","panelsUsed","protection","score","stringRange","stringShade","thermal","voltageLossPct","yieldModel"]},{"score":"warn","checks":[["warn","MPPT 1: close to the voltage limit"],["ok","MPPT 1: hot-day voltage"],["ok","MPPT 1: current"],["ok","Panel temperature"],["ok","DC/AC ratio"],["ok","Inverter: single phase, 230 V"],["ok","Inverter matches the supply"],["ok","Earthing"]],"bom":[{"item":"Solar PV module","spec":"Waaree Mono PERC 550 Wp (DCR) · 550 Wp Mono PERC · DCR","qty":10,"unit":"nos"},{"item":"Grid-tie inverter","spec":"Growatt MIN 5000TL-X · 5 kW · single phase · 2 MPPT","qty":1,"unit":"nos"},{"item":"Mounting structure","spec":"As per the 3D design","qty":1,"unit":"set"},{"item":"DC cable","spec":"4 mm² Cu solar cable (red & black)","qty":50,"unit":"m (approx.)"},{"item":"AC cable","spec":"2C × 10 mm² Aluminium armoured (XLPE) + bimetallic lugs","qty":20,"unit":"m (approx.)"},{"item":"DCDB & ACDB","spec":"With isolator, SPDs, MCB (ratings in Protection)","qty":1,"unit":"set"},{"item":"Earthing","spec":"3 chemical earth pits (DC, AC, LA) · 4 mm² Cu green earth wire, 10 mm² Cu for LA","qty":3,"unit":"pits"},{"item":"Lightning arrester","spec":"Conventional, 1 m spike","qty":1,"unit":"nos"},{"item":"Net meter & solar meter","spec":"As per DISCOM (1-phase)","qty":1,"unit":"set"}],"protection":{"dcIsolator":"2-pole DC isolator 20 A, 600 V DC, one per MPPT","dcSpd":"Type II DC SPD, Ucpv ≥ 630 V (use 1000 V DC), 20/40 kA","fuses":null,"acMcb":"2-pole MCB 32 A, C-curve, 10 kA","acSpd":"Type II AC SPD, 275 V, 1P + N, 20/40 kA","rccb":"2-pole RCCB 40 A, 300 mA (where the DISCOM requires it)"},"cables":[["DC string cable",4,"4 mm² Cu solar cable, 1.5 kV DC, EN 50618 / IS 17293 (red +, black −)"],["AC cable (inverter → ACDB → meter)",10,"2C × 10 mm² Al XLPE armoured, 1.1 kV (IS 7098), Al-Cu bimetallic lugs at the inverter & MCB"],["Equipment earthing (DC side)",4,"4 mm² Cu, green, PVC insulated"],["Equipment earthing (AC side)",4,"4 mm² Cu, green, PVC insulated"],["Lightning arrester down conductor",10,"10 mm² Cu"]],"earthing":[["Module frames (earthing clips / lugs on every module)","Mounting structure (each row bonded)","DCDB enclosure and DC SPD earth terminal"],["Inverter body / PE terminal","ACDB enclosure and AC SPD earth terminal","Meter box / RCCB earth"],["Conventional lightning arrester (spike) at least 1 m above the highest module","Separate down conductor, not run with PV cables"]],"losses":[["Shading (year average)",0],["Reflection at the glass (incidence angle, IAM)",3.03],["Dust on the panels (cleaned every 1–2 weeks)",3.09],["Low light (efficiency in weak sun)",1.23],["Panel temperature",8.61],["Light-induced degradation (LID, first months)",2],["Module mismatch",2],["Orientation / string mismatch",0],["DC cable (over the year)",0.36],["Inverter conversion",2.43],["Inverter clipping",0],["String voltage (start-up, MPPT range, efficiency)",0],["AC cable (over the year)",0.56],["Grid outages and downtime (unavailability)",2]],"keys":["acKw","bifacial","bom","cableOptions","cables","chain","checks","clippingPct","dcAcRatio","dcKwp","earthing","inverters","losses","mismatchPct","moduleLoss","mppts","panelsAvailable","panelsUsed","protection","score","stringRange","stringShade","thermal","voltageLossPct","yieldModel"]}];

test("on-grid design unchanged by the battery engine: snapshot of checks, BOM, protection, cables, earthing and losses", () => {
  const south10 = Array.from({ length: 10 }, () => facing(180, 15));
  const E = estimateEnergy({ lat: 22.57, lng: 88.36, northOffsetDeg: 0, panels: south10.map((normal) => ({ normal, uc: 25 })), shadeAt: () => south10.map(() => 0) });
  const { groups } = orientationGroups(south10, 0);
  const d = suggestDesign(groups, mod, dual);
  const snap = (dd: typeof d) => [null, E].map((energy) => {
    const r = evaluate(dd, { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy, panelsAvailable: 10, supply: { phase: 1, sanctionedKw: 5 } });
    return { score: r.score, checks: r.checks.map((c) => [c.level, c.title]), bom: r.bom, protection: r.protection, cables: r.cables.map((c) => [c.label, c.mm2, c.spec]), earthing: r.earthing.map((e) => e.connects), losses: r.losses.map((l) => [l.label, l.pct]), keys: Object.keys(r).sort() };
  });
  assert.deepEqual(JSON.parse(JSON.stringify(snap(d))), ONGRID_SNAPSHOT);
  // an explicit "ON_GRID", and the survey's newer fields, change nothing
  const full = (dd: typeof d, supply: Parameters<typeof evaluate>[1]["supply"]) => evaluate(dd, { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: E, panelsAvailable: 10, supply });
  const plain = full(d, { phase: 1, sanctionedKw: 5 });
  assert.deepEqual(full({ ...d, systemType: "ON_GRID" }, { phase: 1, sanctionedKw: 5 }), plain);
  assert.deepEqual(full(d, { phase: 1, sanctionedKw: 5, systemType: "HYBRID", monthlyUnits: 300, backup: null }), plain);
  assert.equal(plain.battery, undefined);
  assert.equal(plain.protection.batteryBreaker, undefined);
  // the SLD of an on-grid design is the same too
  assert.deepEqual(buildSld({ ...d, systemType: "ON_GRID" }, plain, { code: "X" }), buildSld(d, plain, { code: "X" }));
});
