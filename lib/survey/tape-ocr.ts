// Reads the number on a measuring tape from a photo, on the phone (tesseract.js, loaded from our own /ocr folder,
// no outside service). The engineer taps where the finger / corner is; only that part of the photo is read, turned
// four ways (a tape can lie any way in the picture). The numbers found are offered to pick from: never used unseen.
"use client";
import type { Worker } from "tesseract.js";
import { numbersIn } from "./guided";

export interface TapeNumber { text: string; conf: number; dist: number }

let worker: Promise<Worker> | null = null;
function getWorker(): Promise<Worker> {
  if (!worker) {
    worker = (async () => {
      const { createWorker, PSM } = await import("tesseract.js");
      const w = await createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr", langPath: "/ocr", gzip: true, workerBlobURL: false });
      await w.setParameters({ tessedit_char_whitelist: "0123456789.", tessedit_pageseg_mode: PSM.SPARSE_TEXT });
      return w;
    })();
    worker.catch(() => { worker = null; });
  }
  return worker;
}
/** Start loading early (the first read otherwise waits a few seconds for the ~7 MB reader). */
export const warmUp = () => { getWorker().catch(() => {}); };

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((ok, bad) => {
    const u = URL.createObjectURL(blob), img = new Image();
    img.onload = () => { URL.revokeObjectURL(u); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(u); bad(new Error("image")); };
    img.src = u;
  });
}

/** The square around (fx, fy) (0–1 of the photo), grey, contrast stretched, turned `deg`. */
function crop(img: HTMLImageElement, fx: number, fy: number, deg: number): HTMLCanvasElement {
  const side = Math.round(Math.min(img.naturalWidth, img.naturalHeight) * 0.42);
  const sx = Math.max(0, Math.min(img.naturalWidth - side, Math.round(fx * img.naturalWidth - side / 2)));
  const sy = Math.max(0, Math.min(img.naturalHeight - side, Math.round(fy * img.naturalHeight - side / 2)));
  const N = 900;
  const c = document.createElement("canvas");
  c.width = N; c.height = N;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.translate(N / 2, N / 2); g.rotate((deg * Math.PI) / 180); g.translate(-N / 2, -N / 2);
  g.drawImage(img, sx, sy, side, side, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N), p = d.data;
  let lo = 255, hi = 0;
  const grey = new Uint8ClampedArray(N * N);
  for (let i = 0, j = 0; i < p.length; i += 4, j++) { const v = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000; grey[j] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
  const k = hi > lo ? 255 / (hi - lo) : 1;
  for (let i = 0, j = 0; i < p.length; i += 4, j++) { const v = (grey[j] - lo) * k; p[i] = p[i + 1] = p[i + 2] = v; }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.putImageData(d, 0, 0);
  return c;
}

/** Numbers near the tapped point, best first. Throws when the reader cannot load (then the engineer types). */
export async function readTape(photo: Blob, fx: number, fy: number): Promise<TapeNumber[]> {
  const [w, img] = await Promise.all([getWorker(), loadImage(photo)]);
  const found = new Map<string, TapeNumber>();
  for (const deg of [0, 90, 270, 180]) {
    const c = crop(img, fx, fy, deg);
    const r = await w.recognize(c, {}, { blocks: true, text: true });
    const words = (r.data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
    for (const wd of words) {
      for (const text of numbersIn(wd.text)) {
        const cx = (wd.bbox.x0 + wd.bbox.x1) / 2, cy = (wd.bbox.y0 + wd.bbox.y1) / 2;
        const dist = Math.hypot(cx - c.width / 2, cy - c.height / 2) / c.width;
        const prev = found.get(text);
        const conf = Math.round(wd.confidence);
        if (!prev || conf - dist * 120 > prev.conf - prev.dist * 120) found.set(text, { text, conf, dist: Math.round(dist * 100) / 100 });
      }
    }
    const best = [...found.values()].find((x) => x.conf >= 80 && x.dist < 0.2);
    if (best) break;
  }
  return [...found.values()].filter((x) => x.conf >= 30).sort((a, b) => (b.conf - b.dist * 120) - (a.conf - a.dist * 120)).slice(0, 6);
}
