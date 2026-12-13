// Request signing shared by both directions of the ERP link (docs/erp-api.md):
//   Authorization: Bearer <API key>           (ERP → portal only)
//   X-Timestamp:   Unix seconds
//   X-Signature:   sha256=<hex HMAC-SHA256(secret, timestamp + "." + raw body)>
// A timestamp more than 5 minutes away from now is rejected.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const MAX_SKEW_SEC = 300;

export const signBody = (secret: string, ts: number | string, body: Buffer | string) =>
  "sha256=" + createHmac("sha256", secret).update(`${ts}.`).update(body).digest("hex");

export function signatureHeaders(secret: string, body: string, now = Date.now()) {
  const ts = Math.floor(now / 1000);
  return { "X-Timestamp": String(ts), "X-Signature": signBody(secret, ts, body) };
}

/** Checks X-Timestamp / X-Signature. Returns an error message, or null when valid. */
export function checkSignature(secret: string, ts: string | null, sig: string | null, body: Buffer, now = Date.now()): string | null {
  if (!ts || !/^\d{9,11}$/.test(ts)) return "Missing or bad X-Timestamp (Unix seconds)";
  if (Math.abs(now / 1000 - Number(ts)) > MAX_SKEW_SEC) return "X-Timestamp is more than 5 minutes off — check the clock";
  if (!sig || !/^sha256=[a-f0-9]{64}$/i.test(sig)) return "Missing or bad X-Signature (sha256=<hex>)";
  const want = Buffer.from(signBody(secret, ts, body));
  const got = Buffer.from(sig.toLowerCase());
  return want.length === got.length && timingSafeEqual(want, got) ? null : "Signature does not match";
}

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
/** A new API key: evg_live_… for the real connection, evg_test_… for a sandbox connection (PVERP testing). */
export const newApiKey = (test = false) => `evg_${test ? "test" : "live"}_${randomBytes(24).toString("base64url")}`;
export const isTestKey = (prefix: string) => prefix.startsWith("evg_test_");
export const newSecret = () => randomBytes(32).toString("hex");
