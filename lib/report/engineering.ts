// Electrical design pages of the PDF report: equipment & strings, single line diagram (landscape),
// earthing / protection / cables and the bill of materials. Drawn with pdfkit primitives.
import type PDFKit from "pdfkit";
import type { EngineeringDesign, EngineeringResult } from "@/lib/engineering/types";
import { buildSld, SLD_COLORS, type Sld, type SldItem } from "@/lib/engineering/sld";
import { buildConnection, type Diagram } from "@/lib/engineering/connection";
import { adjustedYield, stringLimits, RHO_AL, RHO_CU } from "@/lib/engineering/calc";
import { acAmps, acVolts, derateText, effAt, phaseIssue, yearEff } from "@/lib/engineering/inverter-data";
import { datasheetCheck, datasheetFor, type DsKind } from "@/lib/engineering/datasheets";
import type { EnergyEstimate } from "@/lib/energy/model";
import type { StringPlan } from "@/lib/engineering/stringplan";
import { mountingSummary } from "@/lib/engineering/bifacial";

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
}

const MONTHS3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LEVEL = { ok: "#16a34a", warn: "#d97706", fail: "#dc2626" } as const;
const f1 = (x: number) => x.toFixed(1);
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");

export function engineeringPages(c: EngPdfCtx, d: EngineeringDesign, r: EngineeringResult) {
  const { doc, colors: C } = c;
  const T = pdfText;
  const W = () => doc.page.width - 80;

  /** Simple table; returns the y after it. Adds a page (with header) if it runs off the page. */
  const table = (cols: { h: string; w: number; align?: "left" | "right" | "center" }[], rows: string[][], opts: { title: string; bold?: (i: number) => boolean; tint?: (i: number) => string | null }) => {
    const total = cols.reduce((a, x) => a + x.w, 0), k = W() / total;
    const ws = cols.map((x) => x.w * k);
    let y = doc.y;
    const head = () => {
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
    doc.font("Helvetica").fontSize(7.8).fill(C.MUTED).text(T(`${ds.title}. ${rows.length - off} of ${rows.length} values match within the datasheet's tolerance (±3 % for electrical values). The design uses the file's values.${filled ? ` Not in the file, taken from the datasheet: ${filled}` : ""}`), 40, doc.y - 4, { width: W() });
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
  const yld = adjustedYield(c.energy, r, inv);
  const status = r.score === "ok" ? "All checks pass" : r.score === "warn" ? "Pass, with notes" : "Needs changes";
  const tiles: [string, string, string, string?][] = [
    ["DC capacity", `${r.dcKwp.toFixed(2)} kWp`, `${r.panelsUsed} × ${m.wp} Wp`],
    ["AC capacity", `${r.acKw} kW`, `DC/AC ratio ${r.dcAcRatio.toFixed(2)}`],
    ["Electrical losses", `${f1(r.mismatchPct + r.clippingPct + r.voltageLossPct)} %`, `mismatch ${f1(r.mismatchPct)} · voltage ${f1(r.voltageLossPct)} · clipping ${f1(r.clippingPct)} %`],
    ["Design check", status, `${r.checks.filter((x) => x.level === "fail").length} fail · ${r.checks.filter((x) => x.level === "warn").length} note`, LEVEL[r.score]],
  ];
  const tw = (W() - 30) / 4, ty0 = doc.y;
  tiles.forEach(([label, val, sub, col], i) => {
    const x = 40 + i * (tw + 10);
    doc.roundedRect(x, ty0, tw, 56, 6).fill(i === 3 ? "#ffffff" : "#f5f7fb");
    if (i === 3) doc.roundedRect(x, ty0, tw, 56, 6).lineWidth(1.2).strokeColor(col!).stroke();
    doc.fill(C.MUTED).font("Helvetica").fontSize(7.8).text(T(label), x + 8, ty0 + 7, { width: tw - 16 });
    doc.fill(col ?? C.INK).font("Helvetica-Bold").fontSize(i === 3 ? 12 : 15).text(T(val), x + 8, ty0 + (i === 3 ? 22 : 19), { width: tw - 16 });
    doc.fill(C.MUTED).font("Helvetica").fontSize(7.3).text(T(sub), x + 8, ty0 + 40, { width: tw - 16 });
  });
  doc.y = ty0 + 70;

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
      if (stc) doc.font("Helvetica").fontSize(7.8).fill(C.MUTED).text(T(`At STC the test house measured ${stc.pmp.toFixed(1)} W against the ${m.wp} Wp label (${(((stc.pmp - m.wp) / m.wp) * 100).toFixed(1)} %). The design uses the label values; the measured points show how the module behaves in weak sun.`), 40, doc.y - 4, { width: W() });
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
    rows.push(["Efficiency", `${inv.effPct} % max${inv.euroEffPct ? ` · ${inv.euroEffPct} % European` : ""}`, ye.from === "max" ? "Max efficiency used for the year" : `${ye.pct} % ${ye.from === "euro" ? "European weighted" : "weighted from the curve"} used for the year's energy`]);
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
      `${mp.strings} × ${mp.seriesMax}  (${desc})`,
      mp.kwp.toFixed(2), `${mp.vocCold.toFixed(0)} V`, `${mp.vmpHot.toFixed(0)} V`, `${mp.impTotal.toFixed(1)} / ${mp.iscTotal.toFixed(1)} A`, `${f1(mp.mismatchPct)} %`,
    ];
  }), { title: tA, tint: (i) => (used[i].mismatchPct > 3 ? "#fef3c7" : null) });
  doc.font("Helvetica").fontSize(7.8).fill(C.MUTED).text(T(`Group letters: ${d.groups.map((g) => `${g.id} = ${g.label}`).join(", ")}. Voc limit ${Math.min(inv.maxDcV, m.maxSystemV)} V; MPPT window ${inv.mpptMinV}–${inv.mpptMaxV} V.`), 40, doc.y - 4, { width: W() });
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
      ["10. AC MCB", `next standard size above 1.25 × ${inv.maxAcA} A = ${(1.25 * inv.maxAcA).toFixed(1)} A`, r.protection.acMcb],
      ["11. DC cable voltage drop", `2 × ${dc.lengthM} m × ${m.imp} A × ${RHO_CU} ÷ (${dc.mm2} mm² × ${(nSer * m.vmp).toFixed(0)} V) × 100`, `${dc.dropPct.toFixed(2)} %`],
      ["12. AC cable voltage drop", `${inv.phase === 1 ? "2" : "1.732"} × ${ac.lengthM} m × ${inv.maxAcA} A × ${acAl ? RHO_AL : RHO_CU} (${acAl ? "Al" : "Cu"}) ÷ (${ac.mm2} mm² × ${vA} V) × 100`, `${ac.dropPct.toFixed(2)} %`],
      ["13. Inverter efficiency for the year", ye.from === "euro" ? `European weighted (5 % to 100 % load) from the OND file` : ye.from === "curve" ? "Weighted from the efficiency curve: 3 % × η5 + 6 % × η10 + 13 % × η20 + 10 % × η30 + 48 % × η50 + 20 % × η100" : "Max efficiency (no curve known)", `${ye.pct} %`],
    ];
    h2("How the numbers are worked out", tA);
    table([{ h: "Step", w: 150 }, { h: "Working", w: 270 }, { h: "Result", w: 100, align: "right" }], rows, { title: tA, tint: (i) => (/TOO|DOES NOT/.test(rows[i][2]) ? "#fee2e2" : null) });
    doc.font("Helvetica").fontSize(7.8).fill(C.MUTED).text(T(`Site temperatures ${d.site.minC} °C (coldest morning) and ${d.site.maxAmbC} °C (hottest afternoon). Cable resistance at 70 °C: copper ${RHO_CU}, aluminium ${RHO_AL} ohm·mm²/m. Values from the module and inverter data above.`), 40, doc.y - 4, { width: W() });
    doc.moveDown(0.7);
  }

  h2("Losses from the electrical design", tA);
  table([{ h: "Loss", w: 170 }, { h: "%", w: 50, align: "right" }, { h: "Why", w: 280 }], r.losses.map((l) => [l.label, f1(l.pct), l.note]), { title: tA });
  if (yld) {
    doc.font("Helvetica").fontSize(9).fill(C.INK).text(T(`Expected generation after these losses: about ${n0(yld.adjusted)} units (kWh) a year`), 40, doc.y, { width: W(), continued: true })
      .fill(C.MUTED).text(T(`  (${n0(yld.base)} before glass reflection, low light, mismatch and clipping${r.bifacial.gainPct > 0 ? `; bifacial rear gain +${f1(r.bifacial.gainPct)} % included` : ""}).`));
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
    doc.font("Helvetica").fontSize(8.6).fill(C.INK).text(T(txt + " Rear gain = bifaciality x roof albedo x height factor; indicative."), 40, doc.y, { width: W() });
    doc.moveDown(0.6);
  }

  if (r.stringShade) {
    const ss = r.stringShade;
    h2("Shading by string", tA);
    doc.font("Helvetica").fontSize(8.6).fill(C.INK).text(T("Panels in a string are in series, so they carry the same current: one shaded panel holds back the whole string, or its bypass diodes switch it out. The loss is counted string by string (year average, from the 3D model's shade on each panel's three bypass-diode sections every half hour)."), 40, doc.y, { width: W() });
    doc.moveDown(0.4);
    table([{ h: "String", w: 110 }, { h: "Panels", w: 45, align: "right" }, { h: "Shaded panels", w: 150 }, { h: "Panel by panel %", w: 75, align: "right" }, { h: "String (series) %", w: 75, align: "right" }, { h: "Extra %", w: 50, align: "right" }], [
      ...ss.rows.map((x) => [
        `String ${x.no} · ${nInv > 1 ? `Inv ${x.inverter} · ` : ""}MPPT ${x.mppt}`, String(x.panels),
        x.shadedPanels ? `${x.shadedPanels}${x.worst ? ` (worst no. ${x.worst.pos}: ${x.worst.lossPct} %)` : ""}` : "none",
        f1(x.panelLossPct), f1(x.stringLossPct), `+${f1(Math.max(0, x.stringLossPct - x.panelLossPct))}`,
      ]),
      ["All strings", "", "", f1(ss.panelLossPct), f1(ss.stringLossPct), `+${f1(ss.extraPct)}`],
    ], { title: tA, bold: (i) => i === ss.rows.length, tint: (i) => (i < ss.rows.length && ss.rows[i].stringLossPct - ss.rows[i].panelLossPct >= 1 ? "#fef3c7" : null) });
  }

  h2("Panel temperature & heat loss", tA);
  {
    const th = r.thermal;
    doc.font("Helvetica").fontSize(8.6).fill(C.INK).text(T(`${m.make} ${m.model}: rated ${m.wp} W at 25 °C cell temperature. On a ${d.site.maxAmbC} °C day in full sun the cells reach about ${th.hotDay.cellC.toFixed(0)} °C${mountingSummary(d) ? (r.bifacial.parts?.some((x) => x.flush) ? " (the flush-mounted ones)" : "") : d.mounting === "flush" ? " (flush mounted)" : ""}, so each panel gives about ${th.hotDay.wpAtHot.toFixed(0)} W (-${th.hotDay.lossPct.toFixed(1)} %). Over the year heat costs ${th.annualLossPct.toFixed(1)} % of the energy (temperature coefficient ${m.tkPmax} %/°C, NOCT ${th.noct} °C).`), 40, doc.y, { width: W() });
    doc.moveDown(0.4);
    table([{ h: "", w: 70 }, ...MONTHS3.map((mn) => ({ h: mn, w: 32, align: "center" as const }))], [
      ["Air (day)", ...th.months.map((x) => `${x.ambC}°`)],
      ["Cells, noon", ...th.months.map((x) => `${x.cellNoonC}°`)],
      ["Heat loss %", ...th.months.map((x) => x.lossPct.toFixed(1))],
    ], { title: tA, bold: (i) => i === 2 });
  }

  h2("Design checks", tA);
  for (const ch of r.checks) {
    const h = doc.font("Helvetica").fontSize(8.2).heightOfString(T(ch.detail), { width: W() - 18 }) + 13;
    if (doc.y + h > doc.page.height - 50) { doc.addPage(); c.header(tA); }
    const y = doc.y;
    doc.circle(45, y + 5, 3.2).fill(LEVEL[ch.level]);
    doc.fill(C.INK).font("Helvetica-Bold").fontSize(8.6).text(T(ch.title), 56, y, { width: W() - 18 });
    doc.fill(C.MUTED).font("Helvetica").fontSize(8.2).text(T(ch.detail), 56, doc.y + 1, { width: W() - 18 });
    doc.y += 4;
  }

  // ---------------------------------------------------------------- Page A2: string layout
  if (c.plan?.panels.length) drawPlanPage(c, c.plan, r.stringShade?.panelPct);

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
  doc.font("Helvetica").fontSize(8.6).fill(C.MUTED).text(T("Three separate earth pits keep lightning current away from the PV and inverter earth. Each pit is a chemical earth electrode (IS 3043), tested at <= 5 ohm and recorded at commissioning."), 40, doc.y, { width: W() });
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
    ["ACDB", P.acMcb], ["ACDB", P.acSpd], ["ACDB", P.rccb],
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
  doc.font("Helvetica").fontSize(7.8).fill(C.MUTED).text(T(`Designed by ${d.savedBy ?? "Evergreen Solar"}${d.savedAt ? ` on ${d.savedAt.slice(0, 10)}` : ""}. Equipment ratings are from the Evergreen equipment list; final values follow the manufacturer datasheets. This BOM is indicative: the final BOM is prepared after the project is confirmed.`), 40, doc.y, { width: W() });
}

// ---------------------------------------------------------------- string layout drawing
function drawPlanPage(c: EngPdfCtx, plan: StringPlan, shade?: number[]) {
  const { doc, colors: C } = c;
  const wide = plan.w > plan.h * 1.15;
  doc.addPage({ size: "A4", layout: wide ? "landscape" : "portrait", margin: 40 });
  c.header("String layout");
  const W = doc.page.width - 80;
  doc.font("Helvetica").fontSize(8.6).fill(C.MUTED).text(pdfText(`Top view, north up. Each panel shows string . position in the wiring order (for example 2.5 = string 2, fifth panel). Strings start from the panel marked .1 and run in number order.${shade?.some((x) => x > 1) ? " Darkened panels get shade (their own yearly loss shown)." : ""} Indicative: cable routes are decided on site.`), 40, doc.y, { width: W });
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
      doc.font("Helvetica-Bold").fontSize(fs).fill(sh > 1 ? "#ffffff" : p.color).text(`${p.string}.${p.pos}`, cx - 20, cy - fs * 0.45, { width: 40, align: "center", lineBreak: false });
      if (sh > 1) doc.font("Helvetica").fontSize(fs * 0.62).fill("#fde68a").text(`shade ${Math.round(sh)}%`, cx - 25, cy + fs * 0.65, { width: 50, align: "center", lineBreak: false });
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
      const c = it.kind === "dc" ? SLD_COLORS.dc : it.kind === "ac" ? SLD_COLORS.ac : SLD_COLORS.earth;
      doc.save();
      if (it.kind === "earth") doc.dash(5, { space: 4 });
      doc.moveTo(it.pts[0][0], it.pts[0][1]);
      for (const p of it.pts.slice(1)) doc.lineTo(p[0], p[1]);
      doc.lineWidth(it.kind === "earth" ? 1.3 : 2).stroke(c);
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
          txt(doc, it.kind === "mcb" ? "MCB" : "RCCB", x, y + 4, it.kind === "mcb" ? 9 : 8, { bold: true, anchor: "middle" }); break;
        case "spd":
          doc.rect(x - 8, y - 12, 16, 24).lineWidth(1.5).fillAndStroke("#ffffff", "#e11d48");
          doc.moveTo(x + 3, y - 8).lineTo(x - 3, y + 1).lineTo(x + 3, y + 1).lineTo(x - 3, y + 9).lineWidth(1.5).stroke("#e11d48"); break;
        case "meter":
          doc.circle(x, y, 20).lineWidth(1.5).fillAndStroke("#ffffff", "#16a34a");
          doc.restore(); doc.save();
          txt(doc, "kWh", x, y + 4, 10, { bold: true, color: "#16a34a", anchor: "middle" });
          txt(doc, it.label ?? "", x, y + 36, 9.5, { color: "#334155", anchor: "middle" });
          doc.restore(); return;
      }
      doc.restore();
      if (it.kind !== "rccb") label();
      return;
    }
  }
}
