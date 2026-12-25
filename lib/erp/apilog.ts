// The API log: every call between the portal and the ERP, both ways — what came in, what went out, when, and the
// answer. Bodies are kept up to 16 KB each with keys, tickets, tokens and signed-link values hidden. Site-survey
// details read from PVERP are not kept (only their size): the survey stays in PVERP.
import type { ErpClient } from "@prisma/client";
import { db } from "@/lib/db";
import { callerIp, urlBlocked } from "./guard";

const MAX_BODY = 16 * 1024;
const SECRET_KEY = /(token|ticket|secret|password|passwd|otp|signature|api[-_]?key|authorization|access[-_]?code|^code$)/i;

/** Hides secrets in one text: query values of links, long token-like strings, "key": "value" pairs with secret names. */
export function redactText(s: string): string {
  const token = (t: string) => t.replace(/[A-Za-z0-9_-]{32,}/g, (m) => (/^[a-f0-9]{64}$/i.test(m) ? m : "…hidden…"));
  // Host names stay readable (an ngrok tunnel's is long); the path and the query of a link are checked.
  return s.split(/(https?:\/\/[^\s"'<>/?#]+)/).map((part, i) => (i % 2 ? part : token(part
    .replace(/^([^\s"'?#<>]*)\?[^\s"'#<>]*/, (m, path: string) => (i > 0 ? `${path}?…` : m))
    .replace(/\/(sso|p|q)\/[A-Za-z0-9_-]{16,}/g, "/$1/…")))).join("");
}

function redactJson(v: unknown, depth = 0): unknown {
  if (depth > 12) return "…";
  if (typeof v === "string") return redactText(v);
  if (Array.isArray(v)) return v.map((x) => redactJson(x, depth + 1));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) =>
      [k, SECRET_KEY.test(k) && (typeof x === "string" || typeof x === "number") ? "…hidden…" : redactJson(x, depth + 1)]));
  }
  return v;
}

/** A body as it is kept in the log: JSON pretty-printed with secrets hidden, cut at 16 KB. */
export function bodyForLog(text: string | null | undefined, contentType?: string | null): string | null {
  if (text == null || text === "") return null;
  let out: string;
  try { out = JSON.stringify(redactJson(JSON.parse(text)), null, 2); } catch {
    out = /json|text|xml|html|x-www-form/i.test(contentType ?? "text") ? redactText(text) : `(${text.length} bytes of ${contentType})`;
  }
  return out.length > MAX_BODY ? `${out.slice(0, MAX_BODY)}\n… (cut: ${out.length} characters in all)` : out;
}

type Who = Pick<ErpClient, "id" | "name"> | null | undefined;

export interface LogRow {
  direction: "IN" | "OUT"; client?: Who; what?: string | null; method: string; url: string; status?: number | null; ok: boolean; blocked?: boolean;
  ms: number; ip?: string | null; ipChain?: string | null; error?: string | null; reqBody?: string | null; resBody?: string | null; reqBytes?: number | null; resBytes?: number | null;
}

export async function writeApiLog(r: LogRow) {
  try {
    await db.apiLog.create({
      data: {
        direction: r.direction, erpClientId: r.client?.id ?? null, clientName: r.client?.name ?? null, what: r.what?.slice(0, 180) ?? null,
        method: r.method, url: redactText(r.url).slice(0, 2000), status: r.status ?? null, ok: r.ok, blocked: !!r.blocked, ms: Math.max(0, Math.round(r.ms)),
        ip: r.ip?.slice(0, 64) ?? null, ipChain: r.ipChain ?? null, error: r.error ? redactText(r.error).slice(0, 2000) : null,
        reqBody: r.reqBody ?? null, resBody: r.resBody ?? null, reqBytes: r.reqBytes ?? null, resBytes: r.resBytes ?? null,
      },
    });
  } catch (e) {
    console.error("[api log]", e); // the log never stops a call
  }
}

// ------------------------------------------------------------------ calls in (ERP → portal)

/** What authenticateErp found out about a call, read back by the log wrapper. */
const notes = new WeakMap<Request, { client?: Who; blocked?: boolean; test?: boolean }>();
const logged = new WeakSet<Request>();
export const noteCall = (req: Request, n: { client?: Who; blocked?: boolean; test?: boolean }) => notes.set(req, { ...notes.get(req), ...n });

const WHAT: [RegExp, string, string?][] = [
  [/\/design-requests\/[^/]+\/cancel$/, "Cancel a design"],
  [/\/design-requests\/[^/]+\/reopen$/, "Reopen a design"],
  [/\/design-requests\/[^/]+\/deliverables$/, "Final design files"],
  [/\/design-requests\/[^/]+$/, "Track a design"],
  [/\/design-requests$/, "Ask for a design", "Designs changed since"],
  [/\/surveys\/[^/]+\/files$/, "Survey files"],
  [/\/surveys\/[^/]+\/status$/, "Survey status"],
  [/\/surveys\/[^/]+\/cancel$/, "Cancel a survey"],
  [/\/surveys\/[^/]+\/deliverables$/, "Final design files (survey)"],
  [/\/surveys$/, "Full survey", "Surveys changed since"],
  [/\/quotes$/, "Create a quotation", "Quotations of an inquiry"],
  [/\/inquiries\/[^/]+$/, "Lead status / salesperson"],
  [/\/users$/, "Sales & design team"],
  [/\/sso$/, "Sign a user in (SSO)"],
];
const whatOf = (method: string, path: string, body?: string | null) => {
  const m = WHAT.find(([re]) => re.test(path));
  // a create with "replaces": a new design request in place of an earlier one
  if (method === "POST" && /\/design-requests$/.test(path) && body && /"replaces"\s*:\s*"/.test(body)) {
    let was = "";
    try { was = String((JSON.parse(body) as { replaces?: unknown }).replaces ?? "").slice(0, 64); } catch { /* cut or not JSON */ }
    return `Ask for a new design${was ? ` (replaces ${was})` : " (replaces an earlier one)"}`;
  }
  return m ? (method === "GET" && m[2] ? m[2] : m[1]) : null;
};

/** Wraps an ERP API route handler: the call and its answer go into the API log. */
export function withApiLog<A extends unknown[]>(handler: (req: Request, ...a: A) => Promise<Response>): (req: Request, ...a: A) => Promise<Response> {
  return async (req: Request, ...a: A) => {
    if (logged.has(req)) return handler(req, ...a); // one route calling another: logged once
    logged.add(req);
    const t0 = performance.now();
    const u = new URL(req.url);
    const ct = req.headers.get("content-type");
    const len = Number(req.headers.get("content-length") ?? 0);
    const small = req.method !== "GET" && /json|text|x-www-form-urlencoded/i.test(ct ?? "") && len <= 256 * 1024;
    const reqText = small ? req.clone().text().catch(() => null) : null;
    let res: Response | null = null, error: string | null = null;
    try {
      res = await handler(req, ...a);
      return res;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      const n = notes.get(req) ?? {};
      const { ip, chain } = callerIp(req);
      const rct = res?.headers.get("content-type") ?? null;
      const resText = res && /json|text/i.test(rct ?? "") ? await res.clone().text().catch(() => null) : null;
      const body = reqText ? await reqText : null;
      const replayed = res?.headers.get("idempotent-replayed") === "true" ? "same Idempotency-Key: first answer given again" : null;
      await writeApiLog({
        direction: "IN", client: n.client, what: [whatOf(req.method, u.pathname, body), replayed, n.test ? "test mode, no signature" : null].filter(Boolean).join(" · ") || null, method: req.method, url: u.pathname + u.search,
        status: res?.status ?? 500, ok: !!res && res.status < 400, blocked: !!n.blocked, ms: performance.now() - t0, ip, ipChain: chain, error,
        reqBody: body !== null ? bodyForLog(body, ct) : len ? `(${len} bytes${ct ? `, ${ct.split(";")[0]}` : ""})` : null,
        resBody: bodyForLog(resText, rct), reqBytes: len || (body?.length ?? null), resBytes: resText?.length ?? null,
      });
    }
  };
}

// ------------------------------------------------------------------ calls out (portal → ERP)

export class ErpCallError extends Error {
  constructor(message: string, readonly blocked = false) { super(message); }
}

type Out = { status: number; ok: boolean; text: string; contentType: string | null };

/** Every occurrence of the given secrets (e.g. a one-time code) replaced by dots, for the log. */
export function hideSecrets<T extends string | null | undefined>(s: T, secrets: readonly string[] | undefined): T {
  if (!s || !secrets?.length) return s;
  let out: string = s;
  for (const x of secrets) if (x && x.length >= 4) out = out.split(x).join("••••••");
  return out as T;
}

/**
 * Calls PVERP: only an address on the connection's domain (when one is set), redirects followed by hand and
 * checked the same way, answer read up to `maxBytes`. Logged with its answer; `keepBody: false` keeps only sizes.
 * `hide`: values (such as a one-time code in a WhatsApp text) that never go into the log, in the request, the
 * answer or the error.
 */
export async function erpFetch(
  client: Pick<ErpClient, "id" | "name" | "allowedDomain" | "fileHosts"> & Partial<Pick<ErpClient, "testOpenUntil">>,
  url: string,
  init: { method?: string; body?: string | FormData; headers?: Record<string, string>; timeoutMs?: number },
  o: { what: string; keepBody?: boolean; maxBytes?: number; hide?: readonly string[] },
): Promise<Out> {
  const t0 = performance.now();
  const method = init.method ?? "GET";
  const keep = o.keepBody !== false;
  const max = o.maxBytes ?? 2_000_000;
  let status: number | null = null, text = "", ct: string | null = null, error: string | null = null, blocked = false;
  try {
    let u = url, m = method, body = init.body;
    for (let hop = 0; ; hop++) {
      const why = urlBlocked(client, u);
      if (why) { blocked = true; throw new ErpCallError(why, true); }
      const res = await fetch(u, { method: m, body, redirect: "manual", headers: init.headers, signal: AbortSignal.timeout(init.timeoutMs ?? 20_000) });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        if (hop >= 3) throw new ErpCallError("Too many redirects");
        u = new URL(loc, u).toString();
        if (res.status !== 307 && res.status !== 308) { m = "GET"; body = undefined; }
        continue;
      }
      status = res.status;
      ct = res.headers.get("content-type");
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > max) throw new ErpCallError(`Answer larger than ${Math.round(max / 1_000_000)} MB`);
      text = await res.text();
      if (text.length > max) throw new ErpCallError(`Answer larger than ${Math.round(max / 1_000_000)} MB`);
      return { status, ok: res.ok, text, contentType: ct };
    }
  } catch (e) {
    error = e instanceof Error ? (e.name === "TimeoutError" ? `No answer within ${Math.round((init.timeoutMs ?? 20_000) / 1000)} seconds` : `${e.message}${(e as { cause?: { code?: string } }).cause?.code ? ` (${(e as { cause: { code: string } }).cause.code})` : ""}`) : String(e);
    throw e;
  } finally {
    const h = (x: string | null) => hideSecrets(x, o.hide);
    await writeApiLog({
      direction: "OUT", client, what: o.what, method, url, status, ok: status !== null && status < 400 && !error, blocked, ms: performance.now() - t0, error: h(error),
      reqBody: h(typeof init.body === "object" && init.body ? formForLog(init.body) : keep ? bodyForLog(init.body ?? null, init.headers?.["content-type"]) : init.body ? `(${init.body.length} bytes, not kept)` : null),
      resBody: h(keep ? bodyForLog(text, ct) : text ? `(${text.length} characters, not kept: the details stay in PVERP)` : null),
      reqBytes: typeof init.body === "string" ? init.body.length : init.body ? formBytes(init.body) : null, resBytes: text.length || null,
    });
  }
}

/** A multipart body for the log: its text fields (secrets hidden) and its files by name and size, never their bytes. */
function formForLog(f: FormData) {
  const parts: string[] = [];
  for (const [k, v] of f.entries()) {
    if (typeof v === "string") parts.push(`${k}: ${bodyForLog(v, v.trim().startsWith("{") ? "application/json" : "text/plain")}`);
    else parts.push(`${k}: file ${(v as File).name} (${(v as File).type || "?"}, ${v.size} bytes)`);
  }
  return parts.join("\n").slice(0, 16 * 1024);
}
const formBytes = (f: FormData) => { let n = 0; for (const [, v] of f.entries()) n += typeof v === "string" ? v.length : v.size; return n; };

/** A file download from PVERP's link, logged without its contents. */
export async function logFileFetch(client: Who, url: string, what: string, t0: number, r: { status?: number | null; bytes?: number | null; error?: string | null; blocked?: boolean }) {
  await writeApiLog({ direction: "OUT", client, what, method: "GET", url, status: r.status ?? null, ok: !r.error, blocked: r.blocked, ms: performance.now() - t0, error: r.error ?? null, resBytes: r.bytes ?? null, resBody: r.bytes ? `(${r.bytes} bytes of file, not kept in the log)` : null });
}

/** Deletes old rows (run by the scheduler): API log after API_LOG_DAYS (90), sign-in log after LOGIN_LOG_DAYS (365), Idempotency-Keys after 24 h. */
export async function pruneLogs(now = Date.now()) {
  const days = (name: string, d: number) => Math.max(7, Number(process.env[name]) || d) * 86_400_000;
  await db.apiLog.deleteMany({ where: { at: { lt: new Date(now - days("API_LOG_DAYS", 90)) } } });
  await db.loginLog.deleteMany({ where: { at: { lt: new Date(now - days("LOGIN_LOG_DAYS", 365)) } } });
  await (await import("./idempotency")).pruneIdempotency(now);
}
