import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";

export const runtime = "nodejs";

/** A design is a few kB to a few hundred kB; anything far bigger is not a design. */
const MAX_BYTES = 4 * 1024 * 1024;
const body = z.object({ design: z.record(z.string(), z.unknown()), at: z.number().int().positive() });

/** Design Studio autosave: keeps the design being drawn, so a reload or a closed tab loses nothing. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!["ADMIN", "DESIGN_HEAD", "DESIGNER"].includes(user.role)) return NextResponse.json({ error: "Only designers can edit designs" }, { status: 403 });
  // only from the portal's own pages
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin && origin !== process.env.APP_URL?.replace(/\/$/, "")) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return NextResponse.json({ error: "JSON only" }, { status: 415 });
  const { id } = await params;
  if (!(await canAccessProject(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "Design too large" }, { status: 413 });
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }
  const parsed = body.safeParse(raw);
  if (!parsed.success || parsed.data.design.version !== 2) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const project = await db.project.findUnique({ where: { id }, select: { status: true, designDraftAt: true } });
  if (!project) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (project.status === "APPROVED") return NextResponse.json({ error: "This project is approved" }, { status: 409 });
  // a late request never overwrites a newer save (two tabs, or a slow network)
  const at = new Date(Math.min(parsed.data.at, Date.now() + 60_000));
  if (project.designDraftAt && project.designDraftAt > at) return NextResponse.json({ ok: true, stale: true, savedAt: project.designDraftAt.toISOString() });
  await db.project.update({ where: { id }, data: { designDraft: parsed.data.design as Prisma.InputJsonValue, designDraftAt: at } });
  return NextResponse.json({ ok: true, savedAt: at.toISOString() });
}
