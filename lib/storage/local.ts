import { createReadStream, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import type { StorageProvider, PutOptions, UrlOptions } from "./types";
import { signedQuery } from "./sign";

/** Stores objects on local disk; files are served by /api/files/<key> with signed URLs. */
export class LocalStorage implements StorageProvider {
  readonly name = "local";
  constructor(protected root: string) {}

  protected file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error("Invalid storage key");
    return p;
  }

  async put(key: string, body: Buffer | Uint8Array, opts: PutOptions) {
    const p = this.file(key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    // written beside it, then swapped in: a reader never sees a half-written file (models are replaced while viewed)
    const tmp = `${p}.${process.pid}.${Date.now()}.part`;
    try {
      await fs.writeFile(tmp, body);
      await fs.rename(tmp, p);
    } catch (e) {
      // a full disk: the half-written file does not stay and take the rest of the space
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    await fs.writeFile(p + ".meta.json", JSON.stringify({ contentType: opts.contentType }));
  }

  async putFile(key: string, file: string, _bytes: number, opts: PutOptions) {
    const p = this.file(key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.part`;
    try {
      await fs.copyFile(file, tmp);
      await fs.rename(tmp, p);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    await fs.writeFile(p + ".meta.json", JSON.stringify({ contentType: opts.contentType }));
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.file(key));
  }

  /** Size and last change, or null when missing. */
  async stat(key: string): Promise<{ size: number; mtimeMs: number } | null> {
    return fs.stat(this.file(key)).then((st) => (st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null), () => null);
  }

  /**
   * The file (or a byte range of it) as a stream: big models are sent without loading them into memory. Pull-based,
   * so a slow client (or a proxy / antivirus that reads slowly) holds the file open instead of the whole file
   * being pushed into memory at once. `opened`: the file already opened (it may be removed from the disk meanwhile).
   */
  stream(key: string, range?: { start: number; end: number }, opened?: FileHandle): ReadableStream<Uint8Array> {
    const node = createReadStream(this.file(key), { ...(opened ? { fd: opened } : {}), ...(range ? { start: range.start, end: range.end } : {}), highWaterMark: 256 * 1024 });
    let done = false;
    return new ReadableStream<Uint8Array>({
      start(ctrl) {
        node.on("end", () => { done = true; ctrl.close(); });
        node.on("error", (e) => { done = true; ctrl.error(e); });
        node.pause();
      },
      pull(ctrl) {
        if (done) return;
        return new Promise<void>((resolve) => {
          const onData = (c: Buffer | string) => {
            node.pause();
            node.off("end", onEnd);
            node.off("error", onEnd);
            ctrl.enqueue(typeof c === "string" ? new TextEncoder().encode(c) : new Uint8Array(c.buffer, c.byteOffset, c.byteLength));
            resolve();
          };
          const onEnd = () => { node.off("data", onData); node.off("end", onEnd); node.off("error", onEnd); resolve(); };
          node.once("data", onData);
          node.once("end", onEnd);
          node.once("error", onEnd);
          node.resume();
        });
      },
      cancel() { done = true; node.destroy(); },
    }, { highWaterMark: 4 });
  }

  async contentType(key: string): Promise<string> {
    try {
      return JSON.parse(await fs.readFile(this.file(key) + ".meta.json", "utf8")).contentType;
    } catch {
      return "application/octet-stream";
    }
  }

  async exists(key: string) {
    return fs.stat(this.file(key)).then(() => true, () => false);
  }

  async delete(key: string) {
    await fs.rm(this.file(key), { force: true });
    await fs.rm(this.file(key) + ".meta.json", { force: true });
  }

  async getUrl(key: string, opts: UrlOptions = {}) {
    const extra: Record<string, string> = opts.downloadName ? { dl: opts.downloadName } : {};
    const q = signedQuery(key, opts.expiresInSec ?? 3600, extra);
    // Relative on purpose: works from any host the app is reached on. Use absoluteUrl() for messages/PDFs.
    return `/api/files/${key.split("/").map(encodeURIComponent).join("/")}?${q}`;
  }
}
