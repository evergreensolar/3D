"use client";
// A photo or video whose link goes straight to the file storage (lib/storage/managed.ts) and which the browser could not
// load there (storage down, blocked in this network) is asked from the portal instead: its own address stands behind
// the "#" of the link. The 3D viewer does the same in lib/net/fetchFile.ts.
import { useEffect } from "react";
import { directLink } from "@/lib/net/fetchFile";

function viaPortal(el: EventTarget | null) {
  if (!(el instanceof HTMLImageElement || el instanceof HTMLVideoElement || el instanceof HTMLAudioElement)) return;
  const d = directLink(el.currentSrc || el.src) ?? directLink(el.src);
  if (d) el.src = `${d.portal}&direct=0`;
}

export function FileFallback() {
  useEffect(() => {
    const failed = (e: Event) => viaPortal(e.target);
    document.addEventListener("error", failed, true); // load errors do not bubble: caught on the way down
    // those that failed before the page was ready
    for (const i of Array.from(document.images)) if (i.complete && !i.naturalWidth) viaPortal(i);
    document.querySelectorAll<HTMLMediaElement>("video,audio").forEach((m) => { if (m.error) viaPortal(m); });
    return () => document.removeEventListener("error", failed, true);
  }, []);
  return null;
}
