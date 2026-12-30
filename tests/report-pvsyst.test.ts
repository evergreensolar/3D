// The PVsyst-style generation report: the engineering PDF pages (loss diagram, balances, normalised production,
// P50/P90, ageing), one yearly figure everywhere in the customer PDF, and the ERP package's loss list from the chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { estimateEnergy, MODEL_REV, type EnergyEstimate } from "@/lib/energy/model";
import { chainFactor, p90Factor } from "@/lib/energy/losschain";
import { finalEstimate } from "@/lib/engineering/yield";
import { projectFinance } from "@/lib/finance/view";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const perc = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const dual = defaultInverters().find((i) => i.model === "MIN 5000TL-X")!;
const N = 10;
const south = Array.from({ length: N }, () => facing(180, 15));
// a little shade so the shade rows are not zero
const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 29 })), shadeAt: () => south.map(() => 0.03) });
const design = (energy: EnergyEstimate | null = E) => {
  const d = suggestDesign(orientationGroups(south, 0).groups, { ...perc, degr1Pct: 2, degrYrPct: 0.55 }, dual);
  return { design: d, result: evaluate(d, { ...KOL, energy, panelsAvailable: N }) };
};
const project = (extra: Record<string, unknown> = {}) => ({
  code: "T-9", customerName: "Test", customerMobile: "9", address: "Kolkata", latitude: KOL.lat, longitude: KOL.lng, northOffsetDeg: 0,
  systemSizeKw: 5.5, shareToken: "x", panelMake: null, panelModel: null, panelWattage: 550, finance: null, ...extra,
});
const months12 = [...Array(12)].map(() => ({ shadedPct: 1 }));
const summary = { annualPct: 1, months: months12, hours: [9, 12], matrix: months12.map(() => [1, 1]), method: "m", panelAreaM2: 20 };
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");

/** The text pdfkit wrote (each TJ string decoded), the page count and the text of each page in order. */
function pdfText(pdf: Buffer) {
  const raw = pdf.toString("latin1");
  const parts: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length, end = raw.indexOf("endstream", start);
    if (end < 0) break;
    let body: string;
    try { body = inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { continue; }
    const tj = /\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g;
    let t: RegExpExecArray | null;
    const lines: string[] = [];
    while ((t = tj.exec(body))) lines.push([...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
    if (lines.length) parts.push(lines.join("\n"));
  }
  return { text: parts.join("\n"), pages: (raw.match(/\/Type \/Page\b/g) ?? []).length };
}

async function build(energy: EnergyEstimate, o: { eng?: ReturnType<typeof design> | null; final?: ReturnType<typeof finalEstimate> | null; finance?: unknown; p?: Record<string, unknown> } = {}) {
  const { buildReportPdf } = await import("@/lib/report/pdf");
  return buildReportPdf({
    project: project(o.p) as never, version: { number: 1, processedAt: new Date() } as never, images: [], summary: summary as never,
    liveUrl: "http://x", detectedPanelCount: N, energy, layout: { tiltDeg: 15, azimuthDeg: 180, structureHeightM: 2, structureType: "Elevated" } as never,
    engineering: o.eng ?? null, final: o.final ?? null, finance: (o.finance ?? null) as never,
  });
}

test("engineering PDF: loss diagram, balances, normalised production, P50/P90 and ageing pages; one yearly figure", async () => {
  const eng = design();
  const p = project({ finance: { tariff: 7, monthlyUnits: 600, degradationPct: 0.6 } });
  const f = finalEstimate(p as never, { engineering: null, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: N }, { engineering: eng });
  assert.equal(f.source, "design");
  const fin = projectFinance(p as never, f.estimate, f.kwp);
  assert.equal(fin!.result.firstYearUnits, Math.round(f.estimate!.annual.clean * f.kwp!), "savings from the same figure");
  const pdf = await build(E, { eng, final: f, finance: fin, p: { finance: p.finance } });
  const { text, pages } = pdfText(pdf);
  for (const t of ["Loss diagram over the whole year", "Balances and main results", "Normalised production and performance ratio", "Expected generation: P50, P75, P90, P95", "Ageing: generation year by year", "Loss chain of this design"])
    assert.ok(text.includes(t), `missing page: ${t}`);
  assert.ok(pages >= 15, `pages ${pages}`);
  // the summary page and the generation page carry P50 and P90; no more "±10%" wording
  assert.ok(text.includes("Expected generation (P50, average year)"));
  assert.ok(text.includes(`about ${n0(f.annualKwh!)} units (kWh) per year`), "page 1 P50");
  assert.ok(text.includes(`at least about ${n0(f.p90Kwh!)} units`), "page 1 P90");
  assert.ok(text.includes("Poor year, 1 in 10 (P90)") && text.includes("Performance ratio (PR)"));
  assert.ok(text.includes("Where the sunlight goes"), "seven-line loss summary");
  assert.ok(!/\xb110%/.test(text), "no ±10% wording");
  // the one figure: the electrical pages and the P50 page show the same units a year
  assert.ok(text.includes(`about ${n0(f.annualKwh!)} units (kWh) a year for`), "electrical page P50");
  assert.ok(text.includes(`${n0(f.annualKwh!)} kWh`), "P50 page");
  // a single annual figure: no other "about N units" figure for the year
  const yearly = [...text.matchAll(/(?<!least )about ([\d,]+) units \(kWh\)/g)].map((x) => x[1]);
  assert.ok(yearly.length >= 2 && yearly.every((x) => x === n0(f.annualKwh!)), `yearly figures ${yearly.join(" / ")}`);
  // the migrated note only for converted estimates
  assert.ok(!text.includes("converted from the older model"));
});

test("engineering PDF builds for an estimate without a loss chain (older estimate) and for a converted one", async () => {
  const eng = design(null);
  // the old fake of engineering.test.ts: no revision, no profiles, no chain
  const fake = { annual: { clean: 1400, dirty: 1300, noShade: 1420 }, months: [...Array(12)].map(() => ({ clean: 117, dirty: 110, poa: 150, days: 30 })), assumptions: { soilingCleanPct: 2, soilingDirtyPct: [3, 6], tempCoeffPctPerC: -0.35, inverterEffPct: 97, otherLossPct: 8 }, performanceRatio: 0.78, method: "m" } as unknown as EnergyEstimate;
  // it is converted when read (missing day curves and sunlight from the reference system): a chain, and the note
  const old = pdfText(await build(fake, { eng }));
  assert.ok(old.pages >= 8, `pages ${old.pages}`);
  assert.ok(old.text.includes("Expected generation: P50, P75, P90, P95") && old.text.includes("Ageing: generation year by year"));
  assert.ok(old.text.includes("Loss diagram over the whole year") && old.text.includes("converted from the older model"), "converted: chain and note");
  assert.ok(!/NaN/.test(old.text), "no NaN from the missing fields");
  // a current-revision estimate without a chain (none is stored that way, but the PDF must still build)
  const bare = { ...fake, rev: MODEL_REV, profile: [...Array(12)].map(() => [0]) } as unknown as EnergyEstimate;
  const { text, pages } = pdfText(await build(bare, { eng }));
  assert.ok(pages >= 8, `pages ${pages}`);
  assert.ok(text.includes("Expected generation: P50, P75, P90, P95") && text.includes("Ageing: generation year by year"));
  assert.ok(!text.includes("Loss diagram over the whole year"), "no chain, no diagram");
  assert.ok(!text.includes("Balances and main results"), "no irradiation columns, no balances");
  // a converted estimate carries the note
  const conv = { ...E, migratedFrom: 3 } as EnergyEstimate;
  const t2 = pdfText(await build(conv, { eng })).text;
  assert.ok(t2.includes("converted from the older model"));
  // no design: the estimate for the system size
  const t3 = pdfText(await build(E)).text;
  assert.ok(t3.includes(`about ${n0(E.annual.clean * 5.5)} units (kWh) per year`));
});

test("customer loss summary: seven lines from the sunlight on the panels to the meter multiply out", async () => {
  const { lossSummary } = await import("@/lib/energy/loss-summary");
  const ls = lossSummary(E.lossChain!)!;
  assert.equal(ls.rows.length, 6);
  assert.ok(Math.abs(ls.rows[ls.rows.length - 1].after - ls.end) / ls.end < 0.002, `${ls.rows.at(-1)!.after} vs ${ls.end}`);
  assert.ok(ls.rows[0].pct > 0, "the shade row");
  assert.equal(lossSummary([]), null);
});

test("ERP package: losses from the design's chain, shade once, P50 / P90, PR", async () => {
  const { electricalOf } = await import("@/lib/erp/final-package");
  const eng = design();
  const f = finalEstimate(project() as never, { engineering: null, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: N }, { engineering: eng });
  const el = electricalOf({ eng, estimate: f.estimate, kwp: f.kwp, adjusted: f.annualKwh, p90: f.p90Kwh })!;
  assert.equal(el.generation!.cleaned, f.annualKwh);
  assert.equal(el.generation!.p90, f.p90Kwh);
  assert.ok(el.generation!.p90! < el.generation!.cleaned);
  assert.equal(el.generation!.performanceRatio, Math.round(f.estimate!.performanceRatio * 1000) / 1000);
  const shade = el.losses.filter((l) => /shad/i.test(l.label) && !/string/i.test(l.label));
  assert.equal(shade.length, 1, el.losses.map((l) => l.label).join(" | "));
  assert.ok(!el.losses.some((l) => /margin|other losses/i.test(l.label)));
  assert.equal(new Set(el.losses.map((l) => l.label)).size, el.losses.length, "every step once");
  // all losses together = 1 − E_Grid / GlobInc = 1 − PR
  const chain = f.estimate!.lossChain!;
  const gi = chain.find((s) => s.key === "globInc")!.value, eg = chain.find((s) => s.key === "eGrid")!.value;
  assert.ok(Math.abs(el.totalLossPct - (1 - eg / gi) * 100) < 0.3, `${el.totalLossPct} vs ${(1 - eg / gi) * 100}`);
  const keep = chain.filter((s) => s.kind !== "level").reduce((k, s) => k * chainFactor(s), 1);
  assert.ok(Math.abs(keep - eg / gi) < 0.003);
  assert.ok(el.caveats.some((c) => /P50/.test(c)) && el.caveats.some((c) => /not final or guaranteed/.test(c)));
  assert.ok(Math.abs(f.p90Kwh! / f.annualKwh! - p90Factor()) < 0.002);
});

test("projectFinance keeps its signature; an optional kWp overrides the project's size", () => {
  const p = { finance: { tariff: 7 }, systemSizeKw: 6 };
  const a = projectFinance(p as never, E)!, b = projectFinance(p as never, E, 5.5)!;
  assert.equal(a.result.kwp, 6);
  assert.equal(b.result.kwp, 5.5);
  assert.ok(b.result.firstYearUnits < a.result.firstYearUnits);
  assert.equal(projectFinance({ finance: null, systemSizeKw: 6 } as never, E, 5.5), null);
});
