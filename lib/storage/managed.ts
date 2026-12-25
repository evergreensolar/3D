// The storage of STORAGE_DRIVER=local: the server's disk, and once an admin has connected it, Cloudflare R2 (see
// state.ts for the stages and the two rules). Without an R2 connection every call goes straight to the disk driver.
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { LocalStorage } from "./local";
import type { OpenFile, PutOptions, UrlOptions } from "./types";
import { isMissing, missing, StorageUnavailableError } from "./errors";
import { db } from "@/lib/db";
import { fileState, idOf, logFile, onR2, r2, r2Failed, r2Suspect, rowOf, saveRow, SEND_AGAIN, shared, tagOf, withKey, type FileState, type Row } from "./state";

const ABSENT_MS = 10 * 60_000;
/** Files read into memory up to this size are compared with their SHA-256 (bigger ones only by size: it takes too long). */
const HASH_MAX = 64 * 1048576;
/** Files are (also) read from R2. */
const usesR2 = (s: FileState) => s.stage === "R2" || s.stage === "RETURNING";

export class ManagedStorage extends LocalStorage {
  /** Where a key is on the disk. */
  pathOf(key: string) { return this.file(key); }
  get folder() { return path.resolve(this.root); }

  async put(key: string, body: Buffer | Uint8Array, opts: PutOptions) {
    return this.write(key, opts, () => super.put(key, body, opts));
  }
  async putFile(key: string, file: string, bytes: number, opts: PutOptions) {
    return this.write(key, opts, () => super.putFile(key, file, bytes, opts));
  }

  /**
   * To the disk first, always; the background job copies it to R2 a moment later. So an upload never waits for R2 and
   * never fails because of it, and while the row says WRITING or PENDING the disk is what readers get.
   */
  private async write(key: string, given: PutOptions, toDisk: () => Promise<void>) {
    const opts = { contentType: (given.contentType || "application/octet-stream").slice(0, 200) }; // the row's column
    const s = await fileState();
    if (s.stage === "LOCAL") {
      await toDisk();
      if (s.data.target) await this.note(key, { state: "PENDING", onR2: false, sha256: null, localTag: null, contentType: opts.contentType });
      // the copy to R2 began while this file was being written
      if ((await fileState()).stage !== "LOCAL") await withKey(key, () => this.written(key, opts.contentType));
      return;
    }
    if (s.dbDown) throw new StorageUnavailableError();
    await withKey(key, async () => {
      try {
        await saveRow(key, { state: "WRITING", contentType: opts.contentType, attempts: 0, lastError: null, nextTryAt: new Date() });
      } catch (e) {
        // while copying, the disk is what is read and the last look over all files finds this one; once R2 is read,
        // an old copy there must not stay marked as current
        if (usesR2(s)) throw e;
        console.error("[files] could not mark a new file", (e as Error).message);
      }
      await toDisk();
      await this.written(key, opts.contentType);
    });
    shared().kick?.(key);
  }

  /** The disk holds a new version: R2's copy, if any, is no longer used and the file waits to be copied. */
  private async written(key: string, contentType: string) {
    shared().absent.delete(key);
    const st = await super.stat(key);
    if (!st) return;
    await saveRow(key, { state: "PENDING", onR2: false, size: st.size, contentType, sha256: null, etag: null, localTag: tagOf(st), localDeletedAt: null, copiedAt: null, attempts: 0, lastError: null, nextTryAt: new Date() })
      .catch((e) => console.error("[files] could not note a new file (found again by the next check)", (e as Error).message));
  }

  /** On the disk only, but R2 was used before: the rows stay right, for the day it is connected again. */
  private async note(key: string, data: { state: string; onR2: boolean; sha256?: null; localTag?: null; contentType?: string }) {
    await db.storageObject.updateMany({ where: { id: idOf(key) }, data: { ...data, gen: { increment: 1 }, nextTryAt: new Date() } }).catch((e) => console.error("[files]", (e as Error).message));
  }

  async delete(key: string) {
    const s = await fileState();
    if (s.stage === "LOCAL") {
      if (s.data.target) await this.note(key, { state: "DELETING", onR2: false });
      await super.delete(key);
      if ((await fileState()).stage === "LOCAL") return;
    }
    if (s.dbDown) throw new StorageUnavailableError();
    await withKey(key, async () => {
      // first the mark (from here on nobody gets the file), then the disk; R2 follows in the background
      await saveRow(key, { state: "DELETING", attempts: 0, lastError: null, nextTryAt: new Date() });
      await super.delete(key);
    });
    shared().kick?.(key);
  }

  /** On R2, checked, and not changed since. */
  private current(row: Row | null) { return row?.state === "COPIED" && row.onR2; }

  /**
   * A file the disk does not have and no row describes (a restored database, say): R2 is asked once, and when it is
   * there it gets its row. Null: it does not exist.
   */
  private async adopt(key: string): Promise<Row | null> {
    const { absent } = shared();
    if (Date.now() - (absent.get(key) ?? 0) < ABSENT_MS) return null;
    const h = await onR2((s3) => s3.head(key, 5_000).catch((e) => { if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 403) return null; throw e; }));
    if (!h) {
      if (absent.size > 5000) absent.clear();
      absent.set(key, Date.now());
      return null;
    }
    const now = new Date();
    await saveRow(key, { state: "COPIED", onR2: true, size: h.size, sha256: h.sha256, etag: h.etag, contentType: h.contentType, copiedAt: now, localDeletedAt: now });
    return rowOf(key);
  }

  async get(key: string): Promise<Buffer> {
    const s = await fileState();
    if (!usesR2(s)) return super.get(key);
    if (s.dbDown) return super.get(key).catch(() => { throw new StorageUnavailableError(); });
    let row = await rowOf(key);
    if (row?.state === "DELETING") throw missing(key);
    if (this.current(row)) {
      try {
        // with the server's own copy at hand nobody waits long for R2
        const near = !row!.localDeletedAt;
        const b = await onR2((s3) => s3.get(key, near ? 5_000 : undefined));
        if (b.length === row!.size && (b.length > HASH_MAX || !row!.sha256 || createHash("sha256").update(b).digest("hex") === row!.sha256)) return b;
      } catch (e) {
        const own = await this.ownCopy(key, row!);
        if (isMissing(e)) await this.notRight(key, row!, "it is not on R2 any more", !!own);
        if (own) return super.get(key);
        throw isMissing(e) ? missing(key) : e;
      }
      const own = await this.ownCopy(key, row!);
      await this.notRight(key, row!, "it is not the same on R2 as when it was checked", !!own);
      if (own) return super.get(key);
      throw new StorageUnavailableError("The stored file is damaged. Please tell the admin.");
    }
    try {
      return await super.get(key);
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
    // not on the disk: the clean-up may have finished with it since the row was read
    row = await rowOf(key);
    if (row?.state === "DELETING") throw missing(key);
    if (!row?.onR2 && (row || !(await this.adopt(key)))) throw missing(key);
    return onR2((s3) => s3.get(key)).catch((e) => { throw isMissing(e) ? missing(key) : e; });
  }

  /** R2 no longer holds what was checked: noted, the clean-up waits, and with a copy on the disk it is copied again. */
  private async notRight(key: string, row: Row, why: string, own: boolean) {
    console.error(`[files] ${key}: ${why}`);
    await logFile("MISMATCH", key, { size: row.size, sha256: row.sha256, note: `Found while reading: ${why}.${own ? " The server's copy was used and is copied again." : ""}` });
    await r2Failed(`A file was not right on R2: ${why}.`, true);
    if (own) await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { state: "PENDING", onR2: false, etag: SEND_AGAIN, nextTryAt: new Date() } }).catch(() => {});
    shared().kick?.();
  }

  /** The disk's copy of a file that is on R2, if it is still there (an older file put back by the host does not count). */
  private async ownCopy(key: string, row: Row) {
    const st = await super.stat(key);
    return st && (tagOf(st) === row.localTag || (!row.localDeletedAt && st.size === row.size)) ? st : null;
  }

  async exists(key: string): Promise<boolean> {
    const s = await fileState();
    if (!usesR2(s)) return super.exists(key);
    if (s.dbDown) { if (await super.exists(key)) return true; throw new StorageUnavailableError(); }
    const row = await rowOf(key);
    if (row?.state === "DELETING") return false;
    if (row?.onR2 || (await super.exists(key))) return true;
    return !row && !!(await this.adopt(key));
  }

  /** Opens a file for the portal's own route: the disk's copy when it is current (nothing to fetch), else R2's. */
  async open(key: string): Promise<OpenFile | null> {
    const s = await fileState();
    const r2on = usesR2(s) && !s.dbDown;
    const st = await super.stat(key);
    // without the database the disk's copy will do: it is only removed, never left behind older than R2's
    const row = r2on ? await rowOf(key).catch((e) => { if (st) return null; console.error("[files]", (e as Error).message); throw new StorageUnavailableError(); }) : null;
    if (row?.state === "DELETING") return null;
    if (st && (!row || !this.current(row) || (await this.ownCopy(key, row)))) {
      const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      return { size: st.size, etag, mtimeMs: st.mtimeMs, contentType: await super.contentType(key), stream: async (range) => {
        if (!r2on) return super.stream(key, range);
        // opened first: the clean-up may remove it at any moment, an open file is still read to its end
        const h = await fs.open(this.file(key)).catch((e) => { if (isMissing(e)) return null; throw e; });
        if (h) return super.stream(key, range, h);
        const again = await this.open(key);
        if (!again) throw missing(key);
        return again.stream(range);
      } };
    }
    if (!r2on) { if (usesR2(s)) throw new StorageUnavailableError(); return null; }
    const now = await rowOf(key);
    const far = now ? (now.onR2 && now.state !== "DELETING" ? now : null) : await this.adopt(key);
    if (!far) return null;
    return {
      size: far.size, etag: `"${(far.sha256 ?? far.etag ?? idOfVersion(far)).slice(0, 32)}"`, mtimeMs: (far.copiedAt ?? far.updatedAt).getTime(), contentType: far.contentType || "application/octet-stream",
      stream: async (range) => {
        const o = await onR2((s3) => s3.open(key, range)).catch(async (e) => {
          if (!isMissing(e)) throw e;
          await this.notRight(key, far, "it is not on R2 any more", false);
          throw missing(key);
        });
        // (Node has it; the browser types do not)
        return (ReadableStream as unknown as { from(it: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> }).from(o.chunks);
      },
    };
  }

  stream(key: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
    let r: ReadableStreamDefaultReader<Uint8Array> | null = null;
    return new ReadableStream<Uint8Array>({
      pull: async (ctrl) => {
        if (!r) {
          const f = await this.open(key);
          if (!f) throw missing(key);
          r = (await f.stream(range)).getReader();
        }
        const { done, value } = await r.read();
        if (done) ctrl.close(); else ctrl.enqueue(value);
      },
      cancel: (why) => r?.cancel(why),
    }, { highWaterMark: 2 });
  }

  /**
   * A signed address. A file known to be on R2 gets one straight to Cloudflare, so its bytes do not pass through the
   * portal; behind the "#" (never sent to any server) stand the portal's own signed address, the size and the
   * SHA-256, for the 3D viewer to fall back on and to check with (lib/net/fetchFile.ts). Everything else, and
   * everything while R2 is not answering, gets the portal's address.
   */
  async getUrl(key: string, opts: UrlOptions = {}): Promise<string> {
    const own = await super.getUrl(key, opts);
    if (opts.viaPortal) return own;
    const s = await fileState();
    if (!usesR2(s) || s.dbDown || r2Suspect()) return own;
    try {
      const row = await rowOf(key);
      if (!row || !this.current(row)) return own;
      if (opts.sure && (await onR2((s3) => s3.head(key, 3_000)).catch(() => null))?.size !== row.size) return own;
      const url = await (await r2()).getUrl(key, opts);
      if (opts.downloadName) return url;
      return `${url}#${new URLSearchParams({ evg: own, n: String(row.size), v: row.sha256 ?? "" })}`;
    } catch (e) {
      console.error("[files] no direct link:", (e as Error).message);
      return own;
    }
  }
}

const idOfVersion = (r: Row) => `${r.id.slice(0, 20)}${r.gen}`;
