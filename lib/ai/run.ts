// AI drafting of one survey: tries the enabled providers in priority order (1st, then 2nd, then 3rd) until
// one returns a valid Survey JSON. Every attempt is logged in AiRun with its tokens and cost, which feeds
// the cost page. If all fail (or the month's budget is used up) the survey goes to the designer queue.
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { isStorageUnavailable } from "@/lib/storage/errors";
import { expectedSlots, MAX_FILE_BYTES, type SurveyPayload } from "@/lib/erp/schema";
import { safeDownload, type Via } from "@/lib/erp/fetch";
import { surveyDetails } from "@/lib/erp/live";
import { setSurveyStatus } from "@/lib/erp/service";
import { callProvider, errText, type AiImage } from "./providers";
import { checkDraft, inputHash, PROMPT_VERSION, userPrompt, type SurveyJson } from "./survey-json";
import { costOf, decryptKey, getAiSettings, readyProviders, spentThisMonthInr } from "./settings";

/** Slots sent to the AI, in this order. The bill (personal details) and the DB photo are never sent. */
const ORDER = ["SKETCH", "ROOF_CORNER_1", "ROOF_CORNER_2", "ROOF_CORNER_3", "ROOF_CORNER_4", "COMPASS", "HORIZON_NORTH", "HORIZON_EAST", "HORIZON_SOUTH", "HORIZON_WEST"];
const rank = (slot: string) => { const i = ORDER.indexOf(slot); return i >= 0 ? i : slot.startsWith("OBSTACLE_") ? 5.5 : 99; };
const MAX_IMAGES = 24;

export interface AiDraft { json: SurveyJson; checks: { ok: boolean; text: string }[]; provider: string; model: string; batchId: string; at: string; promptVersion: string }

/** A photo to send: stored on the portal (older full surveys) or read from the ERP's link (design requests). */
interface ImageSource { slot: string; mimeType: string; sha: string | null; get(): Promise<Buffer> }

async function storedSources(surveyId: string): Promise<ImageSource[]> {
  const files = await db.surveyFile.findMany({ where: { surveyId, status: "STORED", type: { in: ["PHOTO", "SKETCH"] } } });
  return files.filter((f) => f.storageKey && f.mimeType.startsWith("image/"))
    .map((f) => ({ slot: f.slot, mimeType: f.mimeType, sha: f.storedSha256, get: () => storage().get(f.storageKey!) }));
}

/** A design request's photos, downloaded from the ERP into memory for this one draft: never stored. */
function liveSources(files: { slot: string; type: string; url: string | null; mimeType: string | null }[], client: Via["client"] | null | undefined): ImageSource[] {
  return files.filter((f) => f.url && (f.type === "PHOTO" || f.type === "SKETCH") && (f.mimeType ?? "image/").startsWith("image/"))
    .map((f) => ({ slot: f.slot, mimeType: f.mimeType ?? "image/jpeg", sha: null, get: async () => (await safeDownload(f.url!, MAX_FILE_BYTES.PHOTO, 60_000, client ? { client, what: `Photo ${f.slot} for the AI draft` } : undefined)).buf }));
}

async function loadImages(sources: ImageSource[]): Promise<{ images: AiImage[]; hashes: { slot: string; sha: string }[] }> {
  const picked = sources.filter((f) => !["DB_METER", "ELECTRICITY_BILL"].includes(f.slot))
    .sort((a, b) => rank(a.slot) - rank(b.slot) || a.slot.localeCompare(b.slot)).slice(0, MAX_IMAGES);
  type Sharp = (b: Buffer) => { rotate(): { resize(o: object): { jpeg(o: object): { toBuffer(): Promise<Buffer> } } } };
  let sharp: Sharp | null = null;
  try { sharp = (await import("sharp")).default as unknown as Sharp; } catch { sharp = null; }
  const images: AiImage[] = [];
  const hashes: { slot: string; sha: string }[] = [];
  for (const f of picked) {
    try {
      let buf = await f.get();
      const sha = f.sha ?? createHash("sha256").update(buf).digest("hex");
      let mime = f.mimeType as AiImage["mimeType"];
      if (sharp) {
        // 1568 px is the largest size the models look at without scaling down themselves
        buf = await sharp(buf).rotate().resize({ width: 1568, height: 1568, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
        mime = "image/jpeg";
      } else if (!["image/jpeg", "image/png", "image/webp"].includes(mime) || buf.length > 4.5 * 1024 * 1024) continue;
      images.push({ slot: f.slot, mimeType: mime, base64: buf.toString("base64") });
      hashes.push({ slot: f.slot, sha });
    } catch (e) {
      if (isStorageUnavailable(e)) throw e; // later with all photos, not now without some
      console.error("[ai] image", f.slot, e);
    }
  }
  return { images, hashes };
}

/** Required photos are in (or the engineer has been asked and nothing is still downloading). */
export async function filesReady(surveyId: string, p: SurveyPayload) {
  const files = await db.surveyFile.findMany({ where: { surveyId }, select: { slot: true, status: true } });
  if (files.some((f) => f.status === "PENDING")) return false;
  const stored = new Set(files.filter((f) => f.status === "STORED").map((f) => f.slot));
  return expectedSlots(p).every((x) => !x.required || stored.has(x.slot) || x.slot === "ELECTRICITY_BILL" || x.slot === "DB_METER");
}

export async function runAiDraft(surveyId: string, by = "system"): Promise<{ ok: boolean; provider?: string; error?: string }> {
  const s = await db.surveyRequest.findUnique({ where: { id: surveyId } });
  if (!s) return { ok: false, error: "Survey not found" };
  if (s.status === "CANCELLED") return { ok: false, error: "Survey is cancelled" };
  const settings = await getAiSettings();
  const providers = readyProviders(settings);
  const toHuman = async (note: string) => {
    if (s.status === "AI_DRAFTING") await setSurveyStatus(s.id, "ROUTED_TO_HUMAN", "system", note);
    else await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: "system", note } });
  };
  if (!providers.length) { await toHuman("No AI provider is set up — goes to the designer queue"); return { ok: false, error: "No AI provider has a key and model" }; }

  // a design request: the survey and its photos are read from the ERP for this draft only
  const { payload: p, live, client } = await surveyDetails(s.id, true);
  if (!p) { await toHuman(`Survey details could not be read${live && !live.ok ? ` (${live.error})` : ""} — goes to the designer queue`); return { ok: false, error: live && !live.ok ? live.error : "No survey details" }; }
  const { images, hashes } = await loadImages(live?.ok ? liveSources(live.files, client) : await storedSources(s.id));
  if (!images.length) { await toHuman("No roof photos to draft from — goes to the designer queue"); return { ok: false, error: "No photos stored for this survey" }; }
  const prompt = userPrompt(p, images.map((i) => i.slot));
  const hash = inputHash(p, hashes);
  const batchId = randomUUID();
  const errors: string[] = [];

  for (const [i, prov] of providers.entries()) {
    if (settings.monthlyCapInr != null && (await spentThisMonthInr()) >= settings.monthlyCapInr) { errors.push("monthly AI budget used up"); break; }
    const t0 = Date.now();
    const base = { surveyId: s.id, batchId, provider: prov.id, model: prov.model, mode: i === 0 ? "PRIMARY" : "FALLBACK", promptVersion: PROMPT_VERSION, inputHash: hash, imageCount: images.length, by };
    try {
      const r = await callProvider(prov.id, { model: prov.model, apiKey: decryptKey(prov.keyEnc), timeoutSec: prov.timeoutSec, effort: settings.claudeEffort, prompt, images });
      const usd = costOf(prov, r.inputTokens, r.outputTokens);
      await db.aiRun.create({ data: { ...base, status: "OK", output: r.json as never, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: usd, costInr: usd * settings.usdToInr, durationMs: Date.now() - t0 } });
      const draft: AiDraft = { json: r.json, checks: checkDraft(r.json, p), provider: prov.id, model: prov.model, batchId, at: new Date().toISOString(), promptVersion: PROMPT_VERSION };
      const note = `AI draft by ${prov.id} (${prov.model})${i ? ` after ${i} provider(s) failed` : ""}${r.json.questions.length ? ` — ${r.json.questions.length} question(s) for the engineer` : ""}`;
      if (s.status === "AI_DRAFTING" || s.status === "ROUTED_TO_HUMAN" || s.status === "RECEIVED") await setSurveyStatus(s.id, "AI_DRAFT_READY", "system", note, { aiDraft: draft as never });
      else { await db.surveyRequest.update({ where: { id: s.id }, data: { aiDraft: draft as never } }); await db.surveyEvent.create({ data: { surveyId: s.id, status: s.status, by: "system", note } }); }
      return { ok: true, provider: prov.id };
    } catch (e) {
      const err = errText(e);
      errors.push(`${prov.id}: ${err}`);
      await db.aiRun.create({ data: { ...base, status: "FAILED", error: err, durationMs: Date.now() - t0 } });
    }
  }
  await toHuman(`AI draft failed (${errors.join(" | ").slice(0, 400)}) — goes to the designer queue`);
  return { ok: false, error: errors.join(" | ") };
}

/** Scheduler: queue an ai_draft job for AI-route surveys whose photos are in. Once per survey. */
export async function queueAiDrafts() {
  // Runs every minute: ids first, the (large) survey payload only for surveys that still need a job.
  const waiting = await db.surveyRequest.findMany({ where: { status: "AI_DRAFTING", aiDraft: { equals: Prisma.DbNull } }, select: { id: true }, take: 50 });
  if (!waiting.length) return;
  // Jobs of any status count (done or failed too): a survey is queued once. Only the jobs of these surveys are read.
  const jobs = await db.job.findMany({
    where: { type: "ai_draft", OR: waiting.map((s) => ({ payload: { path: "$.surveyId", equals: s.id } })) },
    select: { payload: true },
  });
  const queued = new Set(jobs.map((j) => (j.payload as { surveyId?: string }).surveyId));
  const todo = waiting.filter((s) => !queued.has(s.id));
  if (!todo.length) return;
  const rows = await db.surveyRequest.findMany({ where: { id: { in: todo.map((s) => s.id) } }, select: { id: true, payload: true } });
  const payloadOf = new Map(rows.map((r) => [r.id, r.payload]));
  for (const { id } of todo) {
    if (!payloadOf.has(id)) continue; // deleted meanwhile
    const payload = payloadOf.get(id);
    // design requests: the photos are in the ERP, read when the draft runs
    if (payload && !(await filesReady(id, payload as unknown as SurveyPayload))) continue;
    await db.job.create({ data: { type: "ai_draft", payload: { surveyId: id }, maxAttempts: 2 } });
  }
}
