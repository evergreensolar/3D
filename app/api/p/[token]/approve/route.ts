import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { customerProject } from "@/lib/customer";
import { verifyOtp } from "@/lib/auth/otp";
import { assembleUpload } from "@/lib/chunked-upload";
import { consentText, recordHash, sha256, sniffVideo } from "@/lib/approval";
import { customerVersion, logEvent } from "@/lib/projects";
import { storage } from "@/lib/storage";
import { clientMeta } from "@/lib/request";
import { RATING_RULES } from "@/lib/engineering/ratings";
import { dispatch } from "@/lib/notify";
import { templates } from "@/lib/notify/templates";

export const runtime = "nodejs";
export const maxDuration = 120;

const body = z.object({
  versionId: z.string(),
  uploadId: z.string(),
  chunks: z.number().int().min(1).max(160),
  code: z.string().regex(/^\d{6}$/),
  device: z.record(z.string(), z.unknown()).optional(),
});

/** Records the customer's video + OTP approval of the current design version and locks it. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const p = await customerProject((await params).token);
  if (!p) return NextResponse.json({ error: "Please verify your mobile number first" }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Please record the video and enter the code" }, { status: 400 });
  const d = parsed.data;
  const v = await customerVersion(p.id);
  if (!v || v.id !== d.versionId) return NextResponse.json({ error: "A newer design version is available — please review it first." }, { status: 409 });
  if (v.lockedAt) return NextResponse.json({ error: "This design version is already approved." }, { status: 409 });
  // Nobody approves units that are known to be too high (shade counted panel by panel, before an update of the portal):
  // they are corrected first, and the customer looks at them again when they changed. Opening the page corrects them too.
  const { healShadeLoss } = await import("@/lib/processing/shade-heal");
  if (await healShadeLoss(v.id).catch((e) => { console.error("[shade] before approval", e); return false; })) {
    const units = (x: unknown) => (x as { annual?: { clean?: number } } | null)?.annual?.clean ?? 0;
    const now = await db.designVersion.findUnique({ where: { id: v.id }, select: { energyEstimate: true } });
    if (Math.abs(units(now?.energyEstimate) - units(v.energyEstimate)) > 0.005 * units(v.energyEstimate)) {
      return NextResponse.json({ error: "The expected units of this design were just corrected. Please open the page again, check them and then approve." }, { status: 409 });
    }
  }

  const otp = await verifyOtp(p, "APPROVAL", d.code);
  if (!otp.ok) return NextResponse.json({ error: otp.error }, { status: 400 });

  let video: Buffer;
  try { video = await assembleUpload(d.uploadId, d.chunks, { unpack: false }); } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
  const kind = sniffVideo(video);
  if (!kind || video.length < 20_000) return NextResponse.json({ error: "The video could not be read. Please record again." }, { status: 400 });

  // the size it is approved with follows the electrical design (lib/engineering/size.ts): a stored size from before is
  // corrected, with its PDF, before the version is locked (after that it never changes)
  await import("@/lib/processing/server").then((m) => m.syncSystemSize(p.id, { rebuild: "wait" })).catch((e) => console.error("[size] before approval", e));

  // and the PDF that is locked with it shows the same figures as the page
  await import("@/lib/processing/server").then((m) => m.freshReport(v.id, undefined, 60_000)).catch((e) => console.error("[report] before approval", e));

  const meta = clientMeta(req);
  const approvedAt = new Date();
  const videoSha256 = sha256(video);
  const key = `projects/${p.id}/v${v.number}/approval-${approvedAt.getTime()}.${kind.ext}`;
  await storage().put(key, video, { contentType: kind.mime });

  const fields = {
    projectId: p.id, versionId: v.id, versionNumber: v.number, customerName: p.customerName, customerMobile: p.customerMobile,
    consentText: consentText(p, v.number), videoSha256, videoBytes: video.length, videoMime: kind.mime,
    otpChallengeId: otp.challengeId, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 500) ?? null, approvedAt,
  };
  const approval = await db.$transaction(async (tx) => {
    // the rating rules this version is approved with stay on it (lib/engineering/ratings.ts)
    const eng = (await tx.designVersion.findUnique({ where: { id: v.id }, select: { engineering: true } }))?.engineering;
    const locked = await tx.designVersion.updateMany({
      where: { id: v.id, lockedAt: null },
      data: { lockedAt: approvedAt, ...(eng && typeof eng === "object" ? { engineering: { ...(eng as Prisma.JsonObject), ratingRules: RATING_RULES } } : {}) },
    });
    if (!locked.count) throw new Error("already approved");
    const a = await tx.approval.create({
      data: { ...fields, videoKey: key, recordHash: recordHash(fields), deviceInfo: (d.device ?? {}) as Prisma.InputJsonValue },
    });
    await tx.project.update({ where: { id: p.id }, data: { status: "APPROVED" } });
    return a;
  });
  await logEvent(p.id, "design.approved", "customer", { version: v.number, sha256: videoSha256 });
  await dispatch({
    projectId: p.id, template: "approved", channels: ["WHATSAPP", ...(p.customerEmail ? (["EMAIL"] as const) : [])],
    rendered: templates.approved(p, { projectCode: p.code, version: v.number }), to: { mobile: p.customerMobile, email: p.customerEmail },
  });
  if (p.designer?.email) {
    await dispatch({
      projectId: p.id, template: "approved_team", channels: ["EMAIL"], to: { email: p.designer.email },
      rendered: { subject: `APPROVED: ${p.code} Version ${v.number}`, text: `${p.customerName} approved design Version ${v.number} of ${p.code} by video and OTP at ${approvedAt.toISOString()}.`, params: [] },
    });
  }
  return NextResponse.json({ ok: true, approvalId: approval.id, sha256: videoSha256 });
}
