// In-process scheduler for time-based jobs (meeting reminders) and the ERP link (survey file downloads,
// final files, webhook deliveries, survey status following its project, AI drafts). Runs inside the web server, so it
// works on hosts without a separate worker process (e.g. Hostinger). Model processing jobs are left
// to the designer's browser or the optional worker.
import { db } from "@/lib/db";
import { runMeetingReminder } from "@/lib/meetings";
import { buildFinal, downloadSurveyFiles, runDeliveries, syncSurveys } from "@/lib/erp/service";
import { queueAiDrafts, runAiDraft } from "@/lib/ai/run";
import { isStorageUnavailable } from "@/lib/storage/errors";

const TYPES = ["meeting_reminder", "survey_files", "erp_final", "ai_draft"];
let running = false;

/** Runs one job of the types this scheduler owns (also used by the worker). */
export async function runScheduledJob(type: string, payload: unknown) {
  if (type === "meeting_reminder") return runMeetingReminder(payload as never);
  if (type === "survey_files") return downloadSurveyFiles((payload as { surveyId: string }).surveyId);
  if (type === "erp_final") return buildFinal((payload as { surveyId: string }).surveyId);
  if (type === "ai_draft") { const p = payload as { surveyId: string; by?: string }; await runAiDraft(p.surveyId, p.by); return; }
  throw new Error(`Unknown job type ${type}`);
}
const g = globalThis as unknown as { __evgScheduler?: ReturnType<typeof setInterval> };

let lastPrune = 0;

export async function runDueJobs() {
  if (running) return;
  running = true;
  try {
    await import("@/lib/site-url").then((m) => m.loadSiteUrl()).catch(() => {}); // other workers pick up a changed address
    await queueAiDrafts().catch((e) => console.error("[scheduler] ai drafts", e));
    await runJobs();
    await syncSurveys().catch((e) => console.error("[scheduler] survey sync", e));
    await runDeliveries().catch((e) => console.error("[scheduler] erp deliveries", e));
    await import("@/modules/configurator-quote/server/erp").then((m) => m.runQuoteDeliveries()).catch((e) => console.error("[scheduler] quote deliveries", e));
    await import("@/lib/erp/sales").then((m) => m.nightlySalesSync()).catch((e) => console.error("[scheduler] sales sync", e));
    if (Date.now() - lastPrune > 3600_000) { lastPrune = Date.now(); await import("@/lib/erp/apilog").then((m) => m.pruneLogs()).catch((e) => console.error("[scheduler] log cleanup", e)); }
  } finally {
    running = false;
  }
}

async function runJobs() {
  const due = await db.job.findMany({ where: { type: { in: TYPES }, status: "PENDING", runAfter: { lte: new Date() } }, orderBy: { runAfter: "asc" }, take: 20 });
  for (const job of due) {
    // claim atomically so two server instances never send the same reminder twice
    const claimed = await db.job.updateMany({ where: { id: job.id, status: "PENDING" }, data: { status: "RUNNING", lockedAt: new Date(), attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    try {
      await runScheduledJob(job.type, job.payload);
      await db.job.update({ where: { id: job.id }, data: { status: "DONE", lockedAt: null } });
    } catch (e) {
      // the file storage does not answer: that is no failed try of the job (for some days)
      if (isStorageUnavailable(e) && Date.now() - job.createdAt.getTime() < 7 * 86400_000) {
        await db.job.update({ where: { id: job.id }, data: { status: "PENDING", lockedAt: null, attempts: job.attempts, lastError: String(e).slice(0, 2000), runAfter: new Date(Date.now() + 5 * 60_000) } });
        continue;
      }
      const final = job.attempts + 1 >= job.maxAttempts;
      await db.job.update({
        where: { id: job.id },
        data: { status: final ? "FAILED" : "PENDING", lockedAt: null, lastError: String(e).slice(0, 2000), runAfter: new Date(Date.now() + 60_000 * (job.attempts + 1)) },
      });
    }
  }
}

export function startScheduler() {
  if (g.__evgScheduler) return;
  g.__evgScheduler = setInterval(() => { runDueJobs().catch((e) => console.error("[scheduler]", e)); }, 60_000);
  setTimeout(() => { runDueJobs().catch(() => {}); }, 5_000);
}
