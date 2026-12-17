// Voice guide changes by admins: their own recording of a clip (wav or mp3) and the caption text, per language.
// GET serves an uploaded recording (public: a clip only, no quote data). POST (mp3 body) / PUT (captions as JSON) /
// DELETE are for price editors, same origin. The built-in clips are static files in public/cq-voice.
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { canEditPrices, getSettings } from "@/modules/configurator-quote/server/settings";
import { invalidateCatalog, type VoiceRuleData } from "@/modules/configurator-quote/server/catalog";
import { fail, handleError, json, requireModuleUser } from "@/modules/configurator-quote/server/http";
import { VOICE_SCRIPTS } from "@/modules/configurator-quote/voice/scripts";

export const runtime = "nodejs";

const voiceKey = z.string().max(60).refine((k) => Object.prototype.hasOwnProperty.call(VOICE_SCRIPTS, k), "Unknown clip");
const q = z.object({ key: voiceKey, lang: z.enum(["en", "bn"]) });
const MAX = 12 * 1024 * 1024;

async function entry(key: string) {
  return db.configuratorRule.findUnique({ where: { type_key: { type: "VOICE", key } } });
}
async function save(key: string, data: VoiceRuleData) {
  const d = data as unknown as Prisma.InputJsonValue;
  await db.configuratorRule.upsert({ where: { type_key: { type: "VOICE", key } }, create: { type: "VOICE", key, sort: 0, data: d }, update: { data: d, active: true } });
  invalidateCatalog(); // voice changes are part of the cached catalogue
}
const params = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

/** The audio type from the file's first bytes: mp3 (ID3 tag or frame header), or a browser recording (webm, ogg,
 *  mp4/m4a). Anything else is refused. */
function audioType(b: Buffer): { type: string; ext: string } | null {
  if (b.length < 12) return null;
  if ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { type: "audio/mpeg", ext: "mp3" };
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE") return { type: "audio/wav", ext: "wav" };
  if (b.readUInt32BE(0) === 0x1a45dfa3) return { type: "audio/webm", ext: "webm" };
  if (b.toString("latin1", 0, 4) === "OggS") return { type: "audio/ogg", ext: "ogg" };
  if (b.toString("latin1", 4, 8) === "ftyp") return { type: "audio/mp4", ext: "m4a" };
  return null;
}

export async function GET(req: Request) {
  const p = q.safeParse(params(req));
  if (!p.success) return fail(400, "Unknown clip");
  const f = ((await entry(p.data.key))?.data as VoiceRuleData | undefined)?.files?.[p.data.lang];
  if (!f?.key) return fail(404, "No recording uploaded");
  try {
    const body = await storage().get(f.key);
    return new Response(new Uint8Array(body), { headers: { "content-type": f.type ?? "audio/mpeg", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } });
  } catch (e) { return handleError(e); }
}

async function editor(req: Request) {
  const u = await requireModuleUser(req);
  if (u instanceof Response) return u;
  // requireModuleUser has already refused cross-site requests (it compares the Origin with the forwarded host,
  // which is what the browser sees behind the hosting proxy).
  if (!canEditPrices(await getSettings(), u.role)) return fail(403, "Only price editors can change the voice guide");
  return u;
}

/** Upload a recording: body = the mp3 file. */
export async function POST(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const p = q.safeParse(params(req));
  if (!p.success) return fail(400, "Unknown clip");
  if (Number(req.headers.get("content-length") ?? 0) > MAX) return fail(413, "File too large (max 12 MB)");
  try {
    const body = Buffer.from(await req.arrayBuffer());
    const kind = body.length <= MAX ? audioType(body) : null;
    if (!kind) return fail(400, "Upload an audio file (.wav or .mp3, or a recording made here)");
    const at = new Date().toISOString();
    const key = `configurator/voice/${p.data.lang}/${p.data.key}-${Date.now()}.${kind.ext}`;
    await storage().put(key, body, { contentType: kind.type, downloadName: `${p.data.key}.${kind.ext}` });
    const old = ((await entry(p.data.key))?.data ?? {}) as VoiceRuleData;
    const oldKey = old.files?.[p.data.lang]?.key;
    await save(p.data.key, { ...old, files: { ...old.files, [p.data.lang]: { key, at, type: kind.type } } });
    if (oldKey) await storage().delete(oldKey).catch(() => {});
    return json({ ok: true, at });
  } catch (e) { return handleError(e); }
}

const captions = z.object({ key: voiceKey, en: z.string().trim().max(600).optional(), bn: z.string().trim().max(600).optional() }).strict();

/** Change the caption text (empty = back to the built-in words). The voice still says the clip's own words. */
export async function PUT(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  try {
    const p = captions.safeParse(await req.json());
    if (!p.success) return fail(400, "Invalid captions");
    const old = ((await entry(p.data.key))?.data ?? {}) as VoiceRuleData;
    const caption = { ...old.caption };
    for (const l of ["en", "bn"] as const) {
      const v = p.data[l];
      if (v === undefined) continue;
      if (v) caption[l] = v; else delete caption[l];
    }
    await save(p.data.key, { ...old, caption });
    return json({ ok: true });
  } catch (e) { return handleError(e); }
}

/** Remove an uploaded recording (the built-in clip plays again). */
export async function DELETE(req: Request) {
  const u = await editor(req);
  if (u instanceof Response) return u;
  const p = q.safeParse(params(req));
  if (!p.success) return fail(400, "Unknown clip");
  const r = await entry(p.data.key);
  const old = (r?.data ?? {}) as VoiceRuleData;
  const f = old.files?.[p.data.lang];
  if (r && f) {
    const files = { ...old.files };
    delete files[p.data.lang];
    await save(p.data.key, { ...old, files });
    await storage().delete(f.key).catch(() => {});
  }
  return json({ ok: true });
}
