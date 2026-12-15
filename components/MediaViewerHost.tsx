"use client";
// Put once on a page: any link marked data-media-view="image" | "video" opens in the viewer over the page
// (turn, zoom, ‹ › through every marked photo and video on the page, ✕ / Esc to close) instead of a new tab.
// Works for links written by server components too.
import { useEffect, useState } from "react";
import { MediaViewer, type ViewerItem } from "./MediaViewer";

export function MediaViewerHost() {
  const [open, setOpen] = useState<{ items: ViewerItem[]; i: number } | null>(null);
  useEffect(() => {
    const click = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // Ctrl+click still opens a tab when wanted
      const a = (e.target as Element | null)?.closest?.("[data-media-view]") as HTMLElement | null;
      if (!a) return;
      const all = [...document.querySelectorAll<HTMLElement>("[data-media-view]")];
      const seen = new Map<string, number>();
      const items: ViewerItem[] = [];
      let at = 0;
      for (const el of all) {
        const url = el.getAttribute("href") ?? el.dataset.src ?? "";
        if (!url) continue;
        if (!seen.has(url)) { seen.set(url, items.length); items.push({ url, label: el.dataset.label ?? "", kind: el.dataset.mediaView === "video" ? "video" : "image" }); }
        if (el === a) at = seen.get(url)!;
      }
      if (!items.length) return;
      e.preventDefault();
      setOpen({ items, i: at });
    };
    document.addEventListener("click", click, { capture: true });
    return () => document.removeEventListener("click", click, { capture: true });
  }, []);
  return open ? <MediaViewer items={open.items} index={open.i} onIndex={(i) => setOpen((o) => (o ? { ...o, i } : o))} onClose={() => setOpen(null)} /> : null;
}
