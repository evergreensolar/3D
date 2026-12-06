// Background thread for processing a design: the same pipeline as the page, but off the main thread, so a
// big model never freezes the tab ("Page unresponsive"). Renders on an OffscreenCanvas.
import * as THREE from "three";
import { runProcessing } from "./run";
import type { ProcessingInput } from "./types";

export type WorkerMsg =
  | { type: "step"; text: string }
  | { type: "done"; out: Awaited<ReturnType<typeof runProcessing>> }
  | { type: "error"; error: string; log: string[] }
  | { type: "unsupported"; why: string };

const post = (m: WorkerMsg, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

// Workers have no <img>: load textures (COLLADA / zip uploads) with fetch + createImageBitmap, drawn on an
// OffscreenCanvas so WebGL and the GLB exporter treat them like a normal image (flipY included).
THREE.ImageLoader.prototype.load = function (this: THREE.ImageLoader, url: string, onLoad?: (i: never) => void, _p?: unknown, onError?: (e: unknown) => void) {
  let u = this.path !== undefined && this.path !== "" ? this.path + url : url;
  u = this.manager.resolveURL(u);
  const manager = this.manager;
  manager.itemStart(u);
  fetch(u)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); })
    .then((b) => createImageBitmap(b))
    .then((bmp) => {
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      bmp.close();
      onLoad?.(c as never);
      manager.itemEnd(u);
    })
    .catch((e) => { onError?.(e); manager.itemError(u); manager.itemEnd(u); });
  return undefined as never;
} as never;

self.onmessage = async (e: MessageEvent<{ input: ProcessingInput }>) => {
  const log: string[] = [];
  const canvas = new OffscreenCanvas(1600, 1000);
  if (!canvas.getContext("webgl2") && !new OffscreenCanvas(1, 1).getContext("webgl")) { post({ type: "unsupported", why: "No WebGL in a background thread" }); return; }
  try {
    if (e.data.input.format !== "GLB") {
      // ColladaLoader needs an XML DOM, which workers do not have
      const { DOMParser } = await import("linkedom");
      (self as unknown as { DOMParser: unknown }).DOMParser = DOMParser;
    }
    // the probe above took the canvas' context; give the renderer a fresh canvas
    const out = await runProcessing(e.data.input, (m) => { log.push(m); post({ type: "step", text: m }); }, { canvas: new OffscreenCanvas(1600, 1000) });
    post({ type: "done", out }, out.glb ? [out.glb] : []);
  } catch (err) {
    post({ type: "error", error: err instanceof Error ? err.message : String(err), log });
  }
};
