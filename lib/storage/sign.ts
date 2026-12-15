// HMAC-signed URLs for the local storage driver (and for worker render pages).
import { createHmac, timingSafeEqual } from "node:crypto";

const secret = () => {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET missing");
  return s;
};

export function sign(value: string, exp: number): string {
  return createHmac("sha256", secret()).update(`${value}\n${exp}`).digest("base64url");
}

export function verify(value: string, exp: number, sig: string): boolean {
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = Buffer.from(sign(value, exp));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/**
 * The expiry, rounded up to a step (at most an hour, at most the lifetime itself): the same file gets the same address
 * for a while, so the browser reuses the copy it already has instead of downloading the model again on every page.
 * A link then lives between ttl and 2 × ttl.
 */
export function stableExpiry(ttlSec: number, nowSec = Math.floor(Date.now() / 1000)) {
  const step = Math.max(60, Math.min(3600, Math.floor(ttlSec)));
  return Math.ceil((nowSec + ttlSec) / step) * step;
}

export function signedQuery(value: string, ttlSec: number, extra: Record<string, string> = {}) {
  const exp = stableExpiry(ttlSec);
  return new URLSearchParams({ ...extra, exp: String(exp), sig: sign(value + (extra.dl ?? ""), exp) }).toString();
}
