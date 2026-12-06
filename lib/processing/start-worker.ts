"use client";
/** Starts the background processing thread (null where the browser cannot run one). */
export function startProcessingWorker(): Worker | null {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  try {
    return new Worker(new URL("./browser.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
}
