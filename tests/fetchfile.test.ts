import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { fetchFile, resetDirect, type FetchProgress } from "@/lib/net/fetchFile";

const data = randomBytes(10 * 1024 * 1024 + 4321);

function serve(handler: Parameters<typeof createServer>[1]): Promise<{ url: string; server: Server }> {
  return new Promise((res) => {
    const server = createServer(handler).listen(0, "127.0.0.1", () => {
      const a = server.address() as { port: number };
      res({ url: `http://127.0.0.1:${a.port}/api/files/p/model.glb?exp=1&sig=x`, server });
    });
  });
}

/** Answers byte ranges like /api/files; `stallOn(start, n)` makes the n-th request for a part hang after a few bytes. */
function rangeServer(stallOn?: (start: number, n: number) => boolean) {
  const seen = new Map<number, number>();
  return serve((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
    if (!m) { res.writeHead(200, { "content-length": data.length, etag: '"v1"' }); res.end(data); return; }
    const start = Number(m[1]), end = Math.min(Number(m[2]), data.length - 1);
    const n = (seen.get(start) ?? 0) + 1;
    seen.set(start, n);
    res.writeHead(206, { "content-range": `bytes ${start}-${end}/${data.length}`, "content-length": end - start + 1, etag: '"v1"' });
    if (stallOn?.(start, n)) { res.write(data.subarray(start, start + 1000)); return; } // never finishes
    res.end(data.subarray(start, end + 1));
  });
}

test("downloads in parts with byte progress", async () => {
  const { url, server } = await rangeServer();
  const seen: FetchProgress[] = [];
  const buf = await fetchFile(url, { onProgress: (p) => seen.push(p) });
  server.close();
  assert.ok(Buffer.from(buf).equals(data));
  assert.equal(seen.at(-1)!.loaded, data.length);
  assert.equal(seen.at(-1)!.total, data.length);
});

test("a part that stalls is tried again and the file still arrives whole", async () => {
  const { url, server } = await rangeServer((start, n) => start === 4 * 1024 * 1024 && n === 1);
  const retries: string[] = [];
  const buf = await fetchFile(url, { stallMs: 500, onProgress: (p) => { if (p.retry) retries.push(p.retry.reason); } });
  server.closeAllConnections(); server.close();
  assert.ok(Buffer.from(buf).equals(data));
  assert.equal(retries.length, 1);
  assert.match(retries[0], /no data/);
});

test("answers cut off after 1 MB: each part continues where it stopped", async () => {
  let requests = 0;
  const { url, server } = await serve((req, res) => {
    requests++;
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "")!;
    const start = Number(m[1]), end = Math.min(Number(m[2]), data.length - 1);
    const cut = Math.min(end, start + 1024 * 1024 - 1);
    res.writeHead(206, { "content-range": `bytes ${start}-${end}/${data.length}`, etag: '"v1"' }); // no length: may end early
    res.end(data.subarray(start, cut + 1));
  });
  const buf = await fetchFile(url, { parallel: 3 });
  server.close();
  assert.ok(Buffer.from(buf).equals(data));
  assert.equal(requests, Math.ceil(data.length / (1024 * 1024)), "no byte asked twice");
});

test("gives up with a clear message when the server sends nothing at all", async () => {
  const { url, server } = await serve((req, res) => {
    res.writeHead(206, { "content-range": `bytes 0-1/${data.length}`, etag: '"v1"' });
    res.flushHeaders(); // headers, then silence
  });
  try {
    await assert.rejects(fetchFile(url, { stallMs: 200, tries: 2 }), /Download failed after 2 tries/);
  } finally {
    server.closeAllConnections(); server.close();
  }
});

test("a server without byte ranges: the whole file in one answer", async () => {
  const { url, server } = await serve((_req, res) => { res.writeHead(200, { "content-length": data.length }); res.end(data); });
  const buf = await fetchFile(url);
  server.close();
  assert.ok(Buffer.from(buf).equals(data));
});

test("a file smaller than the first part: one request", async () => {
  const small = data.subarray(0, 3813);
  let n = 0;
  const { url, server } = await serve((req, res) => {
    n++;
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
    if (!m || Number(m[1]) >= small.length) { res.writeHead(416); res.end(); return; }
    const start = Number(m[1]), end = Math.min(Number(m[2]), small.length - 1);
    res.writeHead(206, { "content-range": `bytes ${start}-${end}/${small.length}`, "content-length": end - start + 1, etag: '"s"' });
    res.end(small.subarray(start, end + 1));
  });
  const buf = await fetchFile(url, { cache: true });
  server.close();
  assert.ok(Buffer.from(buf).equals(small));
  assert.equal(n, 1);
});

test("an expired link is not retried", async () => {
  let n = 0;
  const { url, server } = await serve((_req, res) => { n++; res.writeHead(403); res.end("{}"); });
  await assert.rejects(fetchFile(url), /expired/);
  server.close();
  assert.equal(n, 1);
});

// ------------------------------------------------------------------ straight from Cloudflare R2

const sha = createHash("sha256").update(data).digest("hex");
const link = (size = data.length, v = sha) => `https://files.example/b/projects/p/model.glb?X-Amz-Signature=1#${new URLSearchParams({ evg: "/api/files/projects/p/model.glb?exp=1&sig=x", n: String(size), v })}`;

/** The browser's fetch: R2 as `r2` answers, without any readable header (no ExposeHeaders in the bucket's CORS). */
function browser(r2: (init: RequestInit & { headers: Record<string, string> }, n: number) => Response) {
  const real = globalThis.fetch, asked: { url: string; headers: Record<string, string> }[] = [];
  let n = 0;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    asked.push({ url: String(url), headers });
    if (String(url).startsWith("https://files.example/")) return r2({ ...init, headers }, n++);
    const m = /bytes=(\d+)-(\d+)/.exec(headers.range ?? "");
    if (!m) return new Response(data, { headers: { etag: '"p"' } });
    const from = Number(m[1]), to = Math.min(Number(m[2]), data.length - 1);
    return new Response(data.subarray(from, to + 1), { status: 206, headers: { etag: '"p"', "content-range": `bytes ${from}-${to}/${data.length}` } });
  }) as typeof fetch;
  resetDirect();
  return { asked, r2Asked: () => asked.filter((a) => a.url.startsWith("https://files")), portal: () => asked.filter((a) => a.url.startsWith("/api")), done: () => { globalThis.fetch = real; resetDirect(); } };
}
const parts = (d: Buffer) => (init: { headers: Record<string, string> }) => {
  const m = /bytes=(\d+)-(\d+)/.exec(init.headers.range ?? "");
  return m ? new Response(new Uint8Array(d.subarray(Number(m[1]), Number(m[2]) + 1)), { status: 206 }) : new Response(new Uint8Array(d));
};

test("straight from R2 in parts, with only a Range header and no answer header read; the portal is not asked", async () => {
  const b = browser(parts(data));
  try {
    assert.ok(Buffer.from(await fetchFile(link())).equals(data));
    assert.equal(b.r2Asked().length, 3);
    for (const a of b.asked) assert.deepEqual(Object.keys(a.headers), ["range"]);
    assert.ok(!b.asked.some((a) => a.url.includes("#")));
    assert.equal(b.portal().length, 0);
  } finally { b.done(); }
});

test("the bucket refuses the Range preflight: one plain request instead", async () => {
  const b = browser((init) => { if (init.headers.range) throw new TypeError("Failed to fetch"); return new Response(data); });
  try {
    assert.ok(Buffer.from(await fetchFile(link())).equals(data));
    assert.equal(b.portal().length, 0);
    const before = b.r2Asked().length;
    await fetchFile(link());
    assert.equal(b.r2Asked().length - before, 1, "remembered: parts are not tried for every file");
  } finally { b.done(); }
});

test("no CORS at all, R2 down, or another file there: it comes through the portal, whole", async () => {
  const other = Buffer.from(data); other[data.length - 1] ^= 1;
  const cases: ((init: { headers: Record<string, string> }) => Response)[] = [() => { throw new TypeError("Failed to fetch"); }, () => new Response("no", { status: 403 }), parts(other), parts(data.subarray(0, data.length - 9))];
  for (const [i, c] of cases.entries()) {
    const b = browser(c);
    try {
      assert.ok(Buffer.from(await fetchFile(link())).equals(data), `case ${i}`);
      assert.ok(b.portal().length > 0 && b.portal().every((a) => a.url.endsWith("&direct=0")));
      const before = b.r2Asked().length;
      await fetchFile(link());
      // one file that was replaced or damaged there says nothing about the others
      if (i === 2) assert.ok(b.r2Asked().length > before);
      else assert.equal(b.r2Asked().length, before, "R2 is left alone for a while");
    } finally { b.done(); }
  }
});
