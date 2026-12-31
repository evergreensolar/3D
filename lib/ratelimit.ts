// In-memory rate limits (one app process, as on Hostinger). Fixed windows: each key has a count that restarts when
// its window ends. `cost` lets one request count as several (e.g. a batch of price previews).
// Works in the Node runtime and in middleware (the map lives on globalThis, so it survives module reloads).

import { visitorIp } from "@/lib/erp/guard";

type Bucket = { start: number; n: number };
const g = globalThis as unknown as { __evgRate?: Map<string, Bucket> };
const buckets = () => (g.__evgRate ??= new Map());

function prune(now: number) {
  const m = buckets();
  if (m.size < 20_000) return;
  // windows are at most a day long: anything older than that has expired
  for (const [k, b] of m) if (now - b.start > 86_400_000) m.delete(k);
  if (m.size >= 20_000) m.clear(); // still too many keys (a flood of addresses): start again rather than grow
}

/** True when `key` has used up `max` within `windowMs` (the attempt is then not counted). */
export function overLimit(key: string, max: number, windowMs: number, cost = 1): boolean {
  const now = Date.now();
  prune(now);
  const m = buckets();
  let b = m.get(key);
  if (!b || now - b.start >= windowMs) { b = { start: now, n: 0 }; m.set(key, b); }
  if (b.n + cost > max) return true;
  b.n += cost;
  return false;
}

/** Seconds until `key`'s window restarts (for a Retry-After header). */
export function retryAfter(key: string, windowMs: number): number {
  const b = buckets().get(key);
  return b ? Math.max(1, Math.ceil((b.start + windowMs - Date.now()) / 1000)) : 1;
}

/** The caller's address as the proxy in front of the app reports it (not what the caller writes). */
export function ipOf(req: Request | { headers: Headers }): string {
  return visitorIp(req) ?? "unknown";
}
