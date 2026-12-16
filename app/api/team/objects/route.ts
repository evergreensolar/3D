import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { assembleUpload } from "@/lib/chunked-upload";
import { storage } from "@/lib/storage";
import { sniffModelFormat } from "@/lib/upload";
import { OBJECT_CATEGORIES } from "@/lib/design/objects";

export const runtime = "nodejs";

/** Who may add to the object library: the design team. */
const canUpload = (role?: string) => role === "ADMIN" || role === "DESIGN_HEAD" || role === "DESIGNER";

/** The 3D objects designers can put in a design (models load from a fixed address that signs the file each time). */
export async function GET() {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const rows = await db.studioObject.findMany({ where: { active: true }, orderBy: [{ category: "asc" }, { name: "asc" }], take: 500 });
  return NextResponse.json({
    canUpload: canUpload(user.role),
    objects: rows.map((o) => ({
      id: o.id, name: o.name, category: o.category, size: o.size, url: `/api/team/objects/${o.id}/model`,
      canEdit: user.role === "ADMIN" || user.role === "DESIGN_HEAD" || o.createdById === user.id,
    })),
  });
}

const dim = z.number().finite().min(0.01).max(200);
const body = z.object({
  uploadId: z.string().min(8).max(64), chunks: z.number().int().min(1).max(160),
  name: z.string().trim().min(2).max(80),
  category: z.enum(OBJECT_CATEGORIES),
  size: z.tuple([dim, dim, dim]),
}).strict();

/** Design team: add a .glb model (tree, ladder, stair, walkway …) to the object library. */
export async function POST(req: Request) {
  const user = await getTeamUser();
  if (!canUpload(user?.role)) return NextResponse.json({ error: "Only the design team can add objects" }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return NextResponse.json({ error: "Send JSON" }, { status: 415 });
  const p = body.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid data" }, { status: 400 });
  const d = p.data;
  const glb = await assembleUpload(d.uploadId, d.chunks).catch((e) => e as Error);
  if (glb instanceof Error) return NextResponse.json({ error: glb.message }, { status: 400 });
  if (sniffModelFormat(glb) !== "GLB") return NextResponse.json({ error: "Upload a .glb file" }, { status: 400 });
  const o = await db.studioObject.create({ data: { name: d.name, category: d.category, size: d.size, modelKey: "", bytes: glb.length, createdById: user!.id } });
  const modelKey = `objects/${o.id}/model.glb`;
  await storage().put(modelKey, glb, { contentType: "model/gltf-binary" });
  await db.studioObject.update({ where: { id: o.id }, data: { modelKey } });
  return NextResponse.json({ ok: true, id: o.id });
}
