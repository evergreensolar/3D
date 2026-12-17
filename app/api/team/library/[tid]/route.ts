import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { storage } from "@/lib/storage";
import type { Prisma } from "@prisma/client";
import { assembleUpload } from "@/lib/chunked-upload";
import { sniffModelFormat } from "@/lib/upload";
import { invalidateCatalog } from "@/modules/configurator-quote/server/catalog";

export const runtime = "nodejs";
const num = z.number().finite();
const bomSchema = z.object({
  rev: z.literal(1), heightFrontM: num, heightRearM: num, tiltDeg: num, legs: z.number().int().min(0).max(5000),
  items: z.array(z.object({ kind: z.enum(["leg", "purlin", "rafter", "brace", "plate", "fixing"]), count: z.number().int().min(1).max(100000), lengthM: num, sectionMm: z.tuple([num, num]) })).max(400),
  totalM: z.record(z.string().max(12), num),
});

/** Admin: rename, change module Wp, hide/show a template, or set its picture (a PNG made from the 3D preview). */
export async function PATCH(req: Request, { params }: { params: Promise<{ tid: string }> }) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const p = z.object({
    name: z.string().trim().min(2).max(120).optional(), wp: z.number().int().min(50).max(1000).optional(), active: z.boolean().optional(),
    thumb: z.string().startsWith("data:image/png;base64,").max(4_000_000).optional(),
    // a cleaned model (unwanted parts removed in the preview) that replaces the stored one
    uploadId: z.string().optional(), chunks: z.number().int().min(1).max(160).optional(),
    meta: z.object({
      panelCount: z.number().int().min(1).max(500), w: num, d: num, h: num, cx: num, cz: num, minY: num,
      modules: z.array(z.object({ x: num, z: num, w: num, d: num })).max(500),
      panelPaths: z.array(z.string().regex(/^\d+(\.\d+)*$/)).max(500),
      bom: bomSchema.optional(),
    }).optional(),
    // the steel bill of materials alone (worked out in the browser for structures uploaded before it existed)
    bom: bomSchema.optional(),
  }).strict().safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  const { thumb, uploadId, chunks, meta, bom, ...data } = p.data;
  const id = (await params).tid;
  if (bom) {
    const t = await db.structureTemplate.findUnique({ where: { id }, select: { meta: true } });
    if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
    await db.structureTemplate.update({ where: { id }, data: { meta: { ...(t.meta as object), bom } as Prisma.InputJsonValue } });
    invalidateCatalog();
    return NextResponse.json({ ok: true });
  }
  if (uploadId) {
    if (!chunks || !meta) return NextResponse.json({ error: "Invalid" }, { status: 400 });
    const t = await db.structureTemplate.findUnique({ where: { id } });
    if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const glb = await assembleUpload(uploadId, chunks).catch((e) => e as Error);
    if (glb instanceof Error) return NextResponse.json({ error: glb.message }, { status: 400 });
    if (sniffModelFormat(glb) !== "GLB") return NextResponse.json({ error: "Not a .glb model" }, { status: 400 });
    const stamp = Date.now();
    const modelKey = `library/${id}/model-${stamp}.glb`;
    await storage().put(modelKey, glb, { contentType: "model/gltf-binary" });
    let thumbKey = t.thumbKey;
    if (thumb) {
      const png = Buffer.from(thumb.slice(thumb.indexOf(",") + 1), "base64");
      if (png.length >= 8 && png.readUInt32BE(0) === 0x89504e47) { thumbKey = `library/${id}/thumb-${stamp}.png`; await storage().put(thumbKey, png, { contentType: "image/png" }); }
    }
    await db.structureTemplate.update({ where: { id }, data: { modelKey, thumbKey, meta: meta as Prisma.InputJsonValue, panelCount: meta.panelCount } });
    await storage().delete(t.modelKey).catch(() => {});
    invalidateCatalog();
    return NextResponse.json({ ok: true });
  }
  if (thumb) {
    const png = Buffer.from(thumb.slice(thumb.indexOf(",") + 1), "base64");
    if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return NextResponse.json({ error: "Not a PNG picture" }, { status: 400 });
    const t = await db.structureTemplate.findUnique({ where: { id }, select: { id: true } });
    if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const thumbKey = `library/${id}/thumb-${Date.now()}.png`;
    await storage().put(thumbKey, png, { contentType: "image/png" });
    await db.structureTemplate.update({ where: { id }, data: { ...data, thumbKey } });
    invalidateCatalog();
    return NextResponse.json({ ok: true });
  }
  await db.structureTemplate.update({ where: { id }, data });
  invalidateCatalog(); // a quotation structure design takes its name, panels and on/off from here
  return NextResponse.json({ ok: true });
}

/**
 * Admin: delete a structure uploaded by mistake. One that is placed in a saved Design Studio drawing is only
 * deleted with ?force=1 (the page asks first; those drawings then show without it). Quotation designs linked
 * to it are switched off.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ tid: string }> }) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN" && user?.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const id = (await params).tid;
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return NextResponse.json({ error: "Invalid" }, { status: 400 });
  const t = await db.structureTemplate.findUnique({ where: { id } });
  if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Saved Design Studio drawings that place this structure. The database searches the stored JSON text, so the
  // drawings are not read into the app. The id is letters and digits only (checked above), so LIKE needs no escaping;
  // the column is case-sensitive (utf8mb4_bin), the same as the old text search.
  const [{ n: used }] = await db.$queryRaw<{ n: bigint | number }[]>`SELECT COUNT(*) AS n FROM \`DesignVersion\` WHERE \`designJson\` LIKE CONCAT('%', ${id}, '%')`;
  const n = Number(used);
  if (n > 0 && new URL(req.url).searchParams.get("force") !== "1") {
    return NextResponse.json({ used: n, error: `“${t.name}” is placed in ${n} saved design${n === 1 ? "" : "s"}.` }, { status: 409 });
  }
  const rules = await db.configuratorRule.findMany({ where: { type: "STRUCTURE_DESIGN" } });
  for (const r of rules) if ((r.data as { libraryId?: string } | null)?.libraryId === id) await db.configuratorRule.update({ where: { id: r.id }, data: { active: false } });
  await db.structureTemplate.delete({ where: { id } });
  invalidateCatalog(); // linked quotation designs are now unavailable
  await storage().delete(t.modelKey).catch(() => {});
  if (t.thumbKey) await storage().delete(t.thumbKey).catch(() => {});
  return NextResponse.json({ ok: true });
}
