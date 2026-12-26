// A quotation with a staff discount: option buttons show the true price difference, an approved discount is not asked
// for twice or lost, and an approval and a save at the same moment both count.
// Run: DATABASE_URL=mysql://… SESSION_SECRET=… npx tsx --test tests/cq-discount.test.ts (database parts skip without one).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { User } from "@prisma/client";
import { financeFor, price, type Catalog, type Selection } from "../modules/configurator-quote/engine";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";
import { stubNextServer } from "./helpers/next-stubs";
import { upsells } from "../modules/configurator-quote/voice/upsell";

process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";
process.env.SMS_PROVIDER ??= "console";
process.env.WHATSAPP_PROVIDER ??= "console";
process.env.EMAIL_PROVIDER ??= "console";
stubNextServer();

// ------------------------------------------------------------------ what the page shows

const DISCOUNT = { amount: 10000, reason: "Agreed by the owner" };
/** The "+₹ / −₹" figures in a piece of the page, in order. */
const signedIn = (html: string): string[] => html.replace(/<[^>]+>/g, " ").match(/[+−±-]\s?₹[\d,]+/g) ?? [];

async function page() {
  const React = (await import("react")).default;
  (globalThis as unknown as { React: unknown }).React = React; // the page's own build adds this
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { QuestionFlow } = await import("@/modules/configurator-quote/ui/QuestionFlow");
  const { SlotSheet } = await import("@/modules/configurator-quote/ui/SlotSheet");
  const { Configurator } = await import("@/modules/configurator-quote/ui/Configurator");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const data = { catalog: cat, brands: [], offering: {}, questions: [], recommendRules: [], coach: false, models: {}, voice: {} } as never;
  const common = { data, lang: "en" as const, bd: false, onChange: () => {} };
  return {
    cat,
    flow: (selection: Selection, open: string, discount: typeof DISCOUNT | null) => renderToStaticMarkup(React.createElement(QuestionFlow, {
      ...common, selection, result: price(cat, selection, { discount }), readOnly: false, staff: true, open, onOpen: () => {}, others: null })),
    sheet: (selection: Selection, slotKey: string, discount: typeof DISCOUNT | null) => renderToStaticMarkup(React.createElement(SlotSheet, {
      ...common, selection, slotKey, result: price(cat, selection, { discount }), locked: false, onClose: () => {} })),
    whole: (selection: Selection, discount: typeof DISCOUNT | null) => {
      const result = price(cat, selection, { discount });
      const el = React.createElement(Configurator, {
        mode: "sales", data, baseline: null, initial: { result, selection, finance: financeFor(result, cat.settings, { panelIsDcr: true, tariff: null, scheme: null }) },
        quote: { id: "q1", code: "EQ-1", status: "DRAFT", customerName: "Test Customer", validUntil: null, expired: false, locked: false, submitted: false, language: "en", versionNo: 1 },
        api: { price: "/x", save: "/x", finalize: "/x", pdf: "/x" },
      } as never);
      return renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: { refresh() {} } as never }, el));
    },
  };
}

test("a discount does not change the price difference shown on any option", async () => {
  const p = await page();
  const home: Selection = { requestedKw: 3, choices: {}, roofType: "RCC", floors: 1 };
  const floors = signedIn(p.flow(home, "building", null));
  assert.ok(floors.length >= 3, "the taller buildings show what they add");
  // each "+₹" is what the total really grows by
  const total = (n: number) => price(p.cat, { ...home, floors: n }, { discount: DISCOUNT }).total;
  assert.ok(floors.includes(`+₹${(total(3) - total(1)).toLocaleString("en-IN")}`));
  assert.deepEqual(signedIn(p.flow(home, "building", DISCOUNT)), floors, "building height");

  // an answered question keeps its own amount in the short line above
  const answered: Selection = { ...home, answers: { rq_building: true } };
  assert.deepEqual(signedIn(p.flow(answered, "roof", DISCOUNT)), signedIn(p.flow(answered, "roof", null)), "answered building height");

  const shed: Selection = { requestedKw: 3, choices: {}, roofType: "TIN_SHED", floors: 1 };
  const walk = signedIn(p.flow(shed, "walkway", null));
  assert.ok(walk.length > 0);
  assert.deepEqual(signedIn(p.flow(shed, "walkway", DISCOUNT)), walk, "walkway");

  for (const slot of ["panels", "inverter", "structure", "hardware", "la", "earthing"]) {
    assert.deepEqual(signedIn(p.sheet(home, slot, DISCOUNT)), signedIn(p.sheet(home, slot, null)), slot);
  }
});

test("the upgrades suggested on the review page cost the same with and without a discount", () => {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const s: Selection = { requestedKw: 3, choices: {} };
  const list = (discount: typeof DISCOUNT | null) => upsells(cat, s, price(cat, s, { discount }), () => undefined).map((u) => [u.slot, u.delta]);
  assert.ok(list(null).some(([, d]) => Number(d) > 0));
  assert.deepEqual(list(DISCOUNT), list(null));
});

test("the kit cards show each kit's price with the same discount as the chosen system", async () => {
  const p = await page();
  const sel: Selection = { requestedKw: 3, choices: {}, roofType: "RCC", floors: 1 };
  const cards = (html: string) => (html.match(/<button[^>]*role="radio"[^>]*>.*?<\/button>/g) ?? []).map((b) => Number((b.match(/₹([\d,]+)/)?.[1] ?? "NaN").replace(/,/g, "")));
  const plain = cards(p.whole(sel, null));
  assert.ok(plain.length >= 2 && plain.every((n) => n > 0), JSON.stringify(plain));
  assert.deepEqual(cards(p.whole(sel, DISCOUNT)), plain.map((n) => n - DISCOUNT.amount));
});

// ------------------------------------------------------------------ with a database

let dbOk = false;
let m: { db: typeof import("@/lib/db").db; q: typeof import("@/modules/configurator-quote/server/quotes") };
let sales: User, admin: User;
const made: string[] = [];
let seq = 0;

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    const { db } = await import("@/lib/db");
    await db.$queryRaw`SELECT 1`;
    m = { db, q: await import("@/modules/configurator-quote/server/quotes") };
    await (await import("@/modules/configurator-quote/server/catalog")).seedCatalog(db);
    const mk = (email: string, role: "SALES" | "ADMIN") => db.user.upsert({ where: { email }, update: {}, create: { email, name: `cq-test ${role}`, role, passwordHash: "x" } });
    sales = await mk("cq-test-sales@evergreen.test", "SALES");
    admin = await mk("cq-test-admin@evergreen.test", "ADMIN");
    dbOk = true;
  } catch (e) { console.warn("[cq-discount] no database, skipping:", (e as Error).message); }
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
const mobile = () => `95${String(Date.now()).slice(-6)}${String(seq++).padStart(2, "0")}`;
async function newQuote(kw = 3) {
  const q = await m.q.createQuote({ customerName: "Test Customer", customerMobile: mobile(), requestedKw: kw }, by(sales));
  made.push(q.id);
  return q;
}
const load = (id: string) => m.db.quote3D.findUniqueOrThrow({ where: { id }, include: { currentVersion: true } });
const sel = (hardware?: string) => ({ requestedKw: 3, choices: hardware ? { hardware } : {} });

test("an approved discount sent again with its first reason is not a new request", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const ask = { amount: 3000, reason: "Loyal customer" };
  await m.q.saveVersion(q.id, sel(), by(sales), { discount: ask });
  await m.q.approveDiscount(q.id, by(admin));
  // the salesperson's page was open all along and saves another change with the same request
  await m.q.saveVersion(q.id, sel("ss"), by(sales), { discount: ask });
  const now = await load(q.id);
  assert.equal(now.discountRequest, null, "the same discount waits for approval a second time");
  assert.equal(now.currentVersion!.discount, 3000);
  assert.match(now.currentVersion!.discountReason ?? "", /approved by/, "who approved it stays on record");
  // one rupee more is a new request, and the price keeps the approved one
  await m.q.saveVersion(q.id, sel("ss"), by(sales), { discount: { amount: 3001, reason: "Loyal customer" } });
  const more = await load(q.id);
  assert.equal((more.discountRequest as { amount: number }).amount, 3001);
  assert.equal(more.currentVersion!.discount, 3000);
});

test("an approval and a customer's save at the same moment both count", async (t) => {
  if (!dbOk) return t.skip("no database");
  const bad: string[] = [];
  for (let i = 0; i < 25; i++) {
    const q = await newQuote();
    await m.q.saveVersion(q.id, sel(), by(sales), { discount: { amount: 3000, reason: "Loyal customer" } });
    const wait = () => new Promise((r) => setTimeout(r, Math.random() * 12));
    const r = await Promise.allSettled([
      wait().then(() => m.q.approveDiscount(q.id, by(admin))),
      wait().then(() => m.q.saveVersion(q.id, sel("ss"), { type: "CUSTOMER" })),
    ]);
    const now = await load(q.id);
    const chosen = (now.currentVersion!.selection as { choices: { hardware?: string } }).choices.hardware;
    const got = `${r.map((x) => (x.status === "fulfilled" ? "ok" : String(x.reason).slice(0, 80))).join("/")} discount ${now.currentVersion!.discount} hardware ${chosen} request ${now.discountRequest ? "left" : "none"}`;
    if (got !== "ok/ok discount 3000 hardware ss request none") bad.push(got);
  }
  assert.deepEqual(bad, []);
});

test("a page that did not touch the discount keeps the one approved since it was opened", async (t) => {
  if (!dbOk) return t.skip("no database");
  const { startTeamSession } = await import("@/lib/auth/session");
  const { POST } = await import("@/app/api/cq/quotes/[id]/[action]/route");
  const post = async (user: User, id: string, body: unknown) => {
    await startTeamSession(user, "sso");
    return POST(new Request("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id, action: "save" }) });
  };
  const q = await newQuote();
  await m.q.saveVersion(q.id, sel(), by(sales), { discount: { amount: 3000, reason: "Loyal customer" } });
  await m.q.approveDiscount(q.id, by(admin));
  for (const [user, hardware] of [[admin, "ss"], [sales, undefined]] as const) { // both pages were opened before the approval
    const res = await post(user, q.id, { selection: sel(hardware) });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await load(q.id)).currentVersion!.discount, 3000, `${user.role}: the approved discount was dropped`);
  }
  // taken off on purpose: it goes
  assert.equal((await post(sales, q.id, { selection: sel(), discount: null })).status, 200);
  assert.equal((await load(q.id)).currentVersion!.discount, 0);
  // kept or sent, the role limits hold: the same rupees on a much smaller system are refused
  await m.q.saveVersion(q.id, { requestedKw: 5, choices: {} }, by(admin), { discount: { amount: 35000, reason: "Large order" } });
  assert.equal((await post(sales, q.id, { selection: { requestedKw: 1, choices: {} } })).status, 403);
  assert.equal((await load(q.id)).currentVersion!.discount, 35000);
});
