// Branded quotation PDF (pdfkit): customer, the system at a glance, what it makes and saves, component table with
// brand/spec/warranty, price with the PM Surya Ghar subsidy worked out, "your savings in simple words" in English
// and Bengali with a money-back chart, photos of our work, terms, validity, and a link + QR code to the same quote
// in 3D. Bengali is set in Noto Sans Bengali (SIL OFL, server/fonts), shaped by fontkit; without that font the PDF
// is English only, as before.
import "server-only";
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import * as pdfkitModule from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import QRCode from "qrcode";
import type { Quote3D, Quote3DVersion } from "@prisma/client";
import { addressCustomer } from "@/lib/notify/address";
import { formatIST } from "@/lib/time";
import { financeFor, groupIndian, toBengaliDigits, type CatalogOption, type CatalogSlot, type FinanceView, type PriceResult, type Selection } from "../engine";
import type { CqSettings } from "./settings";
import { portfolioForPdf } from "./portfolio";

const registerStdFonts = (pdfkitModule as unknown as { registerStdFonts?: (...f: unknown[]) => void }).registerStdFonts;
if (typeof registerStdFonts === "function") registerStdFonts(Helvetica, HelveticaBold);

const NAVY = "#0f1e45", AMBER = "#f59e0b", INK = "#111827", MUTED = "#6b7280", RULE = "#e5e7eb", GREEN = "#12833d", SOFT = "#374151";
const rs = (n: number) => `${n < 0 ? "-" : ""}Rs. ${groupIndian(Math.abs(Math.round(n)))}`;
const rsSigned = (n: number) => (n === 0 ? "Included" : `${n > 0 ? "+" : "-"}Rs. ${groupIndian(Math.abs(Math.round(n)))}`);
const rsBn = (n: number) => `${n < 0 ? "-" : ""}₹${toBengaliDigits(groupIndian(Math.abs(Math.round(n))))}`;
const bnN = (n: number | string) => toBengaliDigits(String(n));
/** Helvetica (WinAnsi) cannot draw ₹ or Bengali; keep only printable Latin-1. */
const safe = (s: string | undefined | null) => (s ?? "").replace(/₹/g, "Rs. ").replace(/[≈]/g, "~").replace(/[−–—]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "").trim();
const hasBengali = (s: string | null | undefined) => /[ঀ-৿]/.test(s ?? "");

/** Noto Sans Bengali (regular + bold), read once; null when the files are missing (English-only PDF). */
let bnFonts: { regular: Buffer; bold: Buffer } | null | undefined;
function bengaliFonts() {
  if (bnFonts !== undefined) return bnFonts;
  try {
    const dir = path.join(process.cwd(), "modules", "configurator-quote", "server", "fonts");
    bnFonts = { regular: fs.readFileSync(path.join(dir, "NotoSansBengali-Regular.ttf")), bold: fs.readFileSync(path.join(dir, "NotoSansBengali-Bold.ttf")) };
  } catch { bnFonts = null; }
  return bnFonts;
}

interface Snapshot { slots: CatalogSlot[]; options: CatalogOption[]; package?: { name: { en: string } }; structureDesign?: { name: { en: string }; layout?: { en: string } } | null }
export interface PdfPhoto { img: Buffer; caption?: { en?: string; bn?: string }; place?: string; kw?: number | null }

/** Finance of a version: what was stored, with the long-run figures filled in for versions priced before they existed
 *  (the money — gross, subsidy, net — always as stored). */
function financeOf(r: PriceResult & { finance?: FinanceView }, s: CqSettings, sel: Selection | null): FinanceView | null {
  const f = r.finance;
  if (!f) return null;
  if (f.cumulative && f.years) return f;
  const tariff = typeof sel?.answers?.tariff === "number" ? sel.answers.tariff : null;
  const again = financeFor(r, s.engine, { panelIsDcr: true, tariff, scheme: f.subsidy > 0 ? "PM_SURYA_GHAR" : sel?.subsidyScheme ?? "NONE" });
  const net = f.net;
  const cum = again.cumulative ?? [];
  const at = cum.findIndex((c) => c >= net);
  return {
    ...again, gross: f.gross, subsidy: f.subsidy, net, subsidyEligible: f.subsidyEligible, emi: f.emi, paybackYears: f.paybackYears,
    lifetimeProfit: again.lifetimeSaving !== undefined ? again.lifetimeSaving - net : undefined,
    yearlyReturnPct: net > 0 && again.yearlySaving > 0 ? Math.round((again.yearlySaving / net) * 1000) / 10 : null,
    paybackYearsNoSubsidy: f.subsidy > 0 ? again.paybackYearsNoSubsidy : at >= 0 ? f.paybackYears : null,
  };
}

export async function buildQuotePdf(o: { quote: Quote3D; version: Quote3DVersion; settings: CqSettings; link: string | null; brands: { key: string; name: string }[]; portfolio?: PdfPhoto[] }): Promise<Buffer> {
  const { quote: q, version: v, settings: s } = o;
  const r = v.result as unknown as PriceResult & { finance?: FinanceView };
  const sel = (v.selection ?? null) as Selection | null;
  const f = financeOf(r, s, sel);
  const snap = v.catalogSnapshot as unknown as Snapshot;
  const photos = o.portfolio ?? await portfolioForPdf().catch(() => []);
  const optionOf = (slot: string) => snap.options.find((x) => x.slotKey === slot && x.key === r.choices[slot]);
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: `Quotation ${q.code}`, Author: s.branding.companyName } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  const fonts = bengaliFonts();
  if (fonts) { doc.registerFont("Bn", fonts.regular); doc.registerFont("Bn-Bold", fonts.bold); }
  const BN = !!fonts;
  const bnFirst = BN && q.language === "bn";
  const W = doc.page.width - 80, PH = doc.page.height, BOTTOM = PH - 56;
  /** A name, address or caption: Noto when it has Bengali letters (and the font is there), else Helvetica. */
  const anyText = (t: string | null | undefined, bold = false) => (BN && hasBengali(t) ? { font: bold ? "Bn-Bold" : "Bn", text: (t ?? "").trim() } : { font: bold ? "Helvetica-Bold" : "Helvetica", text: safe(t) });

  // Until sales approve it, every page says it is a pre-approval quotation (not final).
  const approved = !!v.finalizedAt;
  const watermark = () => {
    if (approved) return;
    const { width: pw, height: ph } = doc.page;
    doc.save();
    doc.rotate(-35, { origin: [pw / 2, ph / 2] });
    doc.font("Helvetica-Bold").fontSize(54).fillColor("#c2410c").fillOpacity(0.07).text("PRE-APPROVAL QUOTATION", 0, ph / 2 - 30, { width: pw, align: "center", lineBreak: false });
    doc.restore();
    doc.fillOpacity(1);
  };
  watermark();
  doc.on("pageAdded", watermark);

  let y = 0;
  const ensure = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = 50; } };
  /** Section heading: English in navy, Bengali after it in grey. */
  const heading = (en: string, bn: string, size = 12) => {
    doc.font("Helvetica-Bold").fontSize(size).fillColor(NAVY).text(en, 40, y, { lineBreak: false });
    if (BN) {
      const wEn = doc.font("Helvetica-Bold").fontSize(size).widthOfString(en);
      doc.font("Bn-Bold").fontSize(size - 1.5).fillColor(MUTED).text(`  ·  ${bn}`, 40 + wEn, y - 1.5, { lineBreak: false });
    }
    doc.moveTo(40, y + size + 6).lineTo(40 + W, y + size + 6).lineWidth(1.2).strokeColor(AMBER).stroke().lineWidth(1);
    y += size + 14;
  };
  /** One point in both languages (the customer's language first), with a small marker. */
  const point = (mark: string, en: string, bn: string) => {
    const lines: { font: string; text: string; size: number; color: string }[] = [];
    const E = { font: "Helvetica", text: safe(en), size: 9.5, color: INK }, B = { font: "Bn", text: bn, size: 9.5, color: SOFT };
    if (BN) lines.push(...(bnFirst ? [{ ...B, color: INK }, { ...E, color: SOFT, size: 8.8 }] : [E, { ...B, size: 9 }])); else lines.push(E);
    const h = lines.reduce((n, l) => n + doc.font(l.font).fontSize(l.size).heightOfString(l.text, { width: W - 26 }) + 1, 0);
    ensure(h + 6);
    doc.circle(48, y + 6, 7).fill(mark === "!" ? "#fde68a" : "#e0f2e9");
    doc.font("Helvetica-Bold").fontSize(8).fillColor(mark === "!" ? "#92400e" : GREEN).text(mark, 41, y + 2.2, { width: 14, align: "center", lineBreak: false });
    let yy = y;
    for (const l of lines) { doc.font(l.font).fontSize(l.size).fillColor(l.color).text(l.text, 66, yy, { width: W - 26 }); yy = doc.y + 1; }
    y = yy + 5;
  };

  // ---- header band
  doc.rect(0, 0, doc.page.width, 92).fill(NAVY);
  doc.rect(0, 92, doc.page.width, 3).fill(AMBER);
  doc.fillColor("#fff").font("Helvetica-Bold").fontSize(20).text(safe(s.branding.companyName), 40, 24);
  doc.font("Helvetica").fontSize(9).fillColor("#c3cfea").text(safe([s.branding.phone, s.branding.email, s.branding.website].filter(Boolean).join("  |  ")), 40, 50);
  if (s.branding.gstin) doc.text(`GSTIN ${safe(s.branding.gstin)}`, 40, 63);
  if (BN) doc.font("Bn").fontSize(8.5).fillColor("#c3cfea").text("সূর্যের আলো থেকে আপনার নিজের বিদ্যুৎ", 40, 74, { lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(14).fillColor(AMBER).text(approved ? "SOLAR QUOTATION" : "PRE-APPROVAL QUOTATION", 240, 22, { width: W - 200, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor("#fff").text(`${q.code}  ·  Version ${v.versionNo}${approved ? "  ·  APPROVED" : "  ·  NOT FINAL"}`, 300, 42, { width: W - 260, align: "right" });
  doc.text(`Date ${formatIST(v.createdAt, { dateStyle: "medium" })}`, 300, 55, { width: W - 260, align: "right" });
  if (q.validUntil) doc.text(`Valid until ${formatIST(q.validUntil, { dateStyle: "medium" })}`, 300, 68, { width: W - 260, align: "right" });

  // ---- pre-approval notice
  if (!approved) {
    doc.rect(0, 95, doc.page.width, 15).fill("#fff7ed");
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#c2410c").text("Pre-approval quotation - not final until Evergreen Solar's sales team approves it; prices and discounts may change until then.", 40, 99, { width: W, align: "center", lineBreak: false });
  }

  // ---- customer + QR
  y = 120;
  doc.fillColor(MUTED).fontSize(8).font("Helvetica-Bold").text("PREPARED FOR", 40, y);
  // Salutation + name; with no salutation, just the name (addressCustomer would give "Sir/Ma'am").
  const who = anyText(q.customerSalutation === "NONE" ? q.customerName : addressCustomer(q), true);
  doc.font(who.font).fillColor(INK).fontSize(13).text(who.text, 40, y + 11, { width: W - 120 });
  const contact = anyText([q.customerMobile, q.customerEmail, q.address].filter(Boolean).join("  ·  "));
  doc.font(contact.font).fontSize(9).fillColor(MUTED).text(contact.text, 40, doc.y + 2, { width: W - 120 });
  if (o.link) {
    const png = await QRCode.toBuffer(o.link, { margin: 1, width: 180 });
    doc.image(png, 40 + W - 80, y - 4, { width: 80 });
    doc.font("Helvetica").fontSize(7).fillColor(NAVY).text("Customize your quote in 3D", 40 + W - 104, y + 78, { width: 104, align: "center", link: o.link, underline: true });
  }

  // ---- the system at a glance
  y = Math.max(doc.y + 10, 200);
  const tiles: [string, string, string][] = [
    ["System", "সিস্টেম", `${r.kwTier} kW (${r.dcKwp} kWp)`],
    ["Panels", "প্যানেল", `${r.panelCount} x ${r.panelWp} Wp`],
    ["Inverter", "ইনভার্টার", r.inverter ? `${r.inverter.acKw} kW ${r.inverter.phase}-phase` : "-"],
    ["Building", "বাড়ি", r.floors === 0 ? "Ground floor" : `G+${r.floors}`],
  ];
  const tw = W / 4;
  tiles.forEach(([k, kb, val], i) => {
    doc.roundedRect(40 + i * tw + 2, y, tw - 4, 46, 6).fill("#f4f6f9");
    doc.fillColor(MUTED).fontSize(7.5).font("Helvetica-Bold").text(k.toUpperCase(), 48 + i * tw, y + 8, { lineBreak: false });
    const wk = doc.font("Helvetica-Bold").fontSize(7.5).widthOfString(k.toUpperCase());
    if (BN) doc.font("Bn").fontSize(7.5).text(kb, 48 + i * tw + wk + 5, y + 6.5, { lineBreak: false });
    doc.font("Helvetica-Bold").fillColor(INK).fontSize(10.5).text(safe(val), 48 + i * tw, y + 22, { width: tw - 16 });
  });
  y += 56;

  // ---- what it makes, saves and when the money comes back (three big figures)
  const savingsOn = !!f && s.engine.savings.enabled && f.yearlySaving > 0;
  if (savingsOn && f) {
    const cards: { en: string; bn: string; big: string; sub: string; subBn: string; bg: string; fg: string }[] = [
      { en: "ELECTRICITY MADE", bn: "বিদ্যুৎ উৎপাদন", big: `~${groupIndian(f.monthlyUnits)} units`, sub: `a month (${groupIndian(f.yearlyUnits)} a year)`, subBn: `প্রতি মাসে (বছরে ${bnN(groupIndian(f.yearlyUnits))})`, bg: "#fffbeb", fg: "#b45309" },
      { en: "MONEY SAVED", bn: "টাকা সাশ্রয়", big: `~${rs(f.monthlySaving)}`, sub: `a month (${rs(f.yearlySaving)} a year)`, subBn: `প্রতি মাসে (বছরে ${rsBn(f.yearlySaving)})`, bg: "#ecfdf5", fg: GREEN },
      { en: "MONEY BACK IN", bn: "টাকা ফেরত আসবে", big: f.paybackYears ? `~${f.paybackYears} years` : "-", sub: f.subsidy > 0 ? "after the subsidy" : "from lower bills", subBn: f.subsidy > 0 ? "ভর্তুকির পর" : "বিল কমার মাধ্যমে", bg: "#eff6ff", fg: "#1d4ed8" },
    ];
    const cw = (W - 16) / 3;
    cards.forEach((c, i) => {
      const x = 40 + i * (cw + 8);
      doc.roundedRect(x, y, cw, 70, 8).fill(c.bg);
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor(c.fg).text(c.en, x + 10, y + 8, { lineBreak: false });
      const wc = doc.font("Helvetica-Bold").fontSize(7.5).widthOfString(c.en);
      if (BN) doc.font("Bn").fontSize(7.5).text(c.bn, x + 14 + wc, y + 6.5, { lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(17).fillColor(INK).text(c.big, x + 10, y + 22, { width: cw - 20, lineBreak: false });
      doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(c.sub, x + 10, y + 44, { width: cw - 20, lineBreak: false });
      if (BN) doc.font("Bn").fontSize(7.5).fillColor(MUTED).text(c.subBn, x + 10, y + 54, { width: cw - 20, lineBreak: false });
    });
    y += 82;
  }

  // ---- component table
  ensure(60);
  heading("What is included", "যা যা থাকছে", 11);
  const cols = [40, 175, 410, 40 + W];
  doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text("COMPONENT", cols[0], y).text("MAKE / SPECIFICATION / WARRANTY", cols[1], y).text("PRICE", cols[2], y, { width: cols[3] - cols[2], align: "right" });
  y += 12;
  doc.moveTo(40, y).lineTo(40 + W, y).strokeColor(RULE).stroke();
  let zebra = false;
  for (const slot of [...snap.slots].sort((a, b) => a.sort - b.sort)) {
    const opt = optionOf(slot.key);
    if (!opt) continue;
    if (slot.key === "walkway" && !["TIN_SHED", "ASBESTOS"].includes(String(r.roofType ?? ""))) continue; // sheet roofs only
    const line = r.lines.find((l) => l.slotKey === slot.key);
    const brand = o.brands.find((b) => b.key === opt.brandKey)?.name;
    const desc = [opt.name.en, brand && !opt.name.en.includes(brand) ? brand : null].filter(Boolean).join(" · ");
    const design = r.structure && r.structure.optionKey === opt.key ? r.structure : null;
    const extra = slot.kind === "PANEL" ? `${r.panelCount} panels` : slot.key === "dc_cable" ? `${r.cableM} m run`
      : slot.key === "la" && r.la && r.la.metres > 0 ? `LA extender ${r.la.units} × ${r.la.unitM} m${r.la.note ? ` (${r.la.note})` : ""}`
      : design ? `Design: ${snap.structureDesign?.name.en ?? `up to ${design.maxPanels} panels`}${snap.structureDesign?.layout ? ` (${snap.structureDesign.layout.en})` : ""}` : "";
    const war = opt.warranty?.en ? `Warranty: ${opt.warranty.en}` : "";
    const text = safe([desc, extra, war].filter(Boolean).join("\n"));
    const nameH = doc.font("Helvetica-Bold").fontSize(9).heightOfString(safe(slot.name.en), { width: cols[1] - cols[0] - 8 });
    const h = Math.max(16, nameH + 6, doc.font("Helvetica").fontSize(8.5).heightOfString(text, { width: cols[2] - cols[1] - 10 }) + 6);
    if (y + h + 4 > BOTTOM) { doc.addPage(); y = 50; }
    if (zebra) doc.rect(40, y, W, h + 4).fill("#fafbfc");
    zebra = !zebra;
    y += 4;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text(safe(slot.name.en), cols[0] + 4, y, { width: cols[1] - cols[0] - 12 });
    doc.font("Helvetica").fontSize(8.5).fillColor(SOFT).text(text, cols[1], y, { width: cols[2] - cols[1] - 10 });
    const amt = line?.amount ?? 0;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(line?.locked ? MUTED : amt < 0 ? GREEN : INK).text(line?.locked ? "Kit" : rsSigned(amt), cols[2], y, { width: cols[3] - cols[2] - 4, align: "right" });
    y += h;
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor(RULE).stroke();
  }

  // ---- price (kept together; moved to a new page only if it does not fit)
  const upgrades = r.lines.reduce((n, l) => n + l.amount, 0);
  const rows: [string, string, string?][] = [
    [`Base price for ${r.dcKwp} kWp (${safe(snap.package?.name.en ?? `${r.kwTier} kW`)})`, rs(r.basePrice)],
    ...(upgrades !== 0 ? [["Upgrades / changes", rsSigned(upgrades)] as [string, string]] : []),
    ...(r.extraPanels.amount !== 0 ? [[r.extraPanels.count > 0 ? `Installation for ${r.extraPanels.count} extra panel(s)` : `Installation: ${-r.extraPanels.count} panel(s) fewer than the package`, rsSigned(r.extraPanels.amount)] as [string, string]] : []),
    ...(r.discount ? [[`Discount (${safe(r.discount.reason)})`, `-${rs(r.discount.amount)}`] as [string, string]] : []),
    ...(r.offers ?? []).filter((x) => x.unlocked).map((x) => [`Free gift: ${safe(x.gift.en)}`, "FREE"] as [string, string]),
    [`Total ${r.tax.display === "EXCLUSIVE" ? "(excl. GST)" : "(incl. GST)"}`, rs(r.tax.display === "EXCLUSIVE" ? r.tax.exclusive : r.tax.inclusive), "bold"],
    [`GST ${r.tax.gstPct}% ${s.engine.pricesIncludeGst ? "(included)" : "(added)"}`, rs(r.tax.gst)],
    ...(r.tax.display === "EXCLUSIVE" ? [["Total incl. GST", rs(r.tax.inclusive), "bold"] as [string, string, string]] : []),
  ];
  const subsidyOn = !!f && f.subsidy > 0;
  const blockH = 40 + rows.reduce((n, x) => n + (x[2] ? 18 : 15), 0) + (subsidyOn ? 96 : 0);
  y += 14;
  ensure(blockH);
  heading("Price", "দাম", 11);
  for (const [k, val, b] of rows) {
    doc.font(b ? "Helvetica-Bold" : "Helvetica").fontSize(b ? 11 : 9.5).fillColor(INK).text(k, 40, y, { width: W - 140 });
    doc.text(val, 40 + W - 140, y, { width: 140, align: "right" });
    y += b ? 18 : 15;
  }
  // The three lines a customer needs: pay → the government gives back → real cost.
  if (subsidyOn && f) {
    y += 6;
    doc.roundedRect(40, y, W, 78, 8).fill("#ecfdf5");
    const line3 = (en: string, bn: string, val: string, yy: number, big = false) => {
      doc.font(big ? "Helvetica-Bold" : "Helvetica").fontSize(big ? 12 : 10).fillColor(big ? GREEN : INK).text(en, 52, yy, { lineBreak: false });
      const we = doc.font(big ? "Helvetica-Bold" : "Helvetica").fontSize(big ? 12 : 10).widthOfString(en);
      if (BN) doc.font(big ? "Bn-Bold" : "Bn").fontSize(big ? 10.5 : 9).fillColor(big ? GREEN : SOFT).text(bn, 52 + we + 8, yy - 1, { lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(big ? 14 : 10.5).fillColor(big ? GREEN : INK).text(val, 40, yy - (big ? 1 : 0), { width: W - 12, align: "right" });
    };
    line3("You pay us", "আপনি দেবেন", rs(f.gross), y + 10);
    line3("Government gives back (PM Surya Ghar)", "সরকার ফেরত দেবে", `-${rs(f.subsidy)}`, y + 28);
    doc.moveTo(52, y + 46).lineTo(28 + W, y + 46).strokeColor("#a7f3d0").stroke();
    line3("Your real cost", "আপনার আসল খরচ", rs(f.net), y + 54, true);
    y += 88;
  }

  // ---- how the subsidy is worked out (or what it would be, on a quote made without it)
  if (f && s.engine.subsidy.enabled) {
    const steps = f.subsidySteps ?? [];
    const possible = f.subsidyPossible ?? f.subsidy;
    if (subsidyOn && steps.length) {
      ensure(40 + steps.length * 15 + 60);
      y += 8;
      heading("How the PM Surya Ghar subsidy is worked out", "ভর্তুকির হিসাব", 10.5);
      doc.font("Helvetica").fontSize(9).fillColor(SOFT).text(`Your system: ${r.panelCount} panels x ${r.panelWp} Wp = ${r.dcKwp} kWp. The subsidy depends on this size:`, 40, y, { width: W });
      y = doc.y + 4;
      let prevTo = 0;
      for (const st of steps) {
        const label = st.fromKw === 0 ? `First ${st.toKw} kW` : prevTo === st.fromKw && st.toKw - st.fromKw === 1 ? `${ordinal(st.toKw)} kW` : `${st.fromKw}-${st.toKw} kW`;
        prevTo = st.toKw;
        doc.font("Helvetica").fontSize(9.5).fillColor(INK).text(`${label}:  ${trimKw(st.kw)} kW x Rs. ${groupIndian(st.perKw)} per kW`, 56, y, { lineBreak: false });
        doc.font("Helvetica-Bold").text(rs(st.amount), 40, y, { width: W - 12, align: "right" });
        y += 15;
      }
      if (f.subsidyCapped) { doc.font("Helvetica").fontSize(9.5).fillColor(INK).text(`Most the scheme gives (cap)`, 56, y, { lineBreak: false }); doc.font("Helvetica-Bold").text(rs(s.engine.subsidy.maxAmount), 40, y, { width: W - 12, align: "right" }); y += 15; }
      doc.moveTo(56, y).lineTo(28 + W, y).strokeColor(RULE).stroke();
      y += 4;
      doc.font("Helvetica-Bold").fontSize(10).fillColor(GREEN).text("Your subsidy", 56, y, { lineBreak: false }).text(rs(f.subsidy), 40, y, { width: W - 12, align: "right" });
      y += 18;
      point("!", "You pay the full price first. The government sends the subsidy to your bank account after the system is installed and the net meter is fitted. We help with the application.",
        "প্রথমে পুরো দাম দিতে হবে। সিস্টেম বসানো ও নেট মিটার লাগানোর পর সরকার ভর্তুকির টাকা সরাসরি আপনার ব্যাংক অ্যাকাউন্টে পাঠাবে। আবেদনে আমরা সাহায্য করি।");
    } else if (f.scheme === "NONE" && possible > 0) {
      ensure(40);
      y += 6;
      point("i", `This quotation is made without the PM Surya Ghar subsidy. If you apply under the scheme, you could get about ${rs(possible)} back for this size.`,
        `এই কোটেশন পিএম সূর্য ঘর ভর্তুকি ছাড়া। প্রকল্পে আবেদন করলে এই মাপের সিস্টেমে প্রায় ${rsBn(possible)} ফেরত পেতে পারেন।`);
    } else if (f.subsidyBlocked === "DCR") {
      ensure(40);
      y += 6;
      point("!", "No subsidy with these panels: PM Surya Ghar needs DCR panels (cells made in India). Choose a DCR panel to get the subsidy.",
        "এই প্যানেলে ভর্তুকি পাওয়া যাবে না: পিএম সূর্য ঘর প্রকল্পে DCR প্যানেল (ভারতে তৈরি সেল) লাগে। ভর্তুকির জন্য DCR প্যানেল বেছে নিন।");
    }
  }

  // ---- savings in simple words + money-back chart
  if (savingsOn && f) {
    const sv = s.engine.savings;
    const years = f.years ?? 25;
    const kwp = r.dcKwp;
    y += 10;
    ensure(150);
    heading("Your savings, in simple words", "সহজ কথায় আপনার লাভ", 12);
    point("1", `Your ${kwp} kWp system will make about ${groupIndian(f.monthlyUnits)} units of electricity a month (${groupIndian(f.yearlyUnits)} units a year).`,
      `আপনার ${bnN(kwp)} কিলোওয়াট সিস্টেম মাসে প্রায় ${bnN(groupIndian(f.monthlyUnits))} ইউনিট বিদ্যুৎ তৈরি করবে (বছরে ${bnN(groupIndian(f.yearlyUnits))} ইউনিট)।`);
    const tariff = f.tariff ?? sv.tariff;
    point("2", `At Rs. ${tariff} a unit, your electricity bill goes down by about ${rs(f.monthlySaving)} every month - ${rs(f.yearlySaving)} a year.`,
      `প্রতি ইউনিট ₹${bnN(tariff)} ধরলে প্রতি মাসে বিদ্যুতের বিল প্রায় ${rsBn(f.monthlySaving)} কমবে — বছরে ${rsBn(f.yearlySaving)}।`);
    if (subsidyOn) point("3", `You pay ${rs(f.gross)}; the government gives back ${rs(f.subsidy)} under PM Surya Ghar, so your real cost is ${rs(f.net)}.`,
      `আপনি দেবেন ${rsBn(f.gross)}; পিএম সূর্য ঘর প্রকল্পে সরকার ${rsBn(f.subsidy)} ফেরত দেবে, তাই আপনার আসল খরচ ${rsBn(f.net)}।`);
    else point("3", `Your cost is ${rs(f.net)}.`, `আপনার খরচ ${rsBn(f.net)}।`);
    if (f.paybackYears) point("4", `The lower bills give your money back in about ${f.paybackYears} years${subsidyOn && f.paybackYearsNoSubsidy ? ` (without the subsidy it would take about ${f.paybackYearsNoSubsidy} years)` : ""}.`,
      `বিল কমার মাধ্যমে প্রায় ${bnN(f.paybackYears)} বছরে আপনার পুরো টাকা ফেরত চলে আসবে${subsidyOn && f.paybackYearsNoSubsidy ? ` (ভর্তুকি ছাড়া লাগত প্রায় ${bnN(f.paybackYearsNoSubsidy)} বছর)` : ""}।`);
    if (f.lifetimeSaving && f.lifetimeProfit !== undefined && f.lifetimeProfit > 0) point("5", `After that, the electricity is almost free. Over ${years} years you save about ${rs(f.lifetimeSaving)} in all; take away what you paid and about ${rs(f.lifetimeProfit)} stays in your pocket.`,
      `তারপর বিদ্যুৎ প্রায় বিনামূল্যে। ${bnN(years)} বছরে মোট প্রায় ${rsBn(f.lifetimeSaving)} বাঁচবে; আপনার খরচ বাদ দিয়েও প্রায় ${rsBn(f.lifetimeProfit)} আপনার পকেটে থাকবে।`);
    if (f.yearlyReturnPct) point("6", `It is like keeping ${rs(f.net)} in a bank that pays about ${f.yearlyReturnPct}% interest every year. Compare that with your bank's FD interest.`,
      `এটা যেন ${rsBn(f.net)} এমন ব্যাংকে রাখা, যেটা প্রতি বছর প্রায় ${bnN(f.yearlyReturnPct)}% সুদ দেয়। আপনার ব্যাংকের এফডি-র সুদের সাথে তুলনা করে দেখুন।`);
    const used = Number(sel?.answers?.monthlyUnits ?? (q.answers as Record<string, unknown> | null)?.monthlyUnits);
    if (used > 0) {
      const cover = Math.round((f.monthlyUnits / used) * 100);
      if (cover >= 100) point("7", `You told us you use about ${groupIndian(used)} units a month: this system can make all of it. Extra units go to the grid through the net meter.`,
        `আপনি জানিয়েছেন মাসে প্রায় ${bnN(groupIndian(used))} ইউনিট লাগে: এই সিস্টেম পুরোটাই তৈরি করতে পারে। বাড়তি ইউনিট নেট মিটার দিয়ে গ্রিডে যাবে।`);
      else point("7", `You told us you use about ${groupIndian(used)} units a month: this system makes about ${cover}% of it.`,
        `আপনি জানিয়েছেন মাসে প্রায় ${bnN(groupIndian(used))} ইউনিট লাগে: এই সিস্টেম তার প্রায় ${bnN(cover)}% তৈরি করবে।`);
    }
    if (f.emi) point("%", `Pay monthly if you like: EMI from about ${rs(f.emi.monthly)} a month for ${f.emi.months} months (${f.emi.ratePct}% a year, indicative, subject to the bank). Your saving is about ${rs(f.monthlySaving)} a month.`,
      `চাইলে কিস্তিতে: ${bnN(f.emi.months)} মাস ধরে মাসে প্রায় ${rsBn(f.emi.monthly)} (বছরে ${bnN(f.emi.ratePct)}% সুদ, আনুমানিক, ব্যাংকের শর্তে)। আপনার মাসিক সাশ্রয় প্রায় ${rsBn(f.monthlySaving)}।`);
    if (f.co2Tonnes) point("+", `Cleaner air: about ${f.co2Tonnes} tonnes less carbon dioxide over ${years} years.`, `পরিবেশের উপকার: ${bnN(years)} বছরে প্রায় ${bnN(f.co2Tonnes)} টন কম কার্বন ডাই-অক্সাইড।`);

    // Money-back chart: savings added up year by year (bars) against what you pay (line).
    const cum = f.cumulative ?? [];
    if (cum.length >= 3) {
      const ch = 150;
      y += 6;
      ensure(ch + 60);
      doc.font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("Money back chart", 40, y, { lineBreak: false });
      const wm = doc.font("Helvetica-Bold").fontSize(10).widthOfString("Money back chart");
      if (BN) doc.font("Bn-Bold").fontSize(9).fillColor(MUTED).text("  ·  টাকা ফেরতের ছবি", 40 + wm, y - 1, { lineBreak: false });
      y += 14;
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text("Each bar: total saved on bills by the end of that year. The dashed line: what you pay. Where the bars cross the line, your money is back.", 40, y, { width: W });
      y = doc.y + 2;
      if (BN) { doc.font("Bn").fontSize(8).fillColor(MUTED).text("প্রতিটি দাগ: ওই বছরের শেষে বিলে মোট কত বাঁচল। ড্যাশ লাইন: আপনার খরচ। যেখানে দাগ লাইন ছাড়িয়ে যায়, সেখানে আপনার টাকা ফেরত।", 40, y, { width: W }); y = doc.y + 2; }
      // legend
      const at0 = cum.findIndex((c) => c >= f.net);
      let lx = 40;
      const legend = (draw: (x: number) => void, label: string, color: string) => {
        draw(lx);
        doc.font("Helvetica-Bold").fontSize(8).fillColor(color).text(label, lx + 16, y + 1, { lineBreak: false });
        lx += 16 + doc.widthOfString(label) + 18;
      };
      legend((x) => { doc.moveTo(x, y + 5).lineTo(x + 12, y + 5).lineWidth(1.2).dash(3, { space: 2 }).strokeColor("#b91c1c").stroke().undash().lineWidth(1); }, `You pay ${rs(f.net)}`, "#b91c1c");
      if (at0 >= 0) legend((x) => { doc.circle(x + 6, y + 5, 3.5).fill(GREEN); }, `Money back in ~${f.paybackYears ?? at0 + 1} years`, GREEN);
      legend((x) => { doc.rect(x + 2, y + 1, 8, 8).fill("#22a55a"); }, `${rs(cum[cum.length - 1])} saved in ${cum.length} years`, INK);
      y += 20;
      const x0 = 92, x1 = 40 + W - 6, y0 = y + ch, top = y + 6;
      const max = Math.max(cum[cum.length - 1], f.net) * 1.08;
      const Y = (val: number) => y0 - (val / max) * (y0 - top);
      // grid + axis labels
      for (const g of niceTicks(max)) {
        doc.moveTo(x0, Y(g)).lineTo(x1, Y(g)).lineWidth(0.5).strokeColor("#eef0f3").stroke();
        doc.font("Helvetica").fontSize(7).fillColor(MUTED).text(shortRs(g), 40, Y(g) - 3.5, { width: x0 - 46, align: "right", lineBreak: false });
      }
      const n = cum.length, slot = (x1 - x0) / n, bw = Math.max(3, slot * 0.68);
      cum.forEach((c, i) => {
        const bx = x0 + i * slot + (slot - bw) / 2;
        doc.rect(bx, Y(c), bw, y0 - Y(c)).fill(c >= f.net ? "#22a55a" : "#fbbf24");
        if (i === 0 || (i + 1) % 5 === 0) doc.font("Helvetica").fontSize(7).fillColor(MUTED).text(String(i + 1), bx - 4, y0 + 3, { width: bw + 8, align: "center", lineBreak: false });
      });
      doc.moveTo(x0, y0).lineTo(x1, y0).lineWidth(0.8).strokeColor("#9ca3af").stroke();
      // what you pay
      doc.moveTo(x0, Y(f.net)).lineTo(x1, Y(f.net)).lineWidth(1.2).dash(4, { space: 3 }).strokeColor("#b91c1c").stroke().undash().lineWidth(1);
      // where the money is back
      const at = cum.findIndex((c) => c >= f.net);
      if (at >= 0) {
        const bx = x0 + at * slot + slot / 2;
        doc.circle(bx, Y(f.net), 4).lineWidth(1.5).fillAndStroke(GREEN, "#fff").lineWidth(1);
      }
      doc.font("Helvetica").fontSize(7).fillColor(MUTED).text("Year", x0, y0 + 12, { width: x1 - x0, align: "center", lineBreak: false });
      y = y0 + 26;
    }
    // what the estimate assumes
    const deg = sv.degradationPct ?? 0.5, rise = sv.tariffRisePct ?? 0;
    ensure(34);
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(
      `Estimate, not a guarantee: ${sv.unitsPerKwpPerDay} units per kWp a day (yearly average), Rs. ${tariff} a unit${rise ? ` rising ${rise}% a year` : " (today's rate, kept the same)"}, panels lose about ${deg}% output a year. Real generation depends on weather, shade, dust and how often the panels are cleaned.`,
      40, y, { width: W });
    y = doc.y + 2;
    if (BN) { doc.font("Bn").fontSize(7.5).fillColor(MUTED).text(`এটা আনুমানিক হিসাব, গ্যারান্টি নয়: প্রতি কিলোওয়াটে দিনে গড়ে ${bnN(sv.unitsPerKwpPerDay)} ইউনিট, প্রতি ইউনিট ₹${bnN(tariff)}${rise ? `, প্রতি বছর ${bnN(rise)}% বাড়বে ধরে` : " (আজকের দামে)"}, প্যানেলের উৎপাদন বছরে প্রায় ${bnN(deg)}% কমে। আসল উৎপাদন আবহাওয়া, ছায়া, ধুলো আর পরিষ্কারের উপর নির্ভর করে।`, 40, y, { width: W }); y = doc.y + 2; }
  } else if (f?.emi) {
    ensure(30);
    y += 8;
    doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`EMI from ${rs(f.emi.monthly)}/month for ${f.emi.months} months at ${f.emi.ratePct}% (indicative).`, 40, y, { width: W });
    y = doc.y + 4;
  }

  // ---- our work (portfolio photos)
  if (photos.length) {
    const cols3 = 3, gap = 10, cw = (W - gap * (cols3 - 1)) / cols3, ih = cw * 0.72;
    const rowsN = Math.ceil(photos.length / cols3);
    y += 12;
    ensure(30 + Math.min(rowsN, 1) * (ih + 40));
    heading("Our work", "আমাদের কাজ", 12);
    for (let i = 0; i < photos.length; i++) {
      const col = i % cols3;
      if (col === 0 && i > 0) y += ih + 40;
      if (col === 0) ensure(ih + 40);
      const x = 40 + col * (cw + gap);
      const p = photos[i];
      doc.save();
      doc.roundedRect(x, y, cw, ih, 6).clip();
      try { doc.image(p.img, x, y, { cover: [cw, ih], align: "center", valign: "center" }); } catch { doc.rect(x, y, cw, ih).fill("#eef0f3"); }
      doc.restore();
      const cap = anyText(p.caption?.en || p.caption?.bn || "", true);
      doc.font(cap.font).fontSize(8.5).fillColor(INK).text(cap.text, x, y + ih + 4, { width: cw, height: 12, ellipsis: true, lineBreak: false });
      const bnCap = p.caption?.en && p.caption?.bn && BN ? p.caption.bn : "";
      if (bnCap) doc.font("Bn").fontSize(8).fillColor(SOFT).text(bnCap, x, y + ih + 15, { width: cw, height: 11, ellipsis: true, lineBreak: false });
      const meta = [p.place, p.kw ? `${p.kw} kW` : null].filter(Boolean).join(" · ");
      if (meta) { const m = anyText(meta); doc.font(m.font).fontSize(7.5).fillColor(MUTED).text(m.text, x, y + ih + (bnCap ? 27 : 16), { width: cw, lineBreak: false }); }
    }
    y += ih + 42;
  }

  // ---- terms + 3D link
  ensure(80);
  y += 10;
  heading("Terms", "শর্তাবলি", 10);
  doc.font("Helvetica").fontSize(8.5).fillColor(SOFT);
  for (const term of s.branding.terms) { ensure(14); doc.font("Helvetica").fontSize(8.5).fillColor(SOFT).text(`•  ${safe(term)}`, 40, y, { width: W }); y = doc.y + 2; }
  if (s.engine.subsidy.enabled && subsidyOn) {
    ensure(26);
    doc.font("Helvetica").fontSize(8.5).fillColor(SOFT).text(`•  ${safe(s.engine.subsidy.note.en)}`, 40, y, { width: W }); y = doc.y + 2;
    if (BN && s.engine.subsidy.note.bn) { doc.font("Bn").fontSize(8.5).text(`•  ${s.engine.subsidy.note.bn}`, 40, y, { width: W }); y = doc.y + 2; }
  }
  if (o.link) {
    ensure(20);
    y += 8;
    doc.font("Helvetica-Bold").fillColor(NAVY).fontSize(10).text("Customize your quote in 3D: ", 40, y, { continued: true }).font("Helvetica").fillColor("#2563eb").text(o.link, { link: o.link, underline: true });
  }

  // ---- footer on every page: company, address, page x of n
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(40, PH - 44).lineTo(40 + W, PH - 44).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(safe(`${s.branding.companyName} · ${s.branding.address}`), 40, PH - 38, { width: W - 80, lineBreak: false, height: 10 });
    doc.text(`${q.code} · Page ${i - range.start + 1} of ${range.count}`, 40, PH - 38, { width: W, align: "right", lineBreak: false, height: 10 });
  }
  doc.end();
  return done;
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const trimKw = (n: number) => String(Math.round(n * 100) / 100);
/** "Rs. 1.2 L" / "Rs. 50 K" for chart labels. */
const shortRs = (n: number) => (n >= 100000 ? `Rs. ${Math.round(n / 10000) / 10} L` : n >= 1000 ? `Rs. ${Math.round(n / 1000)} K` : `Rs. ${Math.round(n)}`);
/** Four or five round gridline values up to max (0 included). */
function niceTicks(max: number): number[] {
  const raw = max / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max; v += step) out.push(v);
  return out;
}
