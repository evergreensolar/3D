// Photos, videos and documents taken during a survey, kept in the phone's browser storage (IndexedDB) until upload.
// Browser only.

const DB = "evg-survey", ST = "files";

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(ST)) r.result.createObjectStore(ST); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(ST, mode);
    const req = f(t.objectStore(ST));
    t.oncomplete = () => { db.close(); res(req ? (req.result as T) : undefined); };
    t.onerror = () => { db.close(); rej(t.error); };
    t.onabort = () => { db.close(); rej(t.error); };
  });
}

export const fileKey = (formId: string, slot: string) => `${formId}:${slot}`;
export const putFile = (key: string, blob: Blob) => tx("readwrite", (s) => s.put(blob, key));
export const getFile = (key: string) => tx<Blob>("readonly", (s) => s.get(key));
export const delFile = (key: string) => tx("readwrite", (s) => s.delete(key));
export const delForm = (formId: string) => tx("readwrite", (s) => s.delete(IDBKeyRange.bound(`${formId}:`, `${formId}:￿`)));

/** One photo at a time: two big camera pictures decoded together can run a cheap phone out of memory. */
let queue: Promise<unknown> = Promise.resolve();
const oneAtATime = <T,>(job: () => Promise<T>): Promise<T> => { const p = queue.then(job, job); queue = p.catch(() => {}); return p; };

/** The picture could not be read: a broken or empty file (the camera had not finished writing it, say). */
export class BrokenPhoto extends Error {}

/**
 * Photos: longest side at most 2560 px, JPEG. Anything else (video, PDF) is kept as it is. A picture that cannot
 * be read, or is too small to be one, throws BrokenPhoto instead of being kept. (The Android app already hands
 * over photos made smaller, so a phone never decodes a 50-megapixel picture here.)
 */
export function shrinkPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return Promise.resolve(file);
  if (file.size < 2048) return Promise.reject(new BrokenPhoto("too small"));
  return oneAtATime(async () => {
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(file); } catch {
      // HEIC and the like this browser cannot draw: keep the file as it is (the portal reads it)
      if (/hei[cf]/i.test(file.type)) return file;
      throw new BrokenPhoto("unreadable");
    }
    try {
      if (!bmp.width || !bmp.height) throw new BrokenPhoto("empty");
      const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
      if (k === 1 && file.size < 2.5e6) return file;
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
      const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
      c.width = c.height = 0; // let the memory go now
      return out && out.size > 2048 && out.size < file.size ? out : file;
    } finally { bmp.close(); }
  });
}
