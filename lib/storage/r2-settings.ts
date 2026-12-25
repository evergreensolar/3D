// The four values of the Cloudflare R2 connection: account, bucket, Access Key ID, Secret Access Key. Entered by an
// admin on Admin → File storage (AppSetting "fileStorage", the secret encrypted like the AI keys), or set on the host
// as R2_ACCOUNT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY, which then win.
import { z } from "zod";
import { db } from "@/lib/db";
import { hostEnvValue } from "@/lib/config";
import { decryptKey, encryptKey } from "@/lib/ai/settings";

const KEY = "fileStorage";

export interface R2Connection {
  source: "host" | "saved";
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Which bucket files are in: records of one bucket say nothing about another. */
export const targetOf = (c: Pick<R2Connection, "endpoint" | "bucket">) => `${c.endpoint}|${c.bucket}`;

interface Saved { endpoint: string; bucket: string; accessKeyId: string; secretEnc: string; secretLast4: string; by?: string; at?: string }

/** Only Cloudflare's own addresses: the secret is never sent anywhere else. (R2_ALLOW_ANY_ENDPOINT: tests only.) */
const R2_HOST = /^[0-9a-f]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com$/;

/** "0123…abcd" (the account ID) or the S3 API address from the Cloudflare page, with or without the bucket at its end. */
export function parseAccount(v: string): { endpoint: string; bucket: string | null } | null {
  const s = v.trim();
  if (/^[0-9a-f]{32}$/i.test(s)) return { endpoint: `https://${s.toLowerCase()}.r2.cloudflarestorage.com`, bucket: null };
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  if (u.username || u.password) return null;
  const any = process.env.R2_ALLOW_ANY_ENDPOINT === "true";
  if (!any && (u.protocol !== "https:" || u.port || !R2_HOST.test(u.hostname))) return null;
  return { endpoint: u.origin, bucket: decodeURIComponent(u.pathname.split("/")[1] ?? "") || null };
}

const ACCOUNT_HELP = "Enter the account ID (32 letters and digits) or the address ending in .r2.cloudflarestorage.com";
export const connectionInput = z.object({
  account: z.string().trim().min(1, ACCOUNT_HELP).max(300),
  bucket: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "Bucket name: small letters, digits and hyphens only"),
  // empty = keep the saved one
  accessKeyId: z.string().trim().max(200).regex(/^[\w-]*$/, "Access Key ID: letters and digits only"),
  secretAccessKey: z.string().trim().max(400).regex(/^[\x21-\x7e]*$/, "Secret Access Key: letters and digits only"),
});

export function hostConnection(): R2Connection | null {
  const [account, bucket, accessKeyId, secretAccessKey] = ["R2_ACCOUNT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"].map((n) => hostEnvValue(n)?.trim());
  const a = account ? parseAccount(account) : null;
  if (!a || !bucket || !accessKeyId || !secretAccessKey) return null;
  return { source: "host", endpoint: a.endpoint, bucket, accessKeyId, secretAccessKey };
}

/** Some of the host variables are set, but not (rightly) all four: said on the page instead of nothing happening. */
export function hostConnectionProblem(): string | null {
  const names = ["R2_ACCOUNT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
  const missing = names.filter((n) => !hostEnvValue(n)?.trim());
  if (missing.length === 4 || hostConnection()) return null;
  return missing.length ? `Set on the host too: ${missing.join(", ")}.` : `R2_ACCOUNT on the host is not right. ${ACCOUNT_HELP}.`;
}

async function readSaved(): Promise<Saved | null> {
  const v = (await db.appSetting.findUnique({ where: { key: KEY } }))?.value as unknown as Partial<Saved> | undefined;
  return v?.endpoint && v.bucket && v.accessKeyId && v.secretEnc ? (v as Saved) : null;
}

export async function savedConnection(): Promise<R2Connection | null> {
  const v = await readSaved();
  if (!v) return null;
  let secretAccessKey = "";
  // SESSION_SECRET was changed: the secret cannot be read any more and has to be entered again
  try { secretAccessKey = decryptKey(v.secretEnc); } catch { return null; }
  return secretAccessKey ? { source: "saved", endpoint: v.endpoint, bucket: v.bucket, accessKeyId: v.accessKeyId, secretAccessKey } : null;
}

export async function saveConnection(c: Omit<R2Connection, "source">, by: string) {
  const value: Saved = { endpoint: c.endpoint, bucket: c.bucket, accessKeyId: c.accessKeyId, secretEnc: encryptKey(c.secretAccessKey), secretLast4: c.secretAccessKey.slice(-4), by, at: new Date().toISOString() };
  await db.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: value as never }, update: { value: value as never } });
}

/**
 * The connection to use. Files already are in `target`: only a connection to that bucket will do (a host variable
 * changed to another bucket must not make every file look missing).
 */
export async function connectionFor(target: string | null): Promise<R2Connection | null> {
  const host = hostConnection();
  if (host && (!target || targetOf(host) === target)) return host;
  const saved = await savedConnection();
  return saved && (!target || targetOf(saved) === target) ? saved : null;
}

/** What the admin page may see: no keys, only their last 4 characters. */
export async function publicConnection() {
  const host = hostConnection();
  if (host) return { source: "host" as const, endpoint: host.endpoint, bucket: host.bucket, keyLast4: host.accessKeyId.slice(-4), secretLast4: host.secretAccessKey.slice(-4) };
  const v = await readSaved();
  return v ? { source: "saved" as const, endpoint: v.endpoint, bucket: v.bucket, keyLast4: v.accessKeyId.slice(-4), secretLast4: v.secretLast4 } : null;
}
