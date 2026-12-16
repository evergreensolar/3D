import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { CHUNK_BYTES, assembleUpload, saveChunk, startUpload, unpackIfGzipped } from "@/lib/chunked-upload";

process.env.EVG_DATA_DIR = mkdtempSync(path.join(tmpdir(), "evg-up-")); // read lazily, on the first upload

// A SketchUp GLB is mostly repeated vertex data: gzip shrinks it many times.
const glb = Buffer.concat([Buffer.from("glTF"), Buffer.alloc(5 * 1024 * 1024, "panel-frame-")]);

async function send(buf: Buffer) {
  const id = randomUUID();
  await startUpload(id);
  const n = Math.ceil(buf.length / CHUNK_BYTES);
  for (let i = 0; i < n; i++) await saveChunk(id, i, buf.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
  return { id, n };
}

test("a model packed in the browser arrives unpacked, byte for byte", async () => {
  const packed = gzipSync(glb);
  assert.ok(packed.length < glb.length / 10);
  const { id, n } = await send(packed);
  const out = await assembleUpload(id, n);
  assert.ok(out.equals(glb));
});

test("an unpacked upload in several 2 MB parts is joined as it is", async () => {
  const raw = Buffer.concat([Buffer.from("glTF"), randomBytes(5 * 1024 * 1024)]);
  const { id, n } = await send(raw);
  assert.equal(n, 3);
  assert.ok((await assembleUpload(id, n)).equals(raw));
});

test("a customer video is never unpacked, even if it starts like gzip", async () => {
  const odd = Buffer.concat([Buffer.from([0x1f, 0x8b]), randomBytes(1000)]);
  const { id, n } = await send(odd);
  assert.ok((await assembleUpload(id, n, { unpack: false })).equals(odd));
});

test("a broken packed upload gives a clear message; other files pass through", async () => {
  await assert.rejects(unpackIfGzipped(Buffer.from([0x1f, 0x8b, 1, 2, 3])), /could not be unpacked/);
  const zip = Buffer.from("PK\x03\x04rest");
  assert.equal(await unpackIfGzipped(zip), zip);
});

test("a small upload that unpacks past the size limit (zip bomb) is refused while unpacking", async () => {
  const bomb = gzipSync(Buffer.alloc(8 * 1024 * 1024)); // 8 MB of zeros: about 8 KB packed
  assert.ok(bomb.length < 20_000);
  await assert.rejects(unpackIfGzipped(bomb, 1024 * 1024), /larger than 1 MB/);
  assert.equal((await unpackIfGzipped(bomb, 16 * 1024 * 1024)).length, 8 * 1024 * 1024);
});

test("a missing part is reported", async () => {
  const { id, n } = await send(gzipSync(glb));
  await assert.rejects(assembleUpload(id, n + 1), /received 1 of 2 parts/);
});
