import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { roofFixes, saveRoofFixes } from "@/lib/shade-area-types";
import { sameOrigin } from "@/modules/configurator-quote/server/http";

export const runtime = "nodejs";

const body = z.object({ roofs: roofFixes });

/** The team's word on what the roofs of this version are (RCC roof / tin shed); also for an approved one, which itself stays unchanged. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (user.role === "SALES") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid roof types" }, { status: 400 });
  const v = await db.designVersion.findUnique({ where: { id }, select: { id: true, projectId: true, number: true, status: true } });
  if (!v) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (v.status !== "READY") return NextResponse.json({ error: "This version is still being processed" }, { status: 409 });
  await saveRoofFixes(v, parsed.data.roofs, user.id);
  return NextResponse.json({ ok: true, roofs: parsed.data.roofs });
}
