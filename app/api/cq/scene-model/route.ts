// Models for the configurator's 3D scene that admins upload (today: "person", the 5′10″ human walking under the
// structure). GET is public (a model only, no quote data); POST / DELETE are for price editors, same origin.
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";
import { fail, handleError, json, requireModuleUser } from "@/modules/configurator-quote/server/http";
import { invalidateCatalog } from "@/modules/configurator-quote/server/catalog";
import { ipOf, overLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";

const NAMES = ["person"] as const;
const q = z.object({ name: z.enum(NAMES) });
const MAX = 25 * 1024 * 1024;
const GLB_MAGIC = 0x46546c67; // "glTF"

async function entry(name: string) {
  return db.configuratorRule.findUnique({ where: { type_key: { type: "SCENE_MODEL", key: name } } });
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const p = q.safeParse({ name: sp.get("name") });
  if (!p.success) return fail(400, "Unknown model");
  if (overLimit(`scm:${ipOf(req)}`, 120, 60_000)) return fail(429, "Too many requests");
  const r = await entry(p.data.name);
  const f = r?.active ? (r.data as { key?: string; name?: string; size?: number; uploadedAt?: string; turn?: number; use?: boolean }) : null;
  // ?info=1: whether a model is uploaded, its file name, size and date (for the admin page)
  if (sp.get("info") === "1") return json(f?.key ? { uploaded: true, name: f.name, size: f.size, uploadedAt: f.uploadedAt, turn: f.turn ?? 0, use: f.use === true } : { uploaded: false });
  if (!f?.key) return fail(404, "No model uploaded");
  try {
    const body = await storage().get(f.key);
    return new Response(new Uint8Array(body), { headers: { "content-type": "model/gltf-binary", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
  } catch (e) { return handleError(e); }
}

async function editor(req: Request) {
  const u = await requireModuleUser(req);
  if (u instanceof Response) return u;
  // cross-site requests are already refused by requireModuleUser (Origin against the forwarded host)
  if (!canEditPrices(await getSettings(), u.role)) return fail(403, "Only price editors can change scene models");
  return u;
}

export async function POST(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const p = q.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return fail(400, "Unknown model");
  if (Number(req.headers.get("content-length") ?? 0) > MAX) return fail(413, "File too large (max 25 MB)");
  try {
    const body = Buffer.from(await req.arrayBuffer());
    if (body.length < 12 || body.length > MAX || body.readUInt32LE(0) !== GLB_MAGIC) return fail(400, "Upload a .glb file");
    const key = `configurator/scene/${p.data.name}/${Date.now()}.glb`;
    await storage().put(key, body, { contentType: "model/gltf-binary", downloadName: `${p.data.name}.glb` });
    const old = await entry(p.data.name);
    // a new upload is shown in 3D at once (use: true); "Show the drawn person" turns it off again
    const data = { key, name: `${p.data.name}.glb`, size: body.length, uploadedAt: new Date().toISOString(), use: true } as Prisma.InputJsonValue;
    await db.configuratorRule.upsert({ where: { type_key: { type: "SCENE_MODEL", key: p.data.name } }, create: { type: "SCENE_MODEL", key: p.data.name, sort: 0, data }, update: { data, active: true } });
    invalidateCatalog(); // scene models are part of the cached catalogue
    const oldKey = (old?.data as { key?: string } | null)?.key;
    if (oldKey) await storage().delete(oldKey).catch(() => {});
    return json({ ok: true });
  } catch (e) { return handleError(e); }
}

/** Which way the uploaded model faces (?turn=0|90|180|270), and whether 3D shows it or the drawn person (?use=1|0). */
export async function PATCH(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const p = q.extend({
    turn: z.coerce.number().int().refine((n) => [0, 90, 180, 270].includes(n)).optional(),
    use: z.enum(["0", "1"]).optional(),
  }).refine((v) => v.turn !== undefined || v.use !== undefined).safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return fail(400, "Turn must be 0, 90, 180 or 270; use must be 0 or 1");
  const r = await entry(p.data.name);
  if (!r) return fail(404, "No model uploaded");
  const patch = { ...(p.data.turn !== undefined ? { turn: p.data.turn } : {}), ...(p.data.use !== undefined ? { use: p.data.use === "1" } : {}) };
  await db.configuratorRule.update({ where: { id: r.id }, data: { data: { ...(r.data as Record<string, unknown>), ...patch } as Prisma.InputJsonValue } });
  invalidateCatalog();
  return json({ ok: true });
}

export async function DELETE(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const p = q.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return fail(400, "Unknown model");
  if (overLimit(`scm:${ipOf(req)}`, 120, 60_000)) return fail(429, "Too many requests");
  const r = await entry(p.data.name);
  if (r) {
    await db.configuratorRule.delete({ where: { id: r.id } });
    invalidateCatalog();
    const k = (r.data as { key?: string }).key;
    if (k) await storage().delete(k).catch(() => {});
  }
  return json({ ok: true });
}
