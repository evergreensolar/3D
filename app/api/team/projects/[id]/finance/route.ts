import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { financeSchema } from "@/lib/finance/schema";
import { logEvent } from "@/lib/projects";
import { rebuildReport } from "@/lib/processing/server";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";

export const runtime = "nodejs";

/** Saves the tariff and consumption of a project (bill savings) and rebuilds the PDF. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessProject(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const p = financeSchema.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid figures" }, { status: 400 });
  // the battery replacement cost is a price: only a price editor (settings.priceEditorRoles, default ADMIN) sets it;
  // anyone else's value is ignored and the saved one is kept
  const data = { ...p.data };
  if (!canEditPrices(await getSettings(), user.role)) {
    const prev = await db.project.findUnique({ where: { id }, select: { finance: true } });
    const kept = (prev?.finance as { batteryReplaceCost?: number | null } | null)?.batteryReplaceCost;
    delete data.batteryReplaceCost;
    if (kept !== undefined) data.batteryReplaceCost = kept;
  }
  await db.project.update({ where: { id }, data: { finance: data as unknown as Prisma.InputJsonValue } });
  await logEvent(id, "finance.saved", `user:${user.id}`, { tariff: p.data.tariff, monthlyUnits: p.data.monthlyUnits ?? null });
  const v = await db.designVersion.findFirst({ where: { projectId: id, status: "READY" }, orderBy: { number: "desc" }, select: { id: true, lockedAt: true } });
  let report = false;
  if (v && !v.lockedAt) report = await rebuildReport(v.id).then(() => true).catch(() => false);
  return NextResponse.json({ ok: true, report });
}
