// What went wrong with the file storage: "not there" and "not answering" are different things. A file that is not
// there may be left out or made again; storage that does not answer must never lead to a deletion or a poorer copy.

/** The file storage (Cloudflare R2) cannot be reached, or refuses, and the server has no copy of its own. */
export class StorageUnavailableError extends Error {
  readonly code = "STORAGE_UNAVAILABLE";
  constructor(message = "The file storage is not answering. Please try again in a minute.") {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

/** By its code, not by class: each server bundle holds its own copy of this module. */
export const isStorageUnavailable = (e: unknown) => (e as { code?: string } | null)?.code === "STORAGE_UNAVAILABLE";

/** For readers that go on without a missing file: null when it is not there; an outage is passed on. */
export const nullIfMissing = (e: unknown): null => {
  if (isStorageUnavailable(e)) throw e;
  return null;
};

type AwsError = { name?: string; Code?: string; code?: string; message?: string; $metadata?: { httpStatusCode?: number } } | null;

/** "No such file" (disk ENOENT, S3 NoSuchKey / 404), not a missing bucket and not a failed read. */
export function isMissing(e: unknown) {
  const x = e as AwsError;
  if (!x || x.name === "NoSuchBucket" || x.Code === "NoSuchBucket") return false;
  return x.code === "ENOENT" || x.name === "NoSuchKey" || x.Code === "NoSuchKey" || x.name === "NotFound" || x.$metadata?.httpStatusCode === 404;
}

/** The same shape as the disk's own "no such file". */
export const missing = (key: string) => Object.assign(new Error(`ENOENT: no such file, open '${key}'`), { code: "ENOENT" });

/** An R2 error in plain words, for the admin (never holds a key or a signature). */
export function explainR2(e: unknown): string {
  const x = e as AwsError;
  const name = x?.Code || x?.name || "", code = x?.code ?? "", http = x?.$metadata?.httpStatusCode;
  if (name === "NoSuchBucket") return "The bucket does not exist in this Cloudflare account (check the bucket name and the account).";
  if (name === "InvalidAccessKeyId" || (http === 401 && name !== "SignatureDoesNotMatch")) return "Cloudflare does not know this Access Key ID (check it, or the token was deleted).";
  if (name === "SignatureDoesNotMatch") return "The Secret Access Key does not belong to this Access Key ID (paste it again).";
  if (name === "RequestTimeTooSkewed") return "The clock of this server is wrong, so Cloudflare refuses its requests (tell the hosting company).";
  if (name === "AccessDenied" || http === 403) return "Cloudflare refused: the token has no \"Object Read & Write\" permission for this bucket.";
  if (isMissing(e)) return "The file is not in the bucket.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "The account address was not found (check the account ID).";
  if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EPIPE" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return "The connection to Cloudflare failed.";
  if (/certificate|SSL|TLS/i.test(`${code} ${x?.message}`)) return "No secure connection to this address (check the account ID).";
  if (/Timeout|Abort|Stalled/i.test(name) || code === "ETIMEDOUT") return "Cloudflare did not answer in time.";
  if (http && http >= 500) return `Cloudflare has a problem right now (HTTP ${http}).`;
  if (http === 429 || name === "SlowDown") return "Cloudflare asked to slow down.";
  return `Unexpected answer${http ? ` (HTTP ${http})` : ""}: ${(x?.message || name || "unknown error").replace(/https?:\/\/\S+/g, "…").slice(0, 200)}`;
}
