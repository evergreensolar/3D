import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { storage } from "@/lib/storage";
import { claimVersion } from "@/lib/processing/server";

/** Browser processing, still working: keeps the claim fresh so another tab does not take it over as "stale". */
export async function PATCH(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const r = await db.designVersion.updateMany({ where: { id, status: "PROCESSING" }, data: { processingStartedAt: new Date() } });
  return NextResponse.json({ ok: r.count === 1 });
}

/** Browser processing, step 1: claim the version and get what the processor needs. */
export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!(await claimVersion(id))) return NextResponse.json({ claimed: false });
  const v = await db.designVersion.findUnique({ where: { id }, include: { project: true } });
  if (!v) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({
    claimed: true,
    input: {
      modelUrl: await storage().getUrl(v.originalKey, { expiresInSec: 1800 }),
      format: v.originalFormat,
      lat: v.project.latitude,
      lng: v.project.longitude,
      northOffsetDeg: v.project.northOffsetDeg,
      tags: (v.panelTags as { panels?: unknown[] } | null)?.panels ?? null,
      defaultWp: v.project.panelWattage,
    },
  });
}
