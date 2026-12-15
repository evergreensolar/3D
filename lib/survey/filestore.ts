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

/** Photos: longest side at most 2560 px, JPEG. Anything else (video, PDF) is kept as it is. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 2.5e6) { bmp.close(); return file; }
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
    return out && out.size < file.size ? out : file;
  } catch {
    return file;
  }
}
