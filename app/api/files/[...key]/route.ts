import { NextResponse } from "next/server";
import { storage } from "@/lib/storage";
import { LocalStorage } from "@/lib/storage/local";
import { verify } from "@/lib/storage/sign";

export const runtime = "nodejs";

/**
 * Serves objects of the local storage driver. Every URL is HMAC-signed and time-limited.
 * Fast path: the file is streamed (never read whole into memory); a browser that already has it gets "304 Not
 * Modified" (ETag) instead of the whole model again; a byte range (video, resumed download) gets just that part.
 */
export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const s = storage();
  if (!(s instanceof LocalStorage)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const key = (await params).key.map(decodeURIComponent).join("/");
  const url = new URL(req.url);
  const exp = Number(url.searchParams.get("exp"));
  const dl = url.searchParams.get("dl") ?? "";
  if (!verify(key + dl, exp, url.searchParams.get("sig") ?? "")) {
    return NextResponse.json({ error: "Link expired or invalid" }, { status: 403 });
  }
  const st = await s.stat(key);
  if (!st) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const headers: Record<string, string> = {
    "content-type": await s.contentType(key),
    // a file can be made again under the same name (model reprocessed): always ask, but a "same" answer costs nothing
    "cache-control": "private, no-cache",
    etag,
    "accept-ranges": "bytes",
    "last-modified": new Date(st.mtimeMs).toUTCString(),
  };
  if (dl) headers["content-disposition"] = `attachment; filename="${dl.replace(/[^\w.\- ]/g, "_")}"`;
  const inm = req.headers.get("if-none-match");
  if (inm && inm.split(",").map((x) => x.trim().replace(/^W\//, "")).includes(etag)) return new NextResponse(null, { status: 304, headers });

  const range = req.headers.get("range");
  const m = range && (!req.headers.get("if-range") || req.headers.get("if-range") === etag) ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (!m[1]) end = st.size - 1;
    if (start >= st.size || start > end) return new NextResponse(null, { status: 416, headers: { ...headers, "content-range": `bytes */${st.size}` } });
    start = Math.max(0, start);
    return new NextResponse(s.stream(key, { start, end }), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": String(end - start + 1) } });
  }
  return new NextResponse(s.stream(key), { headers: { ...headers, "content-length": String(st.size) } });
}
