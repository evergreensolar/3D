// File links stay the same for a while (so browsers reuse the model they already downloaded), and the local file
// server answers "not modified", byte ranges and whole files correctly.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";

process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-1234";
let dir = "";

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "evg-store-"));
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = dir;
});
after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

test("expiry is rounded up: same link for a while, never shorter than asked, at most twice as long", async () => {
  const { stableExpiry } = await import("@/lib/storage/sign");
  const t = 1_800_000_123;
  assert.equal(stableExpiry(3600, t), stableExpiry(3600, t + 1000));
  for (const ttl of [600, 1800, 3600, 6 * 3600, 7 * 24 * 3600]) {
    for (const now of [t, t + 17, t + 3599]) {
      const e = stableExpiry(ttl, now);
      assert.ok(e >= now + ttl && e <= now + 2 * ttl, `${ttl} ${now} ${e}`);
    }
  }
});

test("local files: same URL twice, 304 when unchanged, ranges, streamed body", async () => {
  const { storage } = await import("@/lib/storage");
  const { GET } = await import("@/app/api/files/[...key]/route");
  const s = storage();
  const body = Buffer.alloc(300_000, 7); body.write("glTF", 0);
  await s.put("projects/p1/v1/model.glb", body, { contentType: "model/gltf-binary" });
  const u1 = await s.getUrl("projects/p1/v1/model.glb");
  const u2 = await s.getUrl("projects/p1/v1/model.glb");
  assert.equal(u1, u2);
  const call = (h: Record<string, string> = {}) => GET(new Request("http://x" + u1, { headers: h }), { params: Promise.resolve({ key: ["projects", "p1", "v1", "model.glb"] }) });
  const r = await call();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "model/gltf-binary");
  const got = Buffer.from(await r.arrayBuffer());
  assert.equal(got.length, body.length);
  assert.ok(got.equals(body));
  const etag = r.headers.get("etag")!;
  const again = await call({ "if-none-match": etag });
  assert.equal(again.status, 304);
  assert.equal((await again.arrayBuffer()).byteLength, 0);
  const part = await call({ range: "bytes=0-3" });
  assert.equal(part.status, 206);
  assert.equal(Buffer.from(await part.arrayBuffer()).toString(), "glTF");
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${body.length}`);
  const tail = await call({ range: "bytes=-10" });
  assert.equal(Buffer.from(await tail.arrayBuffer()).length, 10);
  assert.equal((await call({ range: `bytes=${body.length + 5}-` })).status, 416);
  // changed file: new tag, full answer
  await new Promise((r) => setTimeout(r, 20));
  await s.put("projects/p1/v1/model.glb", Buffer.alloc(1000, 1), { contentType: "model/gltf-binary" });
  const changed = await call({ "if-none-match": etag });
  assert.equal(changed.status, 200);
  assert.equal((await changed.arrayBuffer()).byteLength, 1000);
  // a tampered or expired link is still refused
  const bad = await GET(new Request("http://x" + u1.replace(/sig=[^&]+/, "sig=abc")), { params: Promise.resolve({ key: ["projects", "p1", "v1", "model.glb"] }) });
  assert.equal(bad.status, 403);
});

test("S3 / R2 links: the same for a while too, and valid at least as long as asked", async () => {
  process.env.S3_ENDPOINT = "https://example-account.r2.cloudflarestorage.com";
  process.env.S3_REGION = "auto";
  process.env.S3_ACCESS_KEY_ID = "test-key";
  process.env.S3_SECRET_ACCESS_KEY = "test-secret";
  const { S3Storage } = await import("@/lib/storage/s3");
  const s = new S3Storage("bucket");
  const a = await s.getUrl("projects/p1/v1/model.glb", { expiresInSec: 6 * 3600 });
  const b = await s.getUrl("projects/p1/v1/model.glb", { expiresInSec: 6 * 3600 });
  assert.equal(a, b);
  const q = new URL(a).searchParams;
  const d = q.get("X-Amz-Date")!;
  const signed = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(9, 11), +d.slice(11, 13), +d.slice(13, 15));
  assert.ok(signed + Number(q.get("X-Amz-Expires")) * 1000 >= Date.now() + 6 * 3600_000 - 1000);
  const week = new URL(await s.getUrl("k", { expiresInSec: 7 * 24 * 3600 })).searchParams.get("X-Amz-Expires");
  assert.equal(week, String(7 * 24 * 3600)); // the S3 maximum is never exceeded
});
