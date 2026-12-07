// Demo 3D quotations for development (called from prisma/seed.ts). Idempotent: skipped if demo quotes exist.
// Every price comes from the engine through the normal services — nothing here is hard-coded money.
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createQuote, finalizeQuote, saveVersion, shareQuote } from "../server/quotes";
import { seedCatalog } from "../server/catalog";

export async function createDemoQuotes(sales: Pick<User, "id" | "role" | "name">) {
  await seedCatalog(db);
  if (await db.quote3D.count({ where: { erpInquiryId: { startsWith: "DEMO-" } } })) return [];
  const actor = { type: "SALES" as const, user: sales };
  const out: { code: string; status: string; link?: string }[] = [];

  // 1 · Draft, plain 3 kW base package (English).
  const a = await createQuote({ customerName: "Sourav Mondal", customerMobile: "9830000001", requestedKw: 3, erpInquiryId: "DEMO-1001", language: "en" }, actor);
  out.push({ code: a.code, status: "DRAFT" });

  // 2 · Shared, made with the Bengali questionnaire (tin roof → tin rail structure + walkway).
  const b = await createQuote({ customerName: "মিতালী দাস", customerMobile: "9830000002", erpInquiryId: "DEMO-1002", language: "bn",
    answers: { monthlyUnits: 240, roofType: "TIN_SHED", floors: 1, roofAccess: "STAIRS", shadeOrTank: false, walkway: "YES", phase: 1, budget: "GOOD" } }, actor);
  const bs = await shareQuote(b.id, actor);
  out.push({ code: b.code, status: "SHARED", link: bs.link });

  // 3 · Customer edited: 5 kW, customer upgraded the panels and added a floor.
  const c = await createQuote({ customerName: "Arindam Chatterjee", customerMobile: "9830000003", requestedKw: 5, erpInquiryId: "DEMO-1003", language: "bn" }, actor);
  const cs = await shareQuote(c.id, actor);
  await saveVersion(c.id, { requestedKw: 5, floors: 2, choices: { panels: "waaree620" }, inverterMode: "AUTO" }, { type: "CUSTOMER" });
  out.push({ code: c.code, status: "CUSTOMER_EDITED", link: cs.link });

  // 4 · Finalized: 4 kW on RCC with a water tank → high-rise structure, small discount with a reason.
  const d = await createQuote({ customerName: "Rina Saha", customerMobile: "9830000004", erpInquiryId: "DEMO-1004", language: "en",
    answers: { monthlyUnits: 420, roofType: "RCC", floors: 2, roofAccess: "STAIRS", shadeOrTank: true, walkway: "NO", phase: 1, budget: "BETTER" } }, actor);
  await shareQuote(d.id, actor);
  const dv = await db.quote3DVersion.findFirstOrThrow({ where: { quoteId: d.id }, orderBy: { versionNo: "desc" } });
  await saveVersion(d.id, dv.selection, actor, { discount: { amount: 2000, reason: "Festive offer (demo)" }, note: "Discount agreed on call" });
  await finalizeQuote(d.id, { type: "CUSTOMER" });
  out.push({ code: d.code, status: "FINALIZED" });

  // 5 · Fixed kit (Reliance 3.6 kW) draft.
  const e = await createQuote({ customerName: "Kakoli Pal", customerMobile: "9830000005", erpInquiryId: "DEMO-1005", packageKey: "reliance-kit-3.6", requestedKw: 3.6, language: "bn" }, actor);
  out.push({ code: e.code, status: "DRAFT" });
  return out;
}
