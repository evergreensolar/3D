// A small S3 service for the tests: one private bucket, path-style addresses, a signature must be there (in the
// header or in the link) and name the right key; damaged uploads (Content-MD5) are refused, as Cloudflare R2 does.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";

export interface FakeObject { body: Buffer; type: string; sha: string | null }
/** What to do instead of answering: an HTTP status, "drop" (cut the connection) or "hang" (never answer). */
export type Trouble = number | "drop" | "hang" | null | undefined | void;

export async function fakeS3(bucket: string, accessKeyId: string) {
  const objects = new Map<string, FakeObject>();
  const log: { method: string; key: string; range: string | null; signedLink: boolean }[] = [];
  const s = {
    objects, log, port: 0, server: null as unknown as Server,
    /** Called before each request is answered; may wait (an upload in progress) or make trouble. */
    before: null as null | ((method: string, key: string) => Trouble | Promise<Trouble>),
    count: (method: string, key?: string) => log.filter((l) => l.method === method && (!key || l.key === key)).length,
    get url() { return `http://127.0.0.1:${s.port}`; },
    close: () => new Promise<void>((r) => { s.server.closeAllConnections(); s.server.close(() => r()); }),
  };
  const read = async (req: IncomingMessage) => { const p: Buffer[] = []; for await (const c of req) p.push(c as Buffer); return Buffer.concat(p); };
  s.server = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const [, b, ...rest] = u.pathname.split("/");
    const key = rest.map(decodeURIComponent).join("/"), method = req.method!;
    const error = (status: number, code: string) => { res.writeHead(status, { "content-type": "application/xml" }); res.end(method === "HEAD" ? undefined : `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`); };
    try {
      const body = await read(req);
      const signedLink = u.searchParams.has("X-Amz-Signature");
      const cred = signedLink ? u.searchParams.get("X-Amz-Credential") ?? "" : /Credential=([^,]+), .*Signature=[0-9a-f]{64}/.exec(req.headers.authorization ?? "")?.[1] ?? "";
      log.push({ method, key, range: req.headers.range ?? null, signedLink });
      const t = await s.before?.(method, key);
      if (t === "drop") { req.socket.destroy(); return; }
      if (t === "hang") return;
      if (t) return error(t, t === 403 ? "AccessDenied" : t === 503 ? "SlowDown" : "InternalError");
      if (cred.split("/")[0] !== accessKeyId) return error(403, "InvalidAccessKeyId");
      if (b !== bucket) return error(404, "NoSuchBucket");
      if (!key) return error(403, "AccessDenied"); // the token may not list or change buckets
      const etag = (o: FakeObject) => `"${createHash("md5").update(o.body).digest("hex")}"`;
      if (method === "PUT") {
        const md5 = req.headers["content-md5"];
        if (md5 && md5 !== createHash("md5").update(body).digest("base64")) return error(400, "BadDigest");
        const o = { body, type: req.headers["content-type"] ?? "", sha: (req.headers["x-amz-meta-sha256"] as string) ?? null };
        objects.set(key, o);
        res.writeHead(200, { etag: etag(objects.get(key)!) }); res.end();
        return;
      }
      if (method === "DELETE") { objects.delete(key); res.writeHead(204); res.end(); return; }
      const o = objects.get(key);
      if (!o) return error(404, "NoSuchKey");
      const h: Record<string, string | number> = { etag: etag(o), "content-type": o.type, "accept-ranges": "bytes", ...(o.sha ? { "x-amz-meta-sha256": o.sha } : {}) };
      const disp = u.searchParams.get("response-content-disposition");
      if (disp) h["content-disposition"] = disp;
      const m = /^bytes=(\d+)-(\d+)?$/.exec(req.headers.range ?? "");
      if (m) {
        const from = Number(m[1]), to = Math.min(m[2] ? Number(m[2]) : Infinity, o.body.length - 1);
        res.writeHead(206, { ...h, "content-range": `bytes ${from}-${to}/${o.body.length}`, "content-length": to - from + 1 });
        res.end(method === "HEAD" ? undefined : o.body.subarray(from, to + 1));
        return;
      }
      res.writeHead(200, { ...h, "content-length": o.body.length });
      res.end(method === "HEAD" ? undefined : o.body);
    } catch { req.socket.destroy(); }
  });
  await new Promise<void>((r) => s.server.listen(0, "127.0.0.1", r));
  s.port = (s.server.address() as { port: number }).port;
  return s;
}
