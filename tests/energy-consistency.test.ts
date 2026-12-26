// The same design gives the same size, losses and savings on every surface: the package sent to the ERP follows the
// system size of the pages, its total loss is 1 − PR, and a design that cannot export counts the units used on site.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { processed, roof, SITE } from "./shade-models";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { designStringShade, financeUnitsOf } from "@/lib/engineering/store";
import { evaluateSaved, finalEstimate } from "@/lib/engineering/yield";
import { stringsNote, systemSize } from "@/lib/engineering/size";
import { profileOf, projectFinance } from "@/lib/finance/view";
import { batterySplit, computeFinance, DEFAULT_FINANCE, lostUnits, storageFor } from "@/lib/finance/model";
import { electricalOf, packageFacts, packagePdf } from "@/lib/erp/final-package";
import { reportRevKey, savingsAsApproved } from "@/lib/processing/server";
import { REPORT_REV, SAVINGS_REV } from "@/lib/processing/version";
import { storage } from "@/lib/storage";

const mod615 = defaultModules().find((m) => m.make === "Waaree" && m.wp === 615)!;
const mod550 = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const inv5 = defaultInverters().find((i) => i.model === "SG5.0RS")!;
type Hybrid = Parameters<typeof suggestDesign>[5];

async function surfaces(mod: typeof mod615, inv: typeof inv5, leaveOut: number, hybrid?: Hybrid) {
  const r = await processed(roof("block"));
  const site = { latitude: SITE.lat, longitude: SITE.lng, northOffsetDeg: 0 };
  const { groups } = orientationGroups(r.panels.map((p) => p.normal.toArray() as [number, number, number]), 0, r.heights);
  const d = suggestDesign(groups, mod, inv, 1, undefined, hybrid);
  if (leaveOut) d.mppts.flatMap((m) => m.strings).at(-1)!.segments[0].count -= leaveOut;
  d.stringShade = designStringShade(site as never, r.file, d, r.energy)! as never;
  const p = { id: "x", code: "T-1", customerName: "Test Home", customerMobile: "9000000000", address: "Test Road, Kolkata", ...site,
    systemSizeKw: Math.round(6 * mod.wp) / 1000, panelCount: 6, panelWattage: mod.wp, shareToken: "x", finance: { ...DEFAULT_FINANCE, tariff: 8, monthlyUnits: 300 } } as never;
  const v = { number: 1, processedAt: new Date(), engineering: d, energyEstimate: r.energy, shadingSummary: null, detectedPanelCount: 6, layout: null, designJson: null, lockedAt: null } as never;
  const eng = evaluateSaved(p, v, undefined, hybrid ? { monthlyUnits: financeUnitsOf(p) } : {})!;
  const fin = finalEstimate(p, v, { engineering: eng });
  const electrical = electricalOf({ eng, estimate: fin.estimate, kwp: fin.kwp, adjusted: fin.annualKwh, p90: fin.p90Kwh })!;
  const facts = packageFacts({ designId: "D-1", project: p, version: v, approval: null, consent: null, eng, annualKwh: fin.annualKwh, electrical });
  return { p, v, eng, fin, electrical, facts, size: systemSize(p, v) };
}

test("ERP package: the system size of the pages, with the strings as a note", async () => {
  const s = await surfaces(mod615, inv5, 1);
  assert.equal(s.size.kwp, 3.69);
  assert.equal(s.facts.capacityKw, 3.69, "was 3.075: the kWp of the strings only");
  assert.equal(s.facts.panelCount, 6);
  assert.equal(s.facts.stringsNote, stringsNote(s.size));
  assert.equal(s.facts.stringsNote, "5 of 6 panels in strings · 3.08 kWp");
  assert.equal(s.facts.capacityInStringsKw, 3.075, "the kWp the units a year are for");
  assert.equal(s.electrical.params.find((x) => x.label === "DC capacity")!.value, "3.075 kWp (5 × 615 Wp)", "was rounded to 3.1");
  assert.equal(s.facts.annualKwh, s.fin.annualKwh);
  assert.ok((await packagePdf(s.facts, null, "http://x")).length > 1000);
  const all = await surfaces(mod615, inv5, 0);
  assert.equal(all.facts.capacityKw, 3.69);
  assert.equal(all.facts.stringsNote, undefined);
  assert.equal(all.facts.capacityInStringsKw, undefined);
});

test("ERP package: the total loss is 1 − performance ratio", async () => {
  const hyb = defaultHybridInverters()[0], bat = defaultBatteries()[0];
  for (const s of [await surfaces(mod615, inv5, 0), await surfaces(mod550, hyb, 0, { systemType: "HYBRID", battery: bat } as Hybrid)]) {
    const chain = s.fin.estimate!.lossChain!;
    const pr = chain.find((x) => x.key === "eGrid")!.value / chain.find((x) => x.key === "globInc")!.value;
    assert.equal(s.electrical.totalLossPct, Math.round((1 - pr) * 1000) / 10);
  }
});

test("off-grid savings: units used on site, the same as the battery simulation, not the lost ones", async () => {
  const s = await surfaces(mod550, defaultHybridInverters()[0], 0, { systemType: "OFF_GRID", battery: defaultBatteries()[0] } as Hybrid);
  const sim = s.eng.result.battery!.sim!;
  const served = sim.annual.loadKwh - sim.annual.unservedKwh;
  const r = projectFinance(s.p, s.fin.estimate, s.fin.kwp, s.eng.result.battery)!.result;
  assert.equal(r.settlement, "OFF_GRID");
  // the battery page and the savings page tell the same story (2 %: battery losses and self-discharge)
  assert.ok(Math.abs(r.split!.selfUsedUnits / served - 1) < 0.025, `${r.split!.selfUsedUnits} used, ${Math.round(served)} served`);
  assert.equal(r.coveredUnits, r.split!.selfUsedUnits);
  assert.ok(r.offsetPct! <= 100, `solar cannot cover ${r.offsetPct} % of the use without a grid`);
  assert.equal(r.co2TonnesYear, Math.round(r.coveredUnits! * 0.716 / 100) / 10);
  assert.ok(r.coveredUnits! < r.firstYearUnits);
  // the year's use stays the customer's figure
  assert.ok(Math.abs(r.months.reduce((n, m) => n + m.use!, 0) - 3600) <= 6);
  // a version approved with the earlier savings keeps them
  const old = projectFinance(s.p, s.fin.estimate, s.fin.kwp, s.eng.result.battery, true)!.result;
  assert.equal(old.coveredUnits, undefined);
  assert.ok(old.offsetPct! > 100);
  assert.ok(old.months.every((m) => m.use === 300));
  assert.ok(old.firstYearSaving < r.firstYearSaving);
});

test("a hybrid with export: only the units used or sent to the grid are credited, whatever the export limit", async () => {
  const s = await surfaces(mod550, defaultHybridInverters()[0], 0, { systemType: "HYBRID", battery: defaultBatteries()[0] } as Hybrid);
  const f = { ...DEFAULT_FINANCE, tariff: 8, monthlyUnits: 300 }, gen = s.fin.estimate!.months.map((m) => m.clean * s.fin.kwp!);
  const at = (limit: number | null, o: object = {}) => {
    const v = { ...(s.v as object), engineering: { ...s.eng.design, exportLimitKw: limit } } as never;
    const bat = evaluateSaved(s.p, v, undefined, { monthlyUnits: 300 })!.result.battery!;
    const fin = { ...f, ...o };
    return { sim: bat.sim!.annual, split: batterySplit(bat)!, r: computeFinance(fin, 3.3, gen, batterySplit(bat)), old: computeFinance(fin, 3.3, gen, { ...batterySplit(bat)!, asApproved: true }) };
  };
  const total = gen.reduce((x, y) => x + y, 0);
  const all = [null, 10, 1, 0.5].map((l) => at(l));
  for (const { sim, r } of all) {
    const units = (total * (sim.pvKwh - sim.unusedKwh - sim.curtailedKwh - (sim.batInAcKwh - sim.batOutKwh * (sim.batInAcKwh / (sim.batInAcKwh + sim.gridChargeKwh))))) / sim.pvKwh;
    assert.ok(Math.abs(r.coveredUnits! - units) < 12, `${r.coveredUnits} counted, ${Math.round(units)} by the simulation`);
    const saving = Math.min(3600, units) * 8 + Math.max(0, units - 3600) * f.exportRate;
    assert.ok(Math.abs(r.firstYearSaving - saving) < 100, `${r.firstYearSaving} against ${Math.round(saving)}`);
    assert.equal(r.co2TonnesYear, Math.round((r.coveredUnits! * 0.716) / 100) / 10);
    assert.equal(lostUnits(r), r.firstYearUnits - r.coveredUnits!);
    assert.equal(r.firstYearUnits, Math.round(total), "the generation stays the design's");
  }
  assert.ok(all[3].sim.unusedKwh > 100 && all[3].split.exportLimited && !all[0].split.exportLimited);
  assert.equal(all[0].r.firstYearSaving, all[1].r.firstYearSaving, "a limit that is never reached changes nothing");
  assert.ok(all[1].r.firstYearSaving > all[2].r.firstYearSaving && all[2].r.firstYearSaving > all[3].r.firstYearSaving, "was the same with every limit");
  // approved with the earlier savings: every unit credited
  const plain = computeFinance(f, 3.3, gen);
  for (const { old } of all) assert.deepEqual([old.firstYearSaving, old.totalSaving, old.co2TonnesYear, old.offsetPct, old.coveredUnits], [plain.firstYearSaving, plain.totalSaving, plain.co2TonnesYear, plain.offsetPct, undefined]);
  // gross metering cannot sell the lost units; without the use, they save nothing
  for (const o of [{ meteringMode: "GROSS" as const }, { monthlyUnits: null }]) {
    const free = at(null, o).r, tight = at(0.5, o).r, rate = "meteringMode" in o ? f.exportRate : 8;
    assert.ok(Math.abs(free.firstYearSaving - tight.firstYearSaving - (free.coveredUnits! - tight.coveredUnits!) * rate) < 10);
    assert.ok(tight.firstYearSaving < free.firstYearSaving);
  }
  const { split, r: a } = all[0];
  // the units bought follow the simulation
  assert.ok(Math.abs(a.split!.importedUnits! - s.eng.result.battery!.sim!.annual.importKwh) < 0.03 * 3600);
  // net billing without a battery: the use of each month adds up to the year's
  const nb = { ...f, meteringMode: "NET_BILLING" as const };
  const r = computeFinance(nb, 3.3, gen, storageFor(nb, profileOf(s.fin.estimate), 3.3, null));
  assert.ok(Math.abs(r.months.reduce((n, m) => n + m.use!, 0) - 3600) <= 6);
  assert.ok(r.months[4].use! > r.months[0].use!, "more in May than in January");
});

test("an approved version keeps its own size when a newer version with other panels has set the project's", async () => {
  const s = await surfaces(mod615, inv5, 0);
  const locked = { ...(s.v as object), lockedAt: new Date() } as never;
  // version 2 (8 panels) was processed after version 1 (6 panels) was approved
  const p2 = { ...(s.p as object), systemSizeKw: 4.92, panelCount: 8 } as never;
  assert.deepEqual([systemSize(p2, locked).kwp, systemSize(p2, locked).panels, systemSize(p2, locked).approved], [3.69, 6, true]);
  const f = packageFacts({ designId: "D-1", project: p2, version: locked, approval: null, consent: null, eng: s.eng, annualKwh: s.fin.annualKwh, electrical: s.electrical });
  assert.deepEqual([f.capacityKw, f.panelCount, f.stringsNote], [3.69, 6, undefined]);
  // the size it was approved with stays while the project's figures are this version's
  assert.equal(systemSize({ ...(s.p as object), systemSizeKw: 3.72, panelCount: 6 } as never, locked).kwp, 3.72);
});

const keys: string[] = [];
const put = async (stamp: string | null) => {
  const key = `test-savings/${randomBytes(6).toString("hex")}.pdf`;
  if (stamp !== null) { keys.push(reportRevKey(key)); await storage().put(reportRevKey(key), Buffer.from(stamp), { contentType: "text/plain" }); }
  return key;
};
before(() => { assert.ok(REPORT_REV >= SAVINGS_REV); });
after(async () => { for (const k of keys) await storage().delete(k).catch(() => {}); });

test("which savings an approved version shows is told by the PDF locked with it", async () => {
  const lockedAt = new Date();
  assert.equal(await savingsAsApproved({ lockedAt: null, reportKey: await put("4\nkw=3.3") }), false, "not approved: corrected");
  assert.equal(await savingsAsApproved({ lockedAt, reportKey: await put("4\nkw=3.3") }), true);
  assert.equal(await savingsAsApproved({ lockedAt, reportKey: await put(null) }), true, "no mark: an old PDF");
  assert.equal(await savingsAsApproved({ lockedAt, reportKey: await put(`${SAVINGS_REV}\nkw=3.3`) }), false);
});
