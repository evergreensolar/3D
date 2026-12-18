// Illustrative seed data. EVERY price, rate, rule, slab and material code below is a PLACEHOLDER to be
// checked and edited in the admin screens (Quotes → Admin). Nothing in the engine depends on these values.
//
// Calibration against the brief (3 kW, 6 × 550 Wp, low-rise, G+1 = ₹1,75,000):
//   Premier 620 × 5  : 5×14,300 − 6×10,000 = +11,500 · structure 5×3,000 − 6×3,000 = −3,000 · 1 panel fewer × 1,500 = −1,500 → +₹7,000
//   Waaree 620 × 5   : 5×16,700 − 60,000 = +23,500 − 3,000 − 1,500 → +₹19,000
//   6 × 620 (3.72 kWp): DC/AC 3.72/3.0 = 1.24 > 1.20 → 3.6 kW inverter, 29,000 − 28,000 → +₹1,000
//   High-rise        : (5,500 − 3,000) × 6 panels → +₹15,000 (scales with panels)
//   Tin-shed rail    : (2,250 − 3,000) × 6 → −₹4,500
//   Walkway          : 2,500 × 6 panels → ₹15,000 (≈ ₹5,000 per kW)
//   Each floor > G+1 : 13,200 building work + 4 m × (₹200 DC + ₹250 AC) cable → ₹15,000
import type { Catalog, CatalogOption, CatalogPackage, CatalogSlot, EngineSettings, IncludedMaterial, Preset, StructureDesign, Text2 } from "../engine/types";
import type { Question, RecommendRule } from "../engine/recommend";
import { toBengaliDigits } from "../engine/format";

const t = (en: string, bn: string): Text2 => ({ en, bn });

/** What the base price includes for a building up to G+1 (admins edit this list: Catalogue → Included materials). */
export const DEFAULT_INCLUDED: IncludedMaterial[] = [
  { name: t("DC cable", "ডিসি তার"), detail: t("Polycab / Finolex 4 sq mm solar DC cable, UV-resistant, panels to inverter", "পলিক্যাব / ফিনোলেক্স ৪ বর্গ মিমি সোলার ডিসি তার, ইউভি-প্রতিরোধী, প্যানেল থেকে ইনভার্টার") },
  { name: t("AC cable", "এসি তার"), detail: t("Polycab / Havells 4 sq mm copper, inverter to the meter", "পলিক্যাব / হ্যাভেলস ৪ বর্গ মিমি তামার তার, ইনভার্টার থেকে মিটার") },
  { name: t("Conduit", "কন্ডুইট পাইপ"), detail: t("PVC conduit / UPVC pipe along the wall, clamps every metre", "দেওয়ালে পিভিসি কন্ডুইট / ইউপিভিসি পাইপ, প্রতি মিটারে ক্ল্যাম্প") },
  { name: t("ACDB & DCDB", "এসিডিবি ও ডিসিডিবি"), detail: t("IP65 boxes with MCB, fuses and surge protection (SPD)", "এমসিবি, ফিউজ ও সার্জ প্রোটেকশন (এসপিডি) সহ IP65 বাক্স") },
  { name: t("Earthing", "আর্থিং"), detail: t("3 earth pits with chemical electrodes and covers", "কেমিক্যাল ইলেক্ট্রোড ও ঢাকনা সহ ৩টি আর্থ পিট") },
  { name: t("Lightning arrester", "বজ্র নিরোধক"), detail: t("Copper-bonded LA with its own earth pit", "নিজস্ব আর্থ পিট সহ কপার বন্ডেড এলএ") },
  { name: t("Connectors & fixings", "কানেক্টর ও ফিটিং"), detail: t("MC4 connectors, UV cable ties, GI nuts & bolts", "এমসি৪ কানেক্টর, ইউভি কেবল টাই, জিআই নাট-বোল্ট") },
];

export const SEED_SETTINGS: EngineSettings = {
  minKw: 1,
  maxKw: 10,
  minPanels: 2,
  maxPanels: 40,
  dcAcMin: 1.0,
  // The brief says "default 1.0–1.3" but also expects 3.72 kWp → 3.6 kW (3.72/3.0 = 1.24 is inside 1.3).
  // 1.20 makes the documented example work. Edit in Admin → Settings.
  dcAcMax: 1.2,
  threePhaseAboveKw: 6,
  matchSupplyPhase: false,
  cableMetresPerFloor: 4,
  roofAreaFactor: 1.4,
  defaultPanelAreaM2: 2.6,
  // Solar systems: composite GST ≈ 8.9 % (70 % goods at 5 %, 30 % services at 18 %). VERIFY with your CA.
  gstPct: 8.9,
  pricesIncludeGst: true,
  taxDisplay: "INCLUSIVE",
  subsidy: {
    enabled: true,
    // PM Surya Ghar: Muft Bijli Yojana (residential) as published in 2024: ₹30,000/kW up to 2 kW, ₹18,000 for the 3rd kW, max ₹78,000.
    // The scheme changes — VERIFY on pmsuryaghar.gov.in before relying on it.
    slabs: [{ fromKw: 0, toKw: 2, perKw: 30000 }, { fromKw: 2, toKw: 3, perKw: 18000 }],
    maxAmount: 78000,
    requiresDcr: true,
    note: t("Subsidy is paid by the government to your bank account after commissioning, under PM Surya Ghar. Amount as per current scheme rules.",
      "পিএম সূর্য ঘর প্রকল্পে চালু হওয়ার পর সরকার ভর্তুকি সরাসরি আপনার ব্যাংক অ্যাকাউন্টে দেয়। পরিমাণ বর্তমান প্রকল্পের নিয়ম অনুযায়ী।"),
  },
  // Generation: ~3.7 units per kWp per day (yearly average, P50 = an average year) — the design model's figure for an
  // unshaded, south-facing roof in Kolkata at 10–15° tilt, cleaned regularly, first-year settling (LID) included
  // (north Bengal, e.g. Siliguri, ≈ 3.55). Edit to your measured figure.
  // Sizing from the bill keeps its own figure (sizingUnitsPerKwpPerDay, 3.8 as before), so recommended sizes and
  // therefore prices do not change with the generation figure.
  // Long run: 25 years, panels lose ~0.5 % output a year, tariff kept at today's rate (conservative),
  // 0.716 kg CO₂ per unit (CEA grid baseline, the same factor as the design reports).
  savings: { enabled: true, unitsPerKwpPerDay: 3.7, sizingUnitsPerKwpPerDay: 3.8, tariff: 7.5, years: 25, degradationPct: 0.5, tariffRisePct: 0, co2KgPerUnit: 0.716 },
  emi: { enabled: true, ratePct: 9.5, months: 60, downPaymentPct: 10 },
  sizingStepKw: 1,
  // PLACEHOLDER: GI pipe + fixing per metre of lightning-arrester mast extension.
  laExtenderLengthM: 3,
  laExtenderPrice: 2500,
  includedMaterials: DEFAULT_INCLUDED,
};

// ------------------------------------------------------------------ slots

export const SEED_SLOTS: CatalogSlot[] = [
  {
    key: "panels", kind: "PANEL", modelKey: "panels", sort: 10, badges: ["panelWarranty", "insurance"],
    name: t("Solar panels", "সোলার প্যানেল"),
    desc: t("The panels on your roof that turn sunlight into electricity.", "আপনার ছাদের প্যানেল, যা সূর্যের আলো থেকে বিদ্যুৎ তৈরি করে।"),
    coach: {
      points: [
        t("Bifacial panels also collect light reflected from the roof — a few % more units.", "বাইফেসিয়াল প্যানেল ছাদ থেকে প্রতিফলিত আলোও নেয় — কয়েক শতাংশ বেশি ইউনিট।"),
        t("Higher-watt panels need fewer panels for the same kW, so less roof space.", "বেশি ওয়াটের প্যানেলে একই কিলোওয়াটে কম প্যানেল লাগে, ছাদের জায়গা কম লাগে।"),
      ],
      objections: [
        { q: t("Why Premier vs Waaree?", "প্রিমিয়ার না ওয়ারি কেন?"),
          a: t("Both are top Indian DCR makers. Waaree costs more for its brand and service network; Premier gives similar output for less. Both qualify for the subsidy.",
            "দুটিই শীর্ষ ভারতীয় DCR নির্মাতা। ওয়ারির দাম বেশি ব্র্যান্ড ও সার্ভিস নেটওয়ার্কের জন্য; প্রিমিয়ার কম দামে প্রায় একই উৎপাদন দেয়। দুটিতেই ভর্তুকি পাওয়া যায়।") },
      ],
    },
  },
  {
    key: "inverter", kind: "INVERTER", modelKey: "inverter", sort: 20, badges: ["inverterWarranty", "service72h"],
    name: t("Inverter", "ইনভার্টার"),
    desc: t("Converts the panels' DC power into AC power for your home.", "প্যানেলের ডিসি বিদ্যুৎকে বাড়ির এসি বিদ্যুতে রূপান্তর করে।"),
    coach: {
      points: [t("The customer chooses the brand; we size the inverter inside that brand from the panels.", "কাস্টমার ব্র্যান্ড বাছেন; প্যানেল অনুযায়ী সেই ব্র্যান্ডের মধ্যে ইনভার্টারের মাপ আমরা ঠিক করি।")],
      objections: [{ q: t("Why did the inverter change?", "ইনভার্টার বদলাল কেন?"), a: t("More panels make more DC power; a slightly bigger inverter avoids losing it on sunny afternoons.", "বেশি প্যানেলে বেশি ডিসি বিদ্যুৎ; একটু বড় ইনভার্টার রোদের দুপুরে সেই বিদ্যুৎ নষ্ট হতে দেয় না।") }],
    },
  },
  {
    // After the inverter (20): a battery moves the inverter to a hybrid one, so the inverter is known first.
    key: "battery", kind: "CHOICE", modelKey: "battery", sort: 25, badges: ["batteryWarranty"],
    name: t("Battery backup", "ব্যাটারি ব্যাকআপ"),
    desc: t("Keeps fans, lights, TV and Wi-Fi running in a power cut. A battery needs a hybrid inverter.", "লোডশেডিংয়ে পাখা, আলো, টিভি ও ওয়াই-ফাই চালু রাখে। ব্যাটারির জন্য হাইব্রিড ইনভার্টার লাগে।"),
    coach: {
      points: [
        t("Backup for power cuts: ask how many hours of cuts they get and what must keep running.", "লোডশেডিংয়ের ব্যাকআপ: দিনে কত ঘণ্টা লোডশেডিং হয় আর কী কী চালু রাখতে হবে, জিজ্ঞেস করুন।"),
        t("With net metering a battery hardly lowers the bill; sell it for backup, not for savings.", "নেট মিটারে ব্যাটারি বিল প্রায় কমায় না; সাশ্রয় নয়, ব্যাকআপের জন্য বিক্রি করুন।"),
      ],
      objections: [
        { q: t("Why did the inverter change?", "ইনভার্টার বদলাল কেন?"), a: t("A normal on-grid inverter cannot charge a battery and switches off in a power cut; a hybrid inverter does both.", "সাধারণ অন-গ্রিড ইনভার্টার ব্যাটারি চার্জ করতে পারে না আর লোডশেডিংয়ে বন্ধ হয়ে যায়; হাইব্রিড ইনভার্টার দুটোই পারে।") },
      ],
    },
  },
  {
    key: "structure", kind: "CHOICE", modelKey: "structure", sort: 30, badges: ["structureWarranty"],
    name: t("Mounting structure", "মাউন্টিং স্ট্রাকচার"),
    desc: t("The galvanised steel frame that holds the panels at the right angle.", "গ্যালভানাইজড স্টিলের ফ্রেম যা প্যানেলকে সঠিক কোণে ধরে রাখে।"),
    coach: {
      points: [
        t("Price follows the steel: we charge per panel, so fewer panels or a lighter frame costs less.", "দাম স্টিল অনুযায়ী: প্রতি প্যানেলে হিসাব, তাই কম প্যানেল বা হালকা ফ্রেমে খরচ কম।"),
        t("High-rise keeps the roof usable underneath (drying clothes, water tank access).", "হাই-রাইজে নিচের ছাদ ব্যবহার করা যায় (কাপড় শুকানো, জলের ট্যাঙ্ক)।"),
      ],
      objections: [
        { q: t("Your structure is lighter — why isn't the price lower?", "স্ট্রাকচার হালকা — দাম কম নয় কেন?"),
          a: t("It is: choose the lighter mount and the price drops by the steel saved (see 'How is this price calculated?').", "কমে: হালকা মাউন্ট বাছলে বাঁচানো স্টিলের দাম কমে যায় ('দাম কীভাবে হিসাব হল?' দেখুন)।") },
      ],
    },
  },
  {
    key: "walkway", kind: "CHOICE", modelKey: "walkway", sort: 40,
    name: t("Walkway / maintenance path", "ওয়াকওয়ে / রক্ষণাবেক্ষণের পথ"),
    desc: t("A steel path between panel rows for safe cleaning and service.", "প্যানেলের সারির মাঝে স্টিলের পথ, নিরাপদে পরিষ্কার ও সার্ভিসের জন্য।"),
    coach: {
      points: [t("Priced per panel: about ₹5,000 per kW.", "প্রতি প্যানেলে দাম: প্রতি কিলোওয়াটে প্রায় ₹৫,০০০।")],
      objections: [
        { q: t("Why is a walkway needed on a tin shed?", "টিনের শেডে ওয়াকওয়ে কেন লাগবে?"),
          a: t("Nobody can stand on a tin sheet; without a walkway the panels cannot be cleaned safely, and dirty panels lose 10–20 % output.", "টিনের চালে দাঁড়ানো যায় না; ওয়াকওয়ে ছাড়া প্যানেল নিরাপদে পরিষ্কার করা যায় না, আর নোংরা প্যানেলে ১০–২০% উৎপাদন কমে।") },
        { q: t("Why ₹15,000 for the walkway?", "ওয়াকওয়ের দাম ₹১৫,০০০ কেন?"), a: t("It is ₹2,500 per panel of GI steel and fixing — 6 panels × ₹2,500. Fewer panels, lower price.", "প্রতি প্যানেলে ₹২,৫০০ জিআই স্টিল ও লাগানো — ৬ প্যানেল × ₹২,৫০০। কম প্যানেলে কম দাম।") },
      ],
    },
  },
  {
    key: "building", kind: "CHOICE", modelKey: "building", sort: 50,
    name: t("Building floors & access", "বাড়ির তলা ও ছাদে ওঠার পথ"),
    desc: t("G+1 is included. Each extra floor needs longer cables and more lifting work.", "G+1 দামের মধ্যে আছে। প্রতিটি বাড়তি তলায় লম্বা তার ও বেশি তোলার কাজ লাগে।"),
    coach: { points: [t("Each floor above G+1 adds about ₹15,000: cable + lifting labour.", "G+1 এর উপরে প্রতি তলায় প্রায় ₹১৫,০০০: তার + তোলার মজুরি।")] },
  },
  {
    key: "dc_cable", kind: "CHOICE", modelKey: "dc_cable", sort: 60, badges: ["cableBrand"],
    name: t("DC cable", "ডিসি তার"),
    desc: t("Solar DC cable from the panels to the inverter; length grows with floors.", "প্যানেল থেকে ইনভার্টার পর্যন্ত সোলার ডিসি তার; তলা বাড়লে দৈর্ঘ্য বাড়ে।"),
  },
  {
    key: "ac_cable", kind: "CHOICE", modelKey: "ac_cable", sort: 70,
    name: t("AC cable", "এসি তার"),
    desc: t("Copper cable from the inverter to your meter.", "ইনভার্টার থেকে মিটার পর্যন্ত তামার তার।"),
  },
  {
    key: "acdb_dcdb", kind: "CHOICE", modelKey: "acdb_dcdb", sort: 80,
    name: t("ACDB / DCDB", "এসিডিবি / ডিসিডিবি"),
    desc: t("Protection boxes with fuses, MCB and surge protection.", "ফিউজ, এমসিবি ও সার্জ প্রোটেকশন সহ সুরক্ষা বাক্স।"),
  },
  {
    key: "earthing", kind: "CHOICE", modelKey: "earthing", sort: 90,
    name: t("Earthing", "আর্থিং"),
    desc: t("Safely carries fault current and lightning to the ground.", "ফল্ট কারেন্ট ও বজ্রপাত নিরাপদে মাটিতে পাঠায়।"),
    coach: { points: [t("Copper lasts longer in wet West Bengal soil than GI.", "পশ্চিমবঙ্গের ভেজা মাটিতে জিআই-এর চেয়ে তামা বেশি দিন টেকে।")] },
  },
  {
    key: "la", kind: "CHOICE", modelKey: "la", sort: 100,
    name: t("Lightning arrester", "বজ্র নিরোধক"),
    desc: t("Rod on the roof that protects the system from lightning. A high-rise structure must have a 3 m LA extender.", "ছাদে রড যা বজ্রপাত থেকে সিস্টেমকে রক্ষা করে। হাই-রাইজ স্ট্রাকচারে ৩ মিটারের এলএ এক্সটেন্ডার বাধ্যতামূলক।"),
  },
  {
    key: "hardware", kind: "CHOICE", modelKey: "hardware", sort: 110,
    name: t("Nuts, bolts, GI strips & hardware", "নাট, বোল্ট, জিআই স্ট্রিপ ও হার্ডওয়্যার"),
    desc: t("GI fixing hardware is included. Stainless-steel (SS) nuts & bolts never rust — and unlock a free year of insurance on systems of ₹2,00,000 or more.", "জিআই ফিক্সিং হার্ডওয়্যার দামের মধ্যে। এসএস (স্টেইনলেস স্টিল) নাট-বোল্টে কখনও মরচে ধরে না — আর ₹২,০০,০০০ বা তার বেশি সিস্টেমে ১ বছরের ইন্স্যুরেন্স ফ্রি।"),
  },
  {
    key: "net_meter", kind: "INFO", modelKey: "net_meter", sort: 120, badges: ["liaisoning"],
    name: t("Net meter, liaisoning & installation", "নেট মিটার, লিয়াজোঁ ও ইনস্টলেশন"),
    desc: t("We handle the electricity board paperwork, net meter and installation.", "বিদ্যুৎ দপ্তরের কাগজপত্র, নেট মিটার ও ইনস্টলেশন আমরাই করি।"),
  },
];

// ------------------------------------------------------------------ options

const TIN = ["TIN_SHED", "ASBESTOS"];
const panel = (key: string, name: Text2, wp: number, unit: number, extra: Partial<CatalogOption> = {}): CatalogOption => ({
  key, slotKey: "panels", name, spec: { wp, areaM2: wp >= 700 ? 3.1 : wp >= 600 ? 2.8 : 2.58, dcr: true, bifacial: true },
  terms: [{ type: "DELTA_VS_BASELINE_SKU", rate: unit, label: t("Panel price", "প্যানেলের দাম") }],
  warranty: t("12-year product · 30-year performance warranty", "১২ বছর প্রোডাক্ট · ৩০ বছর পারফরম্যান্স ওয়ারেন্টি"),
  erpMaterials: [{ code: `PV-MOD-${wp}`, name: `Solar module ${wp} Wp`, qty: 1, per: "PANEL" }],
  sort: 0, ...extra,
});
const inv = (key: string, family: string, acKw: number, phase: 1 | 3, unit: number, name: Text2, extra: Partial<CatalogOption> = {}): CatalogOption => ({
  key, slotKey: "inverter", name, spec: { acKw, phase, family }, sort: acKw * 10 + (phase === 3 ? 1 : 0),
  terms: [{ type: "DELTA_VS_BASELINE_SKU", rate: unit, label: t("Inverter price", "ইনভার্টারের দাম") }],
  warranty: t("8-year inverter warranty", "৮ বছর ইনভার্টার ওয়ারেন্টি"),
  erpMaterials: [{ code: `INV-${family.toUpperCase()}-${acKw}K-${phase}P`, name: `On-grid inverter ${acKw} kW ${phase}-phase`, qty: 1, per: "UNIT" }],
  ...extra,
});
// Inverter brands (the ones in the Library): one family per brand; the engine sizes the inverter inside the chosen
// brand. Prices are PLACEHOLDERS — replace in Prices & rules. Keys: std-* = PV Blink (the base), prem-* = Growatt.
const BN_BRAND: Record<string, string> = { "PV Blink": "পিভি ব্লিঙ্ক", Microtek: "মাইক্রোটেক", Growatt: "গ্রোওয়াট", Solis: "সোলিস", Sungrow: "সানগ্রো", Huawei: "হুয়াওয়ে" };
const brandInv = (prefix: string, family: string, brand: string, brandKey: string, extra: Partial<CatalogOption> = {}, tag?: { en: string; bn: string }) =>
  (acKw: number, phase: 1 | 3, unit: number) =>
    inv(`${prefix}-${acKw}k${phase === 3 ? "-3p" : ""}`, family, acKw, phase, unit,
      t(`${brand} ${acKw} kW on-grid inverter${phase === 3 ? " (3-phase)" : ""}${tag ? ` — ${tag.en}` : ""}`,
        `${BN_BRAND[brand] ?? brand} ${toBengaliDigits(String(acKw))} কিলোওয়াট অন-গ্রিড ইনভার্টার${phase === 3 ? " (থ্রি-ফেজ)" : ""}${tag ? ` — ${tag.bn}` : ""}`),
      { brandKey, ...extra });
const stdInv = brandInv("std", "std", "PV Blink", "pvblink", { benefit: t("Value inverter, local service", "সাশ্রয়ী ইনভার্টার, স্থানীয় সার্ভিস") });
const mtkInv = brandInv("mtk", "microtek", "Microtek", "microtek", { benefit: t("Trusted Indian brand, wide service network", "বিশ্বস্ত ভারতীয় ব্র্যান্ড, বড় সার্ভিস নেটওয়ার্ক") });
const premInv = brandInv("prem", "premium", "Growatt", "growatt",
  { benefit: t("Better efficiency and Wi-Fi app monitoring, 10-year warranty", "বেশি দক্ষতা ও ওয়াই-ফাই অ্যাপে নজরদারি, ১০ বছর ওয়ারেন্টি"), warranty: t("10-year inverter warranty", "১০ বছর ইনভার্টার ওয়ারেন্টি") });
const solisInv = brandInv("solis", "solis", "Solis", "solis",
  { benefit: t("Global brand, Wi-Fi monitoring", "আন্তর্জাতিক ব্র্যান্ড, ওয়াই-ফাই নজরদারি"), warranty: t("10-year inverter warranty", "১০ বছর ইনভার্টার ওয়ারেন্টি") });
const sungInv = brandInv("sung", "sungrow", "Sungrow", "sungrow",
  { benefit: t("Top-tier efficiency, app monitoring", "শীর্ষ মানের দক্ষতা, অ্যাপে নজরদারি"), warranty: t("10-year inverter warranty", "১০ বছর ইনভার্টার ওয়ারেন্টি") });
const huawInv = brandInv("huaw", "huawei", "Huawei", "huawei",
  { benefit: t("Premium: highest efficiency, smart monitoring", "প্রিমিয়াম: সর্বোচ্চ দক্ষতা, স্মার্ট নজরদারি"), warranty: t("10-year inverter warranty", "১০ বছর ইনভার্টার ওয়ারেন্টি") });
// Hybrid inverters can charge a battery: 48 V class ("LV") on single phase, a high-voltage stack ("HV") on three phase.
const hybInv = (acKw: number, phase: 1 | 3, unit: number) => {
  const o = inv(`hyb-${acKw}k${phase === 3 ? "-3p" : ""}`, "hybrid", acKw, phase, unit, t(`${acKw} kW hybrid-ready inverter`, `${toBengaliDigits(String(acKw))} কিলোওয়াট হাইব্রিড-রেডি ইনভার্টার`),
    { benefit: t("Add a battery later for power cuts", "পরে ব্যাটারি লাগিয়ে লোডশেডিংয়ে বিদ্যুৎ পাবেন") });
  return { ...o, spec: { ...o.spec, hybrid: true, topology: "hybrid", batBus: phase === 3 ? "HV" : "LV" },
    erpMaterials: [{ code: `INV-HYBRID-${acKw}K-${phase}P`, name: `Hybrid inverter ${acKw} kW ${phase}-phase`, qty: 1, per: "UNIT" as const }] };
};
/** Same sizes for every brand; price = the PV Blink price + the brand's premium. */
const SIZES: [number, 1 | 3, number][] = [[1, 1, 15000], [2, 1, 22000], [3, 1, 28000], [3.6, 1, 29000], [4, 1, 32000], [5, 1, 38000], [6, 3, 48000], [8, 3, 60000], [10, 3, 70000]];
const range = (f: (kw: number, ph: 1 | 3, unit: number) => CatalogOption, premium: number, from = 2) => SIZES.filter(([kw]) => kw >= from).map(([kw, ph, u]) => f(kw, ph, u + premium * (kw <= 5 ? 1 : 1.5)));

/** Per extra floor above the included ones (G+1): the AC cable and the conduit pipe run one floor further.
 *  Rates are set by the admin in "Question prices" (0 until then). */
export const FLOOR_ITEMS = [
  { type: "PER_FLOOR" as const, rate: 0, label: t("Aluminium armoured AC cable per extra floor", "প্রতি বাড়তি তলায় অ্যালুমিনিয়াম আর্মার্ড এসি তার") },
  { type: "PER_FLOOR" as const, rate: 0, label: t("Conduit pipe per extra floor", "প্রতি বাড়তি তলায় কন্ডুইট পাইপ") },
];

/** Battery banks. Typical values of generic batteries, and NO price: each carries awaitingPrice, so it is never offered
 *  until an admin saves its price (Prices & rules → Battery backup). "none" is the package default. */
export const GENERIC_BATTERY_NOTE = "Typical values – enter the maker's datasheet before quoting";
const battery = (key: string, sort: number, name: Text2, spec: Record<string, unknown>, extra: Partial<CatalogOption> = {}): CatalogOption => ({
  key, slotKey: "battery", sort, name, spec: { needsHybrid: true, source: "generic", note: GENERIC_BATTERY_NOTE, awaitingPrice: true, ...spec },
  terms: [{ type: "FIXED", rate: 0, label: t("Battery, rack, DC breaker and cable", "ব্যাটারি, র‍্যাক, ডিসি ব্রেকার ও তার") }],
  ...extra,
});
const batMaterials = (code: string, name: string) => [
  { code, name, qty: 1, per: "UNIT" as const },
  { code: "BAT-DCMCCB", name: "Battery DC breaker (MCCB)", qty: 1, per: "UNIT" as const },
  { code: "BAT-CABLE-35", name: "Battery cable 35 sq mm, flexible copper", qty: 4, per: "UNIT" as const, uom: "m" },
  { code: "EPS-DB", name: "Backup (EPS) distribution board", qty: 1, per: "UNIT" as const },
];
const LV_ONLY = [{ field: "dcKwp", op: "lte" as const, value: 6 }];
export const SEED_BATTERIES: CatalogOption[] = [
  { key: "none", slotKey: "battery", sort: 10, name: t("No battery", "ব্যাটারি নেই"), spec: { kwh: 0 }, terms: [],
    benefit: t("Solar works with the grid; in a power cut it switches off for safety, like any on-grid system", "সোলার গ্রিডের সঙ্গে চলে; লোডশেডিংয়ে নিরাপত্তার জন্য বন্ধ থাকে, যেকোনো অন-গ্রিড সিস্টেমের মতো") },
  battery("lfp-5", 20, t("5 kWh lithium (LFP) battery — about 4 h of fans & lights", "৫ কিলোওয়াট-আওয়ার লিথিয়াম (LFP) ব্যাটারি — পাখা ও আলো প্রায় ৪ ঘণ্টা"),
    { kwh: 5.12, usableKwh: 4.61, chem: "LFP", bus: "LV", nomV: 51.2, cycles: 6000, warrantyYears: 10, backupHrsAt1kW: 4 }, {
      benefit: t("Backup at 1 kW for about 4 hours; long life (about 6,000 cycles)", "১ কিলোওয়াটে প্রায় ৪ ঘণ্টা ব্যাকআপ; দীর্ঘ আয়ু (প্রায় ৬,০০০ সাইকেল)"),
      warranty: t("10-year battery warranty", "১০ বছর ব্যাটারি ওয়ারেন্টি"),
      why: t("You told us about daily power cuts.", "আপনি রোজ লোডশেডিংয়ের কথা বলেছেন।"),
      rules: { showIf: LV_ONLY, recommendIf: [{ field: "answers.powerCutHours", op: "gte", value: 1 }] },
      erpMaterials: batMaterials("BAT-LFP-5K", "LFP battery 51.2 V 100 Ah (5.12 kWh)"),
    }),
  battery("lfp-10", 30, t("10 kWh lithium (LFP) battery — about 8 h of fans & lights", "১০ কিলোওয়াট-আওয়ার লিথিয়াম (LFP) ব্যাটারি — পাখা ও আলো প্রায় ৮ ঘণ্টা"),
    { kwh: 10.24, usableKwh: 9.22, chem: "LFP", bus: "LV", nomV: 51.2, cycles: 6000, warrantyYears: 10, backupHrsAt1kW: 8 }, {
      benefit: t("Backup at 1 kW for about 8 hours — the whole evening and night", "১ কিলোওয়াটে প্রায় ৮ ঘণ্টা ব্যাকআপ — পুরো সন্ধ্যা ও রাত"),
      warranty: t("10-year battery warranty", "১০ বছর ব্যাটারি ওয়ারেন্টি"),
      why: t("You need long backup.", "আপনার লম্বা ব্যাকআপ দরকার।"),
      rules: { showIf: LV_ONLY, recommendIf: [{ field: "answers.backupHours", op: "gte", value: 6 }] },
      erpMaterials: batMaterials("BAT-LFP-10K", "LFP battery 51.2 V 200 Ah (10.24 kWh)"),
    }),
  battery("lfp-15", 40, t("15 kWh lithium (LFP) battery, high voltage — about 12 h at 1 kW", "১৫ কিলোওয়াট-আওয়ার লিথিয়াম (LFP) ব্যাটারি, হাই-ভোল্টেজ — ১ কিলোওয়াটে প্রায় ১২ ঘণ্টা"),
    { kwh: 15.36, usableKwh: 13.82, chem: "LFP", bus: "HV", nomV: 307.2, cycles: 6000, warrantyYears: 10, backupHrsAt1kW: 12 }, {
      benefit: t("For three-phase systems: a stack of high-voltage modules", "থ্রি-ফেজ সিস্টেমের জন্য: হাই-ভোল্টেজ মডিউলের স্ট্যাক"),
      warranty: t("10-year battery warranty", "১০ বছর ব্যাটারি ওয়ারেন্টি"),
      rules: { showIf: [{ field: "dcKwp", op: "gt", value: 6 }] },
      erpMaterials: batMaterials("BAT-LFP-HV-15K", "LFP high-voltage battery stack 15.36 kWh (6 × 2.56 kWh)"),
    }),
  battery("tubular-150", 50, t("Tubular lead-acid battery bank 7.2 kWh (4 × 150 Ah) — budget, about 3 h", "টিউবুলার লেড-অ্যাসিড ব্যাটারি ৭.২ কিলোওয়াট-আওয়ার (৪ × ১৫০ Ah) — কম দামে, প্রায় ৩ ঘণ্টা"),
    { kwh: 7.2, usableKwh: 3.6, chem: "LEAD_ACID_TUBULAR", bus: "LV", nomV: 48, cycles: 1500, warrantyYears: 5, backupHrsAt1kW: 3, pcuOk: true, replaceYear: 5 }, {
      benefit: t("Lower price; needs topping up with distilled water and a ventilated place", "দাম কম; ডিস্টিলড জল দিতে হয় আর হাওয়া চলাচলের জায়গা লাগে"),
      warranty: t("5-year battery warranty", "৫ বছর ব্যাটারি ওয়ারেন্টি"),
      rules: { showIf: LV_ONLY },
      erpMaterials: batMaterials("BAT-TUB-150-4", "Tubular lead-acid battery 12 V 150 Ah (C10), set of 4"),
    }),
];

export const SEED_OPTIONS: CatalogOption[] = [
  // panels — DELTA_VS_BASELINE_SKU: (unit × count) − (baseline unit × baseline count)
  panel("mono550", t("Mono bifacial 550 Wp (DCR)", "মনো বাইফেসিয়াল ৫৫০ ওয়াট (DCR)"), 550, 10000, { sort: 10 }),
  panel("premier620", t("Premier Energies 620 Wp (DCR)", "প্রিমিয়ার এনার্জিস ৬২০ ওয়াট (DCR)"), 620, 14300, {
    sort: 20, brandKey: "premier", benefit: t("More power per panel — fewer panels for the same kW", "প্রতি প্যানেলে বেশি শক্তি — একই কিলোওয়াটে কম প্যানেল"),
    why: t("Best value for higher output per panel.", "প্রতি প্যানেলে বেশি উৎপাদনের জন্য সেরা মূল্য।"),
  }),
  panel("waaree620", t("Waaree 620 Wp (DCR)", "ওয়ারি ৬২০ ওয়াট (DCR)"), 620, 16700, {
    sort: 30, brandKey: "waaree", benefit: t("India's largest maker, wide service network", "ভারতের বৃহত্তম নির্মাতা, বড় সার্ভিস নেটওয়ার্ক"),
  }),
  panel("reliance720", t("Reliance DCR 720 Wp (kit)", "রিলায়েন্স DCR ৭২০ ওয়াট (কিট)"), 720, 0, {
    sort: 90, brandKey: "reliance", rules: { showIf: [{ field: "packageType", op: "eq", value: "FIXED_KIT" }] },
    erpMaterials: [{ code: "KIT-RELIANCE-MOD-720", name: "Reliance kit module 720 Wp", qty: 1, per: "PANEL" }],
  }),

  // inverters — the engine picks the smallest one in the chosen family within the DC/AC band
  ...range(stdInv, 0, 1),
  ...range(mtkInv, 1500),
  premInv(2, 1, 27000), premInv(3, 1, 34000), premInv(3.6, 1, 36000), premInv(4, 1, 39000), premInv(5, 1, 46000), premInv(6, 3, 58000), premInv(8, 3, 72000), premInv(10, 3, 84000),
  ...range(solisInv, 6500),
  ...range(sungInv, 8000),
  ...range(huawInv, 11000),
  hybInv(3, 1, 52000), hybInv(5, 1, 68000), hybInv(6, 3, 85000), hybInv(10, 3, 120000),
  inv("reliance-3.6k", "reliance", 3.6, 1, 0, t("Reliance kit inverter 3.6 kW", "রিলায়েন্স কিট ইনভার্টার ৩.৬ কিলোওয়াট"), {
    brandKey: "reliance", rules: { showIf: [{ field: "packageType", op: "eq", value: "FIXED_KIT" }] },
    erpMaterials: [{ code: "KIT-RELIANCE-INV-3.6", name: "Reliance kit inverter 3.6 kW", qty: 1, per: "UNIT" }],
  }),

  // structure — PER_PANEL absolute rates; the line is (selected − baseline) × panels, negative for lighter mounts
  {
    key: "lowrise", slotKey: "structure", sort: 10, name: t("Low-rise GI structure (≈1 m front / 1.5 m rear)", "লো-রাইজ জিআই স্ট্রাকচার (সামনে ≈১ মি / পিছনে ১.৫ মি)"),
    spec: { kgPerPanel: 7, legsPerPanel: 1, heightFrontM: 1.0, heightRearM: 1.5, laExtensionM: 0 },
    terms: [{ type: "PER_PANEL", rate: 3000, label: t("GI steel, legs and fixing per panel", "প্রতি প্যানেলে জিআই স্টিল, পায়া ও লাগানো") }],
    warranty: t("Hot-dip galvanised, 10-year rust warranty", "হট-ডিপ গ্যালভানাইজড, ১০ বছর মরিচা ওয়ারেন্টি"),
    rules: { incompatibleIf: [{ field: "roofType", op: "in", value: TIN }], incompatibleReason: t("Needs a concrete (RCC) roof", "কংক্রিটের (RCC) ছাদ লাগবে"),
      recommendIf: [{ field: "roofType", op: "eq", value: "RCC" }] },
    why: t("Strong and economical for a concrete roof.", "কংক্রিটের ছাদের জন্য মজবুত ও সাশ্রয়ী।"),
    erpMaterials: [{ code: "STR-GI-LOWRISE", name: "GI low-rise structure (per panel)", qty: 1, per: "PANEL" }],
  },
  {
    key: "highrise", slotKey: "structure", sort: 20, name: t("High-rise elevated structure (walk-under, ≈2.4 m)", "হাই-রাইজ উঁচু স্ট্রাকচার (নিচে হাঁটা যায়, ≈২.৪ মি)"),
    spec: { kgPerPanel: 14, legsPerPanel: 1, heightFrontM: 2.4, heightRearM: 2.9, laExtensionM: 3 },
    terms: [{ type: "PER_PANEL", rate: 5500, label: t("Heavier GI steel, taller legs and fixing per panel", "প্রতি প্যানেলে ভারী জিআই স্টিল, লম্বা পায়া ও লাগানো") }],
    benefit: t("Use the roof underneath; panels stay above tank shadows", "নিচের ছাদ ব্যবহার করুন; প্যানেল ট্যাঙ্কের ছায়ার উপরে থাকে"),
    warranty: t("Hot-dip galvanised, 10-year rust warranty", "হট-ডিপ গ্যালভানাইজড, ১০ বছর মরিচা ওয়ারেন্টি"),
    rules: {
      showIf: [{ field: "roofType", op: "in", value: ["RCC", "OTHER"] }],
      recommendIf: [{ field: "answers.shadeOrTank", op: "eq", value: true }],
      notNeededIf: [{ field: "roofType", op: "eq", value: "RCC" }, { field: "floors", op: "lte", value: 1 }],
    },
    why: t("Lifts the panels above the water tank's shadow and keeps your roof usable.", "প্যানেলকে জলের ট্যাঙ্কের ছায়ার উপরে তোলে আর ছাদ ব্যবহারযোগ্য রাখে।"),
    coach: { points: [t("Only suggest when there is shade, a tank or the family uses the roof.", "শুধু ছায়া, ট্যাঙ্ক থাকলে বা পরিবার ছাদ ব্যবহার করলে বলুন।")] },
    erpMaterials: [{ code: "STR-GI-HIGHRISE", name: "GI high-rise structure (per panel)", qty: 1, per: "PANEL" }],
  },
  {
    key: "tin_rail", slotKey: "structure", sort: 30, name: t("Tin-shed rail / purlin mount (lighter)", "টিন শেড রেল / পার্লিন মাউন্ট (হালকা)"),
    spec: { kgPerPanel: 4, legsPerPanel: 0, heightFrontM: 0.15, heightRearM: 0.15 },
    terms: [{ type: "PER_PANEL", rate: 2250, label: t("Aluminium rails and clamps per panel", "প্রতি প্যানেলে অ্যালুমিনিয়াম রেল ও ক্ল্যাম্প") }],
    benefit: t("Less steel — you save, and the shed carries less weight", "কম স্টিল — খরচ বাঁচে, শেডে ভারও কম"),
    rules: { showIf: [{ field: "roofType", op: "in", value: [...TIN, "OTHER"] }], recommendIf: [{ field: "roofType", op: "in", value: TIN }] },
    why: t("Fixed to the shed's purlins: light and suitable for your tin shed.", "শেডের পার্লিনে লাগানো: হালকা ও আপনার টিন শেডের উপযুক্ত।"),
    erpMaterials: [{ code: "STR-RAIL-TIN", name: "Rail mount for sheet roof (per panel)", qty: 1, per: "PANEL" }],
  },
  {
    key: "flush", slotKey: "structure", sort: 40, name: t("Flush mount on sheet roof (lightest)", "শিট ছাদে ফ্লাশ মাউন্ট (সবচেয়ে হালকা)"),
    spec: { kgPerPanel: 3, legsPerPanel: 0, heightFrontM: 0.08, heightRearM: 0.08 },
    terms: [{ type: "PER_PANEL", rate: 1800, label: t("Mini-rails and clamps per panel", "প্রতি প্যানেলে মিনি-রেল ও ক্ল্যাম্প") }],
    benefit: t("Lowest cost; follows the roof slope", "সবচেয়ে কম খরচ; ছাদের ঢাল অনুসরণ করে"),
    rules: { showIf: [{ field: "roofType", op: "in", value: [...TIN, "OTHER"] }] },
    erpMaterials: [{ code: "STR-FLUSH", name: "Flush mount kit (per panel)", qty: 1, per: "PANEL" }],
  },

  // walkway — PER_PANEL (≈ ₹5,000 per kW at 550 Wp)
  { key: "none", slotKey: "walkway", sort: 10, name: t("No walkway", "ওয়াকওয়ে নেই"), spec: {}, terms: [] },
  {
    key: "walkway", slotKey: "walkway", sort: 20, name: t("GI walkway between rows", "সারির মাঝে জিআই ওয়াকওয়ে"), spec: { kgPerPanel: 6 },
    terms: [{ type: "PER_PANEL", rate: 2500, label: t("GI grating and supports per panel", "প্রতি প্যানেলে জিআই গ্রেটিং ও সাপোর্ট") }],
    benefit: t("Safe cleaning and service — clean panels give 10–20 % more", "নিরাপদ পরিষ্কার ও সার্ভিস — পরিষ্কার প্যানেলে ১০–২০% বেশি"),
    rules: {
      // Only on a tin / asbestos sheet roof: on an RCC roof people walk on the slab, so no walkway is offered.
      showIf: [{ field: "roofType", op: "in", value: TIN }],
      recommendIf: [{ any: [{ field: "roofType", op: "in", value: TIN }, { field: "answers.walkway", op: "eq", value: "YES" }] }],
      notNeededIf: [{ field: "answers.walkway", op: "eq", value: "NO" }],
    },
    why: t("You can clean and service the panels safely without stepping on the roof sheet.", "ছাদের শিটে পা না দিয়ে নিরাপদে প্যানেল পরিষ্কার ও সার্ভিস করা যায়।"),
    erpMaterials: [{ code: "WALK-GI", name: "GI walkway (per panel)", qty: 1, per: "PANEL" }],
  },

  // building work — PER_FLOOR above the included G+1
  {
    key: "stairs", slotKey: "building", sort: 10, name: t("Roof reachable by stairs", "সিঁড়ি দিয়ে ছাদে ওঠা যায়"), spec: {},
    terms: [{ type: "PER_FLOOR", rate: 13200, label: t("Lifting and labour per extra floor", "প্রতি বাড়তি তলায় তোলা ও মজুরি") }, ...FLOOR_ITEMS],
    erpMaterials: [{ code: "LAB-EXTRA-FLOOR", name: "Extra floor labour", qty: 1, per: "FLOOR", uom: "job" }],
  },
  {
    key: "no_stairs", slotKey: "building", sort: 20, name: t("No stairs (ladder / roof opening)", "সিঁড়ি নেই (মই / ছাদের খোলা)"), spec: {},
    terms: [
      { type: "PER_FLOOR", rate: 13200, label: t("Lifting and labour per extra floor", "প্রতি বাড়তি তলায় তোলা ও মজুরি") }, ...FLOOR_ITEMS,
      { type: "FIXED", rate: 3000, label: t("Rope lifting / scaffold", "দড়িতে তোলা / ভারা") },
    ],
    rules: { recommendIf: [{ field: "answers.roofAccess", op: "in", value: ["OPENING", "NONE"] }] },
    erpMaterials: [{ code: "LAB-EXTRA-FLOOR", name: "Extra floor labour", qty: 1, per: "FLOOR", uom: "job" }, { code: "LAB-SCAFFOLD", name: "Scaffold / rope lifting", qty: 1, per: "UNIT", uom: "job" }],
  },

  // cables — PER_METRE of run; the same option costs rate × metres above the included run
  {
    key: "finolex4", slotKey: "dc_cable", sort: 10, brandKey: "finolex", name: t("Finolex 4 sq mm solar DC cable", "ফিনোলেক্স ৪ বর্গ মিমি সোলার ডিসি তার"), spec: { sqmm: 4 },
    terms: [{ type: "PER_METRE", rate: 200, label: t("Pair of DC cores per metre of run", "প্রতি মিটার পথে এক জোড়া ডিসি তার") }],
    erpMaterials: [{ code: "CBL-DC-4", name: "Solar DC cable 4 sq mm", qty: 2, per: "METRE", uom: "m" }],
  },
  {
    key: "finolex6", slotKey: "dc_cable", sort: 20, brandKey: "finolex", name: t("Finolex 6 sq mm solar DC cable (lower loss)", "ফিনোলেক্স ৬ বর্গ মিমি সোলার ডিসি তার (কম লস)"), spec: { sqmm: 6 },
    terms: [{ type: "PER_METRE", rate: 280, label: t("Pair of DC cores per metre of run", "প্রতি মিটার পথে এক জোড়া ডিসি তার") }],
    benefit: t("Thicker cable, less power lost on long runs", "মোটা তার, লম্বা পথে কম বিদ্যুৎ নষ্ট"),
    rules: { recommendIf: [{ field: "floors", op: "gte", value: 3 }] },
    erpMaterials: [{ code: "CBL-DC-6", name: "Solar DC cable 6 sq mm", qty: 2, per: "METRE", uom: "m" }],
  },
  {
    key: "ac_std", slotKey: "ac_cable", sort: 10, name: t("Aluminium armoured AC cable (with conduit pipe)", "অ্যালুমিনিয়াম আর্মার্ড এসি তার (কন্ডুইট পাইপ সহ)"), spec: {},
    terms: [{ type: "PER_METRE", rate: 250, label: t("AC cable per metre of run", "প্রতি মিটার পথে এসি তার") }],
    erpMaterials: [{ code: "CBL-AC-4", name: "AC copper cable 4 sq mm", qty: 1, per: "METRE", uom: "m" }],
  },
  {
    key: "ac_armoured", slotKey: "ac_cable", sort: 20, name: t("Armoured copper AC cable", "আর্মার্ড তামার এসি তার"), spec: {},
    terms: [{ type: "PER_METRE", rate: 380, label: t("Armoured AC cable per metre of run", "প্রতি মিটার পথে আর্মার্ড এসি তার") }],
    benefit: t("Rodent and damage proof for outdoor runs", "বাইরের পথে ইঁদুর ও ক্ষতি থেকে সুরক্ষিত"),
    erpMaterials: [{ code: "CBL-AC-4-ARM", name: "Armoured AC copper cable", qty: 1, per: "METRE", uom: "m" }],
  },
  { key: "std", slotKey: "acdb_dcdb", sort: 10, name: t("Standard ACDB + DCDB with SPD", "স্ট্যান্ডার্ড এসিডিবি + ডিসিডিবি (SPD সহ)"), spec: {}, terms: [],
    erpMaterials: [{ code: "DB-AC-STD", name: "ACDB standard", qty: 1, per: "UNIT" }, { code: "DB-DC-STD", name: "DCDB standard", qty: 1, per: "UNIT" }] },
  { key: "premium", slotKey: "acdb_dcdb", sort: 20, name: t("Premium IP65 ACDB + DCDB (Type II SPD, branded MCB)", "প্রিমিয়াম IP65 এসিডিবি + ডিসিডিবি (টাইপ II SPD, ব্র্যান্ডেড MCB)"), spec: {},
    terms: [{ type: "FIXED", rate: 4500 }], benefit: t("Weather-proof boxes, branded protection", "আবহাওয়া-রোধী বাক্স, ব্র্যান্ডেড সুরক্ষা"),
    erpMaterials: [{ code: "DB-AC-PRM", name: "ACDB premium IP65", qty: 1, per: "UNIT" }, { code: "DB-DC-PRM", name: "DCDB premium IP65", qty: 1, per: "UNIT" }] },
  { key: "aluminium", slotKey: "earthing", sort: 5, name: t("Aluminium 10 sq mm earthing cable (3 pits)", "অ্যালুমিনিয়াম ১০ বর্গ মিমি আর্থিং কেবল (৩টি পিট)"), spec: { pits: 3 }, terms: [],
    erpMaterials: [{ code: "EARTH-AL-10", name: "Aluminium earthing cable 10 sq mm", qty: 45, per: "UNIT", uom: "m" }] },
  { key: "gi", slotKey: "earthing", sort: 10, name: t("GI strip earthing (3 pits)", "জিআই স্ট্রিপ আর্থিং (৩টি পিট)"), spec: { pits: 3 },
    terms: [{ type: "FIXED", rate: 10000, label: t("GI strips instead of aluminium cable", "অ্যালুমিনিয়াম কেবলের বদলে জিআই স্ট্রিপ") }],
    erpMaterials: [{ code: "EARTH-GI-KIT", name: "GI earthing kit (pit + strip)", qty: 3, per: "UNIT" }] },
  {
    key: "copper", slotKey: "earthing", sort: 20, spec: { pits: 3 },
    name: t("Copper earthing (LA 10 sq mm Cu; AC & DC 4 sq mm green Cu)", "তামার আর্থিং (LA ১০ বর্গ মিমি; এসি ও ডিসি ৪ বর্গ মিমি সবুজ তামা)"),
    // PLACEHOLDER: the brief says "price to be entered by admin".
    terms: [{ type: "FIXED", rate: 15000, label: t("Copper conductors and copper-bonded rods", "তামার তার ও কপার-বন্ডেড রড") }],
    benefit: t("Lower resistance and no rust — lasts longer", "কম রোধ, মরিচা নেই — বেশি দিন টেকে"),
    erpMaterials: [{ code: "EARTH-CU-10", name: "Copper earthing cable 10 sq mm (LA)", qty: 15, per: "UNIT", uom: "m" }, { code: "EARTH-CU-4G", name: "Green copper earthing cable 4 sq mm", qty: 30, per: "UNIT", uom: "m" }],
  },
  { key: "std", slotKey: "la", sort: 10, name: t("Copper-bonded lightning arrester", "কপার বন্ডেড বজ্র নিরোধক"), spec: {}, terms: [],
    erpMaterials: [{ code: "LA-STD", name: "Lightning arrester, copper-bonded", qty: 1, per: "UNIT" }] },
  { key: "brass", slotKey: "la", sort: 15, name: t("Brass lightning arrester", "পিতলের (ব্রাস) বজ্র নিরোধক"), spec: {}, terms: [{ type: "FIXED", rate: 3500 }],
    benefit: t("Solid brass head — does not corrode", "পুরো পিতলের মাথা — মরচে ধরে না"),
    erpMaterials: [{ code: "LA-BRASS", name: "Lightning arrester, brass", qty: 1, per: "UNIT" }] },
  { key: "ese", slotKey: "la", sort: 20, name: t("ESE lightning arrester (wider protection)", "ইএসই বজ্র নিরোধক (বেশি এলাকা সুরক্ষা)"), spec: {}, terms: [{ type: "FIXED", rate: 18000 }],
    benefit: t("Protects a much larger radius incl. neighbouring structures", "অনেক বড় এলাকা রক্ষা করে"),
    rules: { notNeededIf: [{ field: "floors", op: "lte", value: 2 }] },
    erpMaterials: [{ code: "LA-ESE", name: "Lightning arrester, ESE", qty: 1, per: "UNIT" }] },
  { key: "included", slotKey: "hardware", sort: 10, name: t("GI nuts, bolts, GI strips, conduits", "জিআই নাট, বোল্ট, জিআই স্ট্রিপ, কন্ডুইট"), spec: {}, terms: [],
    erpMaterials: [{ code: "HW-KIT", name: "Hardware kit", qty: 1, per: "KW", uom: "set" }] },
  ...SEED_BATTERIES,
  { key: "ss", slotKey: "hardware", sort: 20, name: t("SS (stainless steel) nuts & bolts", "এসএস (স্টেইনলেস স্টিল) নাট-বোল্ট"), spec: {}, terms: [{ type: "PER_KW", rate: 1000 }],
    benefit: t("Never rusts — and unlocks 1 year free insurance from ₹2,00,000", "মরচে ধরে না — ₹২,০০,০০০ থেকে ১ বছরের ইন্স্যুরেন্স ফ্রি"),
    erpMaterials: [{ code: "HW-KIT-SS", name: "Hardware kit, stainless steel nuts & bolts", qty: 1, per: "KW", uom: "set" }] },
  { key: "included", slotKey: "net_meter", sort: 10, name: t("Net meter, DISCOM liaisoning, installation & commissioning", "নেট মিটার, ডিসকম লিয়াজোঁ, ইনস্টলেশন ও চালু"), spec: {}, terms: [],
    erpMaterials: [{ code: "SRV-LIAISON", name: "Liaisoning + net meter", qty: 1, per: "UNIT", uom: "job" }, { code: "SRV-INSTALL", name: "Installation & commissioning", qty: 1, per: "KW", uom: "kW" }] },
];

// ------------------------------------------------------------------ packages

const DEFAULTS = (inverter: string): Record<string, string> => ({
  panels: "mono550", inverter, structure: "lowrise", walkway: "none", building: "stairs", dc_cable: "finolex4", ac_cable: "ac_std",
  acdb_dcdb: "std", earthing: "aluminium", la: "std", hardware: "included", net_meter: "included", battery: "none",
});
const tier = (kw: number, basePrice: number, inverter: string, includedCableM: number): CatalogPackage => ({
  key: `std-${kw}kw`, type: "CONFIGURABLE", name: t(`${kw} kW rooftop package`, `${toBengaliDigits(String(kw))} কিলোওয়াট রুফটপ প্যাকেজ`),
  kwTier: kw, basePrice, defaults: DEFAULTS(inverter), baselinePanelCount: Math.ceil((kw * 1000) / 550 - 1e-9),
  includedFloors: 1, includedCableM, extraPanelRate: 1500,
});

export const SEED_PACKAGES: CatalogPackage[] = [
  tier(1, 75000, "std-1k", 20), tier(2, 125000, "std-2k", 25), tier(3, 175000, "std-3k", 25), tier(4, 220000, "std-4k", 25),
  tier(5, 265000, "std-5k", 30), tier(6, 315000, "std-6k-3p", 30), tier(7, 360000, "std-6k-3p", 30), tier(8, 405000, "std-8k-3p", 35),
  tier(10, 495000, "std-10k-3p", 35),
  {
    key: "reliance-kit-3.6", type: "FIXED_KIT", name: t("Reliance DCR kit 3.6 kWp (5 × 720 Wp)", "রিলায়েন্স DCR কিট ৩.৬ কিলোওয়াট (৫ × ৭২০ ওয়াট)"),
    kwTier: 3, basePrice: 190000, defaults: { ...DEFAULTS("reliance-3.6k"), panels: "reliance720" }, baselinePanelCount: 5,
    includedFloors: 1, includedCableM: 25, extraPanelRate: 0, lockedSlots: ["panels", "inverter", "acdb_dcdb"],
  },
];

export const SEED_PRESETS: Preset[] = [
  { key: "good", sort: 1, name: t("Good — best price", "গুড — সেরা দাম"), desc: t("Our standard package", "আমাদের স্ট্যান্ডার্ড প্যাকেজ"), choices: {} },
  { key: "better", sort: 2, name: t("Better — more power", "বেটার — বেশি শক্তি"), desc: t("620 Wp panels, premium boxes", "৬২০ ওয়াট প্যানেল, প্রিমিয়াম বাক্স"), choices: { panels: "premier620", acdb_dcdb: "premium" } },
  { key: "best", sort: 3, name: t("Best — premium & long life", "বেস্ট — প্রিমিয়াম ও দীর্ঘস্থায়ী"), desc: t("Waaree panels, premium inverter, copper earthing", "ওয়ারি প্যানেল, প্রিমিয়াম ইনভার্টার, তামার আর্থিং"),
    choices: { panels: "waaree620", inverter: "prem-3k", acdb_dcdb: "premium", earthing: "copper", dc_cable: "finolex6" } },
];

// ------------------------------------------------------------------ structure designs (panel-count bands)
// PLACEHOLDER COSTS — replace with the costs of the uploaded designs (.BEN) in Prices & rules → Structure designs.
// Up to 6 panels: one single-tier design (all panels side by side, east–west). 7–10 panels: the 10-panel design
// (double tier by default, single tier 1 × 10 as an option for long roofs). A 7-panel system pays for the 10-panel design.
// The costs at 6 and 10 panels match the old per-panel rates (₹3,000 low-rise, ₹5,500 high-rise) so base packages are unchanged.
const bn = (n: number) => toBengaliDigits(String(n));
const design = (optionKey: "lowrise" | "highrise", min: number, max: number, tiers: number, cost: number, perRow: number, sort = 0, kgPerPanel = optionKey === "lowrise" ? 7 : 14): StructureDesign => {
  const typeEn = optionKey === "lowrise" ? "Low-rise" : "High-rise", typeBn = optionKey === "lowrise" ? "লো-রাইজ" : "হাই-রাইজ";
  const tierEn = tiers === 1 ? "single tier" : `${tiers} tiers`, tierBn = tiers === 1 ? "সিঙ্গল টায়ার" : `${bn(tiers)} টায়ার`;
  return {
    key: `${optionKey}-${max}p-${tiers}t`, optionKey, minPanels: min, maxPanels: max, tiers, cost, sort,
    name: t(`${typeEn} structure for up to ${max} panels (${tierEn})`, `${typeBn} স্ট্রাকচার, ${bn(max)}টি প্যানেল পর্যন্ত (${tierBn})`),
    layout: t(`${tiers} row${tiers > 1 ? "s" : ""} × ${perRow} panels, east–west`, `${bn(tiers)} সারি × ${bn(perRow)}টি প্যানেল, পূর্ব–পশ্চিম`),
    steelKg: kgPerPanel * max,
  };
};
export const SEED_STRUCTURE_DESIGNS: StructureDesign[] = [
  // up to 6 panels on low-rise starts as 2 tiers (2 × 3); single tier stays as the other choice
  design("lowrise", 1, 6, 2, 18000, 3), design("lowrise", 1, 6, 1, 18000, 6, 1),
  design("lowrise", 7, 10, 2, 30000, 5), design("lowrise", 7, 10, 1, 31000, 10, 1),
  design("lowrise", 11, 14, 2, 42000, 7),
  design("lowrise", 15, 20, 2, 60000, 10),
  design("lowrise", 21, 30, 3, 90000, 10),
  design("lowrise", 31, 40, 4, 120000, 10),
  design("highrise", 1, 6, 1, 33000, 6),
  design("highrise", 7, 10, 2, 55000, 5), design("highrise", 7, 10, 1, 57000, 10, 1),
  design("highrise", 11, 14, 2, 77000, 7),
  design("highrise", 15, 20, 2, 110000, 10),
  design("highrise", 21, 30, 3, 165000, 10),
  design("highrise", 31, 40, 4, 220000, 10),
];

export const SEED_CATALOG: Catalog = { settings: SEED_SETTINGS, packages: SEED_PACKAGES, slots: SEED_SLOTS, options: SEED_OPTIONS, presets: SEED_PRESETS, structureDesigns: SEED_STRUCTURE_DESIGNS };

// ------------------------------------------------------------------ guided questionnaire

export const SEED_QUESTIONS: Question[] = [
  { key: "monthlyUnits", type: "NUMBER", sort: 10, text: t("How many units do you use in a month?", "মাসে কত ইউনিট বিদ্যুৎ লাগে?"),
    help: t("Look at your electricity bill. Skip if you don't know.", "বিদ্যুতের বিল দেখুন। না জানলে এড়িয়ে যান।"), unit: t("units", "ইউনিট") },
  { key: "roofType", type: "CHOICE", sort: 20, text: t("What is your roof made of?", "আপনার ছাদ কীসের তৈরি?"), choices: [
    { value: "RCC", label: t("Concrete (RCC)", "কংক্রিট (ঢালাই)"), icon: "🏠" },
    { value: "TIN_SHED", label: t("Tin shed", "টিনের চাল"), icon: "🛖" },
    { value: "ASBESTOS", label: t("Asbestos", "অ্যাসবেস্টস"), icon: "🏚" }] },
  { key: "floors", type: "CHOICE", sort: 30, text: t("How many floors does the building have?", "বাড়ি কত তলা?"), choices: [
    { value: 0, label: t("Ground only", "শুধু একতলা") }, { value: 1, label: t("G+1", "দোতলা (G+1)") },
    { value: 2, label: t("G+2", "তিনতলা (G+2)") }, { value: 3, label: t("G+3", "চারতলা (G+3)") }, { value: 4, label: t("G+4 or more", "পাঁচতলা বা বেশি") }] },
  { key: "roofAccess", type: "CHOICE", sort: 40, text: t("How do you reach the roof?", "ছাদে কীভাবে ওঠেন?"), choices: [
    { value: "STAIRS", label: t("Stairs", "সিঁড়ি") }, { value: "OPENING", label: t("Opening / ladder", "খোলা মুখ / মই") }, { value: "NONE", label: t("No access", "ওঠার পথ নেই") }] },
  { key: "shadeOrTank", type: "CHOICE", sort: 50, text: t("Is there a water tank or shade on the roof?", "ছাদে কি জলের ট্যাঙ্ক বা ছায়া আছে?"), choices: [
    { value: true, label: t("Yes", "হ্যাঁ") }, { value: false, label: t("No", "না") }] },
  { key: "walkway", type: "CHOICE", sort: 60, text: t("Do you want a walkway to clean the panels?", "প্যানেল পরিষ্কারের জন্য ওয়াকওয়ে চান?"), choices: [
    { value: "YES", label: t("Yes", "হ্যাঁ") }, { value: "NO", label: t("No", "না") }, { value: "UNSURE", label: t("Not sure", "জানি না") }] },
  { key: "phase", type: "CHOICE", sort: 70, text: t("Is your electricity supply single-phase or three-phase?", "আপনার বিদ্যুৎ সংযোগ সিঙ্গল-ফেজ না থ্রি-ফেজ?"),
    help: t("Most homes are single-phase. Check the meter or bill.", "বেশিরভাগ বাড়ি সিঙ্গল-ফেজ। মিটার বা বিল দেখুন।"), choices: [
      { value: 1, label: t("Single-phase", "সিঙ্গল-ফেজ") }, { value: 3, label: t("Three-phase", "থ্রি-ফেজ") }] },
  { key: "budget", type: "CHOICE", sort: 80, text: t("What matters most to you?", "আপনার কাছে কোনটা সবচেয়ে জরুরি?"), choices: [
    { value: "GOOD", label: t("Best price", "সেরা দাম"), icon: "₹" }, { value: "BETTER", label: t("More power", "বেশি শক্তি"), icon: "⚡" },
    { value: "BEST", label: t("Premium, long life", "প্রিমিয়াম, দীর্ঘস্থায়ী"), icon: "★" }] },
];

export const SEED_RECOMMEND_RULES: RecommendRule[] = [
  { key: "tin-structure", priority: 10, slotKey: "structure", optionKey: "tin_rail", when: [{ field: "answers.roofType", op: "in", value: TIN }],
    reason: t("Your tin shed needs a light rail mount fixed to the purlins — it also costs less.", "আপনার টিনের চালে পার্লিনে লাগানো হালকা রেল মাউন্ট লাগবে — খরচও কম।") },
  { key: "rcc-structure", priority: 10, slotKey: "structure", optionKey: "lowrise", when: [{ field: "answers.roofType", op: "eq", value: "RCC" }, { field: "answers.shadeOrTank", op: "eq", value: false }],
    reason: t("A low-rise frame is strong and economical on your concrete roof.", "আপনার কংক্রিটের ছাদে লো-রাইজ ফ্রেম মজবুত ও সাশ্রয়ী।") },
  { key: "shade-highrise", priority: 20, slotKey: "structure", optionKey: "highrise", when: [{ field: "answers.roofType", op: "eq", value: "RCC" }, { field: "answers.shadeOrTank", op: "eq", value: true }],
    reason: t("A high-rise frame lifts the panels above the tank's shadow and keeps the roof usable.", "হাই-রাইজ ফ্রেম প্যানেলকে ট্যাঙ্কের ছায়ার উপরে তোলে, ছাদও ব্যবহার করা যায়।") },
  { key: "walkway-yes", priority: 10, slotKey: "walkway", optionKey: "walkway", when: [{ any: [{ field: "answers.walkway", op: "eq", value: "YES" }, { field: "answers.roofType", op: "in", value: TIN }] }],
    reason: t("A walkway lets you clean the panels safely; clean panels make 10–20 % more power.", "ওয়াকওয়েতে নিরাপদে প্যানেল পরিষ্কার করা যায়; পরিষ্কার প্যানেলে ১০–২০% বেশি বিদ্যুৎ।") },
  { key: "walkway-no", priority: 30, slotKey: "walkway", optionKey: "none", when: [{ field: "answers.walkway", op: "eq", value: "NO" }],
    reason: t("No walkway, as you asked. Panels can still be cleaned from the roof edge.", "আপনার কথামতো ওয়াকওয়ে নেই। ছাদের ধার থেকে প্যানেল পরিষ্কার করা যাবে।") },
  { key: "no-stairs", priority: 10, slotKey: "building", optionKey: "no_stairs", when: [{ field: "answers.roofAccess", op: "in", value: ["OPENING", "NONE"] }],
    reason: t("Without stairs we lift material by rope or scaffold — included in this price.", "সিঁড়ি না থাকায় দড়ি বা ভারায় মাল তোলা হবে — এই দামে ধরা আছে।") },
  { key: "tall-dc", priority: 10, slotKey: "dc_cable", optionKey: "finolex6", when: [{ field: "answers.floors", op: "gte", value: 3 }],
    reason: t("A tall building means a long cable run; thicker cable keeps losses low.", "উঁচু বাড়িতে তার লম্বা হয়; মোটা তারে লস কম হয়।") },
];

export const SEED_BRANDS = [
  { key: "premier", name: "Premier Energies", authorisedPartner: true },
  { key: "waaree", name: "Waaree", authorisedPartner: true },
  { key: "finolex", name: "Finolex", authorisedPartner: false },
  { key: "reliance", name: "Reliance", authorisedPartner: true },
  { key: "pvblink", name: "PV Blink", authorisedPartner: true },
  { key: "microtek", name: "Microtek", authorisedPartner: false },
  { key: "growatt", name: "Growatt", authorisedPartner: true },
  { key: "solis", name: "Solis", authorisedPartner: false },
  { key: "sungrow", name: "Sungrow", authorisedPartner: false },
  { key: "huawei", name: "Huawei", authorisedPartner: false },
];

/** Central "Standard Offering" badges (edited in one place, referenced by slot.badges). */
export const SEED_OFFERING: Record<string, Text2> = {
  panelWarranty: t("30-yr panel performance warranty", "৩০ বছর প্যানেল পারফরম্যান্স ওয়ারেন্টি"),
  inverterWarranty: t("8-yr inverter warranty", "৮ বছর ইনভার্টার ওয়ারেন্টি"),
  structureWarranty: t("10-yr structure rust warranty", "১০ বছর স্ট্রাকচার মরিচা ওয়ারেন্টি"),
  batteryWarranty: t("Battery warranty from the maker", "ব্যাটারিতে কোম্পানির ওয়ারেন্টি"),
  service72h: t("72-hour service promise", "৭২ ঘণ্টায় সার্ভিসের প্রতিশ্রুতি"),
  insurance: t("1-yr system insurance", "১ বছর সিস্টেম বিমা"),
  liaisoning: t("Net meter paperwork done by us", "নেট মিটারের কাগজপত্র আমরাই করি"),
  cableBrand: t("Branded solar cable", "ব্র্যান্ডেড সোলার তার"),
};
