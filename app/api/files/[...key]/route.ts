import { NextResponse } from "next/server";
import { storage } from "@/lib/storage";
import { ManagedStorage } from "@/lib/storage/managed";
import { isStorageUnavailable } from "@/lib/storage/errors";
import { shared } from "@/lib/storage/state";
import { verify } from "@/lib/storage/sign";

export const runtime = "nodejs";

/**
 * Serves objects of the local storage driver. Every URL is HMAC-signed and time-limited.
 * Fast path: the file is streamed (never read whole into memory); a browser that already has it gets "304 Not
 * Modified" (ETag) instead of the whole model again; a byte range (video, resumed download) gets just that part.
 * A file that is only on Cloudflare R2 is passed through from there: large files normally go straight from R2 to the
 * browser (storage().getUrl), this is their way when that is not possible (?direct=0 says so).
 */
export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const s = storage();
  if (!(s instanceof ManagedStorage)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const key = (await params).key.map(decodeURIComponent).join("/");
  const url = new URL(req.url);
  const exp = Number(url.searchParams.get("exp"));
  const dl = url.searchParams.get("dl") ?? "";
  if (!verify(key + dl, exp, url.searchParams.get("sig") ?? "")) {
    return NextResponse.json({ error: "Link expired or invalid" }, { status: 403 });
  }
  if (url.searchParams.get("direct") === "0" && !req.headers.get("range")?.match(/^bytes=[1-9]/)) {
    const d = shared().detours, day = new Date().toISOString().slice(0, 10);
    if (d.day !== day) { d.day = day; d.n = 0; }
    d.n++;
  }
  try {
    return await send(req, s, key, dl);
  } catch (e) {
    // opened as a page of its own (a PDF, a photo): plain words instead of JSON
    if (isStorageUnavailable(e) && req.headers.get("accept")?.includes("text/html")) return new NextResponse((e as Error).message, { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "60", "cache-control": "no-store" } });
    if (isStorageUnavailable(e)) return NextResponse.json({ error: (e as Error).message }, { status: 503, headers: { "retry-after": "60", "cache-control": "no-store" } });
    if ((e as { code?: string }).code === "ENOENT") return NextResponse.json({ error: "Not found" }, { status: 404 });
    throw e;
  }
}

async function send(req: Request, s: ManagedStorage, key: string, dl: string) {
  const st = await s.open(key);
  if (!st) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { etag } = st;
  const headers: Record<string, string> = {
    "content-type": st.contentType,
    // a file can be made again under the same name (model reprocessed): always ask, but a "same" answer costs nothing
    "cache-control": "private, no-cache",
    etag,
    "accept-ranges": "bytes",
    "last-modified": new Date(st.mtimeMs).toUTCString(),
  };
  if (dl) headers["content-disposition"] = `attachment; filename="${dl.replace(/[^\w.\- ]/g, "_")}"`;
  const inm = req.headers.get("if-none-match");
  if (inm && inm.split(",").map((x) => x.trim().replace(/^W\//, "")).includes(etag)) return new NextResponse(null, { status: 304, headers });

  // HEAD asks for the headers only: nothing is opened that nobody would read or close
  const body = (r?: { start: number; end: number }) => (req.method === "HEAD" ? null : st.stream(r));
  const range = req.headers.get("range");
  const m = range && (!req.headers.get("if-range") || req.headers.get("if-range") === etag) ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (!m[1]) end = st.size - 1;
    if (start >= st.size || start > end) return new NextResponse(null, { status: 416, headers: { ...headers, "content-range": `bytes */${st.size}` } });
    start = Math.max(0, start);
    return new NextResponse(await body({ start, end }), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": String(end - start + 1) } });
  }
  return new NextResponse(await body(), { headers: { ...headers, "content-length": String(st.size) } });
}
