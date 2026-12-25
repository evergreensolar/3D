// Team actions on a survey from the ERP:
//   start   → create the project from the survey (customer, address, location) and take it into design
//   link    → attach the survey to an existing project (by code)
//   cancel  → stop it (admins / design heads)
//   retry   → download failed files again
//   notify  → SMS the site engineer about missing photos
//   ai_draft → run the AI draft now (admins / design heads; uses the AI settings' provider order)
//   push_design → send the approved design and its final files to PVERP again (admins / design heads)
//   resend_design → admins: send the FINAL_READY request's final design to PVERP again now, with the same eventId if
//                   the last design push was never delivered, else as a correction (new eventId, all files)
//   assign  → move it to another designer (admins / design heads); the project, if any, moves with it
//   assign_waiting → give every unassigned request to the designers in turn now (admins / design heads)
//   resend_status → the current request of this survey (the newest in its "replaces" chain) sends its status to the
//                   ERP again, as new deliveries (admins only; for an ERP that missed the event)
// A designer may act only on the requests assigned to them (or whose project is theirs).
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessProject, teamIds } from "@/lib/scope";
import { logEvent, newShareToken, nextProjectCode } from "@/lib/projects";
import { kick, notifyEngineer, resendCurrentStatus, resendFinalDesign, setSurveyStatus } from "@/lib/erp/service";
import { assignWaiting, moveRequest } from "@/lib/erp/assign";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), designerId: z.string().max(40).optional() }),
  z.object({ action: z.literal("link"), projectCode: z.string().trim().min(3).max(40) }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("notify") }),
  z.object({ action: z.literal("ai_draft") }),
  z.object({ action: z.literal("push_design") }),
  z.object({ action: z.literal("resend_design") }),
  z.object({ action: z.literal("assign"), designerId: z.string().min(1).max(40) }),
  z.object({ action: z.literal("assign_waiting") }),
  z.object({ action: z.literal("resend_status") }),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const b = parsed.data;
  const head = user.role === "ADMIN" || user.role === "DESIGN_HEAD";
  if (b.action === "assign_waiting") {
    if (!head) return NextResponse.json({ error: "Only admins and design heads can assign design requests" }, { status: 403 });
    return NextResponse.json({ ok: true, assigned: await assignWaiting() });
  }
  const s = await db.surveyRequest.findUnique({ where: { id: (await params).id }, include: { project: { select: { designerId: true } } } });
  if (!s) return NextResponse.json({ error: "Survey not found" }, { status: 404 });
  // a designer sees and works only on their own requests
  if (user.role === "DESIGNER" && s.assigneeId !== user.id && s.project?.designerId !== user.id) return NextResponse.json({ error: "Survey not found" }, { status: 404 });
  if (b.action === "assign") {
    if (!head) return NextResponse.json({ error: "Only admins and design heads can move a design request" }, { status: 403 });
    const r = await moveRequest(s.id, b.designerId, { id: user.id, name: user.name });
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status });
  }
  const closed = ["CANCELLED", "APPROVED", "FINAL_READY"].includes(s.status);
  const by = `user:${user.id}`;

  if (b.action === "resend_status") {
    const r = await resendCurrentStatus(s.id, user); // admins only (checked there)
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    kick();
    return NextResponse.json(r);
  }

  if (b.action === "resend_design") {
    const r = await resendFinalDesign(s.id, user); // admins only (checked there)
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    return NextResponse.json(r);
  }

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
      // the project belongs to the assigned designer, even when the design head starts it for them
      const designerId = user.role === "DESIGNER" ? user.id : (b.designerId || s.assigneeId || null);
      if (designerId && designerId !== s.assigneeId && designerId !== user.id && team && !(await db.user.count({ where: { id: designerId, active: true, role: { in: ["DESIGNER", "DESIGN_HEAD"] } } }))) return NextResponse.json({ error: "Choose an active designer" }, { status: 403 });
      let email = (s.payload as { customer?: { email?: string | null } } | null)?.customer?.email ?? null;
      if (!email && s.liveDetails) {
        // a design request's survey is in the ERP: read the customer's email from there (never stored with the survey)
        const { live } = await (await import("@/lib/erp/live")).surveyDetails(s.id);
        const e = live?.ok ? (live.raw as { customer?: { email?: unknown } } | null)?.customer?.email : null;
        if (typeof e === "string" && e.includes("@")) email = e.trim().slice(0, 200);
      }
      for (let attempt = 0; ; attempt++) {
        try {
          const p = await db.project.create({
            data: {
              code: await nextProjectCode(), customerName: s.customerName, customerMobile: s.customerMobile, customerEmail: email,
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
    const proj = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { designerId: true } });
    const owner = proj.designerId ?? s.assigneeId ?? user.id;
    // assigned to the project's designer; "worked by" keeps who did it when that was someone else (e.g. the head)
    const extra: Prisma.SurveyRequestUpdateInput = {
      project: { connect: { id: projectId } },
      ...(owner !== s.assigneeId ? { assignee: { connect: { id: owner } }, assignedAt: new Date(), assignedHow: "MANUAL" } : {}),
      ...(user.id !== owner ? { workedBy: { connect: { id: user.id } } } : {}),
    };
    const note = `Project ${p.code}${user.id !== owner ? ` · started by ${user.name} for the assigned designer` : ""}`;
    await setSurveyStatus(s.id, statusFromProject(p.status), by, note, extra);
    return NextResponse.json({ ok: true, projectId });
  }

  if (b.action === "push_design") {
    // makes the final package again (PDF, approved-design page, survey text) and sends it to PVERP
    if (user.role !== "ADMIN" && user.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only admins and design heads can send the design to PVERP" }, { status: 403 });
    if (s.status !== "FINAL_READY" && s.status !== "APPROVED") return NextResponse.json({ error: "The customer has not approved a design yet" }, { status: 409 });
    const c = s.erpClientId ? await db.erpClient.findUnique({ where: { id: s.erpClientId }, select: { active: true, erpTokenEnc: true, progressEvents: true } }) : null;
    if (!c?.erpTokenEnc || !c.active || !c.progressEvents) return NextResponse.json({ error: "This request's ERP connection has no PVERP API token, is switched off, or does not tell PVERP each step" }, { status: 409 });
    const open = await db.job.findMany({ where: { type: "erp_final", status: { in: ["PENDING", "RUNNING"] } }, select: { payload: true } });
    if (!open.some((j) => (j.payload as { surveyId?: string }).surveyId === s.id)) await db.job.create({ data: { type: "erp_final", payload: { surveyId: s.id }, maxAttempts: 3 } });
    await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by, note: "Final package made again and sent to PVERP" } });
    kick();
    return NextResponse.json({ ok: true });
  }

  if (b.action === "ai_draft") {
    if (user.role !== "ADMIN" && user.role !== "DESIGN_HEAD") return NextResponse.json({ error: "Only admins and design heads can run the AI draft" }, { status: 403 });
    if (closed) return NextResponse.json({ error: "This survey is closed" }, { status: 409 });
    const { getAiSettings, readyProviders } = await import("@/lib/ai/settings");
    if (!readyProviders(await getAiSettings()).length) return NextResponse.json({ error: "No AI provider is set up yet — add a key and model on the AI page" }, { status: 409 });
    const open = await db.job.findMany({ where: { type: "ai_draft", status: { in: ["PENDING", "RUNNING"] } }, select: { payload: true } });
    if (open.some((j) => (j.payload as { surveyId?: string }).surveyId === s.id)) return NextResponse.json({ error: "An AI draft is already running for this survey" }, { status: 409 });
    await db.job.create({ data: { type: "ai_draft", payload: { surveyId: s.id, by }, maxAttempts: 1 } });
    await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by, note: "AI draft requested" } });
    kick();
    return NextResponse.json({ ok: true });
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
