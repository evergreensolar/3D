import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { storage } from "@/lib/storage";

/** Admin: rename, change module Wp, hide/show a template, or set its picture (a PNG made from the 3D preview). */
export async function PATCH(req: Request, { params }: { params: Promise<{ tid: string }> }) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const p = z.object({
    name: z.string().trim().min(2).max(120).optional(), wp: z.number().int().min(50).max(1000).optional(), active: z.boolean().optional(),
    thumb: z.string().startsWith("data:image/png;base64,").max(4_000_000).optional(),
  }).strict().safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  const { thumb, ...data } = p.data;
  const id = (await params).tid;
  if (thumb) {
    const png = Buffer.from(thumb.slice(thumb.indexOf(",") + 1), "base64");
    if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return NextResponse.json({ error: "Not a PNG picture" }, { status: 400 });
    const t = await db.structureTemplate.findUnique({ where: { id }, select: { id: true } });
    if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const thumbKey = `library/${id}/thumb-${Date.now()}.png`;
    await storage().put(thumbKey, png, { contentType: "image/png" });
    await db.structureTemplate.update({ where: { id }, data: { ...data, thumbKey } });
    return NextResponse.json({ ok: true });
  }
  await db.structureTemplate.update({ where: { id }, data });
  return NextResponse.json({ ok: true });
}
