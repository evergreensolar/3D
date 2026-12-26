// Service/API-level tests for the 3D quotation against a real database (MySQL/MariaDB).
// Run: DATABASE_URL=mysql://… SESSION_SECRET=… npx tsx --test tests/cq-service.test.ts
// Skipped automatically when no database is reachable. Each test makes its own quote and cleans up.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { User } from "@prisma/client";
import { SEED_STRUCTURE_DESIGNS } from "../modules/configurator-quote/seed/catalog";

process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";
process.env.SMS_PROVIDER ??= "console";
process.env.WHATSAPP_PROVIDER ??= "console";
process.env.OTP_FIXED_CODE = "off"; // real random codes; captured by the memory sender
process.env.EMAIL_PROVIDER ??= "console";

let dbOk = false;
let mods: {
  db: typeof import("@/lib/db").db;
  q: typeof import("@/modules/configurator-quote/server/quotes");
  auth: typeof import("@/modules/configurator-quote/server/customer-auth");
  otp: typeof import("@/modules/configurator-quote/server/otp-sender");
  cat: typeof import("@/modules/configurator-quote/server/catalog");
  erp: typeof import("@/modules/configurator-quote/server/erp");
  engine: typeof import("@/modules/configurator-quote/engine");
};
let sales: User, admin: User;
const made: string[] = [];
/** The tests' own structure type with its own bands, so what an admin linked from the Library (or an earlier test left
 *  behind) does not decide which panel counts can be quoted here. */
const OWN = "cq-test-low";
const OWN_BANDS = [{ key: `${OWN}-6p`, minPanels: 1, maxPanels: 6, tiers: 2, cost: 18000 }, { key: `${OWN}-10p`, minPanels: 7, maxPanels: 10, tiers: 2, cost: 30000 }];
const own = { structure: OWN };
async function removeOwn() {
  await mods.db.configuratorRule.deleteMany({ where: { type: "STRUCTURE_DESIGN", key: { startsWith: OWN } } });
  await mods.db.configuratorOption.deleteMany({ where: { slotKey: "structure", key: OWN } });
  mods.cat.invalidateCatalog();
}
const meta = { ip: "203.0.113.9", userAgent: "test" };
let mobileSeq = 0;
const mobile = () => `97${String(Date.now()).slice(-6)}${String(mobileSeq++).padStart(2, "0")}`;

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    const { db } = await import("@/lib/db");
    await db.$queryRaw`SELECT 1`;
    mods = {
      db, q: await import("@/modules/configurator-quote/server/quotes"), auth: await import("@/modules/configurator-quote/server/customer-auth"),
      otp: await import("@/modules/configurator-quote/server/otp-sender"), cat: await import("@/modules/configurator-quote/server/catalog"),
      erp: await import("@/modules/configurator-quote/server/erp"), engine: await import("@/modules/configurator-quote/engine"),
    };
    await mods.cat.seedCatalog(db);
    await removeOwn();
    await db.configuratorOption.create({ data: { slotKey: "structure", key: OWN, nameEn: "Test low-rise", nameBn: "Test low-rise", spec: {}, terms: [], sort: 990 } });
    for (const { key, ...b } of OWN_BANDS) await db.configuratorRule.create({ data: { type: "STRUCTURE_DESIGN", key, sort: 0, data: { ...b, optionKey: OWN, name: { en: key, bn: key } } } });
    mods.cat.invalidateCatalog();
    mods.otp.setOtpSender(mods.otp.memoryOtpSender);
    const mk = (email: string, role: "SALES" | "ADMIN") => db.user.upsert({ where: { email }, update: {}, create: { email, name: `cq-test ${role}`, role, passwordHash: "x" } });
    sales = await mk("cq-test-sales@evergreen.test", "SALES");
    admin = await mk("cq-test-admin@evergreen.test", "ADMIN");
    dbOk = true;
  } catch (e) { console.warn("[cq-service] no database, skipping:", (e as Error).message); }
});

after(async () => {
  if (!dbOk) return;
  const { db } = mods;
  await removeOwn();
  await db.quote3D.updateMany({ where: { id: { in: made } }, data: { currentVersionId: null } });
  for (const m of [db.quote3DEvent, db.quote3DOtp, db.quote3DDelivery, db.quote3DVersion] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }[]) await m.deleteMany({ where: { quoteId: { in: made } } });
  await db.quote3D.deleteMany({ where: { id: { in: made } } });
  await db.$disconnect();
});

const salesActor = () => ({ type: "SALES" as const, user: sales });
async function newQuote(extra: Record<string, unknown> = {}) {
  const q = await mods.q.createQuote({ customerName: "Test Customer", customerMobile: mobile(), requestedKw: 3, ...extra }, salesActor());
  made.push(q.id);
  return q;
}
const fresh = (id: string) => mods.db.quote3D.findUniqueOrThrow({ where: { id }, include: { currentVersion: true } });

test("tampering: prices sent by the browser are ignored; the server prices the selection", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const forged = { requestedKw: 3, choices: { panels: "premier620" }, total: 1, basePrice: 1, lines: [{ amount: -999999 }], tax: { inclusive: 1 }, discount: { amount: 170000, reason: "hack" } };
  const r = await mods.q.saveVersion(q.id, forged, { type: "CUSTOMER" });
  const full = await mods.cat.loadCatalog();
  const expected = mods.engine.price(full.catalog, { requestedKw: 3, choices: { panels: "premier620" } });
  assert.equal(r.version.totalPrice, expected.tax.inclusive);
  assert.equal(r.version.discount, 0, "a customer cannot give a discount");
  assert.ok(r.version.totalPrice > 100000);
  // Unknown option keys fall back to defaults with a warning, never to a cheaper price.
  const r2 = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: { panels: "free-panel" } }, { type: "CUSTOMER" });
  const base = mods.engine.price(full.catalog, { requestedKw: 3, choices: {} });
  assert.equal(r2.version.totalPrice, base.tax.inclusive);
});

test("discounts: only staff, only within the role limit, reason stored", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  await assert.rejects(mods.q.saveVersion(q.id, { requestedKw: 3, choices: {} }, salesActor(), { discount: { amount: 20000, reason: "too much" } }), (e: { code?: string }) => e.code === "DISCOUNT_LIMIT");
  // A salesperson's discount waits for admin approval: not in the price until then.
  const ok = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: {} }, salesActor(), { discount: { amount: 2000, reason: "Loyal customer" } });
  assert.equal(ok.version.discount, 0, "not applied before admin approval");
  const pend = await fresh(q.id);
  assert.equal((pend.discountRequest as { amount: number }).amount, 2000);
  await assert.rejects(mods.q.approveDiscount(q.id, salesActor()), (e: { code?: string }) => e.code === "FORBIDDEN", "sales cannot approve");
  const appr = await mods.q.approveDiscount(q.id, { type: "SALES", user: admin });
  assert.equal(appr.version.discount, 2000);
  assert.match(appr.version.discountReason ?? "", /Loyal customer/);
  assert.equal((await fresh(q.id)).discountRequest, null);
  // ADMIN limit (15%) allows more, and an admin's own discount applies at once.
  const big = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: {} }, { type: "SALES", user: admin }, { discount: { amount: 20000, reason: "Manager approval" } });
  assert.equal(big.version.discount, 20000);
  // Customer edits keep the staff discount, never change it.
  const c = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: { walkway: "walkway" } }, { type: "CUSTOMER" });
  assert.equal(c.version.discount, 20000);
});

test("saving the same configuration twice does not make a new version", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const a = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: { walkway: "walkway" } }, salesActor());
  const b = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: { walkway: "walkway" } }, salesActor());
  assert.equal(a.unchanged, false);
  assert.equal(b.unchanged, true);
  assert.equal(b.version.id, a.version.id);
});

test("finalize: recomputed on the server, immutable, double-submit safe", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  await mods.q.saveVersion(q.id, { requestedKw: 3, choices: { ...own, panels: "waaree620" } }, { type: "CUSTOMER" });
  // Sales cannot approve before the customer sends it; a customer cannot approve at all.
  await assert.rejects(mods.q.finalizeQuote(q.id, salesActor()), (e: { code?: string }) => e.code === "NOT_SUBMITTED");
  await assert.rejects(mods.q.finalizeQuote(q.id, { type: "CUSTOMER" }), (e: { code?: string }) => e.code === "SALES_ONLY");
  await mods.q.submitQuote(q.id);
  assert.equal((await fresh(q.id)).status, "SUBMITTED");
  const results = await Promise.allSettled([mods.q.finalizeQuote(q.id, salesActor()), mods.q.finalizeQuote(q.id, salesActor())]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "exactly one finalize wins");
  const f = await fresh(q.id);
  assert.equal(f.status, "FINALIZED");
  assert.ok(f.currentVersion?.finalizedAt);
  const finalTotal = f.currentVersion!.totalPrice;
  await assert.rejects(mods.q.saveVersion(q.id, { requestedKw: 5, choices: {} }, { type: "CUSTOMER" }), (e: { code?: string }) => e.code === "LOCKED");
  await assert.rejects(mods.q.saveVersion(q.id, { requestedKw: 5, choices: {} }, salesActor()), (e: { code?: string }) => e.code === "LOCKED");
  // A later catalogue price change does not touch the finalized snapshot.
  const opt = await mods.db.configuratorOption.findFirstOrThrow({ where: { slotKey: "panels", key: { not: "reliance720" } } }); // any panel (keys come from the Library)
  await mods.db.configuratorOption.update({ where: { id: opt.id }, data: { terms: [{ type: "PER_PANEL", rate: 99999 }] } });
  try {
    const again = await fresh(q.id);
    assert.equal(again.currentVersion!.totalPrice, finalTotal);
    assert.ok((again.currentVersion!.catalogSnapshot as object) !== null);
  } finally {
    await mods.db.configuratorOption.update({ where: { id: opt.id }, data: { terms: opt.terms as object } });
  }
});

test("share links: hashed lookup, regenerate kills the old link, revoke and expiry", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  const s1 = await mods.q.shareQuote(q.id, salesActor());
  const tok1 = s1.link.split("/q/")[1];
  assert.ok(tok1.length >= 40);
  const row = await mods.db.quote3D.findUniqueOrThrow({ where: { id: q.id } });
  assert.notEqual(row.shareTokenHash, tok1, "token is not stored in clear");
  assert.equal((await mods.q.quoteByToken(tok1))?.id, q.id);
  assert.ok(!/\d{10}/.test(s1.link), "no mobile number in the URL");
  const again = await mods.q.shareQuote(q.id, salesActor());
  assert.equal(again.link, s1.link, "re-share reuses the link");
  const s2 = await mods.q.shareQuote(q.id, salesActor(), { regenerate: true });
  assert.equal(await mods.q.quoteByToken(tok1), null);
  const tok2 = s2.link.split("/q/")[1];
  assert.equal((await mods.q.quoteByToken(tok2))?.id, q.id);
  await mods.db.quote3D.update({ where: { id: q.id }, data: { shareExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal(await mods.q.quoteByToken(tok2), null, "expired link");
  await mods.q.shareQuote(q.id, salesActor(), { regenerate: true });
  await mods.q.revokeLink(q.id, salesActor());
  assert.equal((await mods.db.quote3D.findUniqueOrThrow({ where: { id: q.id } })).shareTokenHash, null);
  assert.equal(await mods.q.quoteByToken("short"), null);
});

test("OTP: mobile must match, cooldown, attempt limit, lock after repeated failures, one-time use", async (t) => {
  if (!dbOk) return t.skip("no database");
  const { auth, otp, db } = mods;
  const sent = otp.memoryOtpSender.sent;
  const q = await newQuote();
  const load = () => db.quote3D.findUniqueOrThrow({ where: { id: q.id } });
  // Move earlier codes back in time (past the cooldown) while keeping their order.
  const rewind = () => db.$executeRaw`UPDATE Quote3DOtp SET createdAt = DATE_SUB(createdAt, INTERVAL 2 MINUTE) WHERE quoteId = ${q.id}`;

  const wrongMobile = await auth.sendQuoteOtp(await load(), "9000000000", "SMS", meta);
  assert.equal(wrongMobile.ok, false);
  const first = await auth.sendQuoteOtp(await load(), q.customerMobile, "SMS", meta);
  assert.equal(first.ok, true);
  const cool = await auth.sendQuoteOtp(await load(), q.customerMobile, "SMS", meta);
  assert.equal(cool.ok, false);
  assert.equal(!cool.ok && cool.code, "COOLDOWN");

  // Correct code works once.
  const code = sent.at(-1)!.code;
  assert.match(code, /^\d{6}$/);
  const row = await db.quote3DOtp.findFirstOrThrow({ where: { quoteId: q.id }, orderBy: { createdAt: "desc" } });
  assert.notEqual(row.codeHash, code, "OTP stored hashed");
  assert.equal((await auth.verifyQuoteOtp(await load(), q.customerMobile, code, meta)).ok, true);
  const reuse = await auth.verifyQuoteOtp(await load(), q.customerMobile, code, meta);
  assert.equal(reuse.ok, false);

  // Three codes each guessed wrong 5 times → locked.
  for (let round = 0; round < 3; round++) {
    await rewind();
    assert.equal((await auth.sendQuoteOtp(await load(), q.customerMobile, "SMS", meta)).ok, true);
    const good = sent.at(-1)!.code;
    const bad = good === "123456" ? "654321" : "123456";
    const tries = await Promise.all(Array.from({ length: 8 }, () => auth.verifyQuoteOtp(q, q.customerMobile, bad, meta)));
    assert.ok(tries.every((r) => !r.ok));
    const c = await db.quote3DOtp.findFirstOrThrow({ where: { quoteId: q.id }, orderBy: { createdAt: "desc" } });
    assert.equal(c.attempts, 5, "parallel guesses never exceed maxAttempts");
    if (round < 2) {
      const after5 = await auth.verifyQuoteOtp(await load(), q.customerMobile, good, meta);
      assert.equal(!after5.ok && after5.code, "ATTEMPTS", "even the right code fails after max attempts");
    }
  }
  const locked = await load();
  assert.ok(locked.otpLockedUntil && locked.otpLockedUntil > new Date(), "quote locked");
  await rewind();
  const blocked = await auth.sendQuoteOtp(locked, q.customerMobile, "SMS", meta);
  assert.equal(!blocked.ok && blocked.code, "LOCKED");
});

test("customer edit → CUSTOMER_EDITED; a cancelled quote cannot be finalized", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  await mods.q.shareQuote(q.id, salesActor());
  await mods.q.saveVersion(q.id, { requestedKw: 4, choices: {} }, { type: "CUSTOMER" });
  assert.equal((await fresh(q.id)).status, "CUSTOMER_EDITED");
  await mods.q.cancelQuote(q.id, salesActor(), "Customer chose another vendor");
  assert.equal((await fresh(q.id)).status, "CANCELLED");
  await assert.rejects(mods.q.finalizeQuote(q.id, salesActor()));
  await assert.rejects(mods.q.submitQuote(q.id));
});

test("a customer change after sending it to sales needs sending again; a pending discount blocks approval", async (t) => {
  if (!dbOk) return t.skip("no database");
  const q = await newQuote();
  await mods.q.saveVersion(q.id, { requestedKw: 3, choices: own }, salesActor());
  await mods.q.submitQuote(q.id);
  await mods.q.saveVersion(q.id, { requestedKw: 4, choices: own }, { type: "CUSTOMER" });
  const e = await fresh(q.id);
  assert.equal(e.status, "CUSTOMER_EDITED");
  assert.equal(e.submittedAt, null);
  await mods.q.submitQuote(q.id);
  await mods.q.saveVersion(q.id, { requestedKw: 4, choices: own }, salesActor(), { discount: { amount: 1000, reason: "Festival" } });
  await assert.rejects(mods.q.finalizeQuote(q.id, salesActor()), (x: { code?: string }) => x.code === "DISCOUNT_PENDING");
  await mods.q.rejectDiscount(q.id, { type: "SALES", user: admin }, "no");
  await mods.q.finalizeQuote(q.id, salesActor());
  assert.equal((await fresh(q.id)).status, "FINALIZED");
});

test("a change saved while sales approve: refused in plain words or part of what is approved, never lost", async (t) => {
  if (!dbOk) return t.skip("no database");
  const bad: string[] = [];
  let approved = 0;
  for (let i = 0; i < 30; i++) {
    const q = await newQuote();
    await mods.q.saveVersion(q.id, { requestedKw: 3, choices: own }, salesActor());
    await mods.q.submitQuote(q.id);
    // half of them ask for a discount, half change the system
    const change = i % 2
      ? () => mods.q.saveVersion(q.id, { requestedKw: 3, choices: own }, salesActor(), { discount: { amount: 1000, reason: "Festival" } })
      : () => mods.q.saveVersion(q.id, { requestedKw: 3, choices: { ...own, hardware: "ss" } }, salesActor());
    const r = await Promise.allSettled([mods.q.finalizeQuote(q.id, salesActor()), new Promise((ok) => setTimeout(ok, Math.random() * 10)).then(change)]);
    for (const x of r) if (x.status === "rejected" && !(x.reason instanceof mods.q.QuoteError)) bad.push(`server error: ${String(x.reason).slice(0, 60)}`);
    const now = await fresh(q.id);
    if (now.status !== "FINALIZED") continue;
    approved++;
    if (now.discountRequest) bad.push("approved with a discount still waiting");
    if (r[1].status === "fulfilled" && !(i % 2) && (now.currentVersion!.selection as { choices: { hardware?: string } }).choices.hardware !== "ss") bad.push("the saved change is not in what was approved");
  }
  assert.deepEqual(bad, []);
  assert.ok(approved > 0);
});

test("a panel count no Library structure holds cannot be sent to sales; a fitting structure can", async (t) => {
  if (!dbOk) return t.skip("no database");
  const lib = await mods.db.structureTemplate.create({ data: { name: "cq-test 4P", wp: 550, panelCount: 4, meta: {}, modelKey: "cq-test", createdById: admin.id } });
  const key = `${OWN}-lib`;
  await mods.db.configuratorRule.create({ data: { type: "STRUCTURE_DESIGN", key, sort: 0, data: { optionKey: OWN, minPanels: 1, maxPanels: 4, tiers: 1, cost: 15000, libraryId: lib.id, name: { en: key, bn: key } } } });
  mods.cat.invalidateCatalog();
  try {
    const q = await newQuote();
    const r = await mods.q.saveVersion(q.id, { requestedKw: 3, choices: own }, { type: "CUSTOMER" });
    const w = r.priced.result.warnings.find((x) => x.code === "STRUCTURE_UNAVAILABLE");
    assert.deepEqual([w?.severity, w?.vars], ["error", { panels: 6, max: 4 }], "the page says which count is the most");
    await assert.rejects(mods.q.submitQuote(q.id), (e: { code?: string }) => e.code === "INVALID");
    await mods.q.saveVersion(q.id, { requestedKw: 2, choices: own }, { type: "CUSTOMER" });
    await mods.q.submitQuote(q.id);
    assert.equal((await fresh(q.id)).status, "SUBMITTED");
  } finally {
    await mods.db.configuratorRule.deleteMany({ where: { key } });
    await mods.db.structureTemplate.delete({ where: { id: lib.id } });
    mods.cat.invalidateCatalog();
  }
});

test("structure designs: seeded into older catalogues; 7 panels are priced and stored with the 10-panel design", async (t) => {
  if (!dbOk) return t.skip("no database");
  const full = await mods.cat.loadCatalog();
  assert.ok((full.catalog.structureDesigns ?? []).length >= 2, "designs loaded");
  // a catalogue without designs gets the standard ones; one that has any is left alone
  const added: { key: string }[] = [];
  const older = (have: number) => ({ configuratorRule: { count: async () => have, create: async (a: { data: { key: string } }) => { added.push(a.data); return a.data; } } }) as unknown as Parameters<typeof mods.cat.seedStructureDesigns>[0];
  assert.equal(await mods.cat.seedStructureDesigns(older(3)), false);
  assert.equal(added.length, 0);
  assert.equal(await mods.cat.seedStructureDesigns(older(0)), true);
  assert.deepEqual(added.map((d) => d.key).sort(), SEED_STRUCTURE_DESIGNS.map((d) => d.key).sort());
  const q = await newQuote();
  const six = await mods.q.saveVersion(q.id, { requestedKw: 3, panelCount: 6, choices: own }, salesActor());
  const seven = await mods.q.saveVersion(q.id, { requestedKw: 3, panelCount: 7, choices: own }, salesActor());
  const r6 = six.priced.result, r7 = seven.priced.result;
  assert.equal(r7.structure?.maxPanels, 10);
  assert.equal(r7.structure!.cost - r6.structure!.cost, 12000);
  assert.equal((r7.lines.find((l) => l.slotKey === "structure")!.amount) - (r6.lines.find((l) => l.slotKey === "structure")!.amount), r7.structure!.cost - r6.structure!.cost);
  await mods.q.submitQuote(q.id);
  await mods.q.finalizeQuote(q.id, salesActor());
  const f = await fresh(q.id);
  const snap = f.currentVersion!.catalogSnapshot as { structureDesign?: { key: string; maxPanels: number } };
  assert.equal(snap.structureDesign?.maxPanels, 10, "the order keeps the design it was priced with");
});
