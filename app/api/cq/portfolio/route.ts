// Portfolio photos for the quotation PDF. GET (module users): the list, or ?id= one picture. POST (price editors,
// same origin): body = a JPEG/PNG, ?caption fields in the query. PUT: caption / place / kW / order / shown.
// DELETE ?id=: remove the photo and its file.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";
import { fail, handleError, json, requireModuleUser } from "@/modules/configurator-quote/server/http";
import { imageType, listPortfolio, savePortfolio, PORTFOLIO_MAX_BYTES, PORTFOLIO_MAX_PHOTOS } from "@/modules/configurator-quote/server/portfolio";

export const runtime = "nodejs";

const id = z.string().regex(/^[a-f0-9]{16}$/);
const text = z.string().trim().max(160);
const meta = z.object({
  en: text.optional(), bn: text.optional(), place: z.string().trim().max(80).optional(),
  kw: z.coerce.number().min(0).max(10000).nullable().optional(),
});
const params = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

async function editor(req: Request) {
  const u = await requireModuleUser(req);
  if (u instanceof Response) return u;
  if (!canEditPrices(await getSettings(), u.role)) return fail(403, "Only price editors can change the portfolio photos");
  return u;
}

export async function GET(req: Request) {
  const u = await requireModuleUser(req);
  if (u instanceof Response) return u;
  try {
    const q = params(req);
    if (q.id === undefined) return json({ items: (await listPortfolio()).map(({ file: _f, ...p }) => p) });
    const p = id.safeParse(q.id);
    if (!p.success) return fail(400, "Unknown photo");
    const photo = (await listPortfolio()).find((x) => x.id === p.data);
    if (!photo) return fail(404, "Unknown photo");
    const body = await storage().get(photo.file);
    return new Response(new Uint8Array(body), { headers: { "content-type": photo.type, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
  } catch (e) { return handleError(e); }
}

/** Upload a photo: body = the picture (made smaller in the browser first). */
export async function POST(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  if (Number(req.headers.get("content-length") ?? 0) > PORTFOLIO_MAX_BYTES) return fail(413, "Photo too large (max 4 MB)");
  try {
    const m = meta.safeParse(params(req));
    if (!m.success) return fail(400, "Invalid caption");
    if ((await listPortfolio()).length >= PORTFOLIO_MAX_PHOTOS) return fail(409, `At most ${PORTFOLIO_MAX_PHOTOS} photos — remove one first`);
    const body = Buffer.from(await req.arrayBuffer());
    const kind = body.length <= PORTFOLIO_MAX_BYTES ? imageType(body) : null;
    if (!kind) return fail(400, "Upload a JPEG or PNG photo (max 4 MB)");
    const pid = randomBytes(8).toString("hex");
    const file = `configurator/portfolio/${pid}.${kind.ext}`;
    await storage().put(file, body, { contentType: kind.type, downloadName: `portfolio-${pid}.${kind.ext}` });
    const last = await db.configuratorRule.findFirst({ where: { type: "PORTFOLIO" }, orderBy: { sort: "desc" }, select: { sort: true } });
    await savePortfolio(pid, { file, type: kind.type, at: new Date().toISOString(), caption: { en: m.data.en || undefined, bn: m.data.bn || undefined }, place: m.data.place || undefined, kw: m.data.kw ?? null }, { sort: (last?.sort ?? 0) + 1 });
    return json({ ok: true, id: pid });
  } catch (e) { return handleError(e); }
}

const edit = meta.extend({ id, sort: z.coerce.number().int().min(0).max(1000).optional(), active: z.boolean().optional() }).strict();

export async function PUT(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  try {
    const p = edit.safeParse(await req.json());
    if (!p.success) return fail(400, "Invalid photo details");
    const cur = (await listPortfolio()).find((x) => x.id === p.data.id);
    if (!cur) return fail(404, "Unknown photo");
    const { id: _i, sort: _s, active: _a, ...rest } = cur;
    const caption = { ...rest.caption };
    if (p.data.en !== undefined) caption.en = p.data.en || undefined;
    if (p.data.bn !== undefined) caption.bn = p.data.bn || undefined;
    await savePortfolio(cur.id, {
      ...rest, caption,
      place: p.data.place !== undefined ? p.data.place || undefined : rest.place,
      kw: p.data.kw !== undefined ? p.data.kw : rest.kw ?? null,
    }, { sort: p.data.sort, active: p.data.active });
    return json({ ok: true });
  } catch (e) { return handleError(e); }
}

export async function DELETE(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const p = id.safeParse(params(req).id);
  if (!p.success) return fail(400, "Unknown photo");
  try {
    const cur = (await listPortfolio()).find((x) => x.id === p.data);
    if (cur) {
      await db.configuratorRule.delete({ where: { type_key: { type: "PORTFOLIO", key: cur.id } } });
      await storage().delete(cur.file).catch(() => {});
    }
    return json({ ok: true });
  } catch (e) { return handleError(e); }
}
