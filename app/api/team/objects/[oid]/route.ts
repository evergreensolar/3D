import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { OBJECT_CATEGORIES } from "@/lib/design/objects";

export const runtime = "nodejs";
const idOk = (id: string) => /^[a-z0-9]{10,40}$/i.test(id);

async function allowed(oid: string) {
  const user = await getTeamUser();
  if (!user || !idOk(oid)) return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  const o = await db.studioObject.findUnique({ where: { id: oid } });
  if (!o) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  // the design head / admin, or whoever uploaded it
  if (user.role !== "ADMIN" && user.role !== "DESIGN_HEAD" && o.createdById !== user.id) return { error: NextResponse.json({ error: "Only the design head or the uploader can change it" }, { status: 403 }) };
  return { o };
}

/** Rename / re-file an object. */
export async function PATCH(req: Request, { params }: { params: Promise<{ oid: string }> }) {
  const { oid } = await params;
  const a = await allowed(oid);
  if (a.error) return a.error;
  const p = z.object({ name: z.string().trim().min(2).max(80).optional(), category: z.enum(OBJECT_CATEGORIES).optional() }).strict().safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  await db.studioObject.update({ where: { id: oid }, data: p.data });
  return NextResponse.json({ ok: true });
}

/** Takes it out of the library. Designs that already use it keep showing it (the model file stays). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ oid: string }> }) {
  const { oid } = await params;
  const a = await allowed(oid);
  if (a.error) return a.error;
  await db.studioObject.update({ where: { id: oid }, data: { active: false } });
  return NextResponse.json({ ok: true });
}
