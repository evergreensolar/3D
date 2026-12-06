// Survey status as the ERP sees it (API 2). Before a designer picks the survey up, the status is stored on
// the survey; once it is linked to a project, it follows the project's status. Pure — see tests/erp.test.ts.
import type { ProjectStatus, SurveyStatus } from "@prisma/client";

/** Statuses that the project no longer drives. */
export const TERMINAL: SurveyStatus[] = ["FINAL_READY", "CANCELLED"];

export function statusFromProject(s: ProjectStatus): SurveyStatus {
  switch (s) {
    case "UPLOADED": return "DESIGN_IN_PROGRESS";
    case "SENT_TO_CUSTOMER": case "MEETING_BOOKED": case "REVISED": return "SENT_TO_CUSTOMER";
    case "COMMENTS_PENDING": return "REVISION";
    case "APPROVED": return "APPROVED";
  }
}

export type CustomerStatus = "NOT_SENT" | "SENT" | "COMMENTS_PENDING" | "MEETING_BOOKED" | "APPROVED";
export function customerStatus(p: { status: ProjectStatus; sentToCustomerAt: Date | null } | null): CustomerStatus {
  if (!p) return "NOT_SENT";
  switch (p.status) {
    case "APPROVED": return "APPROVED";
    case "COMMENTS_PENDING": return "COMMENTS_PENDING";
    case "MEETING_BOOKED": return "MEETING_BOOKED";
    case "SENT_TO_CUSTOMER": case "REVISED": return "SENT";
    default: return p.sentToCustomerAt ? "SENT" : "NOT_SENT";
  }
}

export interface Owner { role: "SYSTEM" | "AI" | "DESIGN_HEAD" | "SITE_ENGINEER" | "DESIGNER" | "CUSTOMER"; name: string | null; erpUserId?: string | null }

export function currentOwner(status: SurveyStatus, who: { engineer?: { name: string; erpUserId: string | null } | null; designer?: { name: string } | null }): Owner | null {
  switch (status) {
    case "RECEIVED": case "FINAL_READY": return { role: "SYSTEM", name: null };
    case "AI_DRAFTING": return { role: "AI", name: null };
    case "ROUTED_TO_HUMAN": return { role: "DESIGN_HEAD", name: "Design queue" };
    case "WAITING_ENGINEER": return who.engineer ? { role: "SITE_ENGINEER", name: who.engineer.name, erpUserId: who.engineer.erpUserId } : null;
    case "AI_DRAFT_READY": case "DESIGN_IN_PROGRESS": case "REVISION": return { role: "DESIGNER", name: who.designer?.name ?? null };
    case "DESIGN_HEAD_REVIEW": return { role: "DESIGN_HEAD", name: null };
    case "SENT_TO_CUSTOMER": return { role: "CUSTOMER", name: null };
    case "APPROVED": case "CANCELLED": return null;
  }
}

export const SURVEY_STATUS_LABEL: Record<SurveyStatus, string> = {
  RECEIVED: "Received", ROUTED_TO_HUMAN: "Waiting for a designer", AI_DRAFTING: "AI drafting", WAITING_ENGINEER: "Waiting for engineer",
  AI_DRAFT_READY: "AI draft ready", DESIGN_IN_PROGRESS: "Design in progress", DESIGN_HEAD_REVIEW: "Design head review",
  SENT_TO_CUSTOMER: "With the customer", REVISION: "Revision", APPROVED: "Approved", FINAL_READY: "Final files ready", CANCELLED: "Cancelled",
};

export const SURVEY_STATUS_TONE: Record<SurveyStatus, "neutral" | "sun" | "energy" | "alert" | "meet" | "navy" | "money"> = {
  RECEIVED: "neutral", ROUTED_TO_HUMAN: "sun", AI_DRAFTING: "navy", WAITING_ENGINEER: "alert", AI_DRAFT_READY: "navy",
  DESIGN_IN_PROGRESS: "navy", DESIGN_HEAD_REVIEW: "meet", SENT_TO_CUSTOMER: "energy", REVISION: "alert", APPROVED: "money",
  FINAL_READY: "money", CANCELLED: "neutral",
};

/** Webhook retry delays after each failed attempt: 1 min, 5 min, 30 min, 2 h, 12 h, 24 h, then failed. */
export const RETRY_DELAYS_MIN = [1, 5, 30, 120, 720, 1440];
export const nextRetry = (attempts: number, now = Date.now()): Date | null =>
  attempts >= 1 && attempts <= RETRY_DELAYS_MIN.length ? new Date(now + RETRY_DELAYS_MIN[attempts - 1] * 60_000) : null;
