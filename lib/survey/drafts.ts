// Survey drafts on the portal (FieldDraft): the phone app's answers, saved with "Save draft" and on every step
// change, so nothing typed is lost to a crash or a lost phone. Only the engineer who saved one can read it.
import { z } from "zod";
import { db } from "@/lib/db";

export const MAX_DRAFT_BYTES = 600_000;
const MAX_DRAFTS = 50;
export const FORM_ID = /^s[a-z0-9]{4,30}$/;

const body = z.object({
  step: z.string().regex(/^[a-z]{2,20}$/),
  form: z.object({
    v: z.literal(1),
    id: z.string().regex(FORM_ID),
    request: z.object({ enquiryNo: z.string().max(80) }).passthrough(),
    customer: z.object({ name: z.string().max(200) }).passthrough(),
    sketch: z.object({}).passthrough(),
    files: z.record(z.string().max(40), z.object({ name: z.string().max(300), type: z.string().max(100), size: z.number().nonnegative(), at: z.string().max(40) }).passthrough()),
  }).passthrough(),
});

export type DraftSummary = { formId: string; enquiryNo: string; customerName: string; step: string; photos: number; savedAt: string };

export async function saveDraft(engineerId: string, raw: unknown): Promise<{ ok: true; savedAt: string } | { ok: false; status: number; error: string }> {
  const p = body.safeParse(raw);
  if (!p.success) return { ok: false, status: 400, error: p.error.issues[0]?.message ?? "Not a survey draft" };
  const { form, step } = p.data;
  // the send state belongs to the phone that sent it
  const { send: _s, ...data } = form as typeof form & { send?: unknown };
  if (JSON.stringify(data).length > MAX_DRAFT_BYTES) return { ok: false, status: 413, error: "The draft is too large" };
  const row = { enquiryNo: form.request.enquiryNo.slice(0, 80), customerName: form.customer.name.slice(0, 200), step, data: data as never, photos: Object.keys(form.files).length };
  const d = await db.fieldDraft.upsert({ where: { engineerId_formId: { engineerId, formId: form.id } }, create: { engineerId, formId: form.id, ...row }, update: row, select: { updatedAt: true } });
  // keep the 50 newest per engineer
  const old = await db.fieldDraft.findMany({ where: { engineerId }, orderBy: { updatedAt: "desc" }, skip: MAX_DRAFTS, select: { id: true } });
  if (old.length) await db.fieldDraft.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  return { ok: true, savedAt: d.updatedAt.toISOString() };
}

export async function listDrafts(engineerId: string): Promise<DraftSummary[]> {
  const rows = await db.fieldDraft.findMany({ where: { engineerId }, orderBy: { updatedAt: "desc" }, take: MAX_DRAFTS, select: { formId: true, enquiryNo: true, customerName: true, step: true, photos: true, updatedAt: true } });
  return rows.map((r) => ({ formId: r.formId, enquiryNo: r.enquiryNo, customerName: r.customerName, step: r.step, photos: r.photos, savedAt: r.updatedAt.toISOString() }));
}

export async function getDraft(engineerId: string, formId: string) {
  if (!FORM_ID.test(formId)) return null;
  const d = await db.fieldDraft.findUnique({ where: { engineerId_formId: { engineerId, formId } } });
  return d ? { form: d.data, step: d.step, savedAt: d.updatedAt.toISOString() } : null;
}

export async function deleteDraft(engineerId: string, formId: string) {
  if (!FORM_ID.test(formId)) return;
  await db.fieldDraft.deleteMany({ where: { engineerId, formId } });
}
