import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { StorageProvider, PutOptions, UrlOptions } from "./types";
import { isMissing } from "./errors";

export interface S3Connection {
  endpoint?: string;
  region: string;
  forcePathStyle: boolean;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

export interface ObjectHead { size: number; etag: string | null; sha256: string | null; contentType: string | null }

/** Longest wait for an answer; a transfer that goes on is only stopped when nothing moves for STALL_MS. */
const ANSWER_MS = 15_000;
const STALL_MS = 30_000;
/** The connection itself may be quiet for longer: a slow reader, or R2 working on a big file after its last byte. */
const QUIET_MS = 15 * 60_000;

/** Nothing moved for a while: the transfer is given up instead of keeping a page waiting. */
class StalledError extends Error { name = "StalledError"; }

const cleanTag = (t: string | undefined) => (t ? t.replace(/^W\//, "").replace(/"/g, "") : null);

/** A Content-Disposition any browser reads: a plain ASCII name, and the real one (Bengali, accents) beside it. */
export function attachment(name: string) {
  const clean = name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 200) || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["%;]/g, "_");
  const utf8 = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"${ascii === clean ? "" : `; filename*=UTF-8''${utf8}`}`;
}

/** The chunks of a download, given up when nothing arrives for STALL_MS. */
async function* watched(body: Readable, stallMs = STALL_MS): AsyncGenerator<Buffer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => body.destroy(new StalledError("no data for a while")), stallMs); };
  arm();
  try {
    for await (const c of body) {
      // the wait for a slow reader is not the storage's fault
      clearTimeout(timer);
      yield c as Buffer;
      arm();
    }
  } finally {
    clearTimeout(timer);
    body.destroy();
  }
}

/** AWS S3 or any S3-compatible service (Cloudflare R2, MinIO, Wasabi, DO Spaces). */
export class S3Storage implements StorageProvider {
  readonly name = "s3";
  private client: S3Client;
  /** Without `conn` the S3_… environment variables are used (STORAGE_DRIVER=s3). */
  constructor(private bucket: string, conn?: S3Connection) {
    const c: S3Connection = conn ?? {
      region: process.env.S3_REGION || "ap-south-1",
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      credentials: process.env.S3_ACCESS_KEY_ID
        ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || "" }
        : undefined,
    };
    this.client = new S3Client({
      ...c,
      // R2 and other compatible services do not take the newer checksum headers the SDK adds by itself
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      maxAttempts: 2,
      requestHandler: { connectionTimeout: 5_000, socketTimeout: QUIET_MS, httpsAgent: { keepAlive: true, maxSockets: 32 }, httpAgent: { keepAlive: true, maxSockets: 32 } },
    });
  }

  /** Sends one request; without an answer in `ms` it is dropped. The limit ends with the answer, not with the transfer. */
  private async send<T>(run: (o: { abortSignal: AbortSignal }) => Promise<T>, ms = ANSWER_MS, outer?: AbortSignal): Promise<T> {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort(outer?.reason);
    outer?.addEventListener("abort", stop, { once: true });
    if (outer?.aborted) stop();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      return await run({ abortSignal: ctrl.signal });
    } finally {
      clearTimeout(t);
      outer?.removeEventListener("abort", stop);
    }
  }

  async put(key: string, body: Buffer | Uint8Array, opts: PutOptions) {
    // at least 100 KB a second, or it is taken as stuck
    await this.send((o) => this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: opts.contentType }), o), ANSWER_MS + body.byteLength / 100);
  }

  async putFile(key: string, file: string, bytes: number, opts: PutOptions) {
    await this.send((o) => this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: createReadStream(file), ContentLength: bytes, ContentType: opts.contentType }), o), ANSWER_MS + bytes / 100);
  }

  /**
   * Uploads a file from disk with its checksums (the copy to R2): the service checks the MD5 itself and refuses a
   * damaged transfer; the SHA-256 is kept with the object. `pace` waits between chunks. Returns the object's ETag.
   */
  async upload(key: string, file: string, o: { bytes: number; md5Hex: string; sha256: string; contentType: string; pace?: (bytes: number) => Promise<void>; signal?: AbortSignal }): Promise<string | null> {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort(o.signal?.reason);
    o.signal?.addEventListener("abort", stop, { once: true });
    if (o.signal?.aborted) stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the last chunk is followed by the service's own work on the whole file, so the wait at the end is longer
    const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(new StalledError("the upload stopped moving")), ms); };
    const src = createReadStream(file, { highWaterMark: 256 * 1024 });
    const body = Readable.from((async function* () {
      let sent = 0;
      for await (const c of src) {
        await o.pace?.((c as Buffer).length);
        sent += (c as Buffer).length;
        arm(sent >= o.bytes ? 120_000 : 60_000);
        yield c as Buffer;
      }
    })(), { objectMode: false, highWaterMark: 256 * 1024 });
    // an aborted request leaves the stream unread: its own error must not end the process
    body.on("error", () => {});
    src.on("error", () => {});
    try {
      arm(60_000);
      const r = await this.client.send(new PutObjectCommand({
        Bucket: this.bucket, Key: key, Body: o.bytes ? body : Buffer.alloc(0), ContentLength: o.bytes, ContentType: o.contentType, CacheControl: "private, no-cache",
        ContentMD5: Buffer.from(o.md5Hex, "hex").toString("base64"), Metadata: { sha256: o.sha256 },
      }), { abortSignal: ctrl.signal });
      return cleanTag(r.ETag);
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", stop);
      body.destroy();
      src.destroy();
    }
  }

  /** Size, ETag and the SHA-256 kept with it; null when it is not there. */
  async head(key: string, waitMs?: number): Promise<ObjectHead | null> {
    try {
      const r = await this.send((o) => this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }), o), waitMs);
      return { size: r.ContentLength ?? 0, etag: cleanTag(r.ETag), sha256: r.Metadata?.sha256 ?? null, contentType: r.ContentType ?? null };
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  /** The object (or a byte range) as chunks (size -1: not told). Resolves once the service has answered, so a refusal shows before any byte. */
  async open(key: string, range?: { start: number; end: number }, waitMs?: number): Promise<{ size: number; contentType: string | null; chunks: AsyncGenerator<Buffer> }> {
    const r = await this.send((o) => this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}) }), o), waitMs);
    const body = r.Body as Readable, chunks = watched(body), end = chunks.return.bind(chunks);
    // closed before its first chunk was asked for (a browser that went away): the connection is freed then too
    body.on("error", () => {});
    chunks.return = (v) => { body.destroy(); return end(v); };
    return { size: r.ContentLength ?? -1, contentType: r.ContentType ?? null, chunks };
  }

  async get(key: string, waitMs?: number) {
    const r = await this.open(key, undefined, waitMs);
    const parts: Buffer[] = [];
    let n = 0;
    for await (const c of r.chunks) { parts.push(c); n += c.length; }
    if (r.size >= 0 && n !== r.size) throw new Error(`The file arrived cut short (${n} of ${r.size} bytes)`);
    return Buffer.concat(parts, n);
  }

  /** Reads the whole object back and gives its size and SHA-256 (never held in memory). */
  async hash(key: string, o: { pace?: (bytes: number) => Promise<void>; signal?: AbortSignal } = {}): Promise<{ size: number; sha256: string }> {
    const r = await this.open(key);
    const h = createHash("sha256");
    let size = 0;
    for await (const c of r.chunks) {
      if (o.signal?.aborted) throw o.signal.reason ?? new Error("Stopped");
      h.update(c);
      size += c.length;
      await o.pace?.(c.length);
    }
    return { size, sha256: h.digest("hex") };
  }

  async exists(key: string) {
    try {
      return (await this.head(key)) !== null;
    } catch {
      return false;
    }
  }

  async delete(key: string) {
    await this.send((o) => this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }), o));
  }

  async getUrl(key: string, opts: UrlOptions = {}) {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: opts.downloadName ? attachment(opts.downloadName) : undefined,
    });
    // signed at the start of a time step, so the same file keeps the same address for a while and the browser reuses
    // its copy (a fresh signature on every page made every visit download the model again)
    const ttl = opts.expiresInSec ?? 3600;
    const step = Math.max(60, Math.min(3600, Math.floor(ttl)));
    const now = Math.floor(Date.now() / 1000);
    const signedAt = Math.floor(now / step) * step;
    return getSignedUrl(this.client, cmd, { signingDate: new Date(signedAt * 1000), expiresIn: Math.min(7 * 24 * 3600, ttl + step) });
  }

  close() { this.client.destroy(); }
}
