// 3D model (.glb) of a structure design, for the configurator's 3D view (customers and staff). Only .glb files are
// served here, and only as a model; the engineering files (.BEN, drawings) stay behind /api/cq/structure-files.
// Only for a signed-in team member or a customer who verified a quotation link (not for anyone on the internet).
import { z } from "zod";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { fail, handleError } from "@/modules/configurator-quote/server/http";
import { getTeamUser } from "@/lib/auth/session";
import { hasAnyQuoteSession } from "@/modules/configurator-quote/server/customer-auth";
import { ipOf, overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

const q = z.object({ design: z.string().regex(/^[a-z0-9_.-]{1,80}$/i) });

export async function GET(req: Request) {
  const p = q.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return fail(400, "Bad design key");
  if (overLimit(`sm:${ipOf(req)}`, 120, 60_000)) return fail(429, "Too many requests");
  if (!(await getTeamUser()) && !(await hasAnyQuoteSession())) return fail(401, "Please open your quotation link first.");
  const rule = await db.configuratorRule.findUnique({ where: { type_key: { type: "STRUCTURE_DESIGN", key: p.data.design } } });
  if (!rule?.active) return fail(404, "Not found");
  const data = rule.data as { files?: { name: string; key: string }[]; libraryId?: string } | null;
  const files = (data?.files ?? []).filter((f) => /\.glb$/i.test(f.name));
  // A design linked to a Library structure shows that structure's model.
  const tpl = data?.libraryId ? await db.structureTemplate.findUnique({ where: { id: data.libraryId }, select: { modelKey: true, active: true } }) : null;
  const f = tpl?.active ? { key: tpl.modelKey } : data?.libraryId ? undefined : files[files.length - 1];
  if (!f) return fail(404, "No 3D model");
  try {
    const body = await storage().get(f.key);
    return new Response(new Uint8Array(body), {
      headers: { "content-type": "model/gltf-binary", "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" },
    });
  } catch (e) { return handleError(e); }
}
