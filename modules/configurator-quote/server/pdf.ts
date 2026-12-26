// Branded quotation PDF (pdfkit). The whole quotation is printed three times: first in English, then in Bengali,
// then in Hindi (each section complete on its own: the system at a glance, what it makes and saves, component
// table, price with the PM Surya Ghar subsidy worked out, savings in simple words with a money-back chart, photos of
// our work, terms, the 3D link + QR code). The company logo heads every section. Bengali and Hindi are set in Noto
// Sans Bengali / Noto Sans Devanagari (SIL OFL, server/fonts), shaped by fontkit; a language whose font file is
// missing is left out. Fixed texts: pdf-text.ts.
import { createHash } from "node:crypto";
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
import { p90Factor } from "@/lib/energy/losschain";
import { BATTERY_SLOT, financeFor, type CatalogOption, type CatalogSlot, type FinanceView, type PriceResult, type Selection } from "../engine";
import type { CqSettings } from "./settings";
import { printLogo } from "@/lib/brand/logo";
import { portfolioForPdf } from "./portfolio";
import { DEFAULT_TERMS, DEFAULT_TERMS_EN, HI_SLOT, SUBSIDY_NOTE_HI, fmtFor, pdfText, type PdfLang } from "./pdf-text";

const registerStdFonts = (pdfkitModule as unknown as { registerStdFonts?: (...f: unknown[]) => void }).registerStdFonts;
if (typeof registerStdFonts === "function") registerStdFonts(Helvetica, HelveticaBold);

const NAVY = "#0f1e45", AMBER = "#f59e0b", INK = "#111827", MUTED = "#6b7280", RULE = "#e5e7eb", GREEN = "#12833d", SOFT = "#374151";
/** Helvetica (WinAnsi) cannot draw ₹ or Bengali; keep only printable Latin-1. */
const safe = (s: string | undefined | null) => (s ?? "").replace(/₹/g, "Rs. ").replace(/[≈]/g, "~").replace(/[−–—]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "").trim();
const hasBengali = (s: string | null | undefined) => /[ঀ-৿]/.test(s ?? "");

const FONT_DIR = () => path.join(process.cwd(), "modules", "configurator-quote", "server");
/** Noto Sans Bengali / Devanagari (regular + bold), read once; null when the files are missing. */
const fontCache: Partial<Record<"bn" | "hi", { regular: Buffer; bold: Buffer } | null>> = {};
function scriptFonts(lang: "bn" | "hi") {
  if (fontCache[lang] !== undefined) return fontCache[lang]!;
  const name = lang === "bn" ? "NotoSansBengali" : "NotoSansDevanagari";
  try {
    const dir = path.join(FONT_DIR(), "fonts");
    fontCache[lang] = { regular: fs.readFileSync(path.join(dir, `${name}-Regular.ttf`)), bold: fs.readFileSync(path.join(dir, `${name}-Bold.ttf`)) };
  } catch { fontCache[lang] = null; }
  return fontCache[lang]!;
}
const hasDevanagari = (s: string | null | undefined) => /[\u0900-\u097F]/.test(s ?? "");

interface Snapshot { settings?: { pricesIncludeGst?: boolean }; slots: CatalogSlot[]; options: CatalogOption[]; package?: { name: { en: string } }; structureDesign?: { name: { en: string }; layout?: { en: string } } | null }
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
    lifetimeProfit: again.lifetimeSaving !== undefined ? again.lifetimeSaving - net - (again.battery ? again.battery.replaceCost * again.battery.replaceYears.length : 0) : undefined,
    yearlyReturnPct: net > 0 && again.yearlySaving > 0 ? Math.round((again.yearlySaving / (again.battery ? Math.max(1, net - again.battery.cost) : net)) * 1000) / 10 : null,
    paybackYearsNoSubsidy: f.subsidy > 0 ? again.paybackYearsNoSubsidy : at >= 0 ? f.paybackYears : null,
  };
}

/** Recently built PDFs: building one (three languages, font shaping) blocks the server for about half a second, and the
 *  same quotation is often opened again and again (the customer, the salesperson, a reload). Kept for 10 minutes,
 *  keyed by everything that goes into the PDF; the portfolio photos are not in the key, so a new photo shows within
 *  10 minutes. */
const PDF_CACHE_MS = 10 * 60_000;
const PDF_CACHE_MAX = 24;
const pdfCache = ((globalThis as unknown as { __evgQuotePdf?: Map<string, { at: number; pdf: Buffer }> }).__evgQuotePdf ??= new Map());

export async function cachedQuotePdf(o: Parameters<typeof buildQuotePdf>[0]): Promise<Buffer> {
  // fields that change on every visit and are not printed
  const { viewCount: _v, lastViewedAt: _l, updatedAt: _u, ...quote } = o.quote as Quote3D & Record<string, unknown>;
  const key = createHash("sha256").update(JSON.stringify({ quote, version: o.version.id, result: o.version.result, finalizedAt: o.version.finalizedAt, settings: o.settings, link: o.link, brands: o.brands, languages: o.languages ?? null })).digest("hex");
  const now = Date.now();
  for (const [k, e] of pdfCache) if (now - e.at > PDF_CACHE_MS) pdfCache.delete(k);
  const hit = pdfCache.get(key);
  if (hit) return hit.pdf;
  const pdf = await buildQuotePdf(o);
  pdfCache.set(key, { at: now, pdf });
  while (pdfCache.size > PDF_CACHE_MAX) pdfCache.delete(pdfCache.keys().next().value!);
  return pdf;
}

export async function buildQuotePdf(o: { quote: Quote3D; version: Quote3DVersion; settings: CqSettings; link: string | null; brands: { key: string; name: string }[]; portfolio?: PdfPhoto[]; languages?: PdfLang[] }): Promise<Buffer> {
  const { quote: q, version: v, settings: s } = o;
  const r = v.result as unknown as PriceResult & { finance?: FinanceView };
  const sel = (v.selection ?? null) as Selection | null;
  const f = financeOf(r, s, sel);
  const snap = v.catalogSnapshot as unknown as Snapshot;
  const photosIn = o.portfolio ?? await portfolioForPdf().catch(() => []);
  const optionOf = (slot: string) => snap.options.find((x) => x.slotKey === slot && x.key === r.choices[slot]);
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: `Quotation ${q.code}`, Author: s.branding.companyName } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  const bnF = scriptFonts("bn"), hiF = scriptFonts("hi");
  if (bnF) { doc.registerFont("Bn", bnF.regular); doc.registerFont("Bn-Bold", bnF.bold); }
  if (hiF) { doc.registerFont("Hi", hiF.regular); doc.registerFont("Hi-Bold", hiF.bold); }
  const FONTS: Record<PdfLang, { reg: string; bold: string }> = { en: { reg: "Helvetica", bold: "Helvetica-Bold" }, bn: { reg: "Bn", bold: "Bn-Bold" }, hi: { reg: "Hi", bold: "Hi-Bold" } };
  const langs = (o.languages ?? ["en", "bn", "hi"]).filter((l) => l === "en" || (l === "bn" ? !!bnF : !!hiF));
  const W = doc.page.width - 80, PH = doc.page.height, BOTTOM = PH - 56;
  // Pictures are embedded once and drawn in every section.
  const logoBuf = printLogo();
  // openImage exists on pdfkit's document (draws one embedded copy many times); the typings leave it out.
  const openImage = (b: Buffer) => (doc as unknown as { openImage(src: Buffer): PDFKit.Mixins.ImageSrc }).openImage(b);
  const logo = logoBuf ? openImage(logoBuf) : null;
  const qr = o.link ? openImage(await QRCode.toBuffer(o.link, { margin: 1, width: 180 })) : null;
  const photos = photosIn.map((p) => { try { return { ...p, image: openImage(p.img) }; } catch { return null; } }).filter((p): p is NonNullable<typeof p> => !!p);

  const approved = !!v.finalizedAt;
  // An approved quotation is printed from what was stored with it, whatever the settings say later. (Versions priced
  // before the year-by-year figures existed do not say whether savings were on: today's setting is used for them.)
  const stored = approved && !!r.finance?.cumulative;
  const gstIncluded = snap.settings?.pricesIncludeGst ?? s.engine.pricesIncludeGst;
  const showSubsidy = stored || s.engine.subsidy.enabled;
  const showSavings = stored ? r.finance!.cumulative!.length > 0 : s.engine.savings.enabled;
  let cur: PdfLang = langs[0] ?? "en";
  const pageLang: PdfLang[] = [];
  // Until sales approve it, every page says it is a pre-approval quotation (not final), in the page's language.
  const watermark = () => {
    pageLang.push(cur);
    if (approved) return;
    const { width: pw, height: ph } = doc.page;
    doc.save();
    doc.rotate(-35, { origin: [pw / 2, ph / 2] });
    doc.font(FONTS[cur].bold).fontSize(cur === "en" ? 54 : 50).fillColor("#c2410c").fillOpacity(0.07).text(pdfText(cur).watermark, 0, ph / 2 - 30, { width: pw, align: "center", lineBreak: false });
    doc.restore();
    doc.fillOpacity(1);
  };
  watermark();
  doc.on("pageAdded", watermark);

  langs.forEach((lang, i) => {
    if (i > 0) { cur = lang; doc.addPage(); }
    section(lang);
  });

  function section(lang: PdfLang) {
    const L = pdfText(lang);
    const { n, m } = fmtFor(lang);
    const F = FONTS[lang];
    const T = (t: string | null | undefined) => (lang === "en" ? safe(t) : (t ?? "").replace(/≈/g, "~").trim());
    /** A name, address or caption: the font of its script (Bengali, Devanagari), else the section's. */
    const anyText = (t: string | null | undefined, bold = false) => {
      if (bnF && hasBengali(t)) return { font: bold ? "Bn-Bold" : "Bn", text: (t ?? "").trim() };
      if (hiF && hasDevanagari(t)) return { font: bold ? "Hi-Bold" : "Hi", text: (t ?? "").trim() };
      return { font: bold ? F.bold : F.reg, text: T(t) };
    };
    const bnOr = (t: { en: string; bn?: string } | undefined | null) => (t ? (lang === "bn" && t.bn ? t.bn : t.en) : "");
    let y = 0;
    const ensure = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = 50; } };
    const heading = (text: string, size = 12) => {
      doc.font(F.bold).fontSize(size).fillColor(NAVY).text(text, 40, y, { lineBreak: false });
      doc.moveTo(40, y + size + 7).lineTo(40 + W, y + size + 7).lineWidth(1.2).strokeColor(AMBER).stroke().lineWidth(1);
      y += size + 15;
    };
    const point = (mark: string, text: string) => {
      const t = T(text);
      const h = doc.font(F.reg).fontSize(9.8).heightOfString(t, { width: W - 26 });
      ensure(h + 6);
      doc.circle(48, y + 6, 7).fill(mark === "!" ? "#fde68a" : "#e0f2e9");
      doc.font("Helvetica-Bold").fontSize(8).fillColor(mark === "!" ? "#92400e" : GREEN).text(mark, 41, y + 2.2, { width: 14, align: "center", lineBreak: false });
      doc.font(F.reg).fontSize(9.8).fillColor(INK).text(t, 66, y, { width: W - 26 });
      y = doc.y + 6;
    };

    // ---- header: logo, quotation title, number and dates
    if (logo) doc.image(logo, 40, 14, { height: 80 });
    else doc.font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text(safe(s.branding.companyName), 40, 40);
    doc.roundedRect(40 + W - 64, 14, 64, 16, 8).fill(NAVY);
    doc.font(F.bold).fontSize(8).fillColor("#fff").text(L.langName, 40 + W - 64, lang === "en" ? 18.5 : 16.5, { width: 64, align: "center", lineBreak: false });
    doc.font(F.bold).fontSize(lang === "en" ? 16 : 15).fillColor(approved ? NAVY : "#c2410c").text(L.title(approved), 200, 36, { width: W - 160, align: "right", lineBreak: false });
    doc.font(F.reg).fontSize(8.5).fillColor(SOFT).text(T(L.version(q.code, v.versionNo, approved)), 200, 58, { width: W - 160, align: "right", lineBreak: false });
    doc.text(T(L.date(T(formatIST(v.createdAt, { dateStyle: "medium" })))), 200, 70, { width: W - 160, align: "right", lineBreak: false });
    if (q.validUntil) doc.text(T(L.valid(T(formatIST(q.validUntil, { dateStyle: "medium" })))), 200, 82, { width: W - 160, align: "right", lineBreak: false });
    const contact = safe([s.branding.phone, s.branding.email, s.branding.website, s.branding.gstin ? `GSTIN ${s.branding.gstin}` : ""].filter(Boolean).join("  |  "));
    if (contact) doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(contact, 40, 99, { width: W, lineBreak: false });
    doc.rect(40, 111, W, 2.2).fill(NAVY);
    doc.rect(40, 113.2, W, 1.6).fill(AMBER);
    y = 120;
    if (!approved) {
      doc.rect(40, y, W, 16).fill("#fff7ed");
      doc.font(F.bold).fontSize(7.3).fillColor("#c2410c").text(T(L.notice), 44, y + (lang === "en" ? 4.5 : 2.5), { width: W - 8, align: "center", lineBreak: false });
      y += 22;
    } else y += 6;

    // ---- customer + QR
    const top = y;
    doc.font(F.bold).fillColor(MUTED).fontSize(8).text(L.preparedFor, 40, y);
    const who = anyText(q.customerSalutation === "NONE" ? q.customerName : addressCustomer(q), true);
    doc.font(who.font).fillColor(INK).fontSize(13).text(who.text, 40, y + 12, { width: W - 120 });
    const cto = anyText([q.customerMobile, q.customerEmail, q.address].filter(Boolean).join("  ·  "));
    doc.font(cto.font).fontSize(9).fillColor(MUTED).text(cto.text, 40, doc.y + 2, { width: W - 120 });
    if (qr && o.link) {
      doc.image(qr, 40 + W - 74, top - 2, { width: 74 });
      doc.font(F.reg).fontSize(7).fillColor(NAVY).text(L.customize, 40 + W - 110, top + 73, { width: 110, align: "center", link: o.link, underline: lang === "en" });
    }

    // ---- the system at a glance
    y = Math.max(doc.y + 10, top + 92);
    const tiles: [string, string][] = [
      [L.tiles[0], L.system(r.kwTier, r.dcKwp)],
      [L.tiles[1], L.panelsTile(r.panelCount, r.panelWp)],
      [L.tiles[2], r.inverter ? L.inverterTile(r.inverter.acKw, r.inverter.phase) : "-"],
      [L.tiles[3], L.building(r.floors)],
      // a fifth tile only when the quote has a battery (on-grid quotes print as before)
      ...(r.battery ? [[L.backupTile, L.backupVal(r.battery.kwh, r.battery.backupHrsAt1kW)] as [string, string]] : []),
    ];
    const tw = W / tiles.length;
    tiles.forEach(([k, val], i) => {
      doc.roundedRect(40 + i * tw + 2, y, tw - 4, 46, 6).fill("#f4f6f9");
      doc.font(F.bold).fillColor(MUTED).fontSize(7.5).text(k, 48 + i * tw, y + 7, { lineBreak: false });
      doc.font(F.bold).fillColor(INK).fontSize(lang === "en" ? 10.5 : 10).text(T(val), 48 + i * tw, y + 22, { width: tw - 16, lineBreak: false });
    });
    y += 56;

    // ---- what it makes, saves and when the money comes back (three big figures)
    const savingsOn = !!f && showSavings && f.yearlySaving > 0;
    if (savingsOn && f) {
      const cards = [
        { k: L.cards[0], big: L.units(f.monthlyUnits), sub: L.perMonthYear(n(f.yearlyUnits)), bg: "#fffbeb", fg: "#b45309" },
        { k: L.cards[1], big: L.money(f.monthlySaving), sub: L.perMonthYear(m(f.yearlySaving)), bg: "#ecfdf5", fg: GREEN },
        { k: L.cards[2], big: f.paybackYears ? L.years(f.paybackYears) : "-", sub: f.battery ? L.solarPart : f.subsidy > 0 ? L.afterSubsidy : L.fromBills, bg: "#eff6ff", fg: "#1d4ed8" },
      ];
      const cw = (W - 16) / 3;
      cards.forEach((c, i) => {
        const x = 40 + i * (cw + 8);
        doc.roundedRect(x, y, cw, 66, 8).fill(c.bg);
        doc.font(F.bold).fontSize(7.8).fillColor(c.fg).text(c.k, x + 10, y + 7, { lineBreak: false });
        doc.font(F.bold).fontSize(17).fillColor(INK).text(T(c.big), x + 10, y + 21, { width: cw - 20, lineBreak: false });
        doc.font(F.reg).fontSize(7.8).fillColor(MUTED).text(T(c.sub), x + 10, y + 47, { width: cw - 20, lineBreak: false });
      });
      y += 78;
    }

    // ---- component table
    ensure(60);
    heading(L.included, 11);
    const cols = [40, 175, 410, 40 + W];
    doc.font(F.bold).fontSize(8).fillColor(MUTED).text(L.cols[0], cols[0] + 4, y, { lineBreak: false }).text(L.cols[1], cols[1], y, { lineBreak: false }).text(L.cols[2], cols[2], y, { width: cols[3] - cols[2] - 4, align: "right", lineBreak: false });
    y += 13;
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor(RULE).stroke();
    let zebra = false;
    for (const slot of [...snap.slots].sort((a, b) => a.sort - b.sort)) {
      const opt = optionOf(slot.key);
      if (!opt) continue;
      if (slot.key === "walkway" && !["TIN_SHED", "ASBESTOS"].includes(String(r.roofType ?? ""))) continue; // sheet roofs only
      if (slot.key === BATTERY_SLOT && !r.battery) continue; // no battery: the row is left out (on-grid quotes as before)
      const line = r.lines.find((l) => l.slotKey === slot.key);
      const brand = o.brands.find((b) => b.key === opt.brandKey)?.name;
      const optName = bnOr(opt.name);
      const desc = [optName, brand && !opt.name.en.includes(brand) ? brand : null].filter(Boolean).join(" · ");
      const design = r.structure && r.structure.optionKey === opt.key ? r.structure : null;
      const sd = snap.structureDesign as ({ name: { en: string; bn?: string }; layout?: { en: string; bn?: string } } | null | undefined);
      const extra = slot.kind === "PANEL" ? L.nPanels(r.panelCount) : slot.key === "dc_cable" ? L.run(r.cableM)
        : slot.key === "la" && r.la && r.la.metres > 0 ? `${L.laExt(r.la.units, r.la.unitM)}${r.la.note ? ` (${r.la.note})` : ""}`
        : slot.key === BATTERY_SLOT && r.battery ? L.batSpec(r.battery.kwh, r.battery.usableKwh, r.battery.backupHrsAt1kW)
        : design ? L.design(`${sd ? bnOr(sd.name) : L.upTo(design.maxPanels)}${sd?.layout ? ` (${bnOr(sd.layout)})` : ""}`) : "";
      const war = opt.warranty ? L.warranty(bnOr(opt.warranty)) : "";
      const text = T([desc, extra, war].filter(Boolean).join("\n"));
      const name = T(lang === "hi" ? HI_SLOT[slot.key] ?? slot.name.en : bnOr(slot.name));
      const nameH = doc.font(F.bold).fontSize(9).heightOfString(name, { width: cols[1] - cols[0] - 12 });
      const h = Math.max(16, nameH + 6, doc.font(F.reg).fontSize(8.5).heightOfString(text, { width: cols[2] - cols[1] - 10 }) + 6);
      if (y + h + 4 > BOTTOM) { doc.addPage(); y = 50; }
      if (zebra) doc.rect(40, y, W, h + 4).fill("#fafbfc");
      zebra = !zebra;
      y += 4;
      doc.font(F.bold).fontSize(9).fillColor(INK).text(name, cols[0] + 4, y, { width: cols[1] - cols[0] - 12 });
      doc.font(F.reg).fontSize(8.5).fillColor(SOFT).text(text, cols[1], y, { width: cols[2] - cols[1] - 10 });
      const amt = line?.amount ?? 0;
      doc.font(F.bold).fontSize(9).fillColor(line?.locked ? MUTED : amt < 0 ? GREEN : INK)
        .text(line?.locked ? L.kit : amt === 0 ? L.incl : `${amt > 0 ? "+" : "-"}${m(Math.abs(amt))}`, cols[2], y, { width: cols[3] - cols[2] - 4, align: "right" });
      y += h;
      doc.moveTo(40, y).lineTo(40 + W, y).strokeColor(RULE).stroke();
    }

    // ---- price (kept together; moved to a new page only if it does not fit)
    const upgrades = r.lines.reduce((nn, l) => nn + l.amount, 0);
    const signed = (a: number) => (a === 0 ? L.incl : `${a > 0 ? "+" : "-"}${m(Math.abs(a))}`);
    const rows: [string, string, string?][] = [
      [L.base(r.dcKwp, bnOr(snap.package?.name as { en: string; bn?: string } | undefined) || `${r.kwTier} kW`), m(r.basePrice)],
      ...(upgrades !== 0 ? [[L.upgrades, signed(upgrades)] as [string, string]] : []),
      ...(r.extraPanels.amount !== 0 ? [[r.extraPanels.count > 0 ? L.extra(r.extraPanels.count) : L.fewer(-r.extraPanels.count), signed(r.extraPanels.amount)] as [string, string]] : []),
      ...(r.discount ? [[L.discount(r.discount.reason), `-${m(r.discount.amount)}`] as [string, string]] : []),
      ...(r.offers ?? []).filter((x) => x.unlocked).map((x) => [L.gift(bnOr(x.gift)), L.free] as [string, string]),
      [L.total(r.tax.display === "EXCLUSIVE"), m(r.tax.display === "EXCLUSIVE" ? r.tax.exclusive : r.tax.inclusive), "bold"],
      [L.gst(r.tax.gstPct, gstIncluded), m(r.tax.gst)],
      ...(r.tax.display === "EXCLUSIVE" ? [[L.totalIncl, m(r.tax.inclusive), "bold"] as [string, string, string]] : []),
    ];
    const subsidyOn = !!f && f.subsidy > 0;
    y += 14;
    ensure(40 + rows.reduce((nn, x) => nn + (x[2] ? 18 : 15), 0) + (subsidyOn ? 96 : 0));
    heading(L.price, 11);
    for (const [k, val, b] of rows) {
      doc.font(b ? F.bold : F.reg).fontSize(b ? 11 : 9.5).fillColor(INK).text(T(k), 40, y, { width: W - 150 });
      doc.text(T(val), 40 + W - 140, y, { width: 140, align: "right" });
      y += b ? 18 : 15;
    }
    if (subsidyOn && f) {
      y += 6;
      doc.roundedRect(40, y, W, 78, 8).fill("#ecfdf5");
      const line3 = (label: string, val: string, yy: number, big = false) => {
        doc.font(big ? F.bold : F.reg).fontSize(big ? 12.5 : 10).fillColor(big ? GREEN : INK).text(label, 52, yy, { lineBreak: false });
        doc.font(F.bold).fontSize(big ? 14 : 10.5).fillColor(big ? GREEN : INK).text(T(val), 40, yy - (big ? 1 : 0), { width: W - 12, align: "right", lineBreak: false });
      };
      line3(L.youPay, m(f.gross), y + 9);
      line3(L.govBack, `-${m(f.subsidy)}`, y + 27);
      doc.moveTo(52, y + 47).lineTo(28 + W, y + 47).strokeColor("#a7f3d0").stroke();
      line3(L.realCost, m(f.net), y + 53, true);
      y += 88;
    }

    // ---- how the subsidy is worked out (or what it would be, on a quote made without it)
    if (f && showSubsidy) {
      const steps = f.subsidySteps ?? [];
      const possible = f.subsidyPossible ?? f.subsidy;
      if (subsidyOn && steps.length) {
        ensure(40 + steps.length * 15 + 70);
        y += 8;
        heading(L.subsidyHead, 10.5);
        doc.font(F.reg).fontSize(9).fillColor(SOFT).text(T(L.yourSystem(r.panelCount, r.panelWp, r.dcKwp)), 40, y, { width: W });
        y = doc.y + 4;
        let prevTo = 0;
        for (const st of steps) {
          const label = st.fromKw === 0 ? L.slabFirst(st.toKw) : prevTo === st.fromKw && st.toKw - st.fromKw === 1 ? L.slabNth(st.toKw) : L.slabRange(st.fromKw, st.toKw);
          prevTo = st.toKw;
          doc.font(F.reg).fontSize(9.5).fillColor(INK).text(T(`${label}:  ${L.slabCalc(Math.round(st.kw * 100) / 100, st.perKw)}`), 56, y, { lineBreak: false });
          doc.font(F.bold).text(T(m(st.amount)), 40, y, { width: W - 12, align: "right", lineBreak: false });
          y += 15;
        }
        if (f.subsidyCapped) { doc.font(F.reg).fontSize(9.5).fillColor(INK).text(L.cap, 56, y, { lineBreak: false }); doc.font(F.bold).text(T(m(f.subsidyPossible ?? s.engine.subsidy.maxAmount)), 40, y, { width: W - 12, align: "right", lineBreak: false }); y += 15; }
        doc.moveTo(56, y).lineTo(28 + W, y).strokeColor(RULE).stroke();
        y += 4;
        doc.font(F.bold).fontSize(10).fillColor(GREEN).text(L.yourSubsidy, 56, y, { lineBreak: false }).text(T(m(f.subsidy)), 40, y, { width: W - 12, align: "right", lineBreak: false });
        y += 18;
        point("!", L.payFirst);
      } else if (f.scheme === "NONE" && possible > 0) {
        y += 6;
        point("i", L.noScheme(possible));
      } else if (f.subsidyBlocked === "DCR") {
        y += 6;
        point("!", L.needsDcr);
      }
    }

    // ---- savings in simple words + money-back chart
    if (savingsOn && f) {
      const sv = s.engine.savings;
      const years = f.years ?? 25;
      const tariff = f.tariff ?? sv.tariff;
      y += 10;
      ensure(150);
      heading(L.savingsHead, 12);
      point("1", L.p1(r.dcKwp, f.monthlyUnits, f.yearlyUnits));
      // poor year (P90): stored with the quote; older quotes get it from their P50 with the design model's factor
      point("~", L.p90(f.yearlyUnitsP90 ?? Math.round(f.yearlyUnits * p90Factor())));
      point("2", L.p2(tariff, f.monthlySaving, f.yearlySaving));
      point("3", subsidyOn ? L.p3sub(f.gross, f.subsidy, f.net) : L.p3(f.net));
      if (f.paybackYears) point("4", L.p4(f.paybackYears, subsidyOn ? f.paybackYearsNoSubsidy ?? null : null));
      if (f.battery) {
        point("B", L.batNote(f.battery.cost));
        if (f.battery.backupHrsAt1kW > 0) point("~", L.backupLine(f.battery.backupHrsAt1kW));
        if (f.battery.replaceYears.length) point("!", L.batReplace(f.battery.replaceYears, f.battery.replaceCost));
      }
      if (f.lifetimeSaving && f.lifetimeProfit !== undefined && f.lifetimeProfit > 0) point("5", L.p5(years, f.lifetimeSaving, f.lifetimeProfit));
      if (f.yearlyReturnPct) point("6", L.p6(f.net, f.yearlyReturnPct));
      const used = Number(sel?.answers?.monthlyUnits ?? (q.answers as Record<string, unknown> | null)?.monthlyUnits);
      if (used > 0) {
        const cover = Math.round((f.monthlyUnits / used) * 100);
        point("7", cover >= 100 ? L.p7all(used) : L.p7(used, cover));
      }
      if (f.emi) point("%", L.emi(f.emi.monthly, f.emi.months, f.emi.ratePct, f.monthlySaving));
      if (f.co2Tonnes) point("+", L.co2(f.co2Tonnes, years));

      // Money-back chart: savings added up year by year (bars) against what you pay (dashed line).
      const cum = f.cumulative ?? [];
      if (cum.length >= 3) {
        const ch = 140;
        y += 6;
        ensure(ch + 74);
        doc.font(F.bold).fontSize(10.5).fillColor(NAVY).text(L.chart, 40, y, { lineBreak: false });
        y += 16;
        doc.font(F.reg).fontSize(8).fillColor(MUTED).text(T(L.chartHow), 40, y, { width: W });
        y = doc.y + 4;
        const at0 = cum.findIndex((c) => c >= f.net);
        let lx = 40;
        const legend = (draw: (x: number) => void, label: string, color: string) => {
          draw(lx);
          const t = T(label);
          doc.font(F.bold).fontSize(8).fillColor(color).text(t, lx + 16, y + (lang === "en" ? 1 : -1), { lineBreak: false });
          lx += 16 + doc.widthOfString(t) + 18;
        };
        legend((x) => { doc.moveTo(x, y + 5).lineTo(x + 12, y + 5).lineWidth(1.2).dash(3, { space: 2 }).strokeColor("#b91c1c").stroke().undash().lineWidth(1); }, L.legendPay(f.net), "#b91c1c");
        if (at0 >= 0) legend((x) => { doc.circle(x + 6, y + 5, 3.5).fill(GREEN); }, L.legendBack(f.battery ? at0 + 1 : f.paybackYears ?? at0 + 1), GREEN);
        legend((x) => { doc.rect(x + 2, y + 1, 8, 8).fill("#22a55a"); }, L.legendSaved(cum[cum.length - 1], cum.length), INK);
        y += 20;
        const x0 = 92, x1 = 40 + W - 6, y0 = y + ch, topY = y + 6;
        const max = Math.max(cum[cum.length - 1], f.net) * 1.08;
        const Y = (val: number) => y0 - (val / max) * (y0 - topY);
        const short = (val: number) => (val >= 100000 ? `${lang === "en" ? "Rs. " : "₹"}${n(Math.round(val / 10000) / 10)} ${L.lakh}` : val >= 1000 ? `${lang === "en" ? "Rs. " : "₹"}${n(Math.round(val / 1000))} ${L.thousand}` : `${lang === "en" ? "Rs. " : "₹"}${n(Math.round(val))}`);
        for (const g of niceTicks(max)) {
          doc.moveTo(x0, Y(g)).lineTo(x1, Y(g)).lineWidth(0.5).strokeColor("#eef0f3").stroke();
          doc.font(F.reg).fontSize(7).fillColor(MUTED).text(T(short(g)), 36, Y(g) - 4, { width: x0 - 42, align: "right", lineBreak: false });
        }
        const cnt = cum.length, slotW = (x1 - x0) / cnt, bw = Math.max(3, slotW * 0.68);
        cum.forEach((c, i) => {
          const bx = x0 + i * slotW + (slotW - bw) / 2;
          doc.rect(bx, Y(c), bw, y0 - Y(c)).fill(c >= f.net ? "#22a55a" : "#fbbf24");
          if (i === 0 || (i + 1) % 5 === 0) doc.font(F.reg).fontSize(7).fillColor(MUTED).text(n(i + 1), bx - 4, y0 + 3, { width: bw + 8, align: "center", lineBreak: false });
        });
        doc.moveTo(x0, y0).lineTo(x1, y0).lineWidth(0.8).strokeColor("#9ca3af").stroke();
        doc.moveTo(x0, Y(f.net)).lineTo(x1, Y(f.net)).lineWidth(1.2).dash(4, { space: 3 }).strokeColor("#b91c1c").stroke().undash().lineWidth(1);
        if (at0 >= 0) doc.circle(x0 + at0 * slotW + slotW / 2, Y(f.net), 4).lineWidth(1.5).fillAndStroke(GREEN, "#fff").lineWidth(1);
        doc.font(F.reg).fontSize(7).fillColor(MUTED).text(L.year, x0, y0 + 13, { width: x1 - x0, align: "center", lineBreak: false });
        y = y0 + 28;
      }
      ensure(34);
      // the basis the figures were priced with (stored with the quote); older quotes: today's Settings, with the units
      // per kWp a day read back from the stored units (so the footnote matches the figures above it)
      const storedDaily = r.dcKwp > 0 && f.yearlyUnits > 0 ? Math.round((f.yearlyUnits / (r.dcKwp * 365)) * 100) / 100 : null;
      const basis = f.basis ?? { unitsPerKwpPerDay: storedDaily ?? sv.unitsPerKwpPerDay, tariffRisePct: sv.tariffRisePct ?? 0, degradationPct: sv.degradationPct ?? 0.5 };
      doc.font(F.reg).fontSize(7.6).fillColor(MUTED).text(T(L.estimate(basis.unitsPerKwpPerDay, tariff, basis.tariffRisePct, basis.degradationPct)), 40, y, { width: W });
      y = doc.y + 2;
    }

    // ---- our work (portfolio photos)
    if (photos.length) {
      const per = 3, gap = 10, cw = (W - gap * (per - 1)) / per, ih = cw * 0.72, cellH = ih + 34;
      y += 12;
      ensure(30 + cellH);
      heading(L.ourWork, 12);
      for (let i = 0; i < photos.length; i++) {
        const col = i % per;
        if (col === 0 && i > 0) y += cellH + 6;
        if (col === 0) ensure(cellH);
        const x = 40 + col * (cw + gap);
        const p = photos[i];
        doc.save();
        doc.roundedRect(x, y, cw, ih, 6).clip();
        doc.image(p.image, x, y, { cover: [cw, ih], align: "center", valign: "center" });
        doc.restore();
        const capText = lang === "bn" ? p.caption?.bn || p.caption?.en : p.caption?.en || p.caption?.bn;
        const cap = anyText(capText ?? "", true);
        doc.font(cap.font).fontSize(8.5).fillColor(INK).text(cap.text, x, y + ih + 4, { width: cw, height: 13, ellipsis: true, lineBreak: false });
        const meta = [p.place, p.kw ? `${n(p.kw)} kW` : null].filter(Boolean).join(" · ");
        if (meta) { const mt = anyText(meta); doc.font(mt.font).fontSize(7.5).fillColor(MUTED).text(mt.text, x, y + ih + 18, { width: cw, lineBreak: false }); }
      }
      y += cellH + 8;
    }

    // ---- terms + 3D link
    const termsEn = s.branding.terms;
    const isDefault = termsEn.length === DEFAULT_TERMS_EN.length && termsEn.every((t, i) => t.trim() === DEFAULT_TERMS_EN[i]);
    const own = lang === "bn" ? s.branding.termsBn : lang === "hi" ? s.branding.termsHi : undefined;
    const terms = lang === "en" ? termsEn : own?.length ? own : isDefault ? DEFAULT_TERMS[lang] : termsEn;
    ensure(80);
    y += 10;
    heading(L.terms, 10);
    for (const term of terms) { const t = anyText(term); ensure(14); doc.font(t.font).fontSize(8.5).fillColor(SOFT).text(`•  ${t.text}`, 40, y, { width: W }); y = doc.y + 2; }
    if (showSubsidy && subsidyOn) {
      const note = lang === "hi" ? SUBSIDY_NOTE_HI : bnOr(s.engine.subsidy.note);
      const t = anyText(note);
      ensure(26);
      doc.font(t.font).fontSize(8.5).fillColor(SOFT).text(`•  ${t.text}`, 40, y, { width: W }); y = doc.y + 2;
    }
    if (o.link) {
      ensure(22);
      y += 8;
      doc.font(F.bold).fillColor(NAVY).fontSize(10).text(L.link, 40, y, { continued: true }).font("Helvetica").fillColor("#2563eb").text(o.link, { link: o.link, underline: true });
    }
  }

  // ---- footer on every page: company, address, page x of n (in the page's language)
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const lang = pageLang[i - range.start] ?? "en";
    doc.moveTo(40, PH - 44).lineTo(40 + W, PH - 44).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(safe(`${s.branding.companyName} · ${s.branding.address}`), 40, PH - 38, { width: W - 140, lineBreak: false, height: 10 });
    doc.font(FONTS[lang].reg).fontSize(7.5).text(`${q.code} · ${pdfText(lang).page(i - range.start + 1, range.count)}`, 40, PH - (lang === "en" ? 38 : 40), { width: W, align: "right", lineBreak: false, height: 12 });
  }
  doc.end();
  return done;
}

/** Four or five round gridline values up to max (0 included). */
function niceTicks(max: number): number[] {
  const raw = max / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max; v += step) out.push(v);
  return out;
}
