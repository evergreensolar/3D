// Sending a survey from the phone in two levels (docs/mobile-survey/PLAN.md, "Two-level sending"). Shared by the
// phone and the server.
//   Level 1, at the customer's house: the form, the roof sketch, photos and documents go, and the customer
//            confirms with a code sent to their WhatsApp / email. Then the engineer may leave.
//   Level 2, on the way: the videos go, in small parts that pick up where they stopped when the network drops.

/** Files are sent in parts of this size (a weak mobile network loses at most one part). */
export const PART_BYTES = 2 * 1024 * 1024;
export const partsFor = (bytes: number) => Math.max(1, Math.ceil(bytes / PART_BYTES));
/** Exact size of each part, so a part that was cut short is noticed. */
export const partSize = (bytes: number, part: number) => Math.min(PART_BYTES, bytes - part * PART_BYTES);
/** Videos are level 2: they never hold up the survey. */
export const laterLevel = (type: string) => type === "VIDEO";

export type SubmissionStatus = "DRAFT" | "VERIFIED" | "SUBMITTED" | "COMPLETE";
export interface SubmissionFileView { slot: string; type: string; bytes: number; parts: number; status: "AWAITING" | "JOINING" | "STORED"; received: number[] }
export interface SubmissionView {
  id: string;
  status: SubmissionStatus;
  surveyCode: string | null;
  otpSentAt: string | null;
  verifiedAt: string | null;
  submittedAt: string | null;
  completedAt: string | null;
  files: SubmissionFileView[];
}
