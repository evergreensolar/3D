// Electrical design pages of the PDF report: equipment & strings, single line diagram (landscape),
// earthing / protection / cables and the bill of materials. Drawn with pdfkit primitives.
import type PDFKit from "pdfkit";
import type { EngineeringDesign, EngineeringResult } from "@/lib/engineering/types";
import { buildSld, SLD_COLORS, wireStyle, type Sld, type SldItem } from "@/lib/engineering/sld";
import { buildConnection, type Diagram } from "@/lib/engineering/connection";
import { breakerOf, stringsText } from "@/lib/engineering/ratings";
import { adjustedYield, stringLimits, RHO_AL, RHO_CU } from "@/lib/engineering/calc";
import { acAmps, acVolts, derateText, effAt, phaseIssue, yearEff } from "@/lib/engineering/inverter-data";
import { datasheetCheck, datasheetFor, type DsKind } from "@/lib/engineering/datasheets";
import type { EnergyEstimate } from "@/lib/energy/model";
import type { StringPlan } from "@/lib/engineering/stringplan";
import { mountingSummary } from "@/lib/engineering/bifacial";
import { agingTable, chainFactor, DEFAULT_UNCERTAINTY, monthPr, p90Factor, PXX_P99_NOTE, PXX_PR_NOTE, pxxRows, sigmaPct, yearPr, type LossKey, type LossStep } from "@/lib/energy/losschain";
import { LOSS_TOTAL_LABEL, lossPctText, lossSummary, stepLoss, text1 } from "@/lib/energy/loss-summary";
import { estimateAssumptions } from "@/lib/engineering/sim";

/** Standard PDF fonts only have WinAnsi glyphs: swap the few symbols they lack. */
export const pdfText = (s: string) =>
  s.replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/≈/g, "~").replace(/−/g, "-").replace(/Ω/g, " ohm").replace(/η/g, "eff.").replace(/γ/g, "gamma ")
    .replace(/→/g, "->").replace(/ /g, " ").replace(/[^\n\x20-\x7e -ÿ–—‘’“”•…]/g, "");

export interface EngPdfCtx {
  doc: PDFKit.PDFDocument;
  header: (title: string) => void;
  code: string;
  customer: string;
  date: string;
  energy: EnergyEstimate | null;
  colors: { INK: string; MUTED: string; RULE: string; BRAND: string; ACCENT: string };
  /** Panels coloured by string (needs the panel geometry). */
  plan?: StringPlan | null;
  /** Grid operator for the connection diagram and expected units a year. */
  discom?: string;
  unitsYear?: number | null;
  /**
   * The one generation figure of the report (lib/engineering/yield.ts finalEstimate): per kWp, with this design's
   * loss chain, months, P50/P90 and ageing; `kwp` is the PV in strings. Without it the pages work it out from `energy`.
   */
  final?: { estimate: EnergyEstimate | null; kwp: number | null; annualKwh: number | null; p90Kwh: number | null } | null;
}

const MONTHS3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LEVEL = { ok: "#16a34a", warn: "#d97706", fail: "#dc2626" } as const;
const f1 = text1;
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");

/** Steps listed only when they do something (the chain keeps them at 0). */
const ONLY_IF_ANY = new Set<LossKey>(["farShade", "spectral", "bifacial", "shadeElec", "quality", "mismatchStrings", "invVoltage", "invThreshold", "invNight"]);
export const SOURCE_TAG: Record<LossStep["source"], string> = { pvsyst: "PVsyst", model: "model", "ray-traced": "3D model", pan: "PAN file", ond: "OND file", design: "design" };
const shownSteps = (chain: LossStep[]) => chain.filter((s) => !(ONLY_IF_ANY.has(s.key) && Math.abs(s.pct) < 0.005));
const signed = (x: number) => `${x > 0 ? "+" : x < 0 ? "-" : ""}${text1(Math.abs(x))} %`;
/** A loss / gain row as PVsyst prints it: −3.0 % for a loss, +3.9 % for a gain. */
const lossText = (s: Pick<LossStep, "kind" | "pct">) => signed(-stepLoss(s));

/**
 * The largest font size from `start` down to `floor` (in `step`s) at which `width(size)` is at most `maxW`; `floor` when
 * even that is too wide (the caller then cuts the text).
 */
export function fitFontSize(width: (size: number) => number, maxW: number, start: number, floor = 9, step = 0.5) {
  for (let s = start; s > floor; s = Math.round((s - step) * 100) / 100) if (width(s) <= maxW) return s;
  return floor;
}

/** Where each KPI tile's text goes: one value line that fits the tile, the sub text below it, one height for all tiles. */
export interface TileLayout { w: number; h: number; tiles: { x: number; valueSize: number; valueY: number; value: string; subY: number; subH: number }[] }
const TILE_GAP = 10, TILE_PAD = 8, TILE_MIN_H = 56, SUB_SIZE = 7.3;
export function layoutTiles(doc: PDFKit.PDFDocument, tiles: [string, string, string, string?][], x0: number, width: number): TileLayout {
  const n = tiles.length, last = n - 1;
  const w = (width - TILE_GAP * last) / n, inner = w - 2 * TILE_PAD;
  const valW = (t: string) => (size: number) => doc.font("Helvetica-Bold").fontSize(size).widthOfString(pdfText(t));
  // the plain tiles share one size (the largest at which all of them fit), the design-check tile has its own
  const base = n > 4 ? 13 : 15;
  const plain = Math.min(...tiles.slice(0, last).map(([, v]) => fitFontSize(valW(v), inner, base)));
  const out = tiles.map(([, val, sub], i) => {
    const start = i === last ? 12 : base;
    const size = i === last ? fitFontSize(valW(val), inner, 12) : plain;
    // keep the first line's baseline where it was (value top at +19, +22 for the check tile, at the start size)
    const baseline = (i === last ? 22 : 19) + 0.718 * start;
    const valueY = baseline - 0.718 * size;
    let value = pdfText(val);
    if (valW(value)(size) > inner) { while (value.length > 1 && valW(`${value}…`)(size) > inner) value = value.slice(0, -1).trimEnd(); value += "…"; }
    const subY = Math.max(40, baseline + 0.207 * size + 5);
    const subH = doc.font("Helvetica").fontSize(SUB_SIZE).heightOfString(pdfText(sub), { width: inner });
    return { x: x0 + i * (w + TILE_GAP), valueSize: size, valueY, value, subY, subH };
  });
  const h = Math.max(TILE_MIN_H, ...out.map((t) => Math.ceil(t.subY + t.subH + 6)));
  return { w, h, tiles: out };
}

/** The KPI tiles under a page title; doc.y goes below them. */
function kpiTiles(doc: PDFKit.PDFDocument, tiles: [string, string, string, string?][], o: { x: number; y: number; w: number; muted: string; ink: string }) {
  const L = layoutTiles(doc, tiles, o.x, o.w), last = tiles.length - 1, ty0 = o.y;
  tiles.forEach(([label, , sub, col], i) => {
    const t = L.tiles[i], x = t.x;
    doc.roundedRect(x, ty0, L.w, L.h, 6).fill(i === last ? "#ffffff" : "#f5f7fb");
    if (i === last) doc.roundedRect(x, ty0, L.w, L.h, 6).lineWidth(1.2).strokeColor(col!).stroke();
    doc.fill(o.muted).font("Helvetica").fontSize(7.8).text(pdfText(label), x + TILE_PAD, ty0 + 7, { width: L.w - 2 * TILE_PAD, lineBreak: false });
    doc.fill(col ?? o.ink).font("Helvetica-Bold").fontSize(t.valueSize).text(t.value, x + TILE_PAD, ty0 + t.valueY, { lineBreak: false });
    doc.fill(o.muted).font("Helvetica").fontSize(SUB_SIZE).text(pdfText(sub), x + TILE_PAD, ty0 + t.subY, { width: L.w - 2 * TILE_PAD });
  });
  doc.y = ty0 + L.h + 14;
}

/**
 * A paragraph across the page; when it does not fit above the footer it starts on a new page under the section's
 * header (pdfkit would otherwise split it onto a page without one).
 */
function para(c: EngPdfCtx, t: string, title: string, o: { size: number; color: string; dy?: number }) {
  const { doc } = c, w = doc.page.width - 80, s = pdfText(t);
  let y = doc.y + (o.dy ?? 0);
  if (y + doc.font("Helvetica").fontSize(o.size).heightOfString(s, { width: w }) > doc.page.height - 45) { doc.addPage(); c.header(title); y = doc.y; }
  doc.font("Helvetica").fontSize(o.size).fill(o.color).text(s, 40, y, { width: w });
}

export function engineeringPages(c: EngPdfCtx, d: EngineeringDesign, r: EngineeringResult) {
  const { doc, colors: C } = c;
  const T = pdfText;
  const W = () => doc.page.width - 80;

  /** Simple table; returns the y after it. Adds a page (with header) if it runs off the page. */
  const table = (cols: { h: string; w: number; align?: "left" | "right" | "center" }[], rows: string[][], opts: { title: string; bold?: (i: number) => boolean; tint?: (i: number) => string | null }) => {
    const total = cols.reduce((a, x) => a + x.w, 0), k = W() / total;
    const ws = cols.map((x) => x.w * k);
    let y = doc.y;
    // a label / value table (every column heading empty) has no heading bar, only a rule on top
    const noHead = cols.every((x) => !x.h.trim());
    const head = () => {
      if (noHead) { doc.moveTo(40, y - 3).lineTo(40 + W(), y - 3).lineWidth(0.5).strokeColor(C.RULE).stroke(); y += 1; return; }
      doc.rect(40, y - 3, W(), 15).fill("#eef1f7");
      doc.font("Helvetica-Bold").fontSize(7.8).fill(C.MUTED);
      let x = 40;
      cols.forEach((col, i) => { doc.text(T(col.h), x + 4, y + 1, { width: ws[i] - 8, align: col.align ?? "left" }); x += ws[i]; });
      y += 16;
    };
    head();
    rows.forEach((row, ri) => {
      doc.font(opts.bold?.(ri) ? "Helvetica-Bold" : "Helvetica").fontSize(8.3);
      const h = Math.max(...row.map((cell, i) => doc.heightOfString(T(cell), { width: ws[i] - 8 }))) + 6;
      if (y + h > doc.page.height - 50) { doc.addPage(); c.header(opts.title); y = doc.y; head(); }
      const tint = opts.tint?.(ri);
      if (tint) doc.rect(40, y - 2, W(), h).fill(tint);
      else if (ri % 2 === 1) doc.rect(40, y - 2, W(), h).fill("#f8fafc");
      doc.fill(C.INK).font(opts.bold?.(ri) ? "Helvetica-Bold" : "Helvetica").fontSize(8.3);
      let x = 40;
      row.forEach((cell, i) => { doc.text(T(cell), x + 4, y + 1, { width: ws[i] - 8, align: cols[i].align ?? "left" }); x += ws[i]; });
      y += h;
    });
    doc.moveTo(40, y).lineTo(40 + W(), y).lineWidth(0.5).strokeColor(C.RULE).stroke();
    doc.y = y + 10;
    return doc.y;
  };
  const h2 = (t: string, title: string) => {
    if (doc.y > doc.page.height - 120) { doc.addPage(); c.header(title); }
    doc.font("Helvetica-Bold").fontSize(11.5).fill(C.INK).text(T(t), 40, doc.y);
    doc.moveDown(0.35);
  };
  /** The file's values set against the manufacturer's datasheet (when the portal keeps one for this model). */
  const dsCheckTable = (kind: DsKind, spec: { make: string; model: string; datasheetNote?: string }, what: string) => {
    const ds = datasheetFor(kind, spec.make, spec.model);
    const rows = ds ? datasheetCheck(kind, spec, ds) : [];
    if (!ds || !rows.length) return;
    const off = rows.filter((r) => !r.ok).length;
    h2(`${what}: PVsyst file checked against the datasheet`, tA);
    table([{ h: "", w: 120 }, { h: "File (used)", w: 100, align: "right" }, { h: "Datasheet", w: 100, align: "right" }, { h: "Difference", w: 90, align: "right" }, { h: "", w: 110 }],
      rows.map((r) => [r.label, `${r.file}${r.unit ? ` ${r.unit}` : ""}`, `${r.sheet}${r.unit ? ` ${r.unit}` : ""}`, r.diff, r.ok ? "matches" : "differs"]),
      { title: tA, tint: (i) => (rows[i].ok ? null : "#fef3c7") });
    const filled = spec.datasheetNote?.split(" Filled from it: ")[1];
    para(c, `${ds.title}. ${rows.length - off} of ${rows.length} values match within the datasheet's tolerance (±3 % for electrical values). The design uses the file's values.${filled ? ` Not in the file, taken from the datasheet: ${filled}` : ""}`, tA, { size: 7.8, color: C.MUTED, dy: -4 });
    doc.moveDown(0.6);
  };

  const inv = d.inverter, m = d.module, nInv = Math.max(1, d.inverterCount);
  const L = stringLimits(m, inv, d.site);

  // ---------------------------------------------------------------- Page A: electrical design
  const tA = "Electrical design";
  doc.addPage({ size: "A4", layout: "portrait", margin: 40 });
  c.header(tA);
  doc.font("Helvetica-Bold").fontSize(17).fill(C.INK).text(T(`${r.dcKwp.toFixed(2)} kWp on ${nInv > 1 ? `${nInv} × ` : ""}${inv.acKw} kW ${inv.mpptCount > 1 ? `${inv.mpptCount}-MPPT` : "single-MPPT"} inverter`), 40, doc.y);
  doc.moveDown(0.2).font("Helvetica").fontSize(9.5).fill(C.MUTED)
    .text(T(`Strings, voltages, currents and protection worked out for this roof. Panel directions: ${d.groups.map((g) => `${g.label} (${g.count})`).join(", ")}.`), { width: W() });
  doc.moveDown(0.6);

  // tiles
  const yld = c.energy && !(c.energy as { designApplied?: boolean }).designApplied ? adjustedYield(c.energy, r, inv) : null;
  // the design's chain: from the evaluated yield, else the final estimate's, else the result's own
  const chain: LossStep[] = yld?.chain.length ? yld.chain : c.final?.estimate?.lossChain?.length ? c.final.estimate.lossChain : r.chain ?? [];
  // all losses from the sunlight on the panels to the meter, as on the generation page and in the online design
  const sum = lossSummary(chain, c.final?.estimate && chain === c.final.estimate.lossChain ? c.final.estimate.annual.clean : yld?.perKwp);
  const status = r.score === "ok" ? "All checks pass" : r.score === "warn" ? "Pass, with notes" : "Needs changes";
  const tiles: [string, string, string, string?][] = [
    ["DC capacity", `${r.dcKwp.toFixed(2)} kWp`, `${r.panelsUsed} × ${m.wp} Wp`],
    ["AC capacity", `${r.acKw} kW`, `DC/AC ratio ${r.dcAcRatio.toFixed(2)}`],
    sum
      ? ["All losses", lossPctText(sum.totalPct).replace("−", ""), `${sum.rows.filter((x) => x.id === "heat" || x.id === "dc" || x.id === "ac").map((x) => `${x.short} ${f1(x.pct)}`).join(" · ")} %`]
      : ["Electrical losses", `${f1(r.mismatchPct + r.clippingPct + r.voltageLossPct)} %`, `mismatch ${f1(r.mismatchPct)} · voltage ${f1(r.voltageLossPct)} · clipping ${f1(r.clippingPct)} %`],
    // hybrid / off-grid: the battery tile (an on-grid page keeps its four tiles); the chemistry goes under the kWh so the value fits
    ...(r.battery ? [["Battery", `${r.battery.nomKwh.toFixed(2)} kWh`, `${d.battery?.spec.chem === "LFP" ? "LFP" : "Lead-acid"} · ${r.battery.backupHoursGuaranteed.toFixed(1)}-${r.battery.backupHoursFull.toFixed(1)} h backup at ${r.battery.backup.criticalKw.toFixed(1)} kW`] as [string, string, string]] : []),
    ["Design check", status, (() => { const f = r.checks.filter((x) => x.level === "fail").length, w = r.checks.filter((x) => x.level === "warn").length; return `${f} fail · ${w} ${w === 1 ? "note" : "notes"}`; })(), LEVEL[r.score]],
  ];
  kpiTiles(doc, tiles, { x: 40, y: doc.y, w: W(), muted: C.MUTED, ink: C.INK });

  h2("Equipment", tA);
  table([{ h: "", w: 90 }, { h: "Make & model", w: 170 }, { h: "Key ratings", w: 260 }], [
    ["Solar module", `${m.make} ${m.model}`, `${m.wp} Wp ${m.tech}${m.cells ? ` · ${m.cells}` : ""}${m.dcr ? " · DCR" : ""} · Voc ${m.voc} V · Vmp ${m.vmp} V · Isc ${m.isc} A · Imp ${m.imp} A · Voc coeff ${m.tkVoc} %/°C`],
    ["Inverter", `${nInv > 1 ? `${nInv} × ` : ""}${inv.make} ${inv.model}`, `${inv.acKw} kW ${inv.phase === 1 ? "single" : "three"} phase ${acVolts(inv)} V · ${inv.mpptCount} MPPT × ${inv.stringsPerMppt} string · MPPT ${inv.mpptMinV}–${inv.mpptMaxV} V · max ${inv.maxDcV} V DC · ${inv.maxInputA} A per MPPT (Isc ${inv.maxIscA} A) · max AC ${inv.maxAcA} A · eff. ${inv.effPct} %`],
    ["Site temperatures", `${d.site.minC} °C coldest · ${d.site.maxAmbC} °C hottest`, `Module Voc at ${d.site.minC} °C = ${L.vocCold.toFixed(1)} V; Vmp at ${L.cellHotC.toFixed(0)} °C cell = ${L.vmpHot.toFixed(1)} V. Allowed string length ${L.nMin}–${L.nMax} modules.`],
  ], { title: tA });

  // full module datasheet: everything known about the module (a PVsyst .PAN file gives the most)
  {
    const areaM2 = (m.lengthMm * m.widthMm) / 1e6;
    const rows: string[][] = [
      ["Dimensions", `${m.lengthMm} × ${m.widthMm}${m.depthMm ? ` × ${m.depthMm}` : ""} mm · ${areaM2.toFixed(2)} m²`, `Weight ${m.weightKg} kg (${(m.weightKg / areaM2).toFixed(1)} kg/m² on the roof, structure extra)`],
      ["Efficiency", `${((m.wp / (areaM2 * 1000)) * 100).toFixed(1)} %`, `${m.wp} Wp at STC (1000 W/m², 25 °C)${m.tolUpPct !== undefined ? ` · power tolerance ${m.tolLowPct ?? 0} / +${m.tolUpPct} %` : ""}`],
      ["Cells", `${m.cells || "—"}${m.cellLayout ? ` · ${m.cellLayout}` : ""}`, `${m.cellMm ? `Cell ${m.cellMm[0]} × ${m.cellMm[1]} mm · ` : ""}${m.nDiodes ? `${m.nDiodes} bypass diodes` : ""}${m.frontSurface ? ` · ${m.frontSurface}` : ""}`],
      ["Temperature coefficients", `Pmax ${m.tkPmax} · Voc ${m.tkVoc} · Isc ${m.tkIsc} %/°C`, `NOCT ${m.noct ?? 45} °C${m.noct ? "" : " (typical)"}`],
      ["Limits", `${m.maxSystemV} V system · ${m.maxSeriesFuseA} A fuse`, [m.warrantyYears ? `${m.warrantyYears}-year power warranty` : "", m.productWarrantyYears ? `${m.productWarrantyYears}-year product warranty` : ""].filter(Boolean).join(" · ")],
    ];
    if (m.degr1Pct !== undefined || m.degrYrPct !== undefined) {
      const yrs = m.warrantyYears ?? 25;
      // linear warranty: the first-year loss, then the same share of the label power every year
      const left = 1 - ((m.degr1Pct ?? 0) + (m.degrYrPct ?? 0) * (yrs - 1)) / 100;
      rows.push(["Degradation", `${m.degr1Pct ?? "—"} % first year · ${m.degrYrPct ?? "—"} % a year after`, `At least ${(left * 100).toFixed(1)} % of ${m.wp} Wp (${(m.wp * left).toFixed(0)} W) after ${yrs} years (linear warranty)`]);
    }
    if (m.windPa || m.snowPa) rows.push(["Mechanical load", `${m.windPa ? `Wind ${m.windPa} Pa` : ""}${m.windPa && m.snowPa ? " · " : ""}${m.snowPa ? `snow ${m.snowPa} Pa` : ""}`, "Certified test load (rear / front)"]);
    if (m.bifacial) rows.push(["Bifacial", `Bifaciality ${Math.round((m.bifaciality ?? 0.7) * 100)} %`, "Rear side adds power when raised above a bright roof"]);
    if (m.iam?.length) rows.push(["Incidence angle (IAM)", m.iam.filter(([a]) => a >= 50 && a < 90).map(([a, f]) => `${a}° ${f}`).join(" · "), "Share of light through the glass when the sun is low on the panel"]);
    const ll = m.lowLight?.length ? m.lowLight : null;
    if (ll) rows.push(["Low-light efficiency", ll.map(([g, x]) => `${g} W/m² ${x > 0 ? "+" : ""}${x} %`).join(" · "), "Efficiency against STC in weak sun (mornings, evenings, cloud)"]);
    if (m.diode) rows.push(["Electrical model (PVsyst)", `Rs ${m.diode.rs} Ω · Rsh ${m.diode.rsh} Ω · γ ${m.diode.gamma}`, `${m.diode.rsh0 ? `Rsh ${m.diode.rsh0} Ω at 0 W/m² (exp. ${m.diode.rshExp}) · ` : ""}used for the string voltages through the day`]);
    if (m.lidPct !== undefined) rows.push(["LID", `${m.lidPct} %`, "Light-induced degradation in the first weeks"]);
    if (m.dataSource) rows.push(["Tested by", m.dataSource, m.source === "pan" ? "Data from the manufacturer's PVsyst .PAN file" : ""]);
    if (m.diodeMaxA) rows.push(["Bypass diode", `${m.diodeMaxA} A max`, ""]);
    h2("Module datasheet", tA);
    table([{ h: "", w: 120 }, { h: "Value", w: 190 }, { h: "Note", w: 210 }], rows, { title: tA });
    dsCheckTable("module", m, "Module");
    if (m.measured?.length) {
      const stc = m.measured.find((x) => x.g === 1000 && x.t === 25);
      h2(`Module measured by the test house${m.dataSource ? ` (${m.dataSource})` : ""}`, tA);
      table([{ h: "Sun (W/m²)", w: 70, align: "right" }, { h: "Cell °C", w: 55, align: "right" }, { h: "Voc V", w: 60, align: "right" }, { h: "Isc A", w: 60, align: "right" }, { h: "Vmp V", w: 60, align: "right" }, { h: "Imp A", w: 60, align: "right" }, { h: "Pmax W", w: 65, align: "right" }, { h: "Efficiency", w: 70, align: "right" }],
        m.measured.map((x) => [String(x.g), String(x.t), x.voc.toFixed(2), x.isc.toFixed(2), x.vmp.toFixed(2), x.imp.toFixed(2), x.pmp.toFixed(1), `${((x.pmp / ((m.lengthMm * m.widthMm) / 1e6 * x.g)) * 100).toFixed(1)} %`]),
        { title: tA, bold: (i) => m.measured![i] === stc });
      if (stc) para(c, `At STC the test house measured ${stc.pmp.toFixed(1)} W against the ${m.wp} Wp label (${(((stc.pmp - m.wp) / m.wp) * 100).toFixed(1)} %). The design uses the label values; the measured points show how the module behaves in weak sun.`, tA, { size: 7.8, color: C.MUTED, dy: -4 });
      doc.moveDown(0.6);
    }
  }

  // full inverter datasheet: everything known about the inverter (a PVsyst .OND file gives the most)
  {
    const rows: string[][] = [];
    const pi = phaseIssue(inv);
    rows.push(["AC output", `${inv.acKw} kW rated${inv.maxAcKw ? ` · ${inv.maxAcKw} kW max` : ""}`, `${inv.phase === 1 ? "Single phase" : "Three phase"}, ${acVolts(inv)} V${inv.phase === 1 ? " (phase–neutral)" : " (line–line)"}, 50 Hz`]);
    rows.push(["AC current", `${inv.nomAcA ? `${inv.nomAcA} A rated · ` : ""}${inv.maxAcA} A max`, `Check: ${inv.acKw * 1000} W ÷ ${inv.phase === 1 ? `${acVolts(inv)} V` : `(1.732 × ${acVolts(inv)} V)`} = ${acAmps(inv.acKw, inv.phase, acVolts(inv)).toFixed(1)} A${pi ? ` — DOES NOT MATCH: ${pi.text}` : " — matches the phase"}`]);
    if (inv.pfMin) rows.push(["Power factor", `${inv.pfMin} leading to ${inv.pfMin} lagging`, "Range it can run at when the DISCOM asks for reactive power"]);
    rows.push(["DC input", `max ${inv.maxDcV} V · MPPT ${inv.mpptMinV}–${inv.mpptMaxV} V · start ${inv.startV} V`, `${inv.nomDcV ? `Nominal ${inv.nomDcV} V · ` : ""}${inv.mpptCount} MPPT × ${inv.stringsPerMppt} string${inv.nInputs ? ` (${inv.nInputs} inputs)` : ""}`]);
    rows.push(["DC current", `${inv.maxInputA} A per MPPT · Isc ${inv.maxIscA} A per MPPT`, inv.dcTotalA ? (inv.dcPerMppt ? `File: ${inv.dcTotalA} A per MPPT (short-circuit limit)` : `File: ${inv.dcTotalA} A for all inputs together`) : ""]);
    if (inv.maxDcKw || inv.nomDcKw) rows.push(["PV power", `${inv.nomDcKw ? `${inv.nomDcKw} kW rated · ` : ""}${inv.maxDcKw ? `${inv.maxDcKw} kWp max` : ""}`, inv.maxDcKw ? `Max DC/AC ${(inv.maxDcKw / inv.acKw).toFixed(2)}` : ""]);
    const ye = yearEff(inv);
    rows.push(["Efficiency", `${inv.effPct} % max${inv.euroEffPct ? ` · ${inv.euroEffPct} % European` : ""}`, ye.from === "max" ? "The year uses a typical efficiency curve scaled to this maximum" : `${ye.pct} % ${ye.from === "euro" ? "European weighted" : "weighted from the curve"} used for the year's energy`]);
    if (inv.effCurve?.length) rows.push(["Efficiency curve", [5, 10, 20, 30, 50, 75, 100].map((l) => `${l} %: ${effAt(inv.effCurve!, l).toFixed(1)}`).join(" · "), "Efficiency at each share of rated output (from the OND file)"]);
    const dt = derateText(inv);
    if (dt) rows.push(["Output by temperature", dt, "Ambient air around the inverter"]);
    if (inv.thresholdW !== undefined || inv.nightLossW !== undefined) rows.push(["Start / night", `${inv.thresholdW !== undefined ? `starts feeding above ${inv.thresholdW} W` : ""}${inv.nightLossW !== undefined ? `${inv.thresholdW !== undefined ? " · " : ""}${inv.nightLossW} W at night` : ""}`, ""]);
    if (inv.widthMm || inv.weightKg || inv.transformer) rows.push(["Size & build", `${inv.widthMm ? `${inv.widthMm} × ${inv.heightMm ?? "?"} × ${inv.depthMm ?? "?"} mm` : ""}${inv.weightKg ? ` · ${inv.weightKg} kg` : ""}`, inv.transformer ?? ""]);
    if (inv.dataSource || inv.source === "ond") rows.push(["Data from", inv.dataSource ?? "", inv.source === "ond" ? "Manufacturer's PVsyst .OND file" : ""]);
    if (inv.phaseNote) rows.push(["Phase corrected", inv.phaseNote, ""]);
    if (inv.dcNote) rows.push(["DC current read as", inv.dcNote, ""]);
    if (inv.pvNote) rows.push(["Max PV power", inv.pvNote, ""]);
    h2("Inverter datasheet", tA);
    table([{ h: "", w: 110 }, { h: "Value", w: 200 }, { h: "Note", w: 210 }], rows, { title: tA, tint: (i) => (rows[i][0] === "Phase corrected" || rows[i][0] === "DC current read as" || rows[i][0] === "Max PV power" || (rows[i][0] === "AC current" && pi) ? "#fef3c7" : null) });
    dsCheckTable("inverter", inv, "Inverter");
  }

  h2("Strings on each MPPT", tA);
  const used = r.mppts.filter((x) => x.strings > 0);
  table([
    { h: "Input", w: 70 }, { h: "Panel direction", w: 110 }, { h: "Strings", w: 70, align: "center" }, { h: "kWp", w: 45, align: "right" },
    { h: "Voc cold", w: 55, align: "right" }, { h: "Vmp hot", w: 55, align: "right" }, { h: "Imp / Isc", w: 70, align: "right" }, { h: "Loss", w: 45, align: "right" },
  ], used.map((mp) => {
    const strs = d.mppts[mp.index].strings.filter((s) => s.segments.some((x) => x.count > 0));
    const desc = strs.map((s) => s.segments.filter((x) => x.count > 0).map((x) => `${x.count}${x.group}`).join("+")).join(", ");
    return [
      `${nInv > 1 ? `Inv ${Math.floor(mp.index / inv.mpptCount) + 1} · ` : ""}MPPT ${(mp.index % inv.mpptCount) + 1}`,
      mp.groups.map((g) => d.groups.find((x) => x.id === g)?.label ?? g).join(" + "),
      `${stringsText(d, mp, " × ", r.oldRatings)}  (${desc})`,
      mp.kwp.toFixed(2), `${mp.vocCold.toFixed(0)} V`, `${mp.vmpHot.toFixed(0)} V`, `${mp.impTotal.toFixed(1)} / ${mp.iscTotal.toFixed(1)} A`, `${f1(mp.mismatchPct)} %`,
    ];
  }), { title: tA, tint: (i) => (used[i].mismatchPct > 3 ? "#fef3c7" : null) });
  para(c, `Group letters: ${d.groups.map((g) => `${g.id} = ${g.label}`).join(", ")}. Voc limit ${Math.min(inv.maxDcV, m.maxSystemV)} V; MPPT window ${inv.mpptMinV}–${inv.mpptMaxV} V.`, tA, { size: 7.8, color: C.MUTED, dy: -4 });
  doc.moveDown(0.7);

  // ---- how the numbers are worked out, step by step with this design's values
  {
    const worst = used.reduce<(typeof used)[number] | null>((a, x) => (!a || x.seriesMax > a.seriesMax ? x : a), null);
    const shortest = used.reduce<(typeof used)[number] | null>((a, x) => (!a || x.vmpHot < a.vmpHot ? x : a), null);
    const maxV = Math.min(inv.maxDcV, m.maxSystemV);
    const vA = acVolts(inv), iAc = acAmps(inv.acKw, inv.phase, vA);
    const dc = r.cables[0], ac = r.cables[1];
    const acAl = (d.acCable ?? "cu") === "al";
    const nSer = Math.max(1, ...used.map((x) => x.seriesMax));
    const ye = yearEff(inv);
    const rows: string[][] = [
      ["1. Module Voc on the coldest morning", `Voc × [1 + (Voc coeff ÷ 100) × (Tmin − 25)] = ${m.voc} × [1 + (${m.tkVoc} ÷ 100) × (${d.site.minC} − 25)]`, `${L.vocCold.toFixed(2)} V`],
      ["2. Most modules in series", `0.98 × ${maxV} V (lower of inverter ${inv.maxDcV} V and module ${m.maxSystemV} V) ÷ ${L.vocCold.toFixed(2)} V, rounded down`, `${L.nMax} modules`],
      ...(worst ? [["3. Longest string, cold morning", `${worst.seriesMax} × ${L.vocCold.toFixed(2)} V, must stay below ${maxV} V`, `${worst.vocCold.toFixed(0)} V ${worst.vocCold <= maxV ? "OK" : "TOO HIGH"}`]] : []),
      ["4. Module Vmp on a hot afternoon", m.diode ? `PVsyst one-diode model of the module at ${L.cellHotC.toFixed(0)} °C cell (${d.site.maxAmbC} °C air + 28 °C on the roof)` : `Vmp × [1 + ((Pmax coeff − Isc coeff) ÷ 100) × (Tcell − 25)] = ${m.vmp} × [1 + ((${m.tkPmax} − ${m.tkIsc}) ÷ 100) × (${L.cellHotC.toFixed(0)} − 25)]`, `${L.vmpHot.toFixed(2)} V`],
      ["5. Fewest modules in series", `MPPT min ${inv.mpptMinV} V ÷ ${L.vmpHot.toFixed(2)} V, and start ${inv.startV} V ÷ hot Voc, rounded up`, `${L.nMin} modules`],
      ...(shortest ? [["6. Shortest string, hot afternoon", `${Math.round(shortest.vmpHot / L.vmpHot)} × ${L.vmpHot.toFixed(2)} V, must stay above ${inv.mpptMinV} V`, `${shortest.vmpHot.toFixed(0)} V ${shortest.vmpHot >= inv.mpptMinV ? "OK" : "TOO LOW"}`]] : []),
      ...used.map((x) => [`7. Current, ${nInv > 1 ? `inv ${Math.floor(x.index / inv.mpptCount) + 1} ` : ""}MPPT ${(x.index % inv.mpptCount) + 1}`, `${x.strings} string × Imp ${m.imp} A = ${x.impTotal.toFixed(1)} A (limit ${inv.maxInputA} A); ${x.strings} × Isc ${m.isc} A = ${x.iscTotal.toFixed(1)} A (limit ${inv.maxIscA} A)`, x.iscTotal > inv.maxIscA ? "Isc TOO HIGH" : x.impTotal > inv.maxInputA ? "Clips a little" : "OK"]),
      ["8. DC / AC ratio", `${r.dcKwp.toFixed(2)} kWp ÷ ${r.acKw} kW`, r.dcAcRatio.toFixed(2)],
      ["9. AC current", inv.phase === 1 ? `${inv.acKw * 1000} W ÷ ${vA} V (single phase)` : `${inv.acKw * 1000} W ÷ (1.732 × ${vA} V) (three phase)`, `${iAc.toFixed(1)} A per inverter (max ${inv.maxAcA} A)`],
      [`10. AC ${breakerOf(r.protection.acMcb).kind}`, `next standard size above 1.25 × ${inv.maxAcA} A = ${(1.25 * inv.maxAcA).toFixed(1)} A`, r.protection.acMcb],
      ...(r.protection.acMain ? [["10a. Common AC breaker", `next standard size above 1.25 × ${nInv} × ${inv.maxAcA} A = ${(1.25 * nInv * inv.maxAcA).toFixed(1)} A`, r.protection.acMain]] : []),
      ["11. DC cable voltage drop", `2 × ${dc.lengthM} m × ${m.imp} A × ${RHO_CU} ÷ (${dc.mm2} mm² × ${(nSer * m.vmp).toFixed(0)} V) × 100`, `${dc.dropPct.toFixed(2)} %`],
      ["12. AC cable voltage drop", `${inv.phase === 1 ? "2" : "1.732"} × ${ac.lengthM} m × ${inv.maxAcA} A × ${acAl ? RHO_AL : RHO_CU} (${acAl ? "Al" : "Cu"}) ÷ (${ac.mm2} mm² × ${vA} V) × 100`, `${ac.dropPct.toFixed(2)} %`],
      ["13. Inverter efficiency for the year", ye.from === "euro" ? `European weighted (5 % to 100 % load) from the OND file` : ye.from === "curve" ? "Weighted from the efficiency curve: 3 % × η5 + 6 % × η10 + 13 % × η20 + 10 % × η30 + 48 % × η50 + 20 % × η100" : "Max efficiency (no curve known)", `${ye.pct} %`],
    ];
    h2("How the numbers are worked out", tA);
    table([{ h: "Step", w: 150 }, { h: "Working", w: 270 }, { h: "Result", w: 100, align: "right" }], rows, { title: tA, tint: (i) => (/TOO|DOES NOT/.test(rows[i][2]) ? "#fee2e2" : null) });
    para(c, `Site temperatures ${d.site.minC} °C (coldest morning) and ${d.site.maxAmbC} °C (hottest afternoon). Cable resistance at 70 °C: copper ${RHO_CU}, aluminium ${RHO_AL} ohm·mm²/m. Values from the module and inverter data above.`, tA, { size: 7.8, color: C.MUTED, dy: -4 });
    doc.moveDown(0.7);
  }

  // the year's figure of this design: the final estimate when given, else the evaluated yield
  const kwpF = c.final?.kwp ?? (yld ? yld.kwp : r.dcKwp);
  const p50Kwh = c.final?.annualKwh ?? (yld ? Math.round(yld.adjusted) : null);
  const p90Kwh = c.final?.p90Kwh ?? (yld ? Math.round(yld.p90) : null);
  if (chain.length) {
    h2("Loss chain of this design (PVsyst order, year, per kWp)", tA);
    const rows = shownSteps(chain);
    table([{ h: "Step", w: 190 }, { h: "%", w: 48, align: "right" }, { h: "After", w: 60, align: "right" }, { h: "Source", w: 58 }, { h: "Why", w: 218 }],
      rows.map((s) => [s.label, s.kind === "level" ? (s.key === "globInc" ? signed(s.pct) : "") : lossText(s), f1(s.value), SOURCE_TAG[s.source] ?? s.source, s.note ?? ""])
        .concat(sum ? [[LOSS_TOTAL_LABEL, lossPctText(sum.totalPct), "", "", "From the sunlight on the panels to the meter (1 − performance ratio)"]] : []),
      { title: tA, bold: (i) => rows[i]?.kind !== "loss" && rows[i]?.kind !== "gain", tint: (i) => (!rows[i] || rows[i].kind === "level" ? "#eef2ff" : null) });
    if (sum) para(c, `The same losses in short, as on the generation page and in the online design: ${sum.rows.map((x) => `${x.short} ${lossPctText(x.pct)}`).join(", ")}. Each is a share of what is left after the ones before it.`, tA, { size: 7.8, color: C.INK, dy: -4 });
    para(c, "After: kWh/m² down to the effective irradiation, kWh/kWp from there (1 kWp makes 1 kWh from 1 kWh/m² at STC). Losses in % of the row before; gains marked +. Every step is counted once: the inverter, AC cable and unavailability start from this design's array energy, never from the estimate's. Rows that are zero for this design (far shading, spectral, power threshold, night use) are left out; the loss diagram page shows the whole chain.", tA, { size: 7.8, color: C.MUTED, dy: sum ? 2 : -4 });
    doc.moveDown(0.6);
  } else {
    h2("Losses from the electrical design", tA);
    table([{ h: "Loss", w: 170 }, { h: "%", w: 50, align: "right" }, { h: "Why", w: 280 }], r.losses.map((l) => [l.label, f1(l.pct), l.note]), { title: tA });
  }
  if (p50Kwh) {
    const t1 = T(`Expected generation (P50, average year): about ${n0(p50Kwh)} units (kWh) a year for ${kwpF.toFixed(2)} kWp${p90Kwh ? `; poor year, 1 in 10 (P90): at least ${n0(p90Kwh)}` : ""}.`);
    const t2 = yld ? T(`  (${n0(yld.base)} with the estimate's standard assumptions, before this design's own module data, strings, cables and inverter${r.bifacial.gainPct > 0 ? `; bifacial rear gain +${f1(r.bifacial.gainPct)} % included` : ""}).`) : "";
    // the two parts run on as one paragraph: keep it whole on one page, under the header
    if (doc.y + doc.font("Helvetica").fontSize(9).heightOfString(t1 + t2, { width: W() }) > doc.page.height - 45) { doc.addPage(); c.header(tA); }
    doc.font("Helvetica").fontSize(9).fill(C.INK).text(t1, 40, doc.y, { width: W(), continued: !!yld })
      .fill(C.MUTED);
    if (yld) doc.text(t2);
    doc.moveDown(0.6);
  }

  {
    const b = r.bifacial;
    h2("Bifacial rear side", tA);
    const txt = b.bifacial
      ? b.flush
        ? `${m.make} ${m.model} is bifacial (bifaciality ${Math.round(b.phi * 100)} %), but flush on the roof its rear side gets no light: no extra generation. On a raised structure (about 2 m) it would add about ${f1(b.if2m)} %.`
        : b.parts?.some((x) => x.flush)
          ? `${m.make} ${m.model} is bifacial (bifaciality ${Math.round(b.phi * 100)} %). ${b.note} Rear gain by group: ${b.parts.map((x) => `${x.group} ${x.flush ? "none (flush)" : `+${f1(x.gainPct)} % (${f1(x.heightM)} m over ${x.surface.toLowerCase()})`}`).join(", ")}: about +${f1(b.gainPct)} % over the whole array, included above.`
          : `${m.make} ${m.model} is bifacial (bifaciality ${Math.round(b.phi * 100)} %). The rear side gets light reflected from the ${b.surface.toLowerCase()} (albedo ${b.albedo}) ${f1(b.heightM)} m below the panels${b.measured ? ", measured in the 3D model" : ""}: about +${f1(b.gainPct)} % extra generation, included above.${b.albedo < 0.5 ? ` A white reflective roof coating would make it about +${f1(b.ifWhite)} %.` : ""}${b.heightM < 1.5 ? ` At 2 m height: about +${f1(b.if2m)} %.` : ""}`
      : `${m.make} ${m.model} is monofacial: only the front side makes power.${!b.flush && b.ifBifacial >= 1 ? ` A bifacial module on this structure would add about ${f1(b.ifBifacial)} %.` : ""}`;
    para(c, txt + " Rear gain = bifaciality x roof albedo x height factor; indicative.", tA, { size: 8.6, color: C.INK });
    doc.moveDown(0.6);
  }

  if (r.stringShade) {
    const ss = r.stringShade;
    h2("Shading by string", tA);
    para(c, "Panels in a string are in series, so they carry the same current: one shaded panel holds back the whole string, or its bypass diodes switch it out. The loss is counted string by string (year average on clear and cloudy days, from the 3D model's shade on each panel's three bypass-diode sections, half hour by half hour), in light on the panels, with the inverter at the best working point; under partial shade a real one can stay at a lower one for a while.", tA, { size: 8.6, color: C.INK });
    doc.moveDown(0.4);
    table([{ h: "String", w: 110 }, { h: "Panels", w: 45, align: "right" }, { h: "Panels losing over 1 %", w: 150 }, { h: "Panel by panel %", w: 75, align: "right" }, { h: "String (series) %", w: 75, align: "right" }, { h: "Extra %", w: 50, align: "right" }], [
      ...ss.rows.map((x) => [
        `String ${x.no} · ${nInv > 1 ? `Inv ${x.inverter} · ` : ""}MPPT ${x.mppt}`, String(x.panels),
        x.shadedPanels ? `${x.shadedPanels}${x.worst ? ` (worst no. ${x.worst.pos}: ${x.worst.lossPct} %)` : ""}` : "none",
        f1(x.panelLossPct), f1(x.stringLossPct), `+${f1(Math.max(0, x.stringLossPct - x.panelLossPct))}`,
      ]),
      ["All strings, share of the light", "", "", f1(ss.panelLossPct), f1(ss.stringLossPct), `+${f1(ss.extraPct)}`],
    ], { title: tA, bold: (i) => i === ss.rows.length, tint: (i) => (i < ss.rows.length && ss.rows[i].stringLossPct - ss.rows[i].panelLossPct >= 1 ? "#fef3c7" : null) });
    if (ss.months?.length === 12 && ss.stringLossPct >= 0.1) {
      table([{ h: "", w: 70 }, ...MONTHS3.map((mn) => ({ h: mn, w: 32, align: "center" as const }))], [
        ["Light, as wired %", ...ss.months.map((x) => x.toFixed(1))],
        ...(ss.panelLevel && ss.stringLossPct - ss.panelLevel.yearPct >= 0.5 ? [["Each panel *", ...ss.panelLevel.months.map((x) => x.toFixed(1))]] : []),
      ], { title: tA });
      if (ss.panelLevel && ss.stringLossPct - ss.panelLevel.yearPct >= 0.5) para(c, `* With a micro-inverter or optimiser on every panel: about ${f1(ss.panelLevel.yearPct)} % a year instead of ${f1(ss.stringLossPct)} %.`, tA, { size: 7.8, color: C.MUTED, dy: -4 });
      doc.moveDown(0.5);
    }
    const units = sum?.rows.find((x) => x.id === "shade");
    if (units && units.pct >= 0.05) para(c, `These are shares of the light. In units at the meter, shade costs ${f1(units.pct)} % a year, as in the loss list.`, tA, { size: 7.8, color: C.INK, dy: -4 });
    doc.moveDown(0.3);
  }

  h2("Panel temperature & heat loss", tA);
  {
    const th = r.thermal;
    para(c, `${m.make} ${m.model}: rated ${m.wp} W at 25 °C cell temperature. On a ${d.site.maxAmbC} °C day in full sun the cells reach about ${th.hotDay.cellC.toFixed(0)} °C${mountingSummary(d) ? (r.bifacial.parts?.some((x) => x.flush) ? " (the flush-mounted ones)" : "") : d.mounting === "flush" ? " (flush mounted)" : ""}, so each panel gives about ${th.hotDay.wpAtHot.toFixed(0)} W (-${th.hotDay.lossPct.toFixed(1)} %). Over the year heat costs ${th.annualLossPct.toFixed(1)} % of the energy (temperature coefficient ${m.tkPmax} %/°C; ${th.uc && Object.keys(th.uc).length ? `PVsyst thermal model, Uc ${[...new Set(Object.values(th.uc))].join(" / ")} W/m²K by mounting${th.noctLossPct !== undefined ? `; the NOCT ${th.noct} °C model would give ${th.noctLossPct.toFixed(1)} %` : ""}` : `NOCT ${th.noct} °C`}).`, tA, { size: 8.6, color: C.INK });
    doc.moveDown(0.4);
    table([{ h: "", w: 70 }, ...MONTHS3.map((mn) => ({ h: mn, w: 32, align: "center" as const }))], [
      ["Air (day)", ...th.months.map((x) => `${x.ambC}°`)],
      ["Cells, noon", ...th.months.map((x) => `${x.cellNoonC}°`)],
      ["Heat loss %", ...th.months.map((x) => f1(x.lossPct))],
    ], { title: tA, bold: (i) => i === 2 });
  }

  const checkH = (ch: EngineeringResult["checks"][number]) => doc.font("Helvetica").fontSize(8.2).heightOfString(T(ch.detail), { width: W() - 18 }) + 13;
  // when only the last few checks would run over, the whole list goes on the next page instead of leaving that one nearly empty
  const all = r.checks.reduce((s, ch) => s + checkH(ch) + 4, 20), over = all - (doc.page.height - 50 - doc.y);
  if (over > 0 && over < 150 && all < doc.page.height - 170) { doc.addPage(); c.header(tA); }
  h2("Design checks", tA);
  for (const ch of r.checks) {
    const h = checkH(ch);
    if (doc.y + h > doc.page.height - 50) { doc.addPage(); c.header(tA); }
    const y = doc.y;
    doc.circle(45, y + 5, 3.2).fill(LEVEL[ch.level]);
    doc.fill(C.INK).font("Helvetica-Bold").fontSize(8.6).text(T(ch.title), 56, y, { width: W() - 18 });
    doc.fill(C.MUTED).font("Helvetica").fontSize(8.2).text(T(ch.detail), 56, doc.y + 1, { width: W() - 18 });
    doc.y += 4;
  }

  // ---------------------------------------------------------------- Pages G: PVsyst-style generation report
  {
    // per kWp: the final estimate (this design's months, chain, P50/P90, ageing), else the estimate as it stands
    const E = c.final?.estimate ?? c.energy;
    if (E && E.annual?.clean > 0) generationPages(c, { estimate: E, chain: E.lossChain?.length ? E.lossChain : chain, kwp: kwpF, module: m });
  }

  // ---------------------------------------------------------------- Page A2: string layout
  if (c.plan?.panels.length) drawPlanPage(c, c.plan, r.stringShade?.panelPct);

  // ---------------------------------------------------------------- Pages E1 / E2: battery & backup (hybrid / off-grid only)
  if (r.battery && d.battery) batteryPages(c, d, r, { table, h2 });

  // ---------------------------------------------------------------- Page B: SLD (landscape)
  doc.addPage({ size: "A4", layout: "landscape", margin: 40 });
  c.header("Single line diagram");
  const sld = buildSld(d, r, { code: c.code, customer: c.customer, date: c.date });
  const availH = doc.page.height - doc.y - 34;
  const scale = Math.min(W() / sld.w, availH / sld.h);
  doc.save();
  doc.translate(40 + (W() - sld.w * scale) / 2, doc.y);
  doc.scale(scale);
  drawSld(doc, sld);
  doc.restore();

  // ---------------------------------------------------------------- Page B2: connection diagram (landscape)
  doc.addPage({ size: "A4", layout: "landscape", margin: 40 });
  c.header("Connection diagram");
  const dia = buildConnection(d, r, { code: c.code, customer: c.customer, discom: c.discom, unitsYear: c.unitsYear });
  {
    const availH2 = doc.page.height - doc.y - 30;
    const sc = Math.min(W() / dia.w, availH2 / dia.h);
    doc.save();
    doc.translate(40 + (W() - dia.w * sc) / 2, doc.y);
    doc.scale(sc);
    drawDiagram(doc, dia);
    doc.restore();
  }

  // ---------------------------------------------------------------- Page C: earthing, protection, cables
  const tC = "Earthing, protection & cables";
  doc.addPage({ size: "A4", layout: "portrait", margin: 40 });
  c.header(tC);
  h2("Earthing plan: where each part is earthed", tC);
  para(c, "Three separate earth pits keep lightning current away from the PV and inverter earth. Each pit is a chemical earth electrode (IS 3043), tested at <= 5 ohm and recorded at commissioning.", tC, { size: 8.6, color: C.MUTED });
  doc.moveDown(0.5);
  const cw = (W() - 20) / 3, ey = doc.y;
  const cards = r.earthing.map((e) => {
    const body = e.connects.map((t) => `•  ${t}`).join("\n");
    const h = 34 + doc.font("Helvetica-Bold").fontSize(10).heightOfString(T(e.pit), { width: cw - 48 })
      + doc.font("Helvetica").fontSize(8).heightOfString(T(e.purpose), { width: cw - 20 })
      + doc.fontSize(8.2).heightOfString(T(body), { width: cw - 20 }) + doc.fontSize(7.8).heightOfString(T(e.conductor), { width: cw - 20 });
    return { e, body, h };
  });
  const maxH = Math.max(...cards.map((x) => x.h));
  cards.forEach(({ e, body }, i) => {
    const x = 40 + i * (cw + 10);
    const col = i === 2 ? SLD_COLORS.la : SLD_COLORS.earth;
    doc.roundedRect(x, ey, cw, maxH, 6).lineWidth(1.2).strokeColor(col).stroke();
    doc.lineWidth(1.6).strokeColor(col);
    [[9, 0], [6, 4], [3, 8]].forEach(([hw, dy]) => doc.moveTo(x + cw - 22 - hw, ey + 14 + dy).lineTo(x + cw - 22 + hw, ey + 14 + dy).stroke());
    doc.fill(col).font("Helvetica-Bold").fontSize(10).text(T(e.pit), x + 10, ey + 9, { width: cw - 48 });
    doc.fill(C.MUTED).font("Helvetica").fontSize(8).text(T(e.purpose), x + 10, doc.y + 2, { width: cw - 20 });
    doc.fill(C.INK).fontSize(8.2).text(T(body), x + 10, doc.y + 6, { width: cw - 20 });
    doc.fill(C.MUTED).fontSize(7.8).text(T(e.conductor), x + 10, doc.y + 5, { width: cw - 20 });
  });
  doc.y = ey + maxH + 16;

  h2("Protection devices", tC);
  const P = r.protection;
  table([{ h: "Where", w: 90 }, { h: "Device", w: 380 }], [
    ["DCDB", P.dcIsolator], ...(P.fuses ? [["DCDB", P.fuses]] : []), ["DCDB", P.dcSpd],
    ["ACDB", P.acMcb], ...(P.acMain ? [["ACDB / main", P.acMain]] : []), ["ACDB", P.acSpd], ["ACDB", P.rccb],
    // hybrid: battery DC breaker, backup DB and bypass changeover
    ...(P.batteryBreaker ? [["Battery", P.batteryBreaker]] : []),
    ...(P.backupMcb ? [["Backup DB", P.backupMcb]] : []), ...(P.backupRccb ? [["Backup DB", P.backupRccb]] : []),
    ...(P.changeover ? [["Backup DB", P.changeover]] : []),
  ], { title: tC });

  h2("Cables", tC);
  table([{ h: "Run", w: 150 }, { h: "Size & type", w: 250 }, { h: "Design A", w: 60, align: "right" }, { h: "Drop", w: 55, align: "right" }],
    r.cables.map((x) => [x.lengthM ? `${x.label} · ${x.lengthM} m` : x.label, x.spec, x.designA ? f1(x.designA) : "-", x.lengthM ? `${x.dropPct.toFixed(2)} %` : "-"]), { title: tC });

  // ---------------------------------------------------------------- Page D: BOM
  const tD = "Indicative bill of materials";
  h2("Indicative bill of materials (main items)", tD);
  table([{ h: "#", w: 22, align: "right" }, { h: "Item", w: 120 }, { h: "Specification", w: 300 }, { h: "Qty", w: 50, align: "right" }],
    r.bom.map((b, i) => [String(i + 1), b.item, b.spec, `${b.qty} ${b.unit}`]), { title: tD });
  if (doc.y > doc.page.height - 75) { doc.addPage({ size: "A4", layout: "portrait", margin: 40 }); c.header(tD); }
  para(c, `Designed by ${d.savedBy ?? "Evergreen Solar"}${d.savedAt ? ` on ${d.savedAt.slice(0, 10)}` : ""}. Equipment ratings are from the Evergreen equipment list; final values follow the manufacturer datasheets. This BOM is indicative: the final BOM is prepared after the project is confirmed.`, tC, { size: 7.8, color: C.MUTED });
}

// ---------------------------------------------------------------- PVsyst-style generation pages
const LOSS_RED = "#dc2626", GAIN_GREEN = "#16a34a", FLOW = "#c7d2fe";
/** A round axis top with four equal steps (1, 2, 2.5, 5 × 10ⁿ). */
function niceTop(max: number) {
  const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), r = raw / mag;
  return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag * 4;
}

/**
 * Loss diagram, "Balances and main results", normalised production with the monthly PR, P50 / P90 and the
 * 25-year ageing table. Each page is left out when the estimate lacks its data (an estimate made before the
 * loss chain has no chain, irradiation columns or normalised yields).
 */
export function generationPages(c: EngPdfCtx, o: { estimate: EnergyEstimate; chain: LossStep[]; kwp: number; module?: { degr1Pct?: number; degrYrPct?: number } }) {
  const { doc, colors: C } = c;
  const T = pdfText;
  const W = () => doc.page.width - 80;
  const E = o.estimate, kwp = o.kwp > 0 ? o.kwp : 1;
  const a = estimateAssumptions(E);
  const p50 = E.annual.clean;
  const months = E.months ?? [];
  const migrated = E.migratedFrom
    ? `Figures converted from the older model (revision ${E.migratedFrom}); re-process the design for final figures.`
    : null;
  const newPage = (title: string) => {
    doc.addPage({ size: "A4", layout: "portrait", margin: 40 });
    c.header(title);
  };
  const para = (t: string, size = 8.4, color = C.MUTED) => {
    doc.font("Helvetica").fontSize(size).fill(color).text(T(t), 40, doc.y, { width: W() });
    doc.moveDown(0.4);
  };
  const note = () => { if (migrated) para(migrated, 8.4, "#92400e"); };
  /** A small table (rows of cells), drawn in one go; returns nothing. */
  const grid = (cols: { h: string; w: number; align?: "left" | "right" | "center" }[], rows: string[][], bold?: (i: number) => boolean, title?: string) => {
    const total = cols.reduce((t, x) => t + x.w, 0), k = W() / total, ws = cols.map((x) => x.w * k);
    let y = doc.y;
    const two = cols.some((col) => col.h.includes("\n")), hh = two ? 23 : 15;
    const head = () => {
      doc.rect(40, y - 3, W(), hh).fill("#eef1f7");
      doc.font("Helvetica-Bold").fontSize(7.6).fill(C.MUTED);
      let x = 40;
      cols.forEach((col, i) => {
        col.h.split("\n").forEach((part, j) => doc.text(T(part), x + 3, y + 1 + j * 8.5, { width: ws[i] - 6, align: col.align ?? "left", lineBreak: false }));
        x += ws[i];
      });
      y += hh;
    };
    head();
    rows.forEach((row, ri) => {
      if (y + 12 > doc.page.height - 50) { newPage(title ?? "Generation"); y = doc.y; head(); }
      if (ri % 2 === 1) doc.rect(40, y - 2, W(), 12).fill("#f8fafc");
      doc.fill(C.INK).font(bold?.(ri) ? "Helvetica-Bold" : "Helvetica").fontSize(7.9);
      let x = 40;
      row.forEach((cell, i) => { doc.text(T(cell), x + 3, y, { width: ws[i] - 6, align: cols[i].align ?? "left", lineBreak: false }); x += ws[i]; });
      y += 12;
    });
    doc.moveTo(40, y).lineTo(40 + W(), y).lineWidth(0.5).strokeColor(C.RULE).stroke();
    doc.y = y + 8;
  };
  /** Monthly bars (stacked series), y axis from 0 with 4 grid lines. */
  const bars = (x: number, y: number, w: number, h: number, series: { values: number[]; color: string }[], fmt: (v: number) => string, top?: number, labelTop = false) => {
    const sums = months.map((_, i) => series.reduce((t, s) => t + Math.max(0, s.values[i] ?? 0), 0));
    const maxV = top ?? niceTop(Math.max(1e-9, ...sums) * 1.1);
    doc.font("Helvetica").fontSize(7.2);
    for (let t = 0; t <= 4; t++) {
      const v = (maxV * t) / 4, gy = y + h - (h * t) / 4;
      doc.moveTo(x, gy).lineTo(x + w, gy).lineWidth(0.5).strokeColor(t === 0 ? "#9ca3af" : C.RULE).stroke();
      doc.fill(C.MUTED).text(fmt(v), x - 36, gy - 3.5, { width: 32, align: "right", lineBreak: false });
    }
    const slot = w / 12, bw = slot * 0.56;
    months.forEach((_, i) => {
      const bx = x + i * slot + (slot - bw) / 2;
      let base = y + h;
      for (const s of series) {
        const bh = (h * Math.max(0, s.values[i] ?? 0)) / maxV;
        if (bh > 0.2) doc.rect(bx, base - bh, bw, bh).fill(s.color);
        base -= bh;
      }
      if (labelTop) doc.fill(C.INK).fontSize(7).text(fmt(sums[i]), bx - 8, base - 10, { width: bw + 16, align: "center", lineBreak: false });
      doc.fill(C.MUTED).fontSize(7.2).text(MONTHS3[i], bx - 6, y + h + 3, { width: bw + 12, align: "center", lineBreak: false });
    });
    doc.y = y + h + 18;
  };
  /** The text cut to fit a width at the current font (no wrapping). */
  const fit = (t: string, w: number) => {
    let x = T(t);
    if (doc.widthOfString(x) <= w) return x;
    while (x.length > 1 && doc.widthOfString(`${x}...`) > w) x = x.slice(0, -1);
    return `${x.trimEnd()}...`;
  };
  const legend = (items: [string, string][]) => {
    let x = 40;
    const y = doc.y;
    for (const [col, label] of items) {
      doc.rect(x, y + 1, 8, 8).fill(col);
      doc.fill(C.INK).font("Helvetica").fontSize(8).text(T(label), x + 12, y + 1, { lineBreak: false });
      x += 22 + doc.widthOfString(T(label));
    }
    doc.y = y + 14;
  };

  // ---- 1. loss diagram
  if (o.chain.length) {
    newPage("Loss diagram");
    doc.font("Helvetica-Bold").fontSize(13).fill(C.INK).text(T("Loss diagram over the whole year"), 40, doc.y);
    para(`From the sunshine on the ground to the units at the meter, step by step in PVsyst's order. Irradiation in kWh/m², energy in kWh per kWp (1 kWp makes 1 kWh from 1 kWh/m² at STC, so the two scales line up). Losses in % of the row before; gains in green. ${kwp.toFixed(2)} kWp.`);
    note();
    const rows = shownSteps(o.chain);
    const top = doc.y + 4, bottom = doc.page.height - 78;
    const rowH = Math.min(27, (bottom - top) / Math.max(1, rows.length));
    const maxV = Math.max(...rows.map((s) => s.value), 1);
    const lx = 40, lw = 205, bx = 250, bwMax = 170, px = bx + bwMax + 6, tx = px + 46;
    let prev: number | null = null;
    rows.forEach((s, i) => {
      const y = top + i * rowH;
      const level = s.kind === "level";
      const wv = (bwMax * s.value) / maxV;
      if (level) {
        doc.rect(lx, y + 1, W(), rowH - 2).fill("#f5f7fb");
        doc.rect(bx, y + 3, wv, rowH - 6).fill(C.BRAND);
        doc.fill(C.INK).font("Helvetica-Bold").fontSize(8.6);
        doc.text(fit(s.label, lw - 8), lx + 4, y + rowH / 2 - 5, { lineBreak: false });
        const unit = s.unit === "kWh/m2" ? "kWh/m²" : "kWh/kWp";
        doc.font("Helvetica-Bold").fontSize(8.6).fill(C.INK).text(T(`${f1(s.value)} ${unit}`), px, y + rowH / 2 - 5, { width: 120, lineBreak: false });
        if (s.key === "globInc" && Math.abs(s.pct) > 0.005) doc.font("Helvetica").fontSize(7.2).fill(C.MUTED).text(T(`${signed(s.pct)} by the tilt`), px, y + rowH / 2 + 4, { width: 120, lineBreak: false });
        if (s.key === "eGrid") doc.font("Helvetica").fontSize(7.2).fill(C.MUTED).text(T(`= ${n0(p50 * kwp)} kWh a year (P50)`), px, y + rowH / 2 + 4, { width: 140, lineBreak: false });
      } else {
        const pw = prev !== null ? (bwMax * prev) / maxV : wv;
        // the flow carried on, and what this step takes away (red) or adds (green)
        doc.rect(bx, y + rowH / 2 - 1.5, Math.min(wv, pw), 3).fill(FLOW);
        const d = Math.abs(pw - wv);
        if (d > 0.05) doc.rect(bx + Math.min(wv, pw), y + 4, Math.max(0.8, d), rowH - 8).fill(wv < pw ? LOSS_RED : GAIN_GREEN);
        const gain = chainFactor(s) > 1;
        doc.fill(C.INK).font("Helvetica").fontSize(8);
        doc.text(fit(s.label, lw - 18), lx + 14, y + rowH / 2 - 4.5, { lineBreak: false });
        doc.font("Helvetica-Bold").fontSize(8.4).fill(Math.abs(s.pct) < 0.005 ? C.MUTED : gain ? GAIN_GREEN : LOSS_RED).text(T(lossText(s)), px, y + rowH / 2 - 4.5, { width: 42, align: "right", lineBreak: false });
        const tag = SOURCE_TAG[s.source] ?? s.source;
        doc.font("Helvetica").fontSize(6.8);
        const tw = doc.widthOfString(tag) + 8;
        doc.roundedRect(tx, y + rowH / 2 - 5.5, tw, 11, 3).fill("#eef1f7");
        doc.fill(C.MUTED).text(tag, tx + 4, y + rowH / 2 - 3.5, { lineBreak: false });
        if (s.note && rowH >= 22) {
          doc.font("Helvetica").fontSize(6.4).fill(C.MUTED);
          doc.text(fit(s.note, lw - 18), lx + 14, y + rowH / 2 + 4, { lineBreak: false });
        }
      }
      prev = s.value;
    });
    doc.y = top + rows.length * rowH + 8;
    const pr = yearPr(E);
    para(`${pr !== null ? `Performance ratio PR = E_Grid / (GlobInc x 1 kWp) = ${pr.toFixed(3)}. ` : ""}Source tags: PVsyst = PVsyst's default value; 3D model = ray-traced from the uploaded model; PAN / OND file = the manufacturer's PVsyst file; design = this electrical design; model = the irradiance model. Zero rows of this design are left out. Clipping within the half hour and at cloud edges is not modelled.`, 7.8);
  }

  // ---- 2. balances and main results
  const hasBal = months.length === 12 && months.every((x) => x.globHor !== undefined && x.globInc !== undefined);
  if (hasBal) {
    newPage("Balances and main results");
    doc.font("Helvetica-Bold").fontSize(13).fill(C.INK).text(T("Balances and main results"), 40, doc.y);
    para(`Month by month for ${kwp.toFixed(2)} kWp. GlobHor and DiffHor: global and diffuse sunshine on flat ground; T_Amb: daytime mean air temperature; GlobInc: sunshine on the panel plane before any shade; GlobEff: after shade, glass reflection and dust; EArray: DC energy of the array; E_Grid: AC energy to the grid (P50); PR: performance ratio.`);
    note();
    const effChain = o.chain.find((s) => s.key === "globEff")?.value;
    const effSum = months.reduce((t, x) => t + (x.globEff ?? 0), 0);
    const kEff = effChain && effSum > 0 ? effChain / effSum : 1;
    const days = months.reduce((t, x) => t + x.days, 0) || 365;
    const sum = (f: (x: EnergyEstimate["months"][number]) => number | undefined) => months.reduce((t, x) => t + (f(x) ?? 0), 0);
    const hasT = months.every((x) => x.tAmb !== undefined);
    const rows = months.map((x, i) => [
      MONTHS3[i], f1(x.globHor ?? 0), x.diffHor !== undefined ? f1(x.diffHor) : "-", x.tAmb !== undefined ? f1(x.tAmb) : "-", f1(x.globInc ?? 0),
      x.globEff !== undefined ? f1(x.globEff * kEff) : "-", x.eArray !== undefined ? n0(x.eArray * kwp) : "-", n0(x.clean * kwp),
      monthPr(x)?.toFixed(3) ?? "-",
    ]);
    // the year: the chain's and the estimate's own figures, not the sum of months rounded to 0.1 kWh
    const lv = (key: LossKey) => o.chain.find((s) => s.key === key)?.value;
    rows.push([
      "Year", f1(lv("globHor") ?? sum((x) => x.globHor)), months.every((x) => x.diffHor !== undefined) ? f1(sum((x) => x.diffHor)) : "-",
      hasT ? f1(sum((x) => (x.tAmb ?? 0) * x.days) / days) : "-", f1(lv("globInc") ?? sum((x) => x.globInc)),
      months.every((x) => x.globEff !== undefined) ? f1(sum((x) => x.globEff) * kEff) : "-",
      months.every((x) => x.eArray !== undefined) ? n0((lv("eArray") ?? sum((x) => x.eArray)) * kwp) : "-", n0(p50 * kwp),
      yearPr(E)?.toFixed(3) ?? "-",
    ]);
    grid([
      { h: "", w: 40 }, { h: "GlobHor\nkWh/m²", w: 62, align: "right" }, { h: "DiffHor\nkWh/m²", w: 62, align: "right" }, { h: "T_Amb\n°C", w: 48, align: "right" },
      { h: "GlobInc\nkWh/m²", w: 62, align: "right" }, { h: "GlobEff\nkWh/m²", w: 62, align: "right" }, { h: "EArray\nkWh", w: 60, align: "right" },
      { h: "E_Grid\nkWh", w: 60, align: "right" }, { h: "PR\n", w: 44, align: "right" },
    ], rows, (i) => i === 12, "Balances and main results");
    para("PR uses the sunshine on the panel plane before any shade (PVsyst's definition), so shade on the roof lowers it. T_Amb is the daytime mean, about 2-3 °C above the 24-hour mean. Months are rounded one by one, so their sum can differ from the year by a few kWh.", 7.8);
    // energy by month
    const p90k = (E.annual.p90 ?? p50 * p90Factor(a.uncertainty)) / Math.max(1e-9, p50);
    doc.moveDown(0.3);
    doc.font("Helvetica-Bold").fontSize(10.5).fill(C.INK).text(T("Energy to the grid by month (kWh, average year P50)"), 40, doc.y);
    para(`Poor year, 1 in 10 (P90): about ${n0(p50 * p90k * kwp)} kWh over the year (${Math.round((1 - p90k) * 1000) / 10} % below P50; yearly value only).`, 7.8);
    if (doc.y + 170 < doc.page.height - 50) bars(80, doc.y + 8, W() - 50, 140, [{ values: months.map((x) => x.clean * kwp), color: C.BRAND }], (v) => n0(v), undefined, true);
  }

  // ---- 3. normalised production
  const norm = months.map((x) => {
    const days = x.days || 30;
    const yr = x.yr ?? (x.globInc !== undefined ? x.globInc / days : undefined);
    const ya = x.ya ?? (x.eArray !== undefined ? x.eArray / days : undefined);
    const yf = x.yf ?? x.clean / days;
    return { yr, ya, yf, pr: monthPr(x) ?? (yr ? yf / yr : null) };
  });
  if (months.length === 12 && norm.every((x) => x.yr !== undefined && x.ya !== undefined)) {
    newPage("Normalised production");
    doc.font("Helvetica-Bold").fontSize(13).fill(C.INK).text(T("Normalised production and performance ratio"), 40, doc.y);
    para("Per kWp and per day. Yr: reference yield (sunshine on the panel plane, kWh/m² per day = hours of full sun). Ya: array yield (DC). Yf: final yield to the grid. Lc = Yr - Ya: collection losses (shade, glass, dust, low light, heat, module and DC cable). Ls = Ya - Yf: system losses (inverter, AC cable, unavailability). PR = Yf / Yr.");
    note();
    const rows = norm.map((x, i) => {
      const yr = x.yr!, ya = x.ya!, yf = x.yf;
      return [MONTHS3[i], yr.toFixed(2), ya.toFixed(2), yf.toFixed(2), (yr - ya).toFixed(2), (ya - yf).toFixed(2), x.pr?.toFixed(3) ?? "-"];
    });
    const days = months.reduce((t, x) => t + x.days, 0) || 365;
    const Y = (f: (x: (typeof norm)[number], m: EnergyEstimate["months"][number]) => number) => norm.reduce((t, x, i) => t + f(x, months[i]) * months[i].days, 0) / days;
    const yr = Y((x) => x.yr!), ya = Y((x) => x.ya!), yf = Y((x) => x.yf);
    const prYear = yearPr(E) ?? (yr > 0 ? yf / yr : null);
    rows.push(["Year", yr.toFixed(2), ya.toFixed(2), yf.toFixed(2), (yr - ya).toFixed(2), (ya - yf).toFixed(2), prYear?.toFixed(3) ?? "-"]);
    grid([{ h: "", w: 50 }, { h: "Yr", w: 60, align: "right" }, { h: "Ya", w: 60, align: "right" }, { h: "Yf", w: 60, align: "right" }, { h: "Lc", w: 60, align: "right" }, { h: "Ls", w: 60, align: "right" }, { h: "PR", w: 60, align: "right" }], rows, (i) => i === 12, "Normalised production");
    doc.font("Helvetica-Bold").fontSize(10.5).fill(C.INK).text(T("Normalised production (kWh/kWp/day)"), 40, doc.y);
    doc.moveDown(0.3);
    legend([[C.BRAND, "Yf: produced useful energy"], [C.ACCENT, "Ls: system loss (inverter, AC)"], [LOSS_RED, "Lc: collection loss (PV array)"]]);
    bars(80, doc.y + 4, W() - 50, 130, [
      { values: norm.map((x) => x.yf), color: C.BRAND },
      { values: norm.map((x) => x.ya! - x.yf), color: C.ACCENT },
      { values: norm.map((x) => x.yr! - x.ya!), color: LOSS_RED },
    ], (v) => v.toFixed(1));
    if (doc.y + 170 > doc.page.height - 50) newPage("Normalised production");
    doc.font("Helvetica-Bold").fontSize(10.5).fill(C.INK).text(T(`Performance ratio by month (year ${prYear?.toFixed(3) ?? "-"})`), 40, doc.y);
    doc.moveDown(0.3);
    bars(80, doc.y + 4, W() - 50, 120, [{ values: norm.map((x) => x.pr ?? 0), color: GAIN_GREEN }], (v) => v.toFixed(2), 1, true);
  }

  // ---- 4. P50 to P99, with the performance ratio of each
  const terms = E.pxx?.terms?.length ? E.pxx.terms : a.uncertainty?.length ? a.uncertainty : DEFAULT_UNCERTAINTY;
  const px = pxxRows(E, terms), sigma = sigmaPct(terms);
  newPage("Expected generation: P50 to P99");
  doc.font("Helvetica-Bold").fontSize(13).fill(C.INK).text(T("Expected generation: P50, P75, P90, P95, P99"), 40, doc.y);
  para("P50 is the expected yield of an average year: half of all years do better, half worse. Px is the yield exceeded in x % of years. The year-to-year uncertainties below are independent, so they combine as the square root of the sum of their squares (sigma); Px = P50 x (1 - z x sigma), PVsyst's Gaussian convention. Yearly values only: single months vary much more.");
  note();
  grid([{ h: "Uncertainty (one year)", w: 380 }, { h: "sigma %", w: 80, align: "right" }],
    [...terms.map((t) => [t.label, t.pct.toFixed(1)]), ["Combined (square root of the sum of squares)", sigma.toFixed(2)]], (i) => i === terms.length, "Expected generation: P50 to P99");
  doc.moveDown(0.4);
  grid([{ h: "", w: 38 }, { h: "Meaning", w: 132 }, { h: "z", w: 40, align: "right" }, { h: "kWh/kWp a year", w: 80, align: "right" }, { h: `kWh a year (${kwp.toFixed(2)} kWp)`, w: 120, align: "right" }, { h: "of P50", w: 52, align: "right" }, { h: "PR", w: 44, align: "right" }],
    px.map((r) => [r.key, r.meaning, r.z ? r.z.toFixed(3) : "0", f1(r.perKwp), n0(r.perKwp * kwp), `${(r.ofP50 * 100).toFixed(1)} %`, r.pr?.toFixed(3) ?? "-"]), (i) => i === 0 || i === 2, "Expected generation: P50 to P99");
  para(`${px[0].pr !== null ? `${PXX_PR_NOTE} ` : ""}${PXX_P99_NOTE}`, 7.8);
  {
    // each value on a bar
    const y0 = doc.y + 6, h = 16, maxV = p50 * 1.05;
    px.forEach((r, i) => {
      const y = y0 + i * (h + 6), w = ((W() - 160) * r.perKwp) / Math.max(1e-9, maxV);
      doc.font("Helvetica-Bold").fontSize(8.4).fill(C.INK).text(r.key, 40, y + 4, { width: 40, lineBreak: false });
      doc.rect(80, y, w, h).fill(i === 0 ? C.BRAND : i === 2 ? C.ACCENT : "#94a3b8");
      doc.font("Helvetica").fontSize(8).fill(C.INK).text(`${n0(r.perKwp * kwp)} kWh`, 80 + w + 6, y + 4, { lineBreak: false });
    });
    doc.y = y0 + px.length * (h + 6) + 8;
  }
  para("The weather terms are for one year. Over many years the average comes close to P50, so the 25-year totals below use P50 with ageing.", 7.8);

  // ---- 5. ageing over 25 years
  const aging = E.aging?.length ? E.aging : agingTable(p50, { degradationPctYr: a.degradationPctYr, degr1Pct: o.module?.degr1Pct, degrYrPct: o.module?.degrYrPct });
  newPage("Ageing over 25 years");
  const dPct = aging.length > 1 && aging[0].factor > 0 ? (1 - aging[1].factor / aging[0].factor) * 100 : a.degradationPctYr;
  doc.font("Helvetica-Bold").fontSize(13).fill(C.INK).text(T("Ageing: generation year by year"), 40, doc.y);
  para(`Year 1 is P50 (the first-year settling of the panels, LID, is already in it). From year 2 the output falls ${dPct.toFixed(2)} % a year. "With dispersion" adds the mismatch that grows as modules age at slightly different rates (PVsyst: about 1.4 % after 10 years); it is shown for engineering, the kWh columns use the average ageing.${aging.some((x) => x.warranty !== undefined) ? " The warranty floor is the module maker's guarantee for one module (share of the label power), not the expected average." : ""}`);
  note();
  const hasW = aging.some((x) => x.warranty !== undefined);
  grid([
    { h: "Year", w: 40, align: "right" }, { h: "Factor", w: 60, align: "right" }, { h: "With dispersion", w: 80, align: "right" },
    ...(hasW ? [{ h: "Warranty floor", w: 75, align: "right" as const }] : []),
    { h: "kWh/kWp", w: 65, align: "right" }, { h: "kWh a year", w: 75, align: "right" }, { h: "Total kWh", w: 85, align: "right" },
  ], (() => {
    // kWh from the unrounded P50, so year 1 equals the report's yearly figure
    let cum = 0;
    return aging.map((x) => {
      cum += p50 * x.factor * kwp;
      return [String(x.year), x.factor.toFixed(4), x.withDispersion.toFixed(4), ...(hasW ? [x.warranty !== undefined ? x.warranty.toFixed(4) : "-"] : []), f1(p50 * x.factor), n0(p50 * x.factor * kwp), n0(cum)];
    });
  })(), undefined, "Ageing over 25 years");
  {
    if (doc.y + 150 > doc.page.height - 50) newPage("Ageing over 25 years");
    const x0 = 80, y0 = doc.y + 10, w = W() - 50, h = 110;
    const lines: { color: string; label: string; v: (x: (typeof aging)[number]) => number | undefined }[] = [
      { color: C.BRAND, label: "Average ageing", v: (x) => x.factor },
      { color: "#64748b", label: "With dispersion", v: (x) => x.withDispersion },
      ...(hasW ? [{ color: C.ACCENT, label: "Warranty floor (one module)", v: (x: (typeof aging)[number]) => x.warranty }] : []),
    ];
    const all = aging.flatMap((x) => lines.map((l) => l.v(x)).filter((v): v is number => v !== undefined));
    const lo = Math.floor(Math.min(...all) * 20) / 20, hi = 1.0;
    doc.font("Helvetica").fontSize(7.2);
    for (let t = 0; t <= 4; t++) {
      const v = lo + ((hi - lo) * t) / 4, gy = y0 + h - (h * t) / 4;
      doc.moveTo(x0, gy).lineTo(x0 + w, gy).lineWidth(0.5).strokeColor(t === 0 ? "#9ca3af" : C.RULE).stroke();
      doc.fill(C.MUTED).text(`${Math.round(v * 100)} %`, x0 - 36, gy - 3.5, { width: 32, align: "right", lineBreak: false });
    }
    const X = (yr: number) => x0 + ((yr - 1) / Math.max(1, aging.length - 1)) * w;
    const Yv = (v: number) => y0 + h - ((v - lo) / (hi - lo)) * h;
    for (const l of lines) {
      const pts = aging.map((x) => [X(x.year), l.v(x)] as const).filter((p): p is readonly [number, number] => p[1] !== undefined);
      if (!pts.length) continue;
      doc.moveTo(pts[0][0], Yv(pts[0][1]));
      pts.slice(1).forEach(([px2, v]) => doc.lineTo(px2, Yv(v)));
      doc.lineWidth(1.4).strokeColor(l.color).stroke();
    }
    aging.filter((x) => x.year === 1 || x.year % 5 === 0).forEach((x) => doc.fill(C.MUTED).fontSize(7.2).text(String(x.year), X(x.year) - 10, y0 + h + 3, { width: 20, align: "center", lineBreak: false }));
    doc.y = y0 + h + 16;
    legend(lines.map((l) => [l.color, l.label] as [string, string]));
    const last = aging[aging.length - 1];
    const total = aging.reduce((t, x) => t + p50 * x.factor, 0);
    para(`Over ${aging.length} years: about ${n0(total * kwp)} kWh (${n0(total)} kWh per kWp); year ${last.year} gives ${(last.factor * 100).toFixed(1)} % of year 1.`, 8.2, C.INK);
  }
}

// ---------------------------------------------------------------- string layout drawing
function drawPlanPage(c: EngPdfCtx, plan: StringPlan, shade?: number[]) {
  const { doc, colors: C } = c;
  const wide = plan.w > plan.h * 1.15;
  doc.addPage({ size: "A4", layout: wide ? "landscape" : "portrait", margin: 40 });
  c.header("String layout");
  const W = doc.page.width - 80;
  doc.font("Helvetica").fontSize(8.6).fill(C.MUTED).text(pdfText(`Top view, north up. Each panel shows string . position in the wiring order (for example 2.5 = string 2, fifth panel). Strings start from the panel marked .1 and run in number order.${shade?.some((x) => x > 1) ? " Darkened panels get shade: the % under the number is their own yearly loss." : ""} Indicative: cable routes are decided on site.`), 40, doc.y, { width: W });
  doc.moveDown(0.5);
  // legend height
  const multi = plan.strings.some((s) => s.inverter > 1);
  const items = plan.strings.map((s) => ({ color: s.color, text: `String ${s.no}: ${multi ? `Inverter ${s.inverter}, ` : ""}MPPT ${s.mppt}, ${s.count} panels` }));
  if (plan.unassigned) items.push({ color: "#cbd5e1", text: `${plan.unassigned} panels not connected` });
  const colW = 175, perRow = Math.max(1, Math.floor(W / colW));
  const legendH = Math.ceil(items.length / perRow) * 13 + 8;
  const top = doc.y, availH = doc.page.height - top - 50 - legendH - 20;
  const pad = 1.2;
  const k = Math.min(W / (plan.w + pad * 2), availH / (plan.h + pad * 2));
  const ox = 40 + (W - (plan.w + pad * 2) * k) / 2 + pad * k, oy = top + pad * k;
  const P = (x: number, y: number): [number, number] => [ox + x * k, oy + y * k];
  const sizes = plan.panels.map((p) => { const xs = p.outline.map((q) => q[0]), ys = p.outline.map((q) => q[1]); return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); }).sort((a, b) => a - b);
  const fs = Math.max(3.5, Math.min(9, (sizes[Math.floor(sizes.length / 2)] || 1) * k * 0.3));
  for (const p of plan.panels) {
    if (p.outline.length < 3) continue;
    const [x0, y0] = P(...p.outline[0]);
    doc.moveTo(x0, y0);
    for (const q of p.outline.slice(1)) doc.lineTo(...P(...q));
    doc.closePath().lineWidth(0.6).fillOpacity(p.string ? 0.22 : 1).fillAndStroke(p.string ? p.color : "#f1f5f9", p.string ? p.color : "#94a3b8");
    doc.fillOpacity(1);
    const sh = shade?.[plan.panels.indexOf(p)] ?? 0;
    if (sh > 1) {
      doc.moveTo(x0, y0);
      for (const q of p.outline.slice(1)) doc.lineTo(...P(...q));
      doc.closePath().fillOpacity(Math.min(0.55, 0.12 + sh / 40)).fill("#0f172a");
      doc.fillOpacity(1);
    }
    if (p.string) {
      const [cx, cy] = P(p.cx, p.cy);
      const on = sh > 13 ? "#ffffff" : C.INK; // white only where the panel is dark enough for it
      doc.font("Helvetica-Bold").fontSize(fs).fill(sh > 1 ? on : p.color).text(`${p.string}.${p.pos}`, cx - 20, cy - fs * 0.45, { width: 40, align: "center", lineBreak: false });
      if (sh > 1) doc.font("Helvetica-Bold").fontSize(fs * 0.8).fill(on).text(`${Math.round(sh)}%`, cx - 25, cy + fs * 0.65, { width: 50, align: "center", lineBreak: false });
    }
  }
  // north arrow
  const [nx, ny] = P(plan.w + pad * 0.5, -pad * 0.7);
  doc.moveTo(nx, ny).lineTo(nx + 6, ny + 16).lineTo(nx, ny + 12).lineTo(nx - 6, ny + 16).closePath().fill(C.INK);
  doc.font("Helvetica-Bold").fontSize(8).fill(C.INK).text("N", nx - 10, ny + 18, { width: 20, align: "center", lineBreak: false });
  // scale bar
  const bar = Math.max(1, Math.round(Math.max(plan.w, plan.h) / 5));
  const [bx, by] = P(0, plan.h + pad * 0.6);
  doc.moveTo(bx, by).lineTo(bx + bar * k, by).lineWidth(1.2).strokeColor(C.INK).stroke();
  [bx, bx + bar * k].forEach((x) => doc.moveTo(x, by - 3).lineTo(x, by + 3).stroke());
  doc.font("Helvetica").fontSize(7.5).fill(C.MUTED).text(`${bar} m`, bx + bar * k + 5, by - 3.5, { lineBreak: false });
  // legend
  let ly = oy + (plan.h + pad) * k + 14;
  items.forEach((it, i) => {
    const col = i % perRow, x = 40 + col * colW;
    if (i && col === 0) ly += 13;
    doc.rect(x, ly, 8, 8).fill(it.color);
    doc.font("Helvetica").fontSize(8).fill(C.INK).text(pdfText(it.text), x + 12, ly, { width: colW - 16, lineBreak: false });
  });
}

// ---------------------------------------------------------------- SLD drawing
function drawDiagram(doc: PDFKit.PDFDocument, dia: Diagram) {
  for (const s of dia.shapes) {
    doc.save();
    switch (s.t) {
      case "rect":
        if (s.r) doc.roundedRect(s.x, s.y, s.w, s.h, s.r); else doc.rect(s.x, s.y, s.w, s.h);
        paint(doc, s.fill, s.stroke, s.sw);
        break;
      case "circle":
        doc.circle(s.cx, s.cy, s.r);
        paint(doc, s.fill, s.stroke, s.sw);
        break;
      case "path":
        doc.path(s.d).lineJoin("round").lineCap("round");
        paint(doc, s.fill, s.stroke, s.sw);
        break;
      case "text":
        txt(doc, s.text, s.x, s.y, s.size, { bold: s.bold, color: s.fill, anchor: s.anchor });
        break;
    }
    doc.restore();
  }
}
function paint(doc: PDFKit.PDFDocument, fill?: string, stroke?: string, sw = 1) {
  if (stroke && sw > 0) doc.lineWidth(sw);
  if (fill && stroke && sw > 0) doc.fillAndStroke(fill, stroke);
  else if (fill) doc.fill(fill);
  else if (stroke && sw > 0) doc.stroke(stroke);
}

function drawSld(doc: PDFKit.PDFDocument, s: Sld) {
  doc.font("Helvetica");
  for (const it of s.items) drawItem(doc, it);
}

const txt = (doc: PDFKit.PDFDocument, t: string, x: number, y: number, size: number, o: { bold?: boolean; color?: string; anchor?: "start" | "middle" | "end" } = {}) => {
  doc.font(o.bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fill(o.color ?? "#0f1e45");
  const s = pdfText(t);
  const w = doc.widthOfString(s);
  const left = o.anchor === "middle" ? x - w / 2 : o.anchor === "end" ? x - w : x;
  doc.text(s, left, y - size * 0.78, { lineBreak: false });
};

function drawItem(doc: PDFKit.PDFDocument, it: SldItem) {
  switch (it.type) {
    case "text": txt(doc, it.text, it.x, it.y, it.size ?? 11, { bold: it.bold, color: it.color, anchor: it.anchor }); return;
    case "box": {
      const c = SLD_COLORS[it.tone];
      doc.save();
      if (it.dashed) doc.dash(6, { space: 5 });
      doc.roundedRect(it.x, it.y, it.w, it.h, 10).lineWidth(1.5);
      if (it.dashed) doc.stroke(c); else doc.fillAndStroke("#ffffff", c);
      doc.undash().restore();
      txt(doc, it.title, it.x + 10, it.y + 19, 12, { bold: true, color: c });
      it.lines.forEach((l, i) => txt(doc, l, it.x + 10, it.y + 36 + i * 14, 10.5, { color: "#334155" }));
      return;
    }
    case "wire": {
      const st = wireStyle(it.kind), c = st.color;
      doc.save();
      if (st.dash) doc.dash(st.dash[0], { space: st.dash[1] });
      doc.moveTo(it.pts[0][0], it.pts[0][1]);
      for (const p of it.pts.slice(1)) doc.lineTo(p[0], p[1]);
      doc.lineWidth(st.width).stroke(c);
      doc.undash().restore();
      if (it.label && it.labelAt) txt(doc, it.label, it.labelAt[0], it.labelAt[1], 9.5, { color: c });
      return;
    }
    case "earth": {
      const c = SLD_COLORS.earth;
      doc.save().lineWidth(2).strokeColor(c);
      [[14, 0], [9, 5], [4, 10]].forEach(([hw, dy]) => doc.moveTo(it.x - hw, it.y + dy).lineTo(it.x + hw, it.y + dy).stroke());
      doc.restore();
      txt(doc, it.label, it.x, it.y + 26, 11, { bold: true, color: c, anchor: "middle" });
      txt(doc, it.sub, it.x, it.y + 39, 9.5, { color: "#66728a", anchor: "middle" });
      return;
    }
    case "sym": {
      const { x, y } = it;
      const label = () => it.label && txt(doc, it.label, it.vertical ? x + 14 : x, it.vertical ? y + 4 : y - 14, 9.5, { color: "#334155", anchor: it.vertical ? "start" : "middle" });
      doc.save();
      switch (it.kind) {
        case "fuse":
          doc.rect(x - 12, y - 5, 24, 10).lineWidth(1.5).fillAndStroke("#ffffff", SLD_COLORS.dc);
          doc.moveTo(x - 12, y).lineTo(x + 12, y).lineWidth(1).stroke(SLD_COLORS.dc); break;
        case "switch":
          doc.circle(x - 15, y, 2.5).fill("#0f1e45").circle(x + 15, y, 2.5).fill("#0f1e45");
          doc.moveTo(x - 15, y).lineTo(x + 12, y - 10).lineWidth(2).stroke("#0f1e45"); break;
        case "mcb": case "rccb":
          doc.roundedRect(x - 15, y - 9, 30, 18, 3).lineWidth(1.5).fillAndStroke("#ffffff", "#0f1e45");
          doc.restore(); doc.save();
          txt(doc, it.dev ?? (it.kind === "mcb" ? "MCB" : "RCCB"), x, y + 4, it.kind === "mcb" ? 9 : 8, { bold: true, anchor: "middle" }); break;
        case "spd":
          doc.rect(x - 8, y - 12, 16, 24).lineWidth(1.5).fillAndStroke("#ffffff", "#e11d48");
          doc.moveTo(x + 3, y - 8).lineTo(x - 3, y + 1).lineTo(x + 3, y + 1).lineTo(x - 3, y + 9).lineWidth(1.5).stroke("#e11d48"); break;
        case "meter":
          doc.circle(x, y, 20).lineWidth(1.5).fillAndStroke("#ffffff", "#16a34a");
          doc.restore(); doc.save();
          txt(doc, "kWh", x, y + 4, 10, { bold: true, color: "#16a34a", anchor: "middle" });
          txt(doc, it.label ?? "", x, y + 36, 9.5, { color: "#334155", anchor: "middle" });
          doc.restore(); return;
        case "dcbreaker":
          doc.roundedRect(x - 15, y - 9, 30, 18, 3).lineWidth(1.5).fillAndStroke("#ffffff", SLD_COLORS.dc);
          doc.restore(); doc.save();
          txt(doc, "DC", x, y + 4, 8.5, { bold: true, color: SLD_COLORS.dc, anchor: "middle" }); break;
        case "changeover":
          doc.circle(x - 15, y, 2.5).fill("#0f1e45").circle(x - 15, y - 16, 2.5).fill("#0f1e45").circle(x + 15, y, 2.5).fill("#0f1e45");
          doc.moveTo(x + 15, y).lineTo(x - 12, y - 3).lineWidth(2).stroke("#0f1e45"); break;
      }
      doc.restore();
      if (it.kind !== "rccb") label();
      return;
    }
  }
}

// ---------------------------------------------------------------- battery & backup pages (E1 / E2)
type TableFn = (cols: { h: string; w: number; align?: "left" | "right" | "center" }[], rows: string[][], opts: { title: string; bold?: (i: number) => boolean; tint?: (i: number) => string | null }) => number;
type H2Fn = (t: string, title: string) => void;
const STRATEGY_TEXT = { BACKUP: "backup first (reserve kept for power cuts)", SELF_USE: "self-use (cycled every day)", TOU: "evening use (time of day)" } as const;
const SOC_LINES: { month: number; color: string }[] = [{ month: 1, color: "#2563eb" }, { month: 4, color: "#16a34a" }, { month: 7, color: "#d97706" }, { month: 10, color: "#7c3aed" }];

/**
 * State of charge through a typical day (48 half-hours): one line per month given (or the year's average), the SOC max /
 * floor / min as dashed lines, and the power-cut half-hours shaded. Used by the engineering page E2 and the customer page.
 */
export function socChart(doc: PDFKit.PDFDocument, sim: NonNullable<NonNullable<EngineeringResult["battery"]>["sim"]>, o: { x: number; y: number; w: number; h: number; lines?: { month: number; color: string }[]; average?: string; floorLabel?: string }) {
  const { x, y, w, h } = o;
  const X = (slot: number) => x + (w * slot) / 47, Y = (pct: number) => y + h - (h * pct) / 100;
  // power cuts
  for (const s of sim.outageSlots) doc.rect(x + (w * (s - 0.5)) / 47, y, w / 47, h).fill("#fee2e2");
  doc.font("Helvetica").fontSize(7.5);
  for (let p = 0; p <= 100; p += 25) {
    doc.moveTo(x, Y(p)).lineTo(x + w, Y(p)).lineWidth(0.5).strokeColor(p === 0 ? "#9ca3af" : "#e5e7eb").stroke();
    doc.fill("#6b7280").text(`${p}%`, x - 30, Y(p) - 3.5, { width: 26, align: "right", lineBreak: false });
  }
  for (let hr = 0; hr <= 24; hr += 3) doc.fill("#6b7280").text(`${String(hr).padStart(2, "0")}:00`, X(Math.min(47, hr * 2)) - 14, y + h + 4, { width: 28, align: "center", lineBreak: false });
  const dashed = (pct: number, color: string, label: string) => {
    doc.save().dash(4, { space: 3 }).moveTo(x, Y(pct)).lineTo(x + w, Y(pct)).lineWidth(0.9).strokeColor(color).stroke().undash().restore();
    doc.fill(color).fontSize(7).text(pdfText(label), x + w + 4, Y(pct) - 3.5, { width: 70, lineBreak: false });
  };
  dashed(sim.socMaxPct, "#16a34a", `max ${Math.round(sim.socMaxPct)}%`);
  if (Math.abs(sim.floorPct - sim.socMinPct) > 0.5) dashed(sim.floorPct, "#d97706", `${o.floorLabel ?? "floor"} ${Math.round(sim.floorPct)}%`);
  dashed(sim.socMinPct, "#dc2626", `min ${Math.round(sim.socMinPct)}%`);
  const line = (vals: number[], color: string, width = 1.6) => {
    if (vals.length !== 48) return;
    doc.moveTo(X(0), Y(vals[0]));
    vals.forEach((v, i) => { if (i) doc.lineTo(X(i), Y(v)); });
    doc.lineWidth(width).strokeColor(color).stroke();
  };
  const legend: [string, string][] = [];
  if (o.average) {
    const avg = Array.from({ length: 48 }, (_, i) => sim.months.reduce((s, m) => s + (m.socDay[i] ?? 0), 0) / Math.max(1, sim.months.length));
    line(avg, "#0e7490", 2);
    legend.push([o.average, "#0e7490"]);
  }
  for (const l of o.lines ?? []) {
    const m = sim.months.find((mm) => mm.month === l.month);
    if (m) { line(m.socDay, l.color); legend.push([MONTHS3[l.month - 1], l.color]); }
  }
  if (sim.outageSlots.length) legend.push(["power cut", "#fca5a5"]);
  let lx = x;
  doc.fontSize(7.5);
  for (const [t, col] of legend) {
    doc.rect(lx, y - 11, 9, 6).fill(col);
    doc.fill("#374151").text(t, lx + 12, y - 12, { lineBreak: false });
    lx += 20 + doc.widthOfString(t);
  }
}

function batteryPages(c: EngPdfCtx, d: EngineeringDesign, r: EngineeringResult, h: { table: TableFn; h2: H2Fn }) {
  const { doc, colors: C } = c;
  const T = pdfText;
  const W = () => doc.page.width - 80;
  const B = r.battery!, bat = d.battery!, spec = bat.spec, inv = d.inverter, port = inv.battery, bk = inv.backup;
  const { table, h2 } = h;
  const f2 = (x: number) => x.toFixed(2);
  const pk = bat.series * bat.parallel;
  const outK = Math.sqrt(B.eff.batteryRoundTripPct / 100) * (B.eff.inverterPct / 100);
  const rate = B.rateK ? ` × ${f2(B.rateK)} (faster than the 10-hour rate)` : "";
  const chem = (x: string) => ({ LFP: "Lithium (LFP)", LEAD_ACID_TUBULAR: "Tubular lead-acid", LEAD_ACID_VRLA: "Sealed lead-acid (VRLA)" } as Record<string, string>)[x] ?? x;
  const checkList = (list: { level: "ok" | "warn" | "fail"; title: string; detail: string }[], title: string) => {
    for (const ch of list) {
      const hh = doc.font("Helvetica").fontSize(8.2).heightOfString(T(ch.detail), { width: W() - 18 }) + 13;
      if (doc.y + hh > doc.page.height - 50) { doc.addPage(); c.header(title); }
      const y = doc.y;
      doc.circle(45, y + 5, 3.2).fill(LEVEL[ch.level]);
      const t = ch.title.replace(/^Battery: /, "");
      doc.fill(C.INK).font("Helvetica-Bold").fontSize(8.6).text(T(t.charAt(0).toUpperCase() + t.slice(1)), 56, y, { width: W() - 18 });
      doc.fill(C.MUTED).font("Helvetica").fontSize(8.2).text(T(ch.detail), 56, doc.y + 1, { width: W() - 18 });
      doc.y += 4;
    }
  };

  // ---------------------------------------------------------------- E1: spec, sizing, checks
  const tE1 = "Battery & backup";
  const OG = d.systemType === "OFF_GRID" || B.grid === false;
  doc.addPage({ size: "A4", layout: "portrait", margin: 40 });
  c.header(tE1);
  doc.font("Helvetica-Bold").fontSize(17).fill(C.INK).text(T(`${f2(B.nomKwh)} kWh ${chem(spec.chem)} battery · ${bat.series} × ${bat.parallel}`), 40, doc.y);
  doc.moveDown(0.2).font("Helvetica").fontSize(9.5).fill(C.MUTED).text(T(`${OG ? `Off-grid system: no grid, the whole site runs on PV and the battery, which may use its full charge window every day. Sized to carry ${B.backup.criticalKw.toFixed(1)} kW of essential load for ${B.backup.hours} h from a full battery` : `Hybrid system: ${STRATEGY_TEXT[B.strategy]}. Sized to carry ${B.backup.criticalKw.toFixed(1)} kW of critical load for ${B.backup.hours} h (power cuts: ${B.backup.cuts})`}. PVsyst method for the battery pack and the self-consumption with storage; typical days, not 8760 hours.`), { width: W() });
  doc.moveDown(0.6);

  h2("Battery pack and the inverter's battery side", tE1);
  const pr: string[][] = [
    ["Make & model", `${spec.make} ${spec.model} × ${pk}`, `${d.inverterCount > 1 ? `${d.inverterCount} × ` : ""}${inv.make} ${inv.model}`],
    ["Type", `${chem(spec.chem)} · ${spec.bus === "LV" ? "48 V class (LV)" : "high-voltage stack (HV)"}`, port ? `${port.chems.map(chem).join(", ")} · ${port.bus}` : "no battery input"],
    ["Arrangement", `${bat.series} in series × ${bat.parallel} in parallel (max ${spec.seriesMax} × ${spec.parallelMax})`, `parallel units up to ${inv.parallelMax ?? 1}`],
    ["Voltage", `${B.packVMin.toFixed(1)} / ${B.packV.toFixed(1)} / ${B.packVMax.toFixed(1)} V (empty / nominal / full)`, port ? `${port.vMin}–${port.vMax} V${port.vNom ? `, nominal ${port.vNom} V` : ""}` : "-"],
    ["Energy", `${f2(B.nomKwh)} kWh nominal · ${f2(B.usableKwh)} kWh usable (SOC ${B.socMinPct}–${B.socMaxPct} %)`, ""],
    ["Depth of discharge", `${spec.dodPct} % (maker's figure)`, ""],
    ["Charge", `${(bat.parallel * spec.maxChargeA).toFixed(0)} A pack · ${f2(B.chargeKw)} kW used (${f2(B.cRateCharge)}C)`, port ? `${port.maxChargeA} A · ${port.maxChargeKw} kW` : "-"],
    ["Discharge", `${(bat.parallel * spec.maxDischargeA).toFixed(0)} A pack · ${f2(B.dischargeKw)} kW used (${f2(B.cRateDischarge)}C)`, port ? `${port.maxDischargeA} A · ${port.maxDischargeKw} kW` : "-"],
    ["Efficiency", `round trip ${spec.rtePct} % (battery alone)`, `charger ${B.eff.chargerPct} % · battery to AC ${B.eff.inverterPct} % · AC to AC ${B.eff.acToAcPct} %`],
    ["Cycles & calendar life", `${spec.cycles} cycles at ${spec.cyclesAtDodPct} % · ${spec.calendarYears} y at ${spec.calendarRefC} °C`, ""],
    ["Warranty", `${spec.warrantyYears} y, ${spec.eolPct} % capacity left`, ""],
    ["BMS", spec.bms ? `yes · ${spec.bmsComm.filter((x) => x !== "NONE").join(" / ") || "no data link"}` : "none", port ? port.bmsComm.filter((x) => x !== "NONE").join(" / ") || "none" : "-"],
    ["Backup output", "", bk && bk.port !== "none" ? `${bk.kw} kW ${bk.port}${bk.peakKva ? ` · surge ${bk.peakKva} kVA${bk.peakS ? ` for ${bk.peakS} s` : ""}` : ""} · change-over ${bk.switchMs} ms` : "none"],
    ["Grid charging", "", port ? (port.gridCharge ? "yes (top-up to the reserve)" : "no") : "-"],
    ["Temperature", `${spec.tempMinC}–${spec.tempMaxC} °C; room ${bat.tempC ?? 30} °C`, ""],
    ...(spec.weightKg || spec.widthMm ? [["Size & weight", `${spec.widthMm ? `${spec.widthMm} × ${spec.heightMm ?? "?"} × ${spec.depthMm ?? "?"} mm` : ""}${spec.weightKg ? ` · ${spec.weightKg} kg each` : ""}${spec.ip ? ` · ${spec.ip}` : ""}`, ""]] : []),
    ...(spec.source === "generic" || spec.note ? [["Data", spec.note ?? "Typical values – enter the maker's datasheet before quoting", inv.source === "generic" ? "Typical values – enter the maker's datasheet before quoting" : ""]] : []),
  ];
  table([{ h: "", w: 105 }, { h: "Battery pack", w: 215 }, { h: "Inverter battery side", w: 200 }], pr, { title: tE1, tint: (i) => (pr[i][0] === "Data" ? "#fef3c7" : null) });

  h2("How the battery is sized", tE1);
  const sz = B.sizing;
  const rows: string[][] = [
    ["1. Energy for one power cut", d.backup?.criticalLoads?.length ? `Sum of the critical loads: watts × number × hours` : `${B.backup.criticalKw.toFixed(2)} kW × ${B.backup.hours} h`, `${f2(sz.needKwh)} kWh`],
    ["2. Battery needed (PVsyst §8.4)", sz.formula.split(" → ")[0], `${sz.recommendedSeries} × ${sz.recommendedParallel} recommended`],
    ["3. Chosen bank", `${bat.series} × ${bat.parallel} × ${spec.kwh} kWh`, `${f2(B.nomKwh)} kWh`],
    ["4. Usable energy", `${f2(B.nomKwh)} kWh × (${B.socMaxPct} % − ${B.socMinPct} %)`, `${f2(B.usableKwh)} kWh`],
    ...(OG ? [
      ["5. Lowest daily charge", "Off-grid: no reserve is kept; the battery may go down to its minimum every day", `${B.socMinPct} %`],
      ["6. Autonomy from full", "the essential load from a full battery (row 7)", `${B.backupHoursFull.toFixed(1)} h`],
    ] : [
      [B.strategy === "BACKUP" ? "5. Reserve kept for cuts" : "5. Daily floor", B.strategy === "BACKUP" ? `${B.socMinPct} % + ${f2(sz.needKwh)} kWh ÷ (${f2(B.nomKwh)} kWh × ${f2(outK)} battery and inverter efficiency${rate})${B.reserveFrom === "hand" ? "; set by the designer" : B.reserveFrom === "cap" ? "; held lower so the battery still works every day" : ""}` : "Normal use stops here; a power cut may go down to the minimum", `${B.reservePct} %`],
      [B.strategy === "BACKUP" ? "6. Backup, guaranteed" : "6. Backup from the floor", `(${B.reservePct} % − ${B.socMinPct} %) × ${f2(B.nomKwh)} kWh × ${f2(outK)}${rate} ÷ ${B.backup.criticalKw.toFixed(2)} kW`, `${B.backupHoursGuaranteed.toFixed(1)} h`],
    ]),
    ["7. Backup from full", `(${B.socMaxPct} % − ${B.socMinPct} %) × ${f2(B.nomKwh)} kWh × ${f2(outK)}${rate} ÷ ${B.backup.criticalKw.toFixed(2)} kW`, `${B.backupHoursFull.toFixed(1)} h`],
    ["8. At end of warranty", `${B.backupHoursFull.toFixed(1)} h × ${spec.eolPct} %`, `${B.backupHoursEol.toFixed(1)} h`],
    ["9. Battery DC current", (B.chargeKw * 1000) / B.packV > (B.dischargeKw * 1000) / (B.packVMin * (B.eff.inverterPct / 100)) ? `1.25 × ${f2(B.chargeKw)} kW charging ÷ ${B.packV.toFixed(1)} V` : `1.25 × ${f2(B.dischargeKw)} kW ÷ (${B.packVMin.toFixed(1)} V empty × ${B.eff.inverterPct} %)`, `${B.dcDesignA.toFixed(1)} A`],
    ["10. Battery cable & breaker", `breaker ≥ design current; cable rated ≥ breaker, drop ≤ 1 % over ${bat.runM} m`, `${B.cable.mm2} mm² · ${B.breaker.match(/(\d+) A/)?.[1] ?? ""} A · ${B.cable.dropPct.toFixed(2)} %`],
    ...(B.eps ? [["11. Backup (EPS) output", `${B.eps.kw} kW ÷ ${inv.phase === 3 ? "(3 × 230 V)" : "230 V"} × 1.25`, `${B.eps.dev ?? "MCB"} ${B.eps.mcbA} A · ${B.eps.cable.mm2} mm²`]] : []),
  ];
  table([{ h: "Step", w: 140 }, { h: "Working", w: 280 }, { h: "Result", w: 100, align: "right" }], rows, { title: tE1 });
  para(c, `Sizing for the end-of-warranty capacity (× ${0.8}); lead-acid discharged faster than its 10-hour rating gives about 15 % less. Battery efficiency = square root of the round trip each way. Charging stops at ${B.socMaxPct} %; ${OG ? `off-grid the battery may go down to ${B.socMinPct} % every day.` : `${B.strategy === "BACKUP" ? `with the grid up the battery stops at the ${B.reservePct} % reserve, ` : `with the grid up daily use stops at the ${B.reservePct} % floor, `}in a power cut it may go down to ${B.socMinPct} %.`}`, tE1, { size: 7.8, color: C.MUTED, dy: -4 });
  doc.moveDown(0.6);

  h2("System information (PVsyst style)", tE1);
  const I = B.info;
  table([{ h: "", w: 200 }, { h: "", w: 120, align: "right" }, { h: "", w: 200 }], [
    ["PV power (Pnom)", `${I.pvKwp.toFixed(2)} kWp`, ""],
    ["PV on a clear day (best month)", I.clearDayPvKwh !== null ? `${I.clearDayPvKwh} kWh` : "-", I.clearDayPvKwh !== null ? "" : "needs the energy estimate"],
    ["Site use", `${B.load.monthlyUnits} units a month`, B.load.source === "design" ? "from the design" : B.load.source === "survey" ? "from the site survey" : B.load.source === "finance" ? "from the savings inputs" : "unknown: assumed equal to the PV output"],
    ["Highest / average use", `${I.maxUserKw.toFixed(2)} / ${I.avgUserKw.toFixed(2)} kW`, "busiest hour × 2 / year average"],
    ["Charging time in full sun", I.chargeHoursFullSun !== null ? `${I.chargeHoursFullSun} h` : "-", "usable energy ÷ charge power"],
    ["Discharge at average use", I.dischargeHoursAvgLoad !== null ? `${I.dischargeHoursAvgLoad} h` : "-", "usable energy ÷ average use"],
    ["Discharge at the critical load", `${I.dischargeHoursCritical} h`, `usable energy ÷ ${B.backup.criticalKw.toFixed(2)} kW`],
  ], { title: tE1 });

  h2("Battery checks", tE1);
  checkList(B.checks, tE1);

  // ---------------------------------------------------------------- E2: the battery's year and day
  const tE2 = "Battery & backup: energy flows";
  doc.addPage({ size: "A4", layout: "portrait", margin: 40 });
  c.header(tE2);
  const sim = B.sim;
  if (!sim) {
    para(c, "The energy flows need the energy estimate of the design. Process the 3D model to see the battery's year, its day and the storage losses.", tE2, { size: 10, color: C.INK });
    doc.moveDown(0.8);
  } else {
    h2("Energy flows by month (kWh)", tE2);
    const r0 = (x: number) => Math.round(x).toLocaleString("en-IN");
    const mrow = (label: string, m: import("@/lib/engineering/types").StorageFlows, efc: number) => [label, r0(m.pvKwh), r0(m.loadKwh), r0(m.directKwh), r0(m.batInAcKwh), r0(m.batOutKwh), r0(m.exportKwh), r0(m.importKwh), r0(m.gridChargeKwh), `${Math.round(m.selfConsumptionPct)}`, `${Math.round(m.solarFractionPct)}`, efc.toFixed(1)];
    const fr = [...sim.months.map((m) => mrow(MONTHS3[m.month - 1], m, m.efc)), mrow("Year", sim.annual, sim.annual.efcPerYear)];
    table([{ h: "Month", w: 34 }, { h: "PV", w: 40, align: "right" }, { h: "Load", w: 40, align: "right" }, { h: "Direct", w: 40, align: "right" }, { h: "Bat. in", w: 40, align: "right" }, { h: "Bat. out", w: 42, align: "right" }, { h: "Export", w: 40, align: "right" }, { h: "Import", w: 40, align: "right" }, { h: "Grid chg", w: 42, align: "right" }, { h: "Self-use %", w: 44, align: "right" }, { h: "Solar %", w: 38, align: "right" }, { h: "Cycles", w: 36, align: "right" }],
      fr, { title: tE2, bold: (i) => i === 12 });
    const nb = sim.noBattery;
    para(c, `Self-use % = PV used on site (directly or through the battery) ÷ PV. Solar % (solar fraction) = share of the site's use met by solar. Without the battery: self-use ${Math.round(nb.selfConsumptionPct)} %, solar fraction ${Math.round(nb.solarFractionPct)} %, import ${r0(nb.importKwh)} kWh a year (PVsyst: E_user = min(PV, load) every half-hour). Cycles = equivalent full cycles.`, tE2, { size: 7.8, color: C.MUTED, dy: -4 });
    doc.moveDown(0.6);

    h2("State of charge through a typical day", tE2);
    const cy = doc.y + 16;
    socChart(doc, sim, { x: 75, y: cy, w: W() - 120, h: 120, lines: SOC_LINES, floorLabel: B.strategy === "BACKUP" ? "reserve" : "floor" });
    doc.y = cy + 140;
    para(c, `Typical day of January, April, July and October after the battery has settled (the day repeats until the charge at midnight stops changing). ${OG ? "Off-grid: no grid, so no power cuts are shaded; the whole load runs on PV and the battery." : `Shaded: power cuts (${B.backup.cuts}); only the critical load runs then.`}`, tE2, { size: 7.8, color: C.MUTED });
    doc.moveDown(0.6);

    // where the site's use comes from, month by month
    h2("Where the site's use comes from", tE2);
    {
      const x0 = 75, y0 = doc.y + 14, cw = W() - 60, ch = 90;
      const parts = sim.months.map((m) => [m.directKwh, m.batOutKwh, Math.max(0, m.importKwh - m.gridChargeKwh), m.unservedKwh]);
      const cols = ["#f59e0b", "#0e7490", "#94a3b8", "#dc2626"];
      const max = Math.max(1, ...parts.map((p) => p.reduce((a, b) => a + b, 0)));
      const top = niceTop(max);
      doc.font("Helvetica").fontSize(7.5);
      for (let k = 0; k <= 4; k++) {
        const gy = y0 + ch - (ch * k) / 4;
        doc.moveTo(x0, gy).lineTo(x0 + cw, gy).lineWidth(0.5).strokeColor(k === 0 ? "#9ca3af" : C.RULE).stroke();
        doc.fill(C.MUTED).text(Math.round((top * k) / 4).toLocaleString("en-IN"), x0 - 36, gy - 3.5, { width: 32, align: "right", lineBreak: false });
      }
      const slot = cw / 12, bw = slot * 0.55;
      parts.forEach((p, i) => {
        let yy = y0 + ch;
        p.forEach((v, j) => { const hh = (ch * v) / top; if (hh > 0.2) doc.rect(x0 + i * slot + (slot - bw) / 2, yy - hh, bw, hh).fill(cols[j]); yy -= hh; });
        doc.fill(C.MUTED).text(MONTHS3[i], x0 + i * slot, y0 + ch + 3, { width: slot, align: "center", lineBreak: false });
      });
      let lx = x0;
      ["Solar, directly", "Battery", "Grid", "Not served"].forEach((t, j) => {
        if (j === 3 && !sim.annual.unservedKwh) return;
        doc.rect(lx, y0 - 12, 9, 6).fill(cols[j]);
        doc.fill("#374151").text(t, lx + 12, y0 - 13, { lineBreak: false });
        lx += 22 + doc.widthOfString(t);
      });
      doc.y = y0 + ch + 18;
    }

    h2("Storage losses (after the PV chain's grid output; the PV P50 is unchanged)", tE2);
    table([{ h: "Item", w: 190 }, { h: "% of PV", w: 55, align: "right" }, { h: "kWh", w: 55, align: "right" }, { h: "Note", w: 220 }],
      B.storageLosses.map((x) => [x.label.replace("ΔSOC", "change of charge"), x.key === "split" || x.key === "unserved" ? "" : `${x.pct.toFixed(2)} %`, x.kwh.toLocaleString("en-IN"), x.note]), { title: tE2 });
  }

  h2("Battery life", tE2);
  const L = B.life;
  table([{ h: "", w: 170 }, { h: "", w: 110, align: "right" }, { h: "", w: 240 }], [
    ["Calendar life at the room temperature", `${L.calendarYears.toFixed(1)} y`, `${spec.calendarYears} y at ${spec.calendarRefC} °C; halves for every +10 °C (PVsyst); room ${bat.tempC ?? 30} °C`],
    ["Cycle life at this use", L.efcPerYear > 0 ? `${L.cycleYears.toFixed(1)} y` : "-", `${spec.cycles} cycles at ${spec.cyclesAtDodPct} % ÷ ${L.efcPerYear.toFixed(0)} full cycles a year`],
    ["Expected life", `${L.years.toFixed(1)} y`, `limited by ${L.limitedBy === "calendar" ? "age (calendar)" : "cycling"}`],
    ["Replace around", `year ${Math.max(1, Math.floor(L.years))}`, `warranty ${spec.warrantyYears} y`],
  ], { title: tE2, bold: (i) => i === 2 });
  if (sim?.assumptions.length) {
    doc.font("Helvetica").fontSize(7.8).fill(C.MUTED);
    for (const a of sim.assumptions) {
      if (doc.y + doc.heightOfString(`•  ${T(a)}`, { width: W() }) > doc.page.height - 45) { doc.addPage(); c.header(tE2); doc.font("Helvetica").fontSize(7.8).fill(C.MUTED); }
      doc.text(`•  ${T(a)}`, 40, doc.y, { width: W() }).moveDown(0.2);
    }
  }
}
