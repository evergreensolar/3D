import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { fetchFile, type FetchProgress } from "@/lib/net/fetchFile";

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
