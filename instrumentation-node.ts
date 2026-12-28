import { applyConfig, isConfigured } from "@/lib/config";
import { getDb } from "@/lib/db";
import { runMigrations } from "@/lib/setup/migrate";
import { startScheduler } from "@/lib/scheduler";

export async function startup() {
  await import("@/lib/health").then((m) => m.startHealth()).catch(() => {});
  applyConfig();
  if (!isConfigured()) {
    console.log("[setup] Not configured yet — open /setup in the browser.");
    return;
  }
  // Apply any new database migrations automatically after each deploy.
  try {
    const applied = await runMigrations(getDb());
    if (applied.length) console.log(`[setup] Applied migrations: ${applied.join(", ")}`);
  } catch (e) {
    console.error("[setup] Migration check failed:", e instanceof Error ? e.message : e);
  }
  // the admin's site address (ERP connection page) overrides APP_URL for every link
  await import("@/lib/site-url").then((m) => m.loadSiteUrl()).catch(() => {});
  // the admin's survey form (which photos are required): the server checks follow it from the start
  await import("@/lib/survey/slot-config-server").then((m) => m.getSurveyFormConfig(true)).catch(() => {});
  startScheduler(); // meeting reminders
  // files on Cloudflare R2: goes on where it stopped (nothing to do without a connection)
  await import("@/lib/storage/job").then((m) => m.startFileJob()).catch((e) => console.error("[files]", e));
  // design requests waiting without a designer (from before assignments, or a designer who left): assign them now
  void import("@/lib/erp/assign").then((m) => m.assignWaitingQuietly()).catch(() => {});
  // models processed before compression existed: made small in the background, one at a time
  setTimeout(() => { void import("@/lib/processing/modelfiles").then((m) => m.upgradeStoredModels()).catch((e) => console.error("[models]", e)); }, 120_000);
  // projects processed before the system size followed the electrical design's module: their stored size is corrected
  setTimeout(() => { void import("@/lib/processing/server").then((m) => m.healSystemSizes()).catch((e) => console.error("[size]", e)); }, 90_000);
  // designs processed before the estimate held the electrical effect of shade on the strings: their figures are corrected
  setTimeout(() => { void import("@/lib/processing/shade-heal").then((m) => m.healShadeLosses()).catch((e) => console.error("[shade]", e)); }, 100_000);
  // designs whose mounting was measured before a thin sheet under the panels was seen: measured again; then the shade-free
  // area of designs processed before it was kept with them, so the browser need not. Both load 3D models: never together
  setTimeout(() => {
    void import("@/lib/processing/mount-heal").then((m) => m.healMounts()).catch((e) => console.error("[mounting]", e))
      .then(() => import("@/lib/processing/shade-area-store")).then((m) => m.fillShadeAreas()).catch((e) => console.error("[shade area]", e));
  }, 180_000);
}
