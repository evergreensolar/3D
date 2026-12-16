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
  /** Failed tries in a row per part before giving up (default 5); a try that brought bytes does not count. */
  tries?: number;
  /** Parts downloaded at the same time (default 3). */
  parallel?: number;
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

/** Reads a response body with a stall watchdog into `into` (bytes received before a stall stay there). */
async function readBody(res: Response, ctrl: AbortController, stallMs: number, into: Uint8Array[], onBytes: (n: number) => void): Promise<void> {
  if (!res.body) {
    const b = new Uint8Array(await res.arrayBuffer());
    into.push(b);
    onBytes(b.byteLength);
    return;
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
      into.push(value);
      onBytes(value.byteLength);
      arm();
    }
  } finally {
    clearTimeout(timer);
  }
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

class Changed extends Error {}
const fatal = (m: string) => Object.assign(new Error(m), { fatal: true });
const size = (parts: Uint8Array[]) => parts.reduce((n, b) => n + b.byteLength, 0);

/** Downloads a file as an ArrayBuffer. Throws a readable Error when every try failed. */
export async function fetchFile(url: string, opts: FetchFileOptions = {}): Promise<ArrayBuffer> {
  try {
    return await download(url, opts);
  } catch (e) {
    if (!(e instanceof Changed)) throw e;
    return download(url, opts); // the file was replaced on the server while downloading: once more, from the start
  }
}

async function download(url: string, opts: FetchFileOptions): Promise<ArrayBuffer> {
  const partBytes = opts.partBytes ?? 4 * MB;
  const stallMs = opts.stallMs ?? 30_000;
  const tries = opts.tries ?? 5;
  const parallel = Math.max(1, opts.parallel ?? 3);
  const ranges = rangeable(url);
  const cache = opts.cache && ranges ? await openCache() : null;

  let total = 0;
  let etag: string | null = null;
  let loaded = 0;
  const report = (extra: Partial<FetchProgress> = {}) => opts.onProgress?.({ loaded, total, ...extra });

  /**
   * Bytes `start`…`end` (or the whole file without ranges). A request that stalls or drops is asked again for the
   * bytes still missing only, so nothing already received is lost; `tries` failures in a row without progress fail.
   */
  async function get(start: number, wanted: number | null): Promise<{ parts: Uint8Array[]; res: Response }> {
    const parts: Uint8Array[] = [];
    let end = wanted;
    let fails = 0;
    let last: unknown;
    let res: Response | null = null;
    for (;;) {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("Aborted");
      const have = size(parts);
      if (end != null && res && start + have > end) return { parts, res };
      const ctrl = new AbortController();
      const stop = () => ctrl.abort(opts.signal?.reason);
      opts.signal?.addEventListener("abort", stop, { once: true });
      // waiting for the first byte counts as a stall too
      const firstByte = setTimeout(() => ctrl.abort(new StallError(`the server did not answer for ${Math.round(stallMs / 1000)} s`)), stallMs);
      try {
        const headers: Record<string, string> = {};
        if (ranges && end != null) {
          headers.range = `bytes=${start + have}-${end}`;
          if (etag) headers["if-range"] = etag;
        }
        const r = await fetch(url, { headers, signal: ctrl.signal, cache: ranges ? "no-store" : "default" });
        clearTimeout(firstByte);
        if (r.status === 403) throw fatal("The link to this file has expired. Reload the page.");
        if (r.status === 404) throw fatal("The file was not found on the server.");
        if (r.status === 416 && res) return { parts, res };
        if (!r.ok) throw new Error(`server answered ${r.status}`);
        if (res && r.status !== 206) throw new Changed();
        if (!res && r.status !== 206) parts.length = 0; // whole file in one answer
        res ??= r;
        // the answer's own range: a file shorter than the part asked for ends earlier
        const crEnd = /bytes\s+\d+-(\d+)\//.exec(r.headers.get("content-range") ?? "");
        if (end != null && crEnd) end = Math.min(end, Number(crEnd[1]));
        await readBody(r, ctrl, stallMs, parts, (n) => { loaded += n; report(); });
        if (r.status !== 206 || end == null) return { parts, res };
        if (start + size(parts) <= end) throw new Error("the connection closed early");
        fails = 0;
      } catch (e) {
        clearTimeout(firstByte);
        if (e instanceof Changed || (e as { fatal?: boolean }).fatal || opts.signal?.aborted) throw e;
        last = ctrl.signal.reason instanceof StallError ? ctrl.signal.reason : e;
        if (size(parts) > have) fails = 0; // it moved on: not counted
        if (++fails >= tries) throw new Error(`Download failed after ${tries} tries: ${(last as Error)?.message ?? "network error"}`);
        report({ retry: { attempt: fails + 1, of: tries, reason: (last as Error)?.message ?? "network error" } });
        await sleep(Math.min(8000, 1000 * 2 ** (fails - 1)), opts.signal);
      } finally {
        opts.signal?.removeEventListener("abort", stop);
      }
    }
  }

  // First part: tells the size and version (ETag); a server without ranges sends everything (200). With a kept copy
  // it is small, as it only has to say whether that copy is still the same file.
  const firstBytes = cache ? Math.min(partBytes, 256 * 1024) : partBytes;
  const first = await get(0, ranges ? firstBytes - 1 : null);
  if (first.res.status !== 206) {
    total = size(first.parts);
    report();
    return join(first.parts, total);
  }
  const cr = /\/(\d+)\s*$/.exec(first.res.headers.get("content-range") ?? "");
  total = cr ? Number(cr[1]) : size(first.parts);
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
  report();

  // The rest in parts, a few at a time (one slow answer no longer holds up the whole file).
  const jobs: [number, number][] = [];
  for (let at = size(first.parts); at < total; at += partBytes) jobs.push([at, Math.min(total, at + partBytes) - 1]);
  const results: Uint8Array[][] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = (await get(jobs[i][0], jobs[i][1])).parts;
    }
  }));
  const all = [...first.parts, ...results.flat()];
  const buf = join(all, size(all));
  if (buf.byteLength !== total) throw new Error(`Download incomplete (${buf.byteLength} of ${total} bytes)`);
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
