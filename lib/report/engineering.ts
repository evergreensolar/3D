// Electrical design pages of the PDF report: equipment & strings, single line diagram (landscape),
// earthing / protection / cables and the bill of materials. Drawn with pdfkit primitives.
import type PDFKit from "pdfkit";
import type { EngineeringDesign, EngineeringResult } from "@/lib/engineering/types";
import { buildSld, SLD_COLORS, type Sld, type SldItem } from "@/lib/engineering/sld";
import { adjustedYield, stringLimits } from "@/lib/engineering/calc";
import type { EnergyEstimate } from "@/lib/energy/model";

/** Standard PDF fonts only have WinAnsi glyphs: swap the few symbols they lack. */
export const pdfText = (s: string) =>
  s.replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/≈/g, "~").replace(/−/g, "-").replace(/Ω/g, " ohm").replace(/η/g, "eff.")
    .replace(/→/g, "->").replace(/ /g, " ").replace(/[^\n\x20-\x7e -ÿ–—‘’“”•…]/g, "");

export interface EngPdfCtx {
  doc: PDFKit.PDFDocument;
  header: (title: string) => void;
  code: string;
  customer: string;
  date: string;
  energy: EnergyEstimate | null;
  colors: { INK: string; MUTED: string; RULE: string; BRAND: string; ACCENT: string };
}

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
    ["Electrical losses", `${f1(r.mismatchPct + r.clippingPct)} %`, `mismatch ${f1(r.mismatchPct)} % · clipping ${f1(r.clippingPct)} %`],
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
    ["Inverter", `${nInv > 1 ? `${nInv} × ` : ""}${inv.make} ${inv.model}`, `${inv.acKw} kW ${inv.phase === 1 ? "single" : "three"} phase · ${inv.mpptCount} MPPT × ${inv.stringsPerMppt} string · MPPT ${inv.mpptMinV}–${inv.mpptMaxV} V · max ${inv.maxDcV} V DC · ${inv.maxInputA} A per MPPT (Isc ${inv.maxIscA} A) · max AC ${inv.maxAcA} A · eff. ${inv.effPct} %`],
    ["Site temperatures", `${d.site.minC} °C coldest · ${d.site.maxAmbC} °C hottest`, `Module Voc at ${d.site.minC} °C = ${L.vocCold.toFixed(1)} V; Vmp at ${L.cellHotC.toFixed(0)} °C cell = ${L.vmpHot.toFixed(1)} V. Allowed string length ${L.nMin}–${L.nMax} modules.`],
  ], { title: tA });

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

  h2("Losses from the electrical design", tA);
  table([{ h: "Loss", w: 170 }, { h: "%", w: 50, align: "right" }, { h: "Why", w: 280 }], r.losses.map((l) => [l.label, f1(l.pct), l.note]), { title: tA });
  if (yld) {
    doc.font("Helvetica").fontSize(9).fill(C.INK).text(T(`Expected generation after these losses: about ${n0(yld.adjusted)} units (kWh) a year`), 40, doc.y, { width: W(), continued: true })
      .fill(C.MUTED).text(T(`  (${n0(yld.base)} before mismatch and clipping).`));
    doc.moveDown(0.6);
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
  const tD = "Bill of materials";
  h2("Bill of materials", tD);
  table([{ h: "#", w: 22, align: "right" }, { h: "Item", w: 120 }, { h: "Specification", w: 300 }, { h: "Qty", w: 50, align: "right" }],
    r.bom.map((b, i) => [String(i + 1), b.item, b.spec, `${b.qty} ${b.unit}`]), { title: tD });
  if (doc.y > doc.page.height - 75) { doc.addPage({ size: "A4", layout: "portrait", margin: 40 }); c.header(tD); }
  doc.font("Helvetica").fontSize(7.8).fill(C.MUTED).text(T(`Designed by ${d.savedBy ?? "Evergreen Solar"}${d.savedAt ? ` on ${d.savedAt.slice(0, 10)}` : ""}. Equipment ratings are from the Evergreen equipment list; final values follow the manufacturer datasheets. Quantities of cable are estimates (+10 %) and are confirmed on site.`), 40, doc.y, { width: W() });
}

// ---------------------------------------------------------------- SLD drawing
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
