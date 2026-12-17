import { db } from "@/lib/db";
import { hasCustomerSession } from "@/lib/auth/session";
import { isConfigured } from "@/lib/config";

/** The project behind a customer link, only when this browser has verified the OTP. */
export async function customerProject(token: string) {
  if (!isConfigured()) return null;
  // The Design Studio draft can be MBs and no customer page or API reads it, so it is not loaded.
  // (The designer stays a whole User row: bookMeeting() takes one, and the row is small.)
  const project = await db.project.findUnique({ where: { shareToken: token }, omit: { designDraft: true }, include: { designer: true } });
  if (!project || !(await hasCustomerSession(project))) return null;
  // designDraft stays in the type (as null) so the project can still be passed to helpers that take a whole Project.
  return { ...project, designDraft: null };
}
