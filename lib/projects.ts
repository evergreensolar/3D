import { Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import type { ProjectStatus, VersionStatus } from "@prisma/client";
import { db } from "@/lib/db";

export const newShareToken = () => randomBytes(24).toString("base64url");

/** EGS-2026-0001 style codes, sequential per year. */
export async function nextProjectCode() {
  const year = new Date().getFullYear();
  const prefix = `EGS-${year}-`;
  const last = await db.project.findFirst({ where: { code: { startsWith: prefix } }, orderBy: { code: "desc" }, select: { code: true } });
  const n = last ? parseInt(last.code.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, "0");
}

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  UPLOADED: "Uploaded",
  SENT_TO_CUSTOMER: "Sent to customer",
  COMMENTS_PENDING: "Comments pending",
  MEETING_BOOKED: "Meeting booked",
  REVISED: "Revised",
  APPROVED: "Approved",
};

export const STATUS_STYLE: Record<ProjectStatus, string> = {
  UPLOADED: "bg-slate-50 text-slate-600 ring-slate-200",
  SENT_TO_CUSTOMER: "bg-energy-50 text-energy-600 ring-energy-500/20",
  COMMENTS_PENDING: "bg-alert-50 text-alert-600 ring-alert-500/20",
  MEETING_BOOKED: "bg-meet-50 text-meet-600 ring-meet-500/20",
  REVISED: "bg-brand-50 text-brand-600 ring-brand-200",
  APPROVED: "bg-money-50 text-money-600 ring-money-500/20",
};

/** Semantic tone of each stage (used for icon tiles, dots and heatmap tiles). */
export const STATUS_TONE: Record<ProjectStatus, "neutral" | "energy" | "alert" | "meet" | "navy" | "money"> = {
  UPLOADED: "neutral", SENT_TO_CUSTOMER: "energy", COMMENTS_PENDING: "alert", MEETING_BOOKED: "meet", REVISED: "navy", APPROVED: "money",
};

export const VERSION_STATUS_LABEL: Record<VersionStatus, string> = {
  QUEUED: "Waiting to process",
  PROCESSING: "Processing",
  READY: "Ready",
  FAILED: "Processing failed",
};

/** The version customers see: the newest READY version. */
export async function latestReadyVersion(projectId: string) {
  return db.designVersion.findFirst({ where: { projectId, status: "READY" }, orderBy: { number: "desc" } });
}

/**
 * The version the customer sees: the newest processed version whose electrical design is saved. Projects
 * shared before the electrical design was required (no version has one) keep showing their newest version.
 */
export async function customerVersion(projectId: string) {
  const withEng = await db.designVersion.findFirst({ where: { projectId, status: "READY", engineering: { not: Prisma.DbNull } }, orderBy: { number: "desc" } });
  return withEng ?? latestReadyVersion(projectId);
}

export async function logEvent(projectId: string, type: string, actor: string, data?: object) {
  await db.projectEvent.create({ data: { projectId, type, actor, data: data as never } });
  // A survey from the ERP follows its project's status. The project row may be updated just after the
  // event, so check a moment later (the scheduler also re-checks every minute).
  setTimeout(() => { import("@/lib/erp/service").then((m) => m.syncSurveys(projectId)).catch(() => {}); }, 1500);
}

/** Human sentence + tone for an activity-feed event. */
export function eventText(type: string): { text: string; icon: string; tone: "sun" | "navy" | "money" | "energy" | "meet" | "alert" | "neutral" } {
  const M: Record<string, [string, string, "sun" | "navy" | "money" | "energy" | "meet" | "alert" | "neutral"]> = {
    "project.created": ["New project created", "plus", "navy"],
    "project.updated": ["Project details updated", "layers", "neutral"],
    "version.uploaded": ["New design version uploaded", "upload", "navy"],
    "version.ready": ["3D view & PDF report ready", "sun", "sun"],
    "panels.tagged": ["Panels tagged on the model", "panel", "sun"],
    "finance.saved": ["Tariff & consumption saved (bill savings)", "sun", "money"],
    "engineering.saved": ["Electrical design saved (inverter, strings, SLD)", "bolt", "energy"],
    "roof.types": ["Kind of roof set (RCC / tin shed)", "layers", "neutral"],
    "size.corrected": ["System size matched to the electrical design's module", "bolt", "neutral"],
    "shade.corrected": ["Units corrected: shade now counts for whole strings, not only for the shaded panels", "sun", "neutral"],
    "mount.corrected": ["Panel mounting measured again from the 3D model; heights, units and the PDF corrected", "layers", "neutral"],
    "mount.unsure": ["Please check the panel mounting: the 3D model does not show clearly if the panels lie on a roof or stand on a structure. Nothing was changed", "layers", "alert"],
    "report.sent": ["Design sent to the customer", "arrow", "energy"],
    "customer.verified": ["Customer opened the design", "check", "energy"],
    "comment.customer": ["Customer left a comment", "chat", "alert"],
    "comment.team": ["Team replied to a comment", "chat", "neutral"],
    "meeting.booked": ["Meeting booked", "calendar", "meet"],
    "meeting.cancelled": ["Meeting cancelled", "calendar", "neutral"],
    "meeting.notes": ["Meeting notes added", "calendar", "meet"],
    "design.approved": ["Design approved on video", "shield", "money"],
    "design.reopened": ["Reopened by the ERP for more design work (the approved version stays locked)", "arrow", "alert"],
    "erp.design_files_failed": ["PVERP took the approved design but did not store some files", "bell", "alert"],
    "erp.design_rejected": ["PVERP stored nothing of the approved design (HTTP 422)", "bell", "alert"],
    "erp.design_not_delivered": ["The approved design could not be delivered to PVERP", "bell", "alert"],
  };
  const [text, icon, tone] = M[type] ?? [type.replace(/[._]/g, " "), "grid", "neutral"];
  return { text, icon, tone };
}
