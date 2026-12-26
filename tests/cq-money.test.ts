// Money checks of the 3D quotation: the channel partner's share of a typed-in floor price, an approved discount kept
// by a salesperson, approved PDFs that do not follow later settings, open quotes priced alike on page and PDF, and
// quotations made at the same moment.
// Run: DATABASE_URL=mysql://… SESSION_SECRET=… npx tsx --test tests/cq-money.test.ts (database parts skip without one).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import zlib from "node:zlib";
import type { User } from "@prisma/client";
import { FLAT_CP_PLAN, cpEarning, cpGroupOf, floorPart, price, type Catalog } from "../modules/configurator-quote/engine";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";

process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";
process.env.SMS_PROVIDER ??= "console";
process.env.WHATSAPP_PROVIDER ??= "console";
process.env.EMAIL_PROVIDER ??= "console";
// "server-only" throws outside Next.js: an empty module stands in for it here
const req = createRequire(__filename);
req.cache[req.resolve("server-only")] = { exports: {}, loaded: true, id: "server-only", filename: "server-only" } as unknown as NodeJS.Module;

// ------------------------------------------------------------------ channel partner share of a floor price

test("CP share: G+3 at a typed-in ₹30,000 earns the upgrade share (15%), as the same height by per-floor rates does", () => {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const sel = { requestedKw: 3, choices: {}, floors: 3 };
  const rates = cpEarning(cat, price(cat, sel), FLAT_CP_PLAN);
  const byRate = rates.rows.filter((r) => r.kind === "floor").reduce((n, r) => n + r.base, 0);
  assert.ok(byRate > 0);
  assert.equal(rates.rows.filter((r) => cpGroupOf(r) === "upsell").reduce((n, r) => n + r.profit, 0), Math.round(byRate * 0.15));

  const pkg = price(cat, sel).packageKey;
  cat.settings.floorExtra = { [pkg]: { "3": 30000 } };
  const r = price(cat, sel);
  const line = r.lines.find((l) => l.slotKey === "building")!;
  assert.equal(line.amount, 30000);
  assert.equal(floorPart(line.parts), 30000);
  const e = cpEarning(cat, r, FLAT_CP_PLAN);
  const floors = e.rows.filter((x) => x.kind === "floor");
  assert.equal(floors.reduce((n, x) => n + x.base, 0), 30000);
  assert.equal(floors.reduce((n, x) => n + x.profit, 0), 4500);
  assert.equal(e.profit, Math.round(r.basePrice * 0.05) + 4500);
});

test("CP share: a quote stored before the floor mark existed keeps the figure it had", () => {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  cat.settings.floorExtra = { [price(cat, { requestedKw: 3, choices: {} }).packageKey]: { "3": 30000 } };
  const r = price(cat, { requestedKw: 3, choices: {}, floors: 3 });
  const old = structuredClone(r);
  for (const l of old.lines) for (const p of l.parts) delete p.floor;
  assert.equal(cpEarning(cat, old, FLAT_CP_PLAN).profit, Math.round(r.basePrice * 0.05) + 1500);
});

// ------------------------------------------------------------------ with a database

let dbOk = false;
let m: {
  db: typeof import("@/lib/db").db;
  q: typeof import("@/modules/configurator-quote/server/quotes");
  cat: typeof import("@/modules/configurator-quote/server/catalog");
  pdf: typeof import("@/modules/configurator-quote/server/pdf");
  view: typeof import("@/modules/configurator-quote/server/view");
};
let sales: User, admin: User;
const made: string[] = [];
let seq = 0;
const mobile = () => `96${String(Date.now()).slice(-6)}${String(seq++).padStart(2, "0")}`;

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    const { db } = await import("@/lib/db");
    await db.$queryRaw`SELECT 1`;
    m = {
      db, q: await import("@/modules/configurator-quote/server/quotes"), cat: await import("@/modules/configurator-quote/server/catalog"),
      pdf: await import("@/modules/configurator-quote/server/pdf"), view: await import("@/modules/configurator-quote/server/view"),
    };
    await m.cat.seedCatalog(db);
    const mk = (email: string, role: "SALES" | "ADMIN") => db.user.upsert({ where: { email }, update: {}, create: { email, name: `cq-test ${role}`, role, passwordHash: "x" } });
    sales = await mk("cq-test-sales@evergreen.test", "SALES");
    admin = await mk("cq-test-admin@evergreen.test", "ADMIN");
    dbOk = true;
  } catch (e) { console.warn("[cq-money] no database, skipping:", (e as Error).message); }
});

after(async () => {
  if (!dbOk) return;
  const { db } = m;
  await db.quote3D.updateMany({ where: { id: { in: made } }, data: { currentVersionId: null } });
  for (const t of [db.quote3DEvent, db.quote3DOtp, db.quote3DDelivery, db.quote3DVersion] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }[]) await t.deleteMany({ where: { quoteId: { in: made } } });
  await db.quote3D.deleteMany({ where: { id: { in: made } } });
  await db.$disconnect();
});

const by = (user: User) => ({ type: "SALES" as const, user });
async function newQuote(kw = 3) {
  const q = await m.q.createQuote({ customerName: "Test Customer", customerMobile: mobile(), requestedKw: kw }, by(sales));
  made.push(q.id);
  return q;
}
const load = (id: string) => m.db.quote3D.findUniqueOrThrow({ where: { id }, include: { currentVersion: true } });

test("an approved discount above the salesperson's own limit does not stop the salesperson's next save", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const sel = { requestedKw: 3, choices: {} };
  const a = await m.q.saveVersion(q.id, sel, by(admin), { discount: { amount: 10000, reason: "Agreed by the owner" } });
  assert.equal(a.version.discount, 10000);
  // the page sends the discount that is in the price back with every save
  const keep = { amount: 10000, reason: "Agreed by the owner" };
  const b = await m.q.saveVersion(q.id, { ...sel, choices: { hardware: "ss" } }, by(sales), { discount: keep });
  assert.equal(b.version.discount, 10000);
  // lowering it needs no approval; raising it does, and only within the role's limit
  assert.equal((await m.q.saveVersion(q.id, sel, by(sales), { discount: { amount: 8000, reason: "Agreed less" } })).version.discount, 8000);
  await assert.rejects(m.q.saveVersion(q.id, sel, by(sales), { discount: { amount: 9000, reason: "More again" } }), (e: { code?: string }) => e.code === "DISCOUNT_LIMIT");
  // on a much smaller system the same rupees would be more than anyone may approve
  await m.q.saveVersion(q.id, { requestedKw: 5, choices: {} }, by(admin), { discount: { amount: 35000, reason: "Large order" } });
  await assert.rejects(m.q.saveVersion(q.id, { requestedKw: 1, choices: {} }, by(sales), { discount: { amount: 35000, reason: "Large order" } }), (e: { code?: string }) => e.code === "DISCOUNT_LIMIT");
});

/** Every page's drawing commands (the text and lines of the PDF), without dates and ids of the file itself. */
function drawings(pdf: Buffer) {
  const out: string[] = [];
  for (let i = pdf.indexOf("stream\n"); i >= 0; i = pdf.indexOf("stream\n", i + 7)) {
    if (pdf.subarray(i - 3, i).toString() === "end") continue;
    try { const s = zlib.inflateSync(pdf.subarray(i + 7)).toString("latin1"); if (/\bTJ\b|\bTj\b/.test(s)) out.push(s); } catch { /* a picture or a font */ }
  }
  return out;
}

test("an approved quotation's PDF keeps its figures and labels when the settings change later", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const full = await m.cat.loadCatalog();
  const { quote, version } = await m.q.saveVersion(q.id, { requestedKw: 3, choices: { hardware: "ss" } }, by(sales));
  const draw = async (approved: boolean, change: (e: typeof full.settings.engine) => void) => {
    const settings = structuredClone(full.settings);
    change(settings.engine);
    return drawings(await m.pdf.buildQuotePdf({ quote, version: { ...version, finalizedAt: approved ? new Date("2026-12-01T06:00:00Z") : null }, settings, link: null, brands: full.brands, portfolio: [] }));
  };
  const first = await draw(true, () => {});
  assert.ok(first.length >= 3);
  const changes: [string, (e: typeof full.settings.engine) => void][] = [
    ["GST setting", (e) => { e.pricesIncludeGst = !e.pricesIncludeGst; e.gstPct = 12; }],
    ["subsidy cap", (e) => { e.subsidy.maxAmount = 60000; }],
    ["subsidy off", (e) => { e.subsidy.enabled = false; }],
    ["savings off", (e) => { e.savings.enabled = false; }],
    ["units and tariff", (e) => { e.savings.unitsPerKwpPerDay = 4.2; e.savings.tariff = 9; }],
  ];
  for (const [name, change] of changes) assert.ok((await draw(true, change)).join("\n") === first.join("\n"), `${name}: the approved PDF changed`);
  // not approved yet: the savings follow today's settings
  assert.ok((await draw(false, (e) => { e.savings.enabled = false; })).join("\n") !== (await draw(false, () => {})).join("\n"));
});

test("an open quotation: the PDF and the share message show the price the page shows after a price change", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const v1 = (await load(q.id)).currentVersion!;
  // as if it was saved when the package cost ₹7,000 less
  const old = structuredClone(v1.result) as unknown as { basePrice: number; total: number; tax: { inclusive: number }; finance: { gross: number } };
  old.basePrice -= 7000; old.total -= 7000; old.tax.inclusive -= 7000; old.finance.gross -= 7000;
  await m.db.quote3DVersion.update({ where: { id: v1.id }, data: { result: old as object, totalPrice: v1.totalPrice - 7000 } });
  const full = await m.cat.loadCatalog();
  const now = await load(q.id);
  const page = m.view.initialPriced(m.q.forQuote(full, now), now, now.currentVersion!).result.tax.inclusive;
  assert.equal(page, v1.totalPrice);
  const printed = m.q.versionForPrint(full, now, now.currentVersion!);
  assert.equal(printed.totalPrice, page);
  assert.equal((printed.result as unknown as { finance: { gross: number } }).finance.gross, page);
  assert.match((await m.q.shareQuote(q.id, by(sales))).whatsappText.replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d))), new RegExp(page.toLocaleString("en-IN")));
  // approved, cancelled and expired ones stay as they were stored
  for (const status of ["FINALIZED", "CONVERTED_TO_PROJECT", "CANCELLED", "EXPIRED"] as const) {
    assert.equal(m.q.versionForPrint(full, { ...now, status }, now.currentVersion!).totalPrice, page - 7000, status);
  }
  assert.equal((await load(q.id)).currentVersion!.totalPrice, page - 7000, "printing changes nothing stored");
});

test("quotations made at the same moment each get their own number", async (t) => {
  if (!dbOk) return t.skip("no database");
  const list = await Promise.all(Array.from({ length: 6 }, () => newQuote()));
  assert.equal(new Set(list.map((q) => q.code)).size, 6);
});

test("the number after 9999 is 10000, and after 10000 it is 10001", async (t) => {
  if (!dbOk) return t.skip("no database");
  const year = 1999; // a year no quotation has
  const a = await newQuote(), b = await newQuote();
  await m.db.quote3D.update({ where: { id: a.id }, data: { code: `EQ-${year}-9999` } });
  assert.equal(await m.q.nextQuoteCode(year), `EQ-${year}-10000`);
  await m.db.quote3D.update({ where: { id: b.id }, data: { code: `EQ-${year}-10000` } });
  assert.equal(await m.q.nextQuoteCode(year), `EQ-${year}-10001`);
});

test("two saves at the same moment are both kept as versions", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const r = await Promise.allSettled([2, 3, 4].map((kw) => m.q.saveVersion(q.id, { requestedKw: kw, choices: { hardware: "ss" } }, by(sales))));
  assert.deepEqual(r.map((x) => x.status), ["fulfilled", "fulfilled", "fulfilled"], r.map((x) => (x.status === "rejected" ? String(x.reason).slice(-200) : "")).join("|"));
  const nos = (await m.db.quote3DVersion.findMany({ where: { quoteId: q.id }, orderBy: { versionNo: "asc" } })).map((v) => v.versionNo);
  assert.deepEqual(nos, [1, 2, 3, 4]);
});

test("structure sheet: a kit's own band is not offered (or priced) on a standard package", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { SlotSheet } = await import("@/modules/configurator-quote/ui/SlotSheet");
  const { PricerProvider } = await import("@/modules/configurator-quote/ui/pricer");
  (globalThis as unknown as { React: unknown }).React = React; // the page's own build adds this
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const kit = cat.packages.find((p) => p.type === "FIXED_KIT")!;
  cat.structureDesigns = [
    { key: "low-10", optionKey: "lowrise", minPanels: 1, maxPanels: 10, tiers: 1, cost: 21000, name: { en: "Low 10", bn: "Low 10" } },
    { key: "kit-low", optionKey: "lowrise", kitKey: kit.key, minPanels: 1, maxPanels: 9, tiers: 2, cost: 17111, name: { en: "Kit low", bn: "Kit low" } },
  ];
  const data = { catalog: cat, brands: [], offering: {}, questions: [], recommendRules: [], coach: false, models: {}, voice: {} } as never;
  const show = (selection: { requestedKw: number; choices: Record<string, string>; packageKey?: string }) => {
    const el = React.createElement(SlotSheet, { slotKey: "structure", data, selection, result: price(cat, selection), lang: "en", locked: false, onChange: () => {}, onClose: () => {}, bd: false });
    return renderToStaticMarkup(React.createElement(PricerProvider, { cat, children: el } as never));
  };
  const std = show({ requestedKw: 3, choices: {} });
  assert.match(std, /Low 10/);
  assert.ok(!std.includes("17,111") && !std.includes("3,889"), "the kit's structure price shows on a standard package");
  assert.match(show({ requestedKw: 3, choices: {}, packageKey: kit.key }), /Kit low/);
});
