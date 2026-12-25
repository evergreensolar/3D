// Admin API for the 3D quotation catalogue: GET list · POST upsert · DELETE deactivate, plus
// settings, CSV export (GET ?format=csv) and CSV import (POST ?format=csv, text/csv body).
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canEditPrices, getSettings, saveSettings } from "@/modules/configurator-quote/server/settings";
import { bulk, exportCsv, importCsv, list, upsert } from "@/modules/configurator-quote/server/admin";
import { fail, handleError, json, readJson, sameOrigin } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ entity: string }> };

async function editor(req: Request) {
  if (req.method !== "GET" && !sameOrigin(req)) return fail(403, "Cross-site request blocked");
  const user = await getTeamUser();
  if (!user) return fail(401, "Not signed in");
  if (!canEditPrices(await getSettings(), user.role)) return fail(403, "Only price editors can change the 3D quotation catalogue");
  return user;
}

export async function GET(req: Request, ctx: Ctx) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const { entity } = await ctx.params;
  if (entity === "settings") {
    // ?login=1: how customers sign in right now (the settings tab's switch)
    if (new URL(req.url).searchParams.get("login") === "1") {
      const { customerLoginMode, otpProviderConnected } = await import("@/modules/configurator-quote/server/customer-auth");
      const s = await getSettings();
      await (await import("@/lib/notify/otp")).channelsReady();
      return json({ setting: s.customerLogin ?? "AUTO", now: customerLoginMode(s), provider: otpProviderConnected() });
    }
    return json(await getSettings());
  }
  if (entity === "catalog") { // the priced catalogue, so the price screens can show exactly what a customer would see
    const { loadCatalog } = await import("@/modules/configurator-quote/server/catalog");
    return json(await loadCatalog({ fresh: true })); // the editor always shows what is saved, not the cached copy
  }
  if (entity === "cp") {
    const { getCpPlan, cpPreview } = await import("@/modules/configurator-quote/server/cp");
    const { loadCatalog } = await import("@/modules/configurator-quote/server/catalog");
    return json({ plan: await getCpPlan(), preview: cpPreview(await loadCatalog({ fresh: true })) });
  }
  if (new URL(req.url).searchParams.get("format") === "csv" && (entity === "packages" || entity === "options")) {
    return new Response(await exportCsv(entity), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="3d-quote-${entity}.csv"` } });
  }
  const rows = await list(entity);
  return rows ? json({ items: rows }) : fail(404, "Unknown entity");
}

export async function POST(req: Request, ctx: Ctx) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const { entity } = await ctx.params;
  try {
    if (new URL(req.url).searchParams.get("format") === "csv") {
      if (entity !== "packages" && entity !== "options") return fail(400, "CSV import is for packages and options");
      const text = await req.text();
      if (text.length > 2_000_000) return fail(413, "File too large");
      return json(await importCsv(entity, text));
    }
    if (entity === "library-sync") {
      // panels and inverters from the Design Portal Library (Equipment); admin prices are kept
      const { syncFromLibrary } = await import("@/modules/configurator-quote/server/library-sync");
      const r = await syncFromLibrary();
      return r.ok ? json(r) : fail(400, r.error);
    }
    const body = await readJson(req, 256 * 1024);
    if (new URL(req.url).searchParams.get("bulk") === "1") {
      const r = await bulk(entity, body);
      return r.ok ? json(r) : fail(400, r.error);
    }
    if (entity === "cp") {
      const { saveCpPlan } = await import("@/modules/configurator-quote/server/cp");
      return json({ ok: true, plan: await saveCpPlan(body) });
    }
    if (entity === "settings") {
      const r = await saveSettings(body);
      return r.ok ? json(r) : fail(400, r.error);
    }
    const r = await upsert(entity, body);
    return r.ok ? json(r) : fail(400, r.error);
  } catch (e) { return handleError(e); }
}

/** Deactivates (never deletes: old quote versions keep their own snapshot anyway). */
export async function DELETE(req: Request, ctx: Ctx) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const { entity } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const k = sp.get("key") ?? "";
  const data = { active: false };
  switch (entity) {
    case "packages": await db.configuratorPackage.updateMany({ where: { key: k }, data }); break;
    case "slots": await db.configuratorSlot.updateMany({ where: { key: k }, data }); break;
    case "options": await db.configuratorOption.updateMany({ where: { key: k, slotKey: sp.get("slotKey") ?? "" }, data }); break;
    case "rules": await db.configuratorRule.updateMany({ where: { key: k, type: sp.get("type") ?? "" }, data }); break;
    case "brands": await db.configuratorBrand.updateMany({ where: { key: k }, data }); break;
    default: return fail(404, "Unknown entity");
  }
  const { invalidateCatalog } = await import("@/modules/configurator-quote/server/catalog");
  invalidateCatalog();
  return json({ ok: true });
}
