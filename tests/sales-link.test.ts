// A salesperson's own customer link: enquiries from it go to that salesperson, not the round robin.
// The database part is skipped automatically when no database is reachable.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import type { User } from "@prisma/client";
import { SALES_REF_RE, newSalesRef } from "@/lib/erp/sales";
import { salesTeamCsv, type SalesRow } from "@/lib/erp/sales-team";

process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";

test("link codes: random, 10 easy characters, match the accepted pattern", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const r = newSalesRef(randomInt);
    assert.match(r, SALES_REF_RE); assert.equal(r.length, 10); assert.ok(!/[01ilo]/.test(r), r);
    seen.add(r);
  }
  assert.equal(seen.size, 300);
  for (const bad of ["", "short", "UPPERCASE1", "../../etc", "abc def gh", "a".repeat(30)]) assert.ok(!SALES_REF_RE.test(bad), bad);
});

test("sales team CSV: quoted cells, no spreadsheet formulas", () => {
  const row: SalesRow = { id: "1", name: '=HYPERLINK("x")', email: "a@b.in", phone: "+9198", erpUserId: "U-1", kind: "SALES", active: true, inRotation: true, fromPverp: true,
    firstSeenAt: new Date("2026-12-01T00:00:00Z"), lastSignInAt: null, lastInPverpListAt: null, hasOwnLink: true, openLeads: 2, leadsThisMonth: 3, fromOwnLinkThisMonth: 1, approvedThisMonth: 0 };
  const csv = salesTeamCsv([row]);
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), csv);
  assert.ok(csv.includes(`"'+9198"`));
  assert.equal(csv.trim().split("\r\n").length, 2);
});

// ------------------------------------------------------------------ with a database

let dbOk = false;
let m: {
  db: typeof import("@/lib/db").db;
  sales: typeof import("@/lib/erp/sales");
  self: typeof import("@/modules/configurator-quote/server/self-serve");
  cat: typeof import("@/modules/configurator-quote/server/catalog");
};
let a: User, b: User;
const madeQuotes: string[] = [];
const users: string[] = [];
let seq = 0;
const mobile = () => `96${String(Date.now()).slice(-6)}${String(seq++).padStart(2, "0")}`;
const meta = () => ({ ip: `198.51.100.${seq + 10}`, userAgent: "test" });

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    const { db } = await import("@/lib/db");
    await db.$queryRaw`SELECT 1`;
    m = { db, sales: await import("@/lib/erp/sales"), self: await import("@/modules/configurator-quote/server/self-serve"), cat: await import("@/modules/configurator-quote/server/catalog") };
    await m.cat.seedCatalog(db);
    const mk = (tag: string, inRotation: boolean) => db.user.create({ data: { email: `link-test-${tag}-${Date.now()}@evergreen.test`, name: `Link ${tag}`, role: "SALES", inRotation, passwordHash: "x" } });
    a = await mk("a", true);
    b = await mk("b", false); // not in the round robin: only their own link can give them a lead
    users.push(a.id, b.id);
    if (!(await db.user.count({ where: { role: "ADMIN", active: true } }))) throw new Error("needs an admin user");
    dbOk = true;
  } catch (e) { console.warn("[sales-link] no database, skipping:", (e as Error).message); }
});

after(async () => {
  if (!dbOk) return;
  const { db } = m;
  await db.quote3D.updateMany({ where: { id: { in: madeQuotes } }, data: { currentVersionId: null } });
  for (const t of [db.quote3DEvent, db.quote3DOtp, db.quote3DDelivery, db.quote3DVersion] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }[]) await t.deleteMany({ where: { quoteId: { in: madeQuotes } } });
  await db.quote3D.deleteMany({ where: { id: { in: madeQuotes } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
});

async function start(ref?: string) {
  const r = await m.self.startSelfQuote({ customerName: "Link Customer", customerMobile: mobile(), ref }, meta());
  madeQuotes.push(r.quote.id);
  return m.db.quote3D.findUniqueOrThrow({ where: { id: r.quote.id } });
}

test("an enquiry from a salesperson's link goes to them, not the round robin", async (t) => {
  if (!dbOk) return t.skip("no database");
  const ref = (await m.sales.salesRefFor(b.id))!;
  assert.match(ref, SALES_REF_RE);
  assert.equal(await m.sales.salesRefFor(b.id), ref, "the same link every time");
  const before = await m.db.appSetting.findUnique({ where: { key: "salesRotation" } });
  const q = await start(ref);
  assert.equal(q.createdById, b.id);
  assert.equal(q.leadSource, "LINK");
  assert.ok(q.assignedAt);
  const ev = await m.db.quote3DEvent.findFirst({ where: { quoteId: q.id, type: "ASSIGNED" } });
  assert.equal((ev?.meta as { why?: string })?.why, "LINK");
  const afterTurn = await m.db.appSetting.findUnique({ where: { key: "salesRotation" } });
  assert.deepEqual(afterTurn?.value, before?.value, "the round robin did not move");
});

test("a new link replaces the old one; unknown or switched-off links fall back to the round robin", async (t) => {
  if (!dbOk) return t.skip("no database");
  const old = (await m.sales.salesRefFor(b.id))!;
  const renewed = (await m.sales.salesRefFor(b.id, true))!;
  assert.notEqual(renewed, old);
  assert.equal(await m.sales.salesUserByRef(old), null);
  const viaOld = await start(old);
  assert.notEqual(viaOld.createdById, b.id, "the old link no longer gives leads to b");
  assert.notEqual(viaOld.leadSource, "LINK");
  await m.db.user.update({ where: { id: b.id }, data: { active: false } });
  try {
    assert.equal(await m.sales.salesUserByRef(renewed), null);
    const q = await start(renewed);
    assert.notEqual(q.createdById, b.id, "a switched-off salesperson gets nothing");
  } finally { await m.db.user.update({ where: { id: b.id }, data: { active: true } }); }
  assert.equal(await m.sales.salesRefFor((await m.db.user.findFirstOrThrow({ where: { role: "ADMIN" } })).id), null, "only salespeople have a link");
});
