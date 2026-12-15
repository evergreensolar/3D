import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { StorageProvider, PutOptions, UrlOptions } from "./types";

/** AWS S3 or any S3-compatible service (Cloudflare R2, MinIO, Wasabi, DO Spaces). */
export class S3Storage implements StorageProvider {
  readonly name = "s3";
  private client: S3Client;
  constructor(private bucket: string) {
    this.client = new S3Client({
      region: process.env.S3_REGION || "ap-south-1",
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      credentials: process.env.S3_ACCESS_KEY_ID
        ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || "" }
        : undefined,
    });
  }

  async put(key: string, body: Buffer | Uint8Array, opts: PutOptions) {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: opts.contentType }));
  }

  async putFile(key: string, file: string, bytes: number, opts: PutOptions) {
    const { createReadStream } = await import("node:fs");
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: createReadStream(file), ContentLength: bytes, ContentType: opts.contentType }));
  }

  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async exists(key: string) {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async getUrl(key: string, opts: UrlOptions = {}) {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: opts.downloadName ? `attachment; filename="${opts.downloadName.replace(/"/g, "")}"` : undefined,
    });
    // signed at the start of a time step, so the same file keeps the same address for a while and the browser reuses
    // its copy (a fresh signature on every page made every visit download the model again)
    const ttl = opts.expiresInSec ?? 3600;
    const step = Math.max(60, Math.min(3600, Math.floor(ttl)));
    const now = Math.floor(Date.now() / 1000);
    const signedAt = Math.floor(now / step) * step;
    return getSignedUrl(this.client, cmd, { signingDate: new Date(signedAt * 1000), expiresIn: Math.min(7 * 24 * 3600, ttl + step) });
  }
}
