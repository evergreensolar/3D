// The approved design sent to PVERP (their API 3): which final files go in the upload and with what content
// type, what is left out (and why), and what PVERP's answer says about the files it stored.
//
// PVERP's contract (Dec 2026): at most 10 files of 25 MB each; SVG (image/svg+xml, a .svg name), PDF, PNG and
// JPG are accepted; HTML, XML and script files are skipped. A 200 answer with "status": "COMPLETED" means the
// delivery was accepted, but any file in "filesFailed" was NOT stored. 422 = nothing was stored (check the
// files, sending it unchanged will not help); 503 = a temporary storage problem (retry later). A correction after
// a 200 needs a NEW eventId and ALL the files: it replaces the earlier delivery.

export const MAX_PUSH_FILES = 10;
export const MAX_PUSH_BYTES = 25 * 1024 * 1024;
/** How much of PVERP's answer to a design push is kept on the delivery (the API log keeps up to 16 KB). */
export const PUSH_ANSWER_CHARS = 8000;

/** Content type by file name: what PVERP is told each file is. */
const TYPE_BY_EXT: Record<string, string> = {
  svg: "image/svg+xml", pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  // not on PVERP's accepted list but not refused either: sent, and any PVERP skips shows up in filesFailed
  csv: "text/csv", json: "application/json",
};
/** Never sent: PVERP skips them, and they could run in a browser. */
const REFUSED_EXT = /\.(html?|xhtml|xml|xsl|xslt|js|mjs|cjs|jsx|ts|tsx|php|py|rb|pl|sh|bash|bat|cmd|ps1|vbs|exe|dll|jar|wasm)$/i;
const REFUSED_TYPE = /^(text\/html|application\/xhtml\+xml|application\/xml|text\/xml|(application|text)\/(x-)?(java|ecma)script|application\/x-(sh|httpd-php|python|msdownload))\b/i;

export interface PushCandidate { kind?: string; fileName: string; mimeType?: string | null; sizeBytes?: number | null; index?: number }
export interface PushFile { kind?: string; fileName: string; mimeType: string; sizeBytes: number; /** position in the final files (not stored) */ index?: number }
export interface LeftOut { fileName: string; reason: string }

/** The content type a final file is sent with: by its name first (an SVG is always image/svg+xml). */
export function pushContentType(fileName: string, mimeType?: string | null): string {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  return TYPE_BY_EXT[ext] ?? (mimeType?.split(";")[0].trim() || "application/octet-stream");
}

export function refusedFile(fileName: string, mimeType?: string | null): string | null {
  if (REFUSED_EXT.test(fileName)) return "HTML, XML and script files are not sent to PVERP";
  if (mimeType && REFUSED_TYPE.test(mimeType) && !/\.svg$/i.test(fileName)) return `${mimeType.split(";")[0]} files are not sent to PVERP`;
  return null;
}

/**
 * Which files go into the upload, in order, and which are left out (never silently): refused types, files over
 * 25 MB, and any past the 10th. `sizeBytes` should be the real size of the stored file.
 */
export function planPushFiles(files: PushCandidate[]): { send: PushFile[]; left: LeftOut[] } {
  const send: PushFile[] = [];
  const left: LeftOut[] = [];
  for (const f of files) {
    const refused = refusedFile(f.fileName, f.mimeType);
    if (refused) { left.push({ fileName: f.fileName, reason: refused }); continue; }
    const size = f.sizeBytes ?? 0;
    if (size > MAX_PUSH_BYTES) { left.push({ fileName: f.fileName, reason: `${(size / 1024 / 1024).toFixed(1)} MB, over PVERP's 25 MB limit` }); continue; }
    if (send.length >= MAX_PUSH_FILES) { left.push({ fileName: f.fileName, reason: `over PVERP's limit of ${MAX_PUSH_FILES} files` }); continue; }
    send.push({ kind: f.kind, fileName: f.fileName, mimeType: pushContentType(f.fileName, f.mimeType), sizeBytes: size, ...(f.index !== undefined ? { index: f.index } : {}) });
  }
  return { send, left };
}

export interface PushAnswer {
  /** PVERP's "status" (COMPLETED when accepted), null when the answer is not JSON or has none. */
  status: string | null;
  /** Files PVERP did not store, with its reason when it gave one. */
  filesFailed: LeftOut[];
}

/** Reads PVERP's JSON answer to a design push; "filesFailed" may hold names or objects. */
export function readPushAnswer(text: string): PushAnswer {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { status: null, filesFailed: [] }; }
  if (!j || typeof j !== "object") return { status: null, filesFailed: [] };
  // the answer may be wrapped: { data: { status, filesFailed } }
  const o = j as Record<string, unknown>;
  const inner = o.data && typeof o.data === "object" && !Array.isArray(o.data) ? o.data as Record<string, unknown> : null;
  const pick = (k: string) => o[k] ?? inner?.[k];
  const status = typeof pick("status") === "string" ? String(pick("status")) : null;
  const raw = pick("filesFailed");
  const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  const filesFailed = Array.isArray(raw) ? raw.map((x): LeftOut => {
    if (typeof x === "string") return { fileName: x, reason: "" };
    const r = (x ?? {}) as Record<string, unknown>;
    return {
      fileName: str(r.fileName ?? r.filename ?? r.name ?? r.file ?? r.originalName) || JSON.stringify(x).slice(0, 120),
      reason: str(r.reason ?? r.error ?? r.message ?? r.code),
    };
  }) : [];
  return { status, filesFailed };
}

const list = (xs: LeftOut[]) => xs.map((x) => (x.reason ? `${x.fileName} (${x.reason})` : x.fileName)).join(", ");

/**
 * What an admin must look at after an attempt, or null when all is well: files PVERP did not store, an accepted
 * answer whose status is not COMPLETED, files the portal left out, or a 422 (nothing stored).
 */
export function pushWarning(o: { code: number | null; answer: PushAnswer | null; left: LeftOut[] }): string | null {
  const parts: string[] = [];
  const ok = o.code !== null && o.code >= 200 && o.code < 300;
  if (ok && o.answer) {
    if (o.answer.filesFailed.length) parts.push(`PVERP did not store: ${list(o.answer.filesFailed)}`);
    if (o.answer.status !== "COMPLETED") parts.push(o.answer.status ? `PVERP answered status "${o.answer.status}", not COMPLETED` : "PVERP's answer has no \"status\": \"COMPLETED\"");
  }
  if (o.code === 422) parts.push("PVERP stored nothing (HTTP 422): check the files; sending it again unchanged will not help");
  if (o.left.length) parts.push(`Left out by the portal: ${list(o.left)}`);
  return parts.length ? parts.join(". ").slice(0, 2000) : null;
}

/** One attempt as kept on the delivery (newest last, at most 10): what was sent, so PVERP can be told exactly. */
export interface PushAttempt { at: string; attempt: number; httpStatus: number | null; files: PushFile[]; left: LeftOut[] }
export function addAttempt(prev: unknown, a: PushAttempt): PushAttempt[] {
  const arr = Array.isArray(prev) ? (prev as PushAttempt[]) : [];
  return [...arr, a].slice(-10);
}
export function lastAttempt(v: unknown): PushAttempt | null {
  return Array.isArray(v) && v.length ? (v[v.length - 1] as PushAttempt) : null;
}
export const fileLine = (f: Pick<PushFile, "fileName" | "mimeType" | "sizeBytes">) => `${f.fileName} (${f.mimeType}, ${f.sizeBytes.toLocaleString("en-IN")} bytes)`;
