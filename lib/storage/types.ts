export interface PutOptions {
  contentType: string;
  /** Suggested filename for downloads (Content-Disposition). */
  downloadName?: string;
}

export interface UrlOptions {
  expiresInSec?: number;
  /** Force a download with this filename instead of inline display. */
  downloadName?: string;
  /**
   * The portal's own address (/api/files/…) even when the file is on R2: for links that leave the portal (messages,
   * PVERP) and must go on working whatever the storage does in the meantime.
   */
  viaPortal?: boolean;
  /** For a link the person opens this very moment: R2 is asked first, and when it does not answer it is the portal's. */
  sure?: boolean;
}

/** S3-compatible object storage abstraction. Swap drivers with STORAGE_DRIVER. */
export interface StorageProvider {
  readonly name: string;
  put(key: string, body: Buffer | Uint8Array, opts: PutOptions): Promise<void>;
  /** Stores a file from disk without reading it into memory (big videos). */
  putFile?(key: string, file: string, bytes: number, opts: PutOptions): Promise<void>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** A time-limited URL a browser (or the render worker) can fetch the object from. */
  getUrl(key: string, opts?: UrlOptions): Promise<string>;
}

/** A stored file opened for sending (lib/storage/managed.ts): from the disk or from R2, the caller does not see which. */
export interface OpenFile {
  size: number;
  etag: string;
  mtimeMs: number;
  contentType: string;
  stream(range?: { start: number; end: number }): Promise<ReadableStream<Uint8Array>>;
}
