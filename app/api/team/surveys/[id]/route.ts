// Team actions on a survey from the ERP:
//   start   → create the project from the survey (customer, address, location) and take it into design
//   link    → attach the survey to an existing project (by code)
//   cancel  → stop it (admins / design heads)
//   retry   → download failed files again
//   notify  → SMS the site engineer about missing photos
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessProject, teamIds } from "@/lib/scope";
import { logEvent, newShareToken, nextProjectCode } from "@/lib/projects";
import { kick, notifyEngineer, setSurveyStatus } from "@/lib/erp/service";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), designerId: z.string().max(40).optional() }),
  z.object({ action: z.literal("link"), projectCode: z.string().trim().min(3).max(40) }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("notify") }),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const b = parsed.data;
  const s = await db.surveyRequest.findUnique({ where: { id: (await params).id } });
  if (!s) return NextResponse.json({ error: "Survey not found" }, { status: 404 });
  const closed = ["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status);
  const by = `user:${user.id}`;

  if (b.action === "start" || b.action === "link") {
    if (user.role === "SALES") return NextResponse.json({ error: "Only designers can take a survey into design" }, { status: 403 });
    if (closed) return NextResponse.json({ error: "This survey is closed" }, { status: 409 });
    if (s.projectId) return NextResponse.json({ error: "This survey already has a project", projectId: s.projectId }, { status: 409 });
    let projectId: string;
    if (b.action === "link") {
      const p = await db.project.findUnique({ where: { code: b.projectCode.toUpperCase() }, include: { surveys: { select: { code: true } } } });
      if (!p || !(await canAccessProject(user, p.id))) return NextResponse.json({ error: "No project with that code in your projects" }, { status: 404 });
      if (p.surveys.length) return NextResponse.json({ error: `That project already belongs to survey ${p.surveys[0].code}` }, { status: 409 });
      projectId = p.id;
    } else {
      const team = await teamIds(user);
      const designerId = b.designerId || (user.role === "DESIGNER" ? user.id : null);
      if (designerId && team && !team.includes(designerId)) return NextResponse.json({ error: "You can only assign designers in your team" }, { status: 403 });
      const pl = s.payload as { customer?: { email?: string | null } };
      for (let attempt = 0; ; attempt++) {
        try {
          const p = await db.project.create({
            data: {
              code: await nextProjectCode(), customerName: s.customerName, customerMobile: s.customerMobile, customerEmail: pl.customer?.email ?? null,
              address: s.address, latitude: s.latitude, longitude: s.longitude, northOffsetDeg: 0,
              shareToken: newShareToken(), designerId: designerId ?? user.id, createdById: user.id,
            },
          });
          projectId = p.id;
          break;
        } catch (e) {
          if ((e as { code?: string }).code === "P2002" && attempt < 3) continue;
          throw e;
        }
      }
      await logEvent(projectId, "project.created", by, { fromSurvey: s.code });
    }
    const p = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { status: true, code: true } });
    const { statusFromProject } = await import("@/lib/erp/status");
    await setSurveyStatus(s.id, statusFromProject(p.status), by, `Project ${p.code}`, { project: { connect: { id: projectId } } });
    return NextResponse.json({ ok: true, projectId });
  }

  if (b.action === "cancel") {
    if (user.role !== "ADMIN" && user.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only admins and design heads can cancel a survey" }, { status: 403 });
    if (closed) return NextResponse.json({ error: "This survey is closed" }, { status: 409 });
    await setSurveyStatus(s.id, "CANCELLED", by, b.reason, { cancelledReason: b.reason ?? null });
    return NextResponse.json({ ok: true });
  }

  if (b.action === "retry") {
    const n = await db.surveyFile.updateMany({ where: { surveyId: s.id, status: "FAILED", sourceUrl: { not: null } }, data: { status: "PENDING", attempts: 0, error: null } });
    if (n.count) { await db.job.create({ data: { type: "survey_files", payload: { surveyId: s.id }, maxAttempts: 6 } }); kick(); }
    return NextResponse.json({ ok: true, retried: n.count });
  }

  const r = await notifyEngineer(s.id);
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 400 });
}
