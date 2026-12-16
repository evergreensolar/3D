// Robust download for big files (3D models, panels.json): byte progress, 4 MB parts over HTTP ranges, a stall
// watchdog that aborts a part when no bytes arrive for a while and tries it again, and a browser-side copy so the
// same model is not downloaded again on the next visit. A proxy (Cloudflare / LiteSpeed on the host) that holds or
// drops one long response used to leave the viewer on "Loading 3D design…" for ever.

export interface FetchProgress {
  loaded: number;
  /** 0 when the size is not known yet. */
  total: number;
  /** Set while a part is being tried again after a stall or a network error. */
  retry?: { attempt: number; of: number; reason: string };
  /** The copy kept in this browser was used. */
  cached?: boolean;
}

export interface FetchFileOptions {
  onProgress?: (p: FetchProgress) => void;
  signal?: AbortSignal;
  /** Bytes per part (default 4 MB). */
  partBytes?: number;
  /** Abort a part when no byte arrives for this long (default 30 s). */
  stallMs?: number;
  /** Tries per part (default 5). */
  tries?: number;
  /** Keep a copy in the browser (Cache Storage), keyed by the address without its signature. */
  cache?: boolean;
}

const MB = 1024 * 1024;
const CACHE = "evg-files-v1";
/** Models kept in the browser. */
const KEEP = 15;

export class StallError extends Error {}

/** Same-origin addresses of our own file route take byte ranges; others (signed S3 links) are read in one go. */
function rangeable(url: string) {
  try {
    const u = new URL(url, typeof location !== "undefined" ? location.href : "http://localhost");
    return (typeof location === "undefined" || u.origin === location.origin) && u.pathname.startsWith("/api/files/");
  } catch {
    return false;
  }
}

const cacheKey = (url: string) => {
  const u = new URL(url, typeof location !== "undefined" ? location.href : "http://localhost");
  return `${u.origin}${u.pathname}`;
};

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches !== "undefined" ? await caches.open(CACHE) : null;
  } catch {
    return null;
  }
}

/** Reads a response body with a stall watchdog; returns the bytes. */
async function readBody(res: Response, ctrl: AbortController, stallMs: number, onBytes: (n: number) => void): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  if (!res.body) {
    const b = new Uint8Array(await res.arrayBuffer());
    onBytes(b.byteLength);
    return [b];
  }
  const reader = res.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(new StallError(`no data for ${Math.round(stallMs / 1000)} s`)), stallMs);
  };
  arm();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      onBytes(value.byteLength);
      arm();
    }
  } finally {
    clearTimeout(timer);
  }
  return parts;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); rej(signal.reason ?? new Error("Aborted")); }, { once: true });
  });

function join(parts: Uint8Array[], size: number) {
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out.buffer;
}

/** Downloads a file as an ArrayBuffer. Throws a readable Error when every try failed. */
export async function fetchFile(url: string, opts: FetchFileOptions = {}): Promise<ArrayBuffer> {
  const partBytes = opts.partBytes ?? 4 * MB;
  const stallMs = opts.stallMs ?? 30_000;
  const tries = opts.tries ?? 5;
  const ranges = rangeable(url);
  const cache = opts.cache && ranges ? await openCache() : null;

  let total = 0;
  let etag: string | null = null;
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const report = (extra: Partial<FetchProgress> = {}) => opts.onProgress?.({ loaded, total, ...extra });

  // With a kept copy the first part is small: it only has to tell the size and version (ETag) of the file.
  const firstBytes = cache ? Math.min(partBytes, 256 * 1024) : partBytes;

  // One request with retries. `from` = first byte wanted (ranges only).
  async function attempt(from: number): Promise<{ res: Response; ctrl: AbortController }> {
    let last: unknown;
    for (let i = 1; i <= tries; i++) {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("Aborted");
      const ctrl = new AbortController();
      const stop = () => ctrl.abort(opts.signal?.reason);
      opts.signal?.addEventListener("abort", stop, { once: true });
      // waiting for the first byte counts as a stall too
      const firstByte = setTimeout(() => ctrl.abort(new StallError(`the server did not answer for ${Math.round(stallMs / 1000)} s`)), stallMs);
      try {
        const headers: Record<string, string> = {};
        if (ranges) {
          headers.range = `bytes=${from}-${from + (from === 0 ? firstBytes : partBytes) - 1}`;
          if (etag) headers["if-range"] = etag;
        }
        const res = await fetch(url, { headers, signal: ctrl.signal, cache: ranges ? "no-store" : "default" });
        clearTimeout(firstByte);
        if (res.status === 403) throw Object.assign(new Error("The link to this file has expired. Reload the page."), { fatal: true });
        if (res.status === 404) throw Object.assign(new Error("The file was not found on the server."), { fatal: true });
        if (!res.ok) throw new Error(`server answered ${res.status}`);
        return { res, ctrl };
      } catch (e) {
        clearTimeout(firstByte);
        opts.signal?.removeEventListener("abort", stop);
        if ((e as { fatal?: boolean }).fatal || opts.signal?.aborted) throw e;
        last = ctrl.signal.reason instanceof StallError ? ctrl.signal.reason : e;
        if (i < tries) {
          report({ retry: { attempt: i + 1, of: tries, reason: (last as Error)?.message ?? "network error" } });
          await sleep(Math.min(8000, 1000 * 2 ** (i - 1)), opts.signal);
        }
      }
    }
    throw new Error(`Download failed after ${tries} tries: ${(last as Error)?.message ?? "network error"}`);
  }

  // A part's body, with retries of the whole part when the body stalls midway.
  async function part(from: number): Promise<{ res: Response; bytes: Uint8Array[] }> {
    let last: unknown;
    for (let i = 1; i <= tries; i++) {
      const { res, ctrl } = await attempt(from);
      const before = loaded;
      try {
        const bytes = await readBody(res, ctrl, stallMs, (n) => { loaded += n; report(); });
        return { res, bytes };
      } catch (e) {
        loaded = before;
        if (opts.signal?.aborted) throw opts.signal.reason ?? e;
        last = ctrl.signal.reason instanceof StallError ? ctrl.signal.reason : e;
        if (i < tries) {
          report({ retry: { attempt: i + 1, of: tries, reason: (last as Error)?.message ?? "connection dropped" } });
          await sleep(Math.min(8000, 1000 * 2 ** (i - 1)), opts.signal);
        }
      }
    }
    throw new Error(`Download failed after ${tries} tries: ${(last as Error)?.message ?? "connection dropped"}`);
  }

  // First part: tells the size and version (ETag); a server without ranges sends everything (200).
  const first = await part(0);
  const size = (first.bytes as Uint8Array[]).reduce((s, b) => s + b.byteLength, 0);
  if (first.res.status !== 206) {
    total = size;
    report();
    return join(first.bytes, size);
  }
  const cr = /\/(\d+)\s*$/.exec(first.res.headers.get("content-range") ?? "");
  total = cr ? Number(cr[1]) : size;
  etag = first.res.headers.get("etag");

  // The same file (same ETag) kept from an earlier visit?
  if (cache && etag) {
    try {
      const hit = await cache.match(cacheKey(url));
      if (hit && hit.headers.get("x-evg-etag") === etag) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength === total) {
          loaded = total;
          report({ cached: true });
          return buf;
        }
      }
    } catch { /* fall through to downloading */ }
  }

  chunks.push(...first.bytes);
  report();
  while (loaded < total) {
    const next = await part(loaded);
    if (next.res.status !== 206) {
      // the file changed on the server between parts (If-Range failed): start over with the full new file
      const n = next.bytes.reduce((s, b) => s + b.byteLength, 0);
      chunks.length = 0;
      chunks.push(...next.bytes);
      loaded = n;
      total = n;
      etag = next.res.headers.get("etag");
      break;
    }
    chunks.push(...next.bytes);
  }
  const buf = join(chunks, loaded);
  if (cache && etag) {
    try {
      const key = cacheKey(url);
      await cache.delete(key);
      await cache.put(key, new Response(buf.slice(0), { headers: { "x-evg-etag": etag, "content-type": first.res.headers.get("content-type") ?? "application/octet-stream" } }));
      // keep the last few models only (oldest first in the list)
      const keys = await cache.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) await cache.delete(k);
    } catch { /* storage full or private mode: fine */ }
  }
  return buf;
}

/** "12.3 of 85.0 MB" */
export function mbText(p: FetchProgress) {
  const f = (n: number) => (n / MB).toFixed(n < 10 * MB ? 1 : 0);
  return p.total ? `${f(p.loaded)} of ${f(p.total)} MB` : `${f(p.loaded)} MB`;
}
