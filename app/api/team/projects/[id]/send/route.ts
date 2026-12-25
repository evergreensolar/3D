import { NextResponse } from "next/server";
import type { Channel } from "@prisma/client";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { latestReadyVersion, logEvent } from "@/lib/projects";
import { storage, absoluteUrl } from "@/lib/storage";
import { isStorageUnavailable } from "@/lib/storage/errors";
import { allowedChannels, dispatch } from "@/lib/notify";
import { templates } from "@/lib/notify/templates";
import { env } from "@/lib/env";
import { savedEngineering } from "@/lib/engineering/store";
import { freshReport } from "@/lib/processing/server";
import { systemSize } from "@/lib/engineering/size";

/** Sends the live 3D link (and the PDF where the channel allows) to the customer. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!(await canAccessProject(user, id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { channels } = (await req.json().catch(() => ({}))) as { channels?: Channel[] };
  // SMS is off unless SMS_ENABLED=1 (WhatsApp and email only); a request for it goes on WhatsApp.
  const chosen = allowedChannels((channels ?? []).filter((c): c is Channel => ["WHATSAPP", "SMS", "EMAIL"].includes(c)));
  if (!chosen.length) return NextResponse.json({ error: "Choose at least one channel" }, { status: 400 });

  const project = await db.project.findUnique({ where: { id } });
  if (!project) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const version = await latestReadyVersion(id);
  if (!version?.reportKey) return NextResponse.json({ error: "The design is still processing" }, { status: 409 });
  if (!savedEngineering(project, version)) return NextResponse.json({ error: "Do the electrical design of this version first — it has to be saved before the design goes to the customer." }, { status: 409 });
    if (chosen.includes("EMAIL") && !project.customerEmail) return NextResponse.json({ error: "No customer email on this project" }, { status: 400 });

  await freshReport(version.id); // a PDF made by an older report layout is rebuilt before it is sent
  const link = `${env.appUrl}/p/${project.shareToken}`;
  const filename = `${project.code}-design-v${version.number}.pdf`;
  const pdfUrl = absoluteUrl(await storage().getUrl(version.reportKey, { expiresInSec: 7 * 24 * 3600, downloadName: filename, viaPortal: true }));
  // the size the PDF and the link show: the electrical design's module Wp × the panels (lib/engineering/size.ts)
  const base = { projectCode: project.code, systemSizeKw: systemSize(project, version).kwp, version: version.number, link };

  let pdf: Buffer | undefined;
  if (chosen.includes("EMAIL")) {
    try { pdf = await storage().get(version.reportKey); }
    catch (e) { if (!isStorageUnavailable(e)) throw e; return NextResponse.json({ error: (e as Error).message }, { status: 503 }); }
  }
  const results = [];
  for (const channel of chosen) {
    // SMS: short, link only. WhatsApp: PDF as document. Email: PDF attached.
    const rendered = templates.reportReady(project, channel === "SMS" ? base : { ...base, reportUrl: channel === "EMAIL" ? undefined : pdfUrl });
    const document = channel === "SMS" ? undefined
      : channel === "EMAIL" ? { url: pdfUrl, filename, content: pdf }
      : { url: pdfUrl, filename };
    results.push(...(await dispatch({
      projectId: id, template: "report_ready", rendered, channels: [channel],
      to: { mobile: project.customerMobile, email: project.customerEmail }, document,
    })));
  }
  const anyOk = results.some((r) => r.ok);
  if (anyOk) {
    await db.project.update({
      where: { id },
      data: { sentToCustomerAt: new Date(), ...(project.status === "UPLOADED" ? { status: "SENT_TO_CUSTOMER" } : {}) },
    });
    await logEvent(id, "report.sent", `user:${user.id}`, { version: version.number, channels: results.filter((r) => r.ok).map((r) => r.channel) });
  }
  return NextResponse.json({ ok: anyOk, results }, { status: anyOk ? 200 : 502 });
}
