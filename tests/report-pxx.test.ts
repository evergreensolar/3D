// The PVsyst comparison round: P50 to P99 with the performance ratio of each, one rounding of each figure, the rear-side
// row of the loss summary, honest voltage and cable notes, drawings of large systems, and approved designs left alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
process.env.EVG_DATA_DIR ??= mkdtempSync(path.join(tmpdir(), "pxx-"));
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, stringLimits, suggestDesign } from "@/lib/engineering/calc";
import { buildSld, textWidth, type SldItem } from "@/lib/engineering/sld";
import { buildConnection } from "@/lib/engineering/connection";
import { earthSize } from "@/lib/engineering/ratings";
import { evaluateSaved, finalEstimate } from "@/lib/engineering/yield";
import { estimateEnergy, type EnergyEstimate } from "@/lib/energy/model";
import { monthPr, pxxRows, sigmaPct, yearPr, Z } from "@/lib/energy/losschain";
import { electricalOf } from "@/lib/erp/final-package";
import { pxxSummary } from "@/lib/erp/service";
import { reportRevKey, showsPxx } from "@/lib/processing/server";
import { storage } from "@/lib/storage";
import type { EngineeringDesign, InverterSpec, ModuleSpec } from "@/lib/engineering/types";

const D2R = Math.PI / 180;
const facing = (az: number, t: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(t * D2R), Math.cos(t * D2R), -Math.cos(az * D2R) * Math.sin(t * D2R)];
const S = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod: ModuleSpec = { ...defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!, tech: "N-type TOPCon bifacial", bifacial: true, maxSystemV: 1500 };
/** An invented 33 kW three-phase inverter, best near 720 V. */
const inv: InverterSpec = { ...defaultInverters().find((i) => i.phase === 3)!, make: "Sample", model: "S-33K", acKw: 33, maxAcA: 53, nomAcA: undefined, maxDcV: 1100, mpptMinV: 180, mpptMaxV: 1000, startV: 200, mpptCount: 3, stringsPerMppt: 2, maxInputA: 40, maxIscA: 50, maxDcKw: 50, nomDcV: 720 };
const home = defaultInverters().find((i) => i.model === "MIN 5000TL-X")!;
const LENS = [17, 17, 17, 16, 16, 16, 16, 16, 18, 18, 16, 16, 16, 17, 17]; // an invented large roof: 5 inverters, one string on each of 15 MPPTs
const COUNT = LENS.reduce((a, b) => a + b, 0);
const azOf = (k: number) => (k < 8 ? 160 : 340);
const normals = LENS.flatMap((n, k) => Array.from({ length: n }, () => facing(azOf(k), 7)));
const E = estimateEnergy({ ...S, panels: normals.map((normal) => ({ normal, uc: 29 })), shadeAt: () => normals.map(() => 0.02) });
const { groups } = orientationGroups(normals, 0);
const groupAt = (k: number) => groups.find((g) => Math.abs(g.azimuth - azOf(k)) < 20)!.id;
function large(o: Partial<EngineeringDesign> = {}): EngineeringDesign {
  const d = suggestDesign(groups, mod, inv, 5);
  d.mppts = LENS.map((count, k) => ({ strings: [{ segments: [{ group: groupAt(k), count }] }] }));
  return { ...d, mounting: "elevated", rear: { surface: "concrete", albedo: 0.25, heightM: 2 }, dcRunM: 80, acRunM: 40, acCable: "al", ...o };
}
const run = (d: EngineeringDesign, x: object = {}) => evaluate(d, { ...S, energy: E, panelsAvailable: COUNT, ...x });
const project = { code: "T-1", customerName: "Sample", customerMobile: "9", address: "Kolkata", latitude: S.lat, longitude: S.lng, northOffsetDeg: 0, systemSizeKw: (COUNT * 550) / 1000, shareToken: "x", panelMake: null, panelModel: null, panelWattage: 550, finance: null };
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");
const finalOf = (d: EngineeringDesign, r = run(d)) => finalEstimate(project as never, { engineering: null, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: COUNT }, { engineering: { design: d, result: r } });

/** The words of each page (pdfkit writes one content stream a page). */
function pages(pdf: Buffer): string[] {
  const raw = pdf.toString("latin1"), out: string[] = [], re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length, end = raw.indexOf("endstream", start);
    let body: string;
    try { body = inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { continue; }
    const lines = [...body.matchAll(/\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g)].map((t) => [...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
    if (lines.length) out.push(lines.join("\n"));
  }
  return out;
}

test("P50 to P99: energy and performance ratio of each, from the estimate's own P50, P90 and PR", () => {
  const f = finalOf(large()), e = f.estimate!, rows = pxxRows(e, e.assumptions.uncertainty), s = sigmaPct(e.assumptions.uncertainty);
  assert.deepEqual(rows.map((r) => r.key), ["P50", "P75", "P90", "P95", "P99"]);
  assert.equal(Math.round(rows[0].perKwp * f.kwp!), f.annualKwh);
  assert.equal(Math.round(rows[2].perKwp * f.kwp!), f.p90Kwh);
  rows.forEach((r, i) => {
    assert.ok(Math.abs(r.ofP50 - (1 - (r.z * s) / 100)) < 1e-9, `${r.key} ${r.ofP50}`);
    assert.equal(r.pr, Math.round(yearPr(e)! * r.ofP50 * 1000) / 1000);
    if (i) assert.ok(r.perKwp < rows[i - 1].perKwp && r.pr! < rows[i - 1].pr!);
  });
  assert.equal(Z.p99, 2.3263);
  assert.equal(pxxRows({ annual: { clean: 1000 } })[3].pr, null, "no PR known: none made up");
});

test("PDF: every Pxx row with its PR; the year's units and the monthly PR are the same number on every page", async () => {
  const { buildReportPdf } = await import("@/lib/report/pdf");
  const m12 = [...Array(12)].map(() => ({ shadedPct: 1 }));
  const d = large(), r = run(d), f = finalOf(d, r), e = f.estimate!;
  const pdf = await buildReportPdf({
    project: project as never, version: { number: 1, processedAt: new Date() } as never, images: [],
    summary: { annualPct: 1, months: m12, hours: [9, 12], matrix: m12.map(() => [1, 1]), method: "m", panelAreaM2: 20 } as never,
    liveUrl: "http://x", detectedPanelCount: COUNT, energy: E, layout: { tiltDeg: 7, azimuthDeg: 160, structureHeightM: 2, structureType: "Elevated" } as never,
    engineering: { design: d, result: r }, final: f,
  });
  const all = pages(pdf), at = (t: string) => all.find((x) => x.includes(t))!.split("\n");
  const px = at("Expected generation: P50, P75, P90, P95, P99");
  for (const row of pxxRows(e, e.assumptions.uncertainty)) {
    const i = px.indexOf(row.meaning);
    assert.ok(i > 0, row.key);
    assert.deepEqual(px.slice(i + 2, i + 6), [row.perKwp.toFixed(1), n0(row.perKwp * f.kwp!), `${(row.ofP50 * 100).toFixed(1)} %`, row.pr!.toFixed(3)], row.key);
  }
  assert.ok(px.some((l) => l.includes(sigmaPct(e.assumptions.uncertainty).toFixed(2))), "sigma is still shown");
  assert.ok(px.join(" ").includes("no P100") && px.join(" ").includes("a poor year has less sun"));
  // one figure: nothing near P50 or P90 that is not P50 or P90
  const near = [...all.join("\n").matchAll(/\d{1,2},\d{2},\d{3}/g)].map((x) => Number(x[0].replace(/,/g, "")));
  for (const want of [f.annualKwh!, f.p90Kwh!]) assert.deepEqual([...new Set(near.filter((x) => Math.abs(x - want) <= 25))], [want]);
  // the year row and the monthly PR of the two tables
  const bal = at("Balances and main results"), nor = at("Normalised production and performance ratio");
  const row = (t: string[], name: string, k: number) => { const i = t.indexOf(name); return t.slice(i + 1, i + 1 + k); };
  for (const [i, name] of ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].entries()) {
    assert.equal(row(bal, name, 8)[7], row(nor, name, 6)[5], name);
    assert.equal(row(bal, name, 8)[7], monthPr(e.months[i])!.toFixed(3));
  }
  assert.equal(row(bal, "Year", 8)[6], n0(f.annualKwh!));
  assert.equal(row(bal, "Year", 8)[7], yearPr(e)!.toFixed(3));
  assert.equal(row(nor, "Year", 6)[5], yearPr(e)!.toFixed(3));
  // the rear side has its own line, as a gain, and the lines end at P50
  const gen = at("Where the sunlight goes");
  assert.match(gen[gen.findIndex((l) => l.includes("rear side of the panels")) + 1], /^\+\d/);
});

test("loss summary: a rear-side row only when there is rear light, and the figures between are the chain's", async () => {
  const { lossSummary } = await import("@/lib/energy/loss-summary");
  const e = finalOf(large()).estimate!, ls = lossSummary(e.lossChain!, e.annual.clean)!;
  assert.ok(ls.rows.some((x) => /rear side/.test(x.label) && x.pct < -1));
  assert.equal(ls.rows.at(-1)!.after, e.annual.clean);
  assert.equal(ls.rows.find((x) => /DC wiring/.test(x.label))!.after, e.lossChain!.find((s) => s.key === "eArray")!.value);
  assert.ok(!lossSummary(E.lossChain!)!.rows.some((x) => /rear side/.test(x.label)));
});

test("string voltage: long strings a little below the best are a note with a true advice; short ones stay a warning", () => {
  const d = large(), r = run(d), L = stringLimits(mod, inv, d.site);
  assert.ok(!r.checks.some((c) => /voltage too (low|high)/.test(c.title)), r.checks.map((c) => c.title).join(" | "));
  const note = r.checks.find((c) => c.title.includes("a little below the inverter's best"))!;
  assert.equal(note.level, "ok");
  const n = Number(note.detail.match(/Strings of (\d+) panels/)![1]);
  assert.ok(n > 16 && n <= L.nHi, note.detail);
  assert.ok(!note.detail.includes("Use at least"));
  // the loss itself is not changed by the wording
  assert.equal(r.voltageLossPct, run(d, { rules: 2 }).voltageLossPct);
  assert.ok(r.voltageLossPct > 0.2);
  // far below the best, though it starts and tracks all year: the note does not say "a little"
  const far = run({ ...d, inverter: { ...inv, nomDcV: 1000 } });
  const below = far.checks.filter((c) => /voltage .*below the inverter's best/.test(c.title));
  assert.ok(below.length && below.every((c) => c.level === "ok" && !c.title.includes("a little")), below[0]?.title);
  assert.ok(far.mppts.some((x) => x.volt.lossPct >= 0.5 && x.vmpHot < 750));
  const why = (r2: typeof r) => r2.chain!.find((s) => s.key === "invVoltage")!.note!;
  assert.ok(why(r).includes("a little below") && why(far).includes("below the inverter's best") && !why(far).includes("a little"), why(far));
  // truly short: 6 panels start late and work below the range
  const short = large(); short.mppts = short.mppts.map((m, k) => (k ? m : { strings: [{ segments: [{ group: groupAt(0), count: 6 }] }] }));
  const w = run(short).checks.find((c) => c.title.includes("string voltage too low"))!;
  assert.ok(w.level !== "ok" && Number(w.detail.match(/Use at least (\d+)/)![1]) > 6, w.detail);
  // too high: the advice is a length the inverter can track
  const low: InverterSpec = { ...inv, mpptMaxV: 640, nomDcV: 500 };
  const high = evaluate({ ...large(), inverter: low }, { ...S, energy: E, panelsAvailable: COUNT }).checks.find((c) => c.title.includes("string voltage too high"))!;
  assert.ok(high, "too high");
  assert.ok(Number(high.detail.match(/Use at most (\d+)/)![1]) * stringLimits(mod, low, d.site).vmpCold <= 640, high.detail);
});

test("DC voltage drop: the note names the size that meets the limit, automatic sizing uses it, the SLD does not claim it", () => {
  const thin = run(large({ dcMm2: 4 })), auto = run(large());
  const c = thin.checks.find((x) => x.title === "DC voltage drop")!;
  const mm2 = Number(c.detail.match(/Use (\d+) mm²/)![1]);
  assert.ok(thin.cableOptions.dc.find((x) => x.mm2 === mm2)!.dropPct <= 1.5 && thin.cableOptions.dc.filter((x) => x.mm2 < mm2).every((x) => x.dropPct > 1.5), c.detail);
  assert.equal(auto.cables[0].mm2, mm2, "automatic sizing already picks it");
  assert.ok(!auto.checks.some((x) => x.title === "DC voltage drop"));
  const words = (r: typeof thin, d: EngineeringDesign) => buildSld(d, r).items.flatMap((i) => (i.type === "text" ? [i.text] : [])).join(" ");
  assert.ok(!words(thin, large({ dcMm2: 4 })).includes("Cable sizes for ≤"));
  assert.ok(words(thin, large({ dcMm2: 4 })).includes(`DC ${thin.cables[0].dropPct.toFixed(2)} %`));
  assert.ok(words(auto, large()).includes("Cable sizes for ≤ 1.5 % voltage drop."));
  // nothing long enough: no size is promised
  assert.match(run(large({ dcMm2: 16, dcRunM: 600 })).checks.find((x) => x.title === "DC voltage drop")!.detail, /shorten the run/);
});

test("AC earth: a design that already has the right earth wire is told so, not warned", () => {
  const c = run(large()).checks.find((x) => x.title === "AC earth conductor")!;
  assert.equal(c.level, "ok");
  assert.ok(c.detail.includes(`Use ${earthSize(run(large()).cables[3])} Cu`) && c.detail.includes("already has it"), c.detail);
});

test("material list: the main cable after the ACDB of several inverters is listed", () => {
  const r = run(large()), main = r.cables.find((c) => c.label.startsWith("AC main cable"))!;
  assert.ok(r.bom.find((b) => b.item === "AC main cable")!.spec.includes(`${main.mm2} mm²`));
  assert.equal(r.cables[1].label, "AC cable (each inverter → ACDB)");
});

test("larger systems say building, homes say home", () => {
  const d = large(), r = run(d);
  const words = (x: EngineeringDesign, y: typeof r) => JSON.stringify([buildSld(x, y).items, buildConnection(x, y).shapes]);
  const big = words(d, r);
  assert.ok(big.includes("Building load") && big.includes("Main DB") && big.includes("BUILDING LOAD") && !/home load|house (db|supply)/i.test(big));
  const six = normals.slice(0, 10), hd = suggestDesign(orientationGroups(six, 0).groups, mod, home);
  const small = words(hd, evaluate(hd, { ...S, energy: null, panelsAvailable: 10 }));
  assert.ok(small.includes("Home load") && small.includes("House DB") && small.includes("HOME LOAD") && !/building load/i.test(small));
});

test("SLD of 15 MPPTs: no earth line runs through a box or a surge protector, and the AC cable size is clear of the ACDB", () => {
  const items = buildSld(large(), run(large())).items;
  type Box = Extract<SldItem, { type: "box" }>;
  const solid = items.filter((i): i is Box => i.type === "box" && !i.dashed), spds = items.flatMap((i) => (i.type === "sym" && i.kind === "spd" ? [i] : []));
  for (const w of items) {
    if (w.type !== "wire" || w.kind !== "earth") continue;
    w.pts.slice(1).forEach(([x1, y1], i) => {
      const [x0, y0] = w.pts[i], lo = Math.min(y0, y1), hi = Math.max(y0, y1);
      if (x0 !== x1) return;
      for (const b of solid) assert.ok(!(x0 > b.x && x0 < b.x + b.w && lo < b.y && hi > b.y + b.h), `earth line at ${x0} through ${b.title}`);
      for (const s of spds) assert.ok(!(Math.abs(x0 - s.x) < 8 && lo < s.y - 12 && hi > s.y + 12), `earth line at ${x0} through a surge protector`);
    });
  }
  const down = items.flatMap((i) => (i.type === "wire" && i.kind === "earth" ? i.pts.slice(1).flatMap((p, k) => (p[0] === i.pts[k][0] ? [[p[0], Math.min(p[1], i.pts[k][1]), Math.max(p[1], i.pts[k][1])]] : [])) : []));
  down.forEach(([x, y0, y1], i) => assert.ok(!down.some(([a, b0, b1], j) => j > i && a === x && b0 < y1 && b1 > y0), `two earth lines on top of each other at ${x}`));
  for (const bus of items) {
    if (bus.type !== "wire" || !/earth bus/.test(bus.label ?? "")) continue;
    const [x, y] = bus.labelAt!, end = x + textWidth(bus.label!, 9.5);
    for (const [dx, y0, y1] of down) assert.ok(!(dx > x - 2 && dx < end + 2 && y0 < y && y1 > y - 8), `${bus.label}: an earth line at ${dx} runs through it`);
  }
  const acdb = items.find((i): i is Box => i.type === "box" && i.title.startsWith("ACDB"))!;
  const lab = items.find((i) => i.type === "wire" && /mm² Al$/.test(i.label ?? "")) as Extract<SldItem, { type: "wire" }>;
  assert.ok(lab.labelAt![0] + textWidth(lab.label!, 9.5) <= acdb.x, "AC cable label");
});

test("connection diagram of 15 strings: the strings fit their place", () => {
  const d = large(), t = buildConnection(d, run(d)).shapes.flatMap((s) => (s.t === "text" ? [s] : []));
  const card = t.filter((s) => /15 strings of 16–18 panels/.test(s.text));
  assert.equal(card.length, 2, "caption and system card");
  for (const s of t) {
    const w = textWidth(s.text, s.size, s.bold), x0 = s.anchor === "middle" ? s.x - w / 2 : s.anchor === "end" ? s.x - w : s.x;
    assert.ok(x0 >= 0 && x0 + w <= 1400, `${s.text} leaves the page`);
    if (s.text.includes("on 15 MPPT")) assert.ok(x0 + w < 400, "the caption stays left of the DCDB");
  }
});

test("a design approved with the earlier rules keeps its notes, names, lists and drawings", () => {
  const d = large({ dcMm2: 4 });
  const row = (o: object, lockedAt: Date | null) => ({ engineering: { ...d, ...o } as never, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: COUNT, lockedAt });
  const get = (o: object, at: Date | null) => evaluateSaved(project as never, row(o, at))!.result;
  const old = get({ ratingRules: 2 }, new Date()), now = get({ ratingRules: 4 }, new Date()), three = get({ ratingRules: 3 }, new Date()), open = get({ ratingRules: 2 }, null);
  assert.equal(old.rules, 2);
  assert.ok(!old.oldRatings && now.rules === undefined);
  assert.match(old.checks.find((c) => c.title === "DC voltage drop")!.detail, /even with 4 mm² — shorten the run\.$/);
  assert.ok(!old.bom.some((b) => b.item === "AC main cable"));
  const text = JSON.stringify([buildSld(d, old).items, buildConnection(d, old).shapes]);
  assert.ok(text.includes("Home load") && text.includes("HOME LOAD") && text.includes("Cable sizes for ≤ 1.5 %"));
  assert.deepEqual(open.checks, now.checks);
  const figures = (r: typeof old) => JSON.stringify([r.cables.map((c) => [c.mm2, c.dropPct]), r.chain!.map((s) => [s.key, s.pct, s.value]), r.mppts, r.protection, r.losses.map((l) => l.pct)]);
  assert.equal(figures(old), figures(now), "no figure differs");
  // rules 3: the drawings and notes of today, only the heat and shade figures of its approved PDF
  assert.equal(three.rules, 3);
  assert.equal(JSON.stringify([buildSld(d, three).items, buildConnection(d, three).shapes, three.bom]), JSON.stringify([buildSld(d, now).items, buildConnection(d, now).shapes, now.bom]));
  assert.deepEqual(three.checks.filter((c) => c.title !== "Panel temperature"), now.checks.filter((c) => c.title !== "Panel temperature"));
  assert.notEqual(three.thermal.annualLossPct, now.thermal.annualLossPct);
  assert.ok(Math.abs(three.thermal.annualLossPct - now.thermal.annualLossPct) < 1);
});

test("the P50 to P99 table on the pages: open versions, and approved ones whose PDF has it", async () => {
  let k = 0;
  const put = async (rev: string | null) => { const key = `test/pxx-${process.pid}-${++k}.pdf`; if (rev !== null) await storage().put(reportRevKey(key), Buffer.from(rev), { contentType: "text/plain" }); return key; };
  const lockedAt = new Date();
  assert.equal(await showsPxx({ lockedAt: null, reportKey: null }), true);
  assert.equal(await showsPxx({ lockedAt, reportKey: await put("5\nkw=3.3") }), false);
  assert.equal(await showsPxx({ lockedAt, reportKey: await put(null) }), false);
  assert.equal(await showsPxx({ lockedAt, reportKey: null }), false);
  assert.equal(await showsPxx({ lockedAt, reportKey: await put("6\nkw=3.3") }), true);
});

test("PVERP: P75 and P95 with their PR are extra optional fields of the summary", () => {
  const d = large(), r = run(d), f = finalOf(d, r), e = f.estimate as EnergyEstimate;
  const of = (pxx: boolean) => electricalOf({ eng: { design: d, result: r }, estimate: e, kwp: f.kwp, adjusted: f.annualKwh, p90: f.p90Kwh, pxx })!.generation!;
  const rows = pxxRows(e, e.assumptions.uncertainty), g = of(true);
  assert.equal(of(false).pxx, undefined);
  assert.deepEqual(pxxSummary(undefined), {});
  assert.equal(g.pxx!.find((x) => x.key === "P90")!.kwh, f.p90Kwh);
  const s = pxxSummary(g.pxx);
  assert.deepEqual(Object.keys(s).sort(), ["annualGenerationP75Kwh", "annualGenerationP95Kwh", "performanceRatioP75", "performanceRatioP90", "performanceRatioP95"]);
  assert.deepEqual([s.annualGenerationP75Kwh, s.annualGenerationP95Kwh], [1, 3].map((i) => Math.round(rows[i].perKwp * f.kwp!)), "the PDF's own whole numbers");
  assert.deepEqual([s.performanceRatioP75, s.performanceRatioP90, s.performanceRatioP95], [rows[1].pr, rows[2].pr, rows[3].pr]);
});
