// A customer sees the same losses everywhere: the online design's list (Electrical and Generation tabs), the report's
// generation and electrical pages and the PVERP package print the same lines, percentages, units and total.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
process.env.EVG_DATA_DIR ??= mkdtempSync(path.join(tmpdir(), "loss-"));
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { electricalView } from "@/lib/engineering/store";
import { finalEstimate } from "@/lib/engineering/yield";
import { estimateEnergy } from "@/lib/energy/model";
import { yearPr } from "@/lib/energy/losschain";
import { LOSS_TOTAL_LABEL, lossPctText, lossSummary, SUMMARY_GROUPS, text1 } from "@/lib/energy/loss-summary";
import { LOSS_ORDER } from "@/lib/energy/losschain";
import { shadeView } from "@/lib/energy/shade-view";
import { electricalOf } from "@/lib/erp/final-package";
import { LossSummaryTable } from "@/components/viewer/LossSummary";
import { LossDiagram } from "@/components/viewer/GenerationPanel";
import type { EngineeringDesign } from "@/lib/engineering/types";

(globalThis as { React?: unknown }).React = React; // the test runner compiles JSX the classic way
const { createElement } = React;
const D2R = Math.PI / 180;
const S = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const facing = (az: number, t: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(t * D2R), Math.cos(t * D2R), -Math.cos(az * D2R) * Math.sin(t * D2R)];
const mono = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const bif = { ...mono, tech: "N-type TOPCon bifacial", bifacial: true };
const home = defaultInverters().find((i) => i.model === "MIN 5000TL-X")!;
const three = defaultInverters().find((i) => i.phase === 3)!;
const hybrid = defaultHybridInverters().find((i) => i.phase === 1 && i.acKw >= 5)!;
const lfp = defaultBatteries().find((b) => b.chem === "LFP")!;

interface Case { name: string; n: number; shade: number; mod: typeof mono; inv: typeof home; nInv?: number; design?: Partial<EngineeringDesign>; tilt?: number }
const CASES: Case[] = [
  { name: "raised, rear light", n: 9, shade: 0.01, mod: bif, inv: home, design: { mounting: "elevated", rear: { surface: "concrete", albedo: 0.3, heightM: 2.4 } } },
  { name: "flush on a shed", n: 10, shade: 0, mod: mono, inv: home, design: { mounting: "flush" }, tilt: 9 },
  { name: "shaded roof", n: 10, shade: 0.14, mod: mono, inv: home },
  { name: "hybrid with a battery", n: 10, shade: 0.02, mod: mono, inv: hybrid, design: { systemType: "HYBRID", battery: { spec: lfp, series: 1, parallel: 1 } } as Partial<EngineeringDesign> },
  { name: "several inverters", n: 72, shade: 0.03, mod: bif, inv: three, nInv: 3, design: { mounting: "elevated", rear: { surface: "concrete", albedo: 0.25, heightM: 2 } } },
];

function make(c: Case) {
  const normals = Array.from({ length: c.n }, () => facing(180, c.tilt ?? 12));
  const E = estimateEnergy({ ...S, panels: normals.map((normal) => ({ normal, uc: 25 })), shadeAt: () => normals.map(() => c.shade) });
  const d = { ...suggestDesign(orientationGroups(normals, 0).groups, c.mod, c.inv, c.nInv), ...c.design } as EngineeringDesign;
  const r = evaluate(d, { ...S, energy: E, panelsAvailable: c.n });
  const project = { code: "T-1", customerName: "Sample", customerMobile: "9", address: "Kolkata", latitude: S.lat, longitude: S.lng, northOffsetDeg: 0, systemSizeKw: null, shareToken: "x", panelMake: null, panelModel: null, panelWattage: 550, finance: null };
  const version = { number: 1, processedAt: new Date(), engineering: null, energyEstimate: E, shadingSummary: null, detectedPanelCount: c.n };
  return { E, d, r, project, version, f: finalEstimate(project as never, version as never, { engineering: { design: d, result: r } }) };
}

/** The words of the PDF, page by page. */
function pages(pdf: Buffer): string[][] {
  const raw = pdf.toString("latin1"), out: string[][] = [], re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length, end = raw.indexOf("endstream", start);
    let body: string;
    try { body = inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { continue; }
    const lines = [...body.matchAll(/\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g)].map((t) => [...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
    if (lines.length) out.push(lines);
  }
  return out;
}
const plain = (s: string) => s.replace(/−/g, "-").replace(/&amp;/g, "&");

test("every step of the chain is in exactly one line of the list", () => {
  const levels = ["globHor", "globInc", "globEff", "eArray", "eGrid"];
  const keys = SUMMARY_GROUPS.flatMap((g) => g.keys);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual([...keys].sort(), LOSS_ORDER.filter((k) => !levels.includes(k)).sort());
});

for (const c of CASES) test(`same losses on the page, in the PDF and in the package: ${c.name}`, async () => {
  const { E, d, r, project, version, f } = make(c);
  const e = f.estimate!, k = f.kwp!, sum = lossSummary(e.lossChain, e.annual.clean)!;
  assert.ok(!r.checks.some((x) => /strings? left/i.test(x.title)));

  // the list as the page draws it: [label, %, units] of each line
  const html = renderToStaticMarkup(createElement(LossSummaryTable, { chain: e.lossChain!, p50: e.annual.clean, kwp: k }));
  const page = [...html.matchAll(/<th scope="row"[^>]*>(.*?)<\/th><td[^>]*>(.*?)<\/td><td[^>]*>(.*?)<\/td>/g)].map((m) => [plain(m[1]), plain(m[2]), plain(m[3])]);
  assert.equal(page.length, sum.rows.length + 3);

  const { buildReportPdf } = await import("@/lib/report/pdf");
  const m12 = [...Array(12)].map(() => ({ shadedPct: 1 }));
  const pdf = pages(await buildReportPdf({
    project: project as never, version: version as never, images: [],
    summary: { annualPct: 1, months: m12, hours: [9, 12], matrix: m12.map(() => [1, 1]), method: "m", panelAreaM2: 20 } as never,
    liveUrl: "http://x", detectedPanelCount: c.n, energy: E, layout: { tiltDeg: 12, azimuthDeg: 180, structureHeightM: 2, structureType: "Elevated" } as never,
    engineering: { design: d, result: r }, final: f,
  }));
  const gen = pdf.find((x) => x.some((l) => l.startsWith("Where the sunlight goes")))!;
  for (const [label, pct, units] of page) {
    const i = gen.findIndex((l) => l === label || l === `- ${label}`);
    assert.ok(i > 0, `${label} is in the PDF`);
    const next = gen.slice(i + 1, i + 3).join(" ");
    if (pct) assert.ok(next.startsWith(pct), `${label}: page ${pct}, PDF ${next}`);
    if (units) assert.ok(next.includes(units.replace(/ units$/, "")), `${label}: page ${units}, PDF ${next}`);
  }
  // every step under it: the units at the meter are the list's
  const steps = renderToStaticMarkup(createElement(LossDiagram, { chain: e.lossChain!, kwp: k, p50: e.annual.clean }));
  assert.ok(steps.includes(`${page.at(-1)![2]}</span>`), `the diagram ends at ${page.at(-1)![2]}`);

  // the total is 1 − PR and is the same on the electrical pages and in the package
  const total = plain(lossPctText(sum.totalPct)), all = pdf.flat();
  assert.ok(Math.abs(sum.totalPct - (1 - yearPr(e)!) * 100) < 0.06, `${sum.totalPct} vs PR ${yearPr(e)}`);
  assert.ok(all.filter((l, i) => l === LOSS_TOTAL_LABEL && all[i + 1] === total).length >= 2, `total ${total} on both pages`);
  assert.equal(all[all.indexOf("All losses") + 1], total.replace("-", ""));
  assert.ok(!all.includes("Electrical losses"), "no partial figure beside the full list");
  const el = electricalOf({ eng: { design: d, result: r }, estimate: e, kwp: k, adjusted: f.annualKwh, p90: f.p90Kwh })!;
  assert.equal(el.totalLossPct, Math.round(sum.totalPct * 10) / 10);

  // the rows of the Electrical tab: no partial figure, the heat and the shade of the list
  const v = electricalView(project as never, version as never, "Sample", { design: d, result: r })!;
  assert.ok(!v.rows.some((x) => x.label === "Electrical losses"));
  const pctOf = (id: string) => sum.rows.find((x) => x.id === id)!.pct;
  assert.ok(v.rows.find((x) => x.label === "Heat loss")!.value.startsWith(`${text1(pctOf("heat"))} %`));
  assert.ok(all.join(" ").includes(`Over the year heat costs ${text1(pctOf("heat"))} %`));
  const sv = shadeView(e)!;
  assert.equal(sv.yearPct.toFixed(1), text1(pctOf("shade")));
  // approved before this: its shade stays the figure of its approved PDF
  const was = shadeView({ ...e, shadeAsApproved: true })!;
  assert.ok(Math.abs(was.lostPerKwp - (e.annual.noShade - e.annual.clean)) < 1e-9);
});

test("the partial figure is kept only for a design without a loss chain; the list then stays away", () => {
  const { d, r, project, version } = make(CASES[0]);
  const v = electricalView(project as never, { ...version, energyEstimate: null } as never, "Sample", { design: d, result: r })!;
  assert.ok(v.rows.some((x) => x.label === "Electrical losses"));
  assert.equal(renderToStaticMarkup(createElement(LossSummaryTable, { chain: undefined, p50: 1, kwp: 1 })), "");
});

test("a step exactly between two figures is printed the same however it is worked out", () => {
  for (let i = 1; i <= 2000; i++) {
    const pct = i / 100, sum = lossSummary([
      { key: "globInc", label: "", kind: "level", pct: 0, value: 1700, unit: "kWh/m2", source: "model" },
      { key: "temperature", label: "", kind: "loss", pct, value: 1, unit: "kWh/kWp", source: "model" },
      { key: "eGrid", label: "", kind: "level", pct: 0, value: 1300, unit: "kWh/kWp", source: "model" },
    ])!;
    assert.equal(text1(sum.rows.find((x) => x.id === "heat")!.pct), text1(pct), String(pct));
  }
  assert.deepEqual([text1(7.85), lossPctText(7.85), lossPctText(-7.85), lossPctText(0.04), lossPctText(-0.04)], ["7.9", "−7.9 %", "+7.9 %", "0.0 %", "0.0 %"]);
});
