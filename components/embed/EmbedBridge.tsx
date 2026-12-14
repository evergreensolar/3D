"use client";
// Inside the main website's "get a quote" page (an iframe): scrolling inside the quotation never spills over to
// the website's page, and the website is told when the visitor moves to the next step, so it can bring the whole
// frame into view under its header. Messages go only to the allowed sites (EMBED_ORIGINS) and carry no data:
// no name, no mobile, no link.
import { useEffect } from "react";

const ORIGINS = (process.env.NEXT_PUBLIC_EMBED_ORIGINS ?? "").split(/\s+/).filter(Boolean);

export function inFrame(): boolean {
  try { return window.self !== window.top; } catch { return true; }
}

/** Tell the website around the frame that something happened ("ready" on every page, "step" within a page). */
export function tellParent(evg: "ready" | "step") {
  if (typeof window === "undefined" || !inFrame()) return;
  for (const o of ORIGINS) {
    try { window.parent.postMessage({ evg }, o); } catch { /* not that site: the browser drops it */ }
  }
}

export function EmbedBridge() {
  useEffect(() => {
    if (!inFrame()) return;
    const html = document.documentElement;
    html.classList.add("evg-embedded");
    html.style.overscrollBehavior = "contain";
    document.body.style.overscrollBehavior = "contain";
    tellParent("ready");
  }, []);
  return null;
}
