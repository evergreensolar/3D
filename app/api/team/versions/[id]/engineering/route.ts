import { isStorageUnavailable } from "@/lib/storage/errors";
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessVersion } from "@/lib/scope";
import { engineeringSchema } from "@/lib/engineering/schema";
import { logEvent } from "@/lib/projects";
import { rebuildReport, syncSystemSize } from "@/lib/processing/server";
import { versionGroups, versionStringShade } from "@/lib/engineering/store";
import { panelSizeMatch } from "@/lib/engineering/calc";
import { RATING_RULES } from "@/lib/engineering/ratings";
import { healShadeLoss } from "@/lib/processing/shade-heal";
import { env } from "@/lib/env";

export const runtime = "nodejs";

const STORAGE_DOWN = "The file storage is not answering, so the design was not saved. Please try again in a minute.";

/** Saves the electrical design of a version (module, inverter, strings, cable runs) and rebuilds its PDF. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (user.role === "SALES") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await params;
  if (!(await canAccessVersion(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const p = engineeringSchema.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid design" }, { status: 400 });
  // an estimate from before shade counted for whole strings gets that first (never on an approved version)
  await healShadeLoss(id).catch((e) => console.error("[shade]", e));
  const v = await db.designVersion.findUnique({ where: { id }, select: { energyEstimate: true, id: true, projectId: true, number: true, lockedAt: true, status: true, panelsKey: true, engineering: true, project: { select: { northOffsetDeg: true, latitude: true, longitude: true } } } });
  if (!v) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const found = await versionGroups(v.project, v).catch((e) => { if (isStorageUnavailable(e)) return null; throw e; });
  if (!found) return NextResponse.json({ error: STORAGE_DOWN }, { status: 503 });
  const { panelSize } = found;
  const fit = panelSizeMatch(p.data.module, panelSize);
  if (!fit.ok && panelSize) {
    return NextResponse.json({ error: `The panels in the 3D model are ${panelSize.longMm} × ${panelSize.shortMm} mm but ${p.data.module.make} ${p.data.module.model} is ${Math.max(p.data.module.lengthMm, p.data.module.widthMm)} × ${Math.min(p.data.module.lengthMm, p.data.module.widthMm)} mm. Pick a module of the model's size, or resize the panels and upload / design again.` }, { status: 409 });
  }
  if (v.lockedAt) return NextResponse.json({ error: "This version is approved and locked. Upload or design a new version to change it." }, { status: 409 });
  const stringShade = await versionStringShade(v.project, v, p.data).catch((e) => (isStorageUnavailable(e) ? undefined : null));
  if (stringShade === undefined) return NextResponse.json({ error: STORAGE_DOWN }, { status: 503 });
  const design = { ...p.data, ratingRules: RATING_RULES, stringShade, savedAt: new Date().toISOString(), savedBy: user.name };
  await db.designVersion.update({ where: { id }, data: { engineering: design as unknown as Prisma.InputJsonValue } });
  // the design's module is the project's panel; the system size is its Wp × the panels (lib/engineering/size.ts),
  // set before the PDF is rebuilt so the PDF, the pages and the messages show one size
  await db.project.update({ where: { id: v.projectId }, data: { panelMake: design.module.make, panelModel: design.module.model, panelWattage: Math.round(design.module.wp) } });
  await syncSystemSize(v.projectId).catch((e) => console.error("[size] after the electrical design was saved", e));
  await logEvent(v.projectId, "engineering.saved", `user:${user.id}`, { version: v.number, inverter: `${design.inverter.make} ${design.inverter.model}` });
  let report = false;
  if (v.status === "READY") report = await rebuildReport(id).then(() => true).catch(() => false);
  // A revised version for a customer who already has the link: it reaches them now that it is complete.
  if (!v.engineering && v.number > 1 && v.status === "READY") {
    const project = await db.project.findUnique({ where: { id: v.projectId } });
    if (project?.sentToCustomerAt) {
      const { dispatch } = await import("@/lib/notify");
      const { templates } = await import("@/lib/notify/templates");
      await dispatch({
        projectId: project.id, template: "new_version", channels: ["WHATSAPP", ...(project.customerEmail ? (["EMAIL"] as const) : [])],
        rendered: templates.newVersion(project, { projectCode: project.code, version: v.number, link: `${env.appUrl}/p/${project.shareToken}` }),
        to: { mobile: project.customerMobile, email: project.customerEmail },
      }).catch(() => null);
    }
  }
  return NextResponse.json({ ok: true, report });
}
