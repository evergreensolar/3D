// Chunked uploads: large SketchUp exports are sent in 2 MB pieces (each a short request; GLB / DAE gzipped in the
// browser where it helps), then assembled on the server. Avoids host limits on request size, time and memory.
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { MAX_MODEL_BYTES } from "@/lib/upload";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { dataDir } from "@/lib/config";

// 2 MB: short requests get through slow office lines and scanning proxies more reliably than big ones
export const CHUNK_BYTES = 2 * 1024 * 1024;
const ID_RE = /^[0-9a-f-]{36}$/;

const root = () => path.join(dataDir(), "uploads");
export function uploadDir(id: string) {
  if (!ID_RE.test(id)) throw new Error("Invalid upload id");
  return path.join(root(), id);
}

export async function startUpload(id: string) {
  await mkdir(uploadDir(id), { recursive: true });
  // Remove abandoned uploads older than a day.
  const entries = await readdir(root()).catch(() => [] as string[]);
  for (const e of entries) {
    const p = path.join(root(), e);
    const s = await stat(p).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 86_400_000) await rm(p, { recursive: true, force: true });
  }
}

export async function saveChunk(id: string, index: number, data: Buffer) {
  if (!Number.isInteger(index) || index < 0 || index > 400) throw new Error("Invalid chunk index");
  await writeFile(path.join(uploadDir(id), `${String(index).padStart(4, "0")}.part`), data);
}

/** Joins the chunks (checking none is missing) and removes the temporary folder. */
export async function assembleUpload(id: string, expectedChunks: number, opts: { unpack?: boolean } = {}): Promise<Buffer> {
  const dir = uploadDir(id);
  const parts = (await readdir(dir)).filter((f) => f.endsWith(".part")).sort();
  if (parts.length !== expectedChunks) throw new Error(`Upload incomplete: received ${parts.length} of ${expectedChunks} parts. Please upload again.`);
  const bufs = [];
  for (const p of parts) bufs.push(await readFile(path.join(dir, p)));
  await rm(dir, { recursive: true, force: true });
  const all = Buffer.concat(bufs);
  return opts.unpack === false ? all : await unpackIfGzipped(all);
}

const gunzipAsync = promisify(gunzip);

/**
 * The browser sends GLB / DAE files gzipped (many times smaller); a gzip stream starts with 1f 8b. Unpacked on the
 * thread pool, never past the model size limit: a small "zip bomb" stops there instead of filling the server's memory.
 */
export async function unpackIfGzipped(buf: Buffer, maxBytes = MAX_MODEL_BYTES): Promise<Buffer> {
  if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) return buf;
  try {
    return await gunzipAsync(buf, { maxOutputLength: maxBytes });
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || /larger than|maxOutputLength|too large/i.test((e as Error).message))
      throw new Error(`Model is larger than ${Math.round(maxBytes / 1048576)} MB`);
    throw new Error("The packed upload could not be unpacked. Please upload again.");
  }
}

/** The part numbers already received (to pick up an interrupted upload where it stopped). */
export async function receivedParts(id: string): Promise<number[]> {
  const parts = await readdir(uploadDir(id)).catch(() => [] as string[]);
  return parts.filter((f) => /^\d{4}\.part$/.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b);
}

/**
 * Joins the parts into one file in the same folder, piece by piece (a 300 MB video never sits in memory), and gives
 * its path, size, sha256 and first bytes. Call `rm(dir)` (dropUpload) once the file has been stored.
 */
export async function joinToFile(id: string, expectedParts: number): Promise<{ file: string; bytes: number; sha256: string; head: Buffer }> {
  const dir = uploadDir(id);
  const parts = (await readdir(dir)).filter((f) => /^\d{4}\.part$/.test(f)).sort();
  if (parts.length !== expectedParts || parts.some((p, i) => parseInt(p, 10) !== i)) throw new Error(`Upload incomplete: received ${parts.length} of ${expectedParts} parts.`);
  const file = path.join(dir, "joined.bin");
  const out = await open(file, "w");
  const sha = createHash("sha256");
  let bytes = 0, head = Buffer.alloc(0);
  try {
    for (const p of parts) {
      const b = await readFile(path.join(dir, p));
      if (!bytes) head = Buffer.from(b.subarray(0, 32));
      sha.update(b);
      await out.write(b);
      bytes += b.length;
    }
  } finally {
    await out.close();
  }
  return { file, bytes, sha256: sha.digest("hex"), head };
}

export async function dropUpload(id: string) {
  await rm(uploadDir(id), { recursive: true, force: true });
}
