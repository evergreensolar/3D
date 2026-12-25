// Robust download for big files (3D models, panels.json): byte progress, 4 MB parts over HTTP ranges, a stall
// watchdog that aborts a part when no bytes arrive for a while and tries it again, and a browser-side copy so the
// same model is not downloaded again on the next visit. A proxy (Cloudflare / LiteSpeed on the host) that holds or
// drops one long response used to leave the viewer on "Loading 3D design…" for ever.
//
// A file on Cloudflare R2 comes with a link straight to R2 (the portal's server does not carry the bytes), with the
// portal's own address, the size and the SHA-256 behind the "#". The bucket only has to allow GET from this website
// (CORS); nothing else is needed from it: the browser may not read Content-Range, ETag or Accept-Ranges there, so the
// size comes from the link, parts are asked with a plain "Range: bytes=a-b" (allowed without a preflight in today's
// browsers) and never with If-Range, and the SHA-256 tells that the parts belong together. Whatever goes wrong there
// (no CORS, a blocked host, an old link, R2 down): one plain request, then the portal's own address.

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

export interface DirectLink { url: string; portal: string; size: number; sha256: string }
/** A link straight to R2 (lib/storage/managed.ts getUrl) taken apart, or null for any other address. */
export function directLink(url: string): DirectLink | null {
  const at = url.indexOf("#");
  if (at < 0 || !/^https?:\/\//i.test(url)) return null;
  const q = new URLSearchParams(url.slice(at + 1));
  const portal = q.get("evg") ?? "", size = Number(q.get("n"));
  if (!portal.startsWith("/api/files/") || !Number.isSafeInteger(size) || size < 0) return null;
  return { url: url.slice(0, at), portal, size, sha256: q.get("v") ?? "" };
}

/** Which file an address is for, whether it goes to R2 or to the portal, and however it is signed. */
export const fileOf = (url: string) => (directLink(url)?.portal ?? url).split(/[?#]/)[0];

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

/** SHA-256 as hex; "" where the browser has no crypto (a page not on https). */
async function sha256(buf: ArrayBuffer): Promise<string> {
  try {
    if (!globalThis.crypto?.subtle) return "";
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

// What this browser could not do with R2 lately: not tried again for every file. "ranges": parts; "all": anything.
const OFF_MS = 10 * 60_000;
const off = { ranges: 0, all: 0 };
/** For tests. */
export const resetDirect = () => { off.ranges = 0; off.all = 0; };

/** Straight from R2: in parts, else in one plain request. Throws when the portal's address has to be used. */
async function direct(d: DirectLink, opts: FetchFileOptions): Promise<ArrayBuffer> {
  const o = { ...opts, tries: Math.min(2, opts.tries ?? 2), stallMs: Math.min(15_000, opts.stallMs ?? 15_000) };
  const partBytes = opts.partBytes ?? 4 * MB;
  const right = async (buf: ArrayBuffer) => {
    if (buf.byteLength !== d.size) throw new Error(`Download incomplete (${buf.byteLength} of ${d.size} bytes)`);
    const sha = d.sha256 ? await sha256(buf) : "";
    if (sha && sha !== d.sha256) throw new Changed("the file changed while it was downloaded");
    return buf;
  };
  if (d.size > partBytes && Date.now() - off.ranges > OFF_MS) {
    try {
      return await right(await download(d.url, o, { size: d.size }));
    } catch (e) {
      if (opts.signal?.aborted || e instanceof Changed) throw e; // this file only: the portal has the new one
      off.ranges = Date.now();
    }
  }
  try {
    return await right(await download(d.url, o, {}));
  } catch (e) {
    if (!opts.signal?.aborted && !(e instanceof Changed)) off.all = Date.now();
    throw e;
  }
}

/** A copy kept in this browser of exactly this version (by its SHA-256), from R2 or from the portal. */
async function keptCopy(d: DirectLink): Promise<ArrayBuffer | null> {
  if (!d.sha256) return null;
  try {
    const hit = await (await openCache())?.match(cacheKey(d.portal));
    const buf = await hit?.arrayBuffer();
    return buf && buf.byteLength === d.size && (await sha256(buf)) === d.sha256 ? buf : null;
  } catch {
    return null;
  }
}

/** Downloads a file as an ArrayBuffer. Throws a readable Error when every try failed. */
export async function fetchFile(url: string, opts: FetchFileOptions = {}): Promise<ArrayBuffer> {
  const d = directLink(url);
  if (d) {
    const kept = opts.cache ? await keptCopy(d) : null;
    if (kept) { opts.onProgress?.({ loaded: d.size, total: d.size, cached: true }); return kept; }
    if (Date.now() - off.all > OFF_MS) {
      try {
        const buf = await direct(d, opts);
        if (opts.cache) await keep(d.portal, buf, "", "application/octet-stream");
        return buf;
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        console.warn("The file could not be read straight from the file storage; it comes through the portal instead.", (e as Error).message);
      }
    }
    return fetchFile(`${d.portal}${d.portal.includes("?") ? "&" : "?"}direct=0`, opts);
  }
  try {
    return await download(url, opts);
  } catch (e) {
    if (!(e instanceof Changed)) throw e;
    return download(url, opts); // the file was replaced on the server while downloading: once more, from the start
  }
}

/** `r2`: straight from R2; with `size` in parts, without reading any answer header (see the top of this file). */
async function download(url: string, opts: FetchFileOptions, r2?: { size?: number }): Promise<ArrayBuffer> {
  const partBytes = opts.partBytes ?? 4 * MB;
  const stallMs = opts.stallMs ?? 30_000;
  const tries = opts.tries ?? 5;
  const parallel = Math.max(1, opts.parallel ?? 3);
  const known = r2?.size;
  const ranges = r2 ? known !== undefined : rangeable(url);
  const cache = opts.cache && ranges && !r2 ? await openCache() : null;

  let total = known ?? 0;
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
        if (known !== undefined && r.status !== 206) throw fatal(`the file storage answered ${r.status}`);
        if (r.status === 403) throw fatal("The link to this file has expired. Reload the page.");
        if (r.status === 404) throw fatal("The file was not found on the server.");
        if (r.status === 416 && res) return { parts, res };
        // the file storage does not answer and the server has no copy of its own: said as it is, after the tries
        if (r.status === 503) throw new Error((await r.json().catch(() => null))?.error ?? "the server is busy (503)");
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
        // refused by the browser before a byte came (no CORS, a blocked host): asking again changes nothing
        if (r2 && !loaded && e instanceof TypeError) throw e;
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
  total = known ?? (cr ? Number(cr[1]) : size(first.parts));
  etag = r2 ? null : first.res.headers.get("etag");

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
  if (cache && etag) await keep(url, buf, etag, first.res.headers.get("content-type") ?? "application/octet-stream");
  return buf;
}

/** Keeps a copy in this browser under the file's address on the portal (without its signature). */
async function keep(url: string, buf: ArrayBuffer, etag: string, type: string) {
  try {
    const cache = await openCache();
    if (!cache) return;
    const key = cacheKey(url);
    await cache.delete(key);
    await cache.put(key, new Response(buf.slice(0), { headers: { "x-evg-etag": etag, "content-type": type } }));
    // keep the last few models only (oldest first in the list)
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) await cache.delete(k);
  } catch { /* storage full or private mode: fine */ }
}

/** "12.3 of 85.0 MB" */
export function mbText(p: FetchProgress) {
  const f = (n: number) => (n / MB).toFixed(n < 10 * MB ? 1 : 0);
  return p.total ? `${f(p.loaded)} of ${f(p.total)} MB` : `${f(p.loaded)} MB`;
}
