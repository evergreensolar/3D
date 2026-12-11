// Files of a structure design (the .BEN analysis file, drawings).
// GET ?design=…&key=… download (any staff member with the module) · POST ?design=…&name=… upload, raw body
// (price editors) · DELETE ?design=…&key=… remove (price editors).
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";
import { attachDesignFile, DESIGN_FILE_MAX, removeDesignFile } from "@/modules/configurator-quote/server/admin";
import { fail, handleError, json, requireModuleUser } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

async function designFile(design: string, key: string) {
  const rule = await db.configuratorRule.findUnique({ where: { type_key: { type: "STRUCTURE_DESIGN", key: design } } });
  return ((rule?.data as { files?: { name: string; key: string }[] } | null)?.files ?? []).find((f) => f.key === key) ?? null;
}

export async function GET(req: Request) {
  const u = await requireModuleUser(req);
  if (u instanceof Response) return u;
  if (u.channelPartner) return fail(403, "Engineering files are for the company team");
  const sp = new URL(req.url).searchParams;
  const f = await designFile(sp.get("design") ?? "", sp.get("key") ?? "");
  if (!f) return fail(404, "File not found");
  try {
    const body = await storage().get(f.key);
    const ascii = f.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    return new Response(new Uint8Array(body), {
      headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${ascii}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
    });
  } catch (e) { return handleError(e); }
}

async function editor(req: Request) {
  const u = await requireModuleUser(req);
  if (u instanceof Response) return u;
  if (!canEditPrices(await getSettings(), u.role)) return fail(403, "Only price editors can change structure designs");
  return u;
}

export async function POST(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const sp = new URL(req.url).searchParams;
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > DESIGN_FILE_MAX) return fail(413, "File too large (max 25 MB)");
  try {
    const body = Buffer.from(await req.arrayBuffer());
    const r = await attachDesignFile(sp.get("design") ?? "", sp.get("name") ?? "design.ben", body);
    return r.ok ? json(r) : fail(400, r.error);
  } catch (e) { return handleError(e); }
}

export async function DELETE(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const sp = new URL(req.url).searchParams;
  const r = await removeDesignFile(sp.get("design") ?? "", sp.get("key") ?? "");
  return r.ok ? json(r) : fail(400, r.error);
}
