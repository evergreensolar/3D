// A tiny in-memory cache with a time limit, for values that are slow to work out and may be a little stale.
// The site runs as one Node process, so one map on globalThis is enough (it also survives dev reloads).
// The map is capped so it cannot grow without end.

type Entry = { at: number; ttl: number; value: Promise<unknown> };
const g = globalThis as unknown as { __evgMemo?: Map<string, Entry> };
const store = (g.__evgMemo ??= new Map());
const MAX = 500;

/** Returns the cached value for `key` if it is younger than `ttlMs`, else runs `make` and caches it. */
export function memo<T>(key: string, ttlMs: number, make: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && now - hit.at < hit.ttl) return hit.value as Promise<T>;
  // Cache the promise itself, so callers that arrive at the same time share one run.
  const value = make();
  store.set(key, { at: now, ttl: ttlMs, value });
  // A failure is not cached: the next call tries again.
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key); });
  if (store.size > MAX) {
    for (const [k, e] of store) if (now - e.at >= e.ttl) store.delete(k);
    // Still too big: drop the oldest entries (a Map keeps insertion order).
    for (const k of store.keys()) { if (store.size <= MAX) break; store.delete(k); }
  }
  return value;
}

/** Forget a cached value (e.g. after the data behind it changed). */
export function forget(key: string) {
  store.delete(key);
}
