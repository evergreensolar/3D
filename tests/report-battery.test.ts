// Hybrid / off-grid PDFs (WP4): the engineering battery pages E1/E2, the customer "Your solar + battery day" page
// and the battery rows of the savings page. On-grid PDFs keep their pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { estimateEnergy } from "@/lib/energy/model";
import { finalEstimate } from "@/lib/engineering/yield";
import { projectFinance } from "@/lib/finance/view";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const N = 10;
const south = Array.from({ length: N }, () => facing(180, 15));
const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 29 })), shadeAt: () => south.map(() => 0.03) });
const months12 = [...Array(12)].map(() => ({ shadedPct: 1 }));
const summary = { annualPct: 1, months: months12, hours: [9, 12], matrix: months12.map(() => [1, 1]), method: "m", panelAreaM2: 20 };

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

async function build(kind: "ongrid" | "hybrid" | "offgrid", meteringMode?: string) {
  const { buildReportPdf } = await import("@/lib/report/pdf");
  const inv = kind === "ongrid" ? defaultInverters().find((i) => i.model === "MIN 5000TL-X")!
    : defaultHybridInverters().find((i) => kind === "offgrid" ? i.topology === "off-grid-pcu" : i.acKw === 5 && i.topology === "hybrid")!;
  const opts = kind === "ongrid" ? undefined : {
    systemType: (kind === "offgrid" ? "OFF_GRID" : "HYBRID") as never,
    battery: defaultBatteries().find((b) => kind === "offgrid" ? b.model.includes("150") : b.model.startsWith("LFP 48 V 100"))!,
    supply: { phase: 1 as const, sanctionedKw: 5, monthlyUnits: 300, backup: null },
  };
  const d = suggestDesign(orientationGroups(south, 0).groups, mod, inv, 1, undefined, opts as never);
  const r = evaluate(d, { ...KOL, energy: E, panelsAvailable: N });
  const project = { code: "T-9", customerName: "Test", customerMobile: "9", address: "Kolkata", latitude: KOL.lat, longitude: KOL.lng, northOffsetDeg: 0,
    systemSizeKw: 5.5, shareToken: "x", panelMake: null, panelModel: null, panelWattage: 550,
    finance: { tariff: 7.5, tariffEscalationPct: 3, monthlyUnits: 300, exportRate: 2.5, degradationPct: 0.5, years: 25, ...(meteringMode ? { meteringMode } : {}) } };
  const eng = { design: d, result: r };
  const f = finalEstimate(project as never, { engineering: null, energyEstimate: E as never, shadingSummary: null, detectedPanelCount: N }, { engineering: eng });
  const fin = projectFinance(project as never, f.estimate, f.kwp, r.battery ?? null);
  const pdf = await buildReportPdf({
    project: project as never, version: { number: 1, processedAt: new Date() } as never, images: [], summary: summary as never,
    liveUrl: "http://x", detectedPanelCount: N, energy: E, layout: { tiltDeg: 15, azimuthDeg: 180, structureHeightM: 2, structureType: "Elevated" } as never,
    engineering: eng, final: f, finance: fin as never,
  });
  return { ...pdfText(pdf), r, fin };
}

test("hybrid PDF: battery pages E1/E2, the customer battery day page, battery rows in the SLD and savings", async () => {
  const on = await build("ongrid");
  const hy = await build("hybrid");
  assert.ok(hy.r.battery?.sim, "the design has a battery simulation");
  for (const s of ["Battery & backup", "How the battery is sized", "Battery checks", "energy flows", "Storage losses", "Battery life",
    "Your solar + battery day", "Hybrid inverter", "Backup DB", "Bypass changeover", "Backup in a power cut", "units a year in power cuts"])
    assert.ok(hy.text.includes(s), `hybrid PDF has "${s}"`);
  for (const s of ["How the battery is sized", "Your solar + battery day", "Backup DB"]) assert.ok(!on.text.includes(s), `on-grid PDF has no "${s}"`);
  assert.ok(hy.pages >= on.pages + 3, `${hy.pages} pages vs ${on.pages} on-grid`);
  // the battery figures in the PDF are the design's
  const B = hy.r.battery!;
  assert.ok(hy.text.includes(`${B.nomKwh.toFixed(2)} kWh`) || hy.text.includes(`${B.nomKwh.toFixed(1)} kWh`));
  assert.ok(hy.fin?.result.battery, "savings carry the battery block");
});

test("off-grid PDF: no grid, no net meter; net billing / gross savings text", async () => {
  const off = await build("offgrid");
  assert.ok(off.text.includes("off-grid"));
  assert.ok(off.text.includes("Your solar + battery day"));
  assert.ok(!off.text.includes("Bypass changeover"), "no grid, no change-over");
  const nb = await build("hybrid", "NET_BILLING");
  assert.equal(nb.fin?.result.meteringMode, "NET_BILLING");
  assert.ok(/net billing/i.test(nb.text));
  const g = await build("hybrid", "GROSS");
  assert.ok(/gross metering/i.test(g.text));
});
