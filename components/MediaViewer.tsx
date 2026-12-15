"use client";
// A photo / video viewer that opens over the page it is in (inside the studio's survey pane it fills only that pane):
// ✕ to close, ‹ › (or ← →) to go through every photo and video, ⟲ ⟳ to turn, + − / wheel / pinch / double-click to zoom,
// drag to move round a zoomed picture. Nothing opens in a new tab.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface ViewerItem { url: string; label?: string; kind: "image" | "video" | "audio" | "file" }

const nice = (s?: string) => (s ?? "").replace(/[_-]+/g, " ").trim().toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const ZMIN = 1, ZMAX = 8;
const clampZ = (z: number) => Math.min(ZMAX, Math.max(ZMIN, Math.round(z * 100) / 100));

export function MediaViewer({ items, index, onIndex, onClose }: { items: ViewerItem[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const n = items.length;
  const i = n ? ((index % n) + n) % n : 0;
  const it = items[i];
  const box = useRef<HTMLDivElement>(null);
  const [rot, setRot] = useState(0); // degrees, steps of 90
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; z: number } | null>(null);

  const reset = useCallback(() => { setZoom(1); setPan({ x: 0, y: 0 }); }, []);
  useEffect(() => { setRot(0); reset(); setNat(null); }, [i, reset]);
  const go = useCallback((dlt: number) => { if (n > 1) onIndex((i + dlt + n) % n); }, [i, n, onIndex]);
  const zoomBy = useCallback((f: number) => setZoom((z) => { const nz = clampZ(z * f); if (nz === 1) setPan({ x: 0, y: 0 }); return nz; }), []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setArea({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setArea({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,textarea")) return;
      const used = (() => {
        if (e.key === "Escape") { onClose(); return true; }
        if (e.key === "ArrowRight") { go(1); return true; }
        if (e.key === "ArrowLeft") { go(-1); return true; }
        if (e.key === "+" || e.key === "=") { zoomBy(1.25); return true; }
        if (e.key === "-" || e.key === "_") { zoomBy(0.8); return true; }
        if (e.key === "0") { reset(); return true; }
        if (e.key.toLowerCase() === "r") { setRot((r) => r + (e.shiftKey ? -90 : 90)); return true; }
        return false;
      })();
      if (used) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("keydown", k, { capture: true });
    return () => window.removeEventListener("keydown", k, { capture: true });
  }, [go, onClose, zoomBy, reset]);

  if (!it) return null;
  // the size that fits the area at this turn (a quarter turn swaps width and height)
  const quarter = Math.abs(Math.round(rot / 90)) % 2 === 1;
  const pad = 16;
  const aw = Math.max(50, area.w - pad * 2), ah = Math.max(50, area.h - pad * 2);
  let w = aw, h = ah;
  if (nat && nat.w && nat.h) {
    const [fw, fh] = quarter ? [ah, aw] : [aw, ah];
    const s = Math.min(fw / nat.w, fh / nat.h);
    w = nat.w * s; h = nat.h * s;
  }
  const media = { width: w, height: h, transform: `translate(${pan.x}px, ${pan.y}px) rotate(${rot}deg) scale(${zoom})`, transition: drag.current ? "none" : "transform .18s ease" } as const;
  const canDrag = zoom > 1;

  const onDown = (e: React.PointerEvent) => {
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size === 2) {
      const [a, b] = [...pts.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom };
      drag.current = null;
      return;
    }
    if (!canDrag || (e.target as HTMLElement).tagName === "VIDEO" && e.clientY > (e.target as HTMLElement).getBoundingClientRect().bottom - 48) return; // the video's own controls
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  };
  const onMove = (e: React.PointerEvent) => {
    if (pts.current.has(e.pointerId)) pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pts.current.size === 2) {
      const [a, b] = [...pts.current.values()];
      setZoom(clampZ(pinch.current.z * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.current.d)));
      return;
    }
    const g = drag.current;
    if (g) setPan({ x: g.px + e.clientX - g.x, y: g.py + e.clientY - g.y });
  };
  const onUp = (e: React.PointerEvent) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size < 2) pinch.current = null;
    drag.current = null;
  };

  const btn = "rounded-full bg-white/15 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/30 disabled:opacity-40";
  // on the page's body: never under a header or inside a moving card (fixed would then be relative to it)
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`${nice(it.label) || "Photo"} ${i + 1} of ${n}`} className="fixed inset-0 z-[100] flex flex-col bg-black/95 text-white">
      {/* top: name, count, turn, zoom, close */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 text-xs">
        <span className="mr-auto truncate font-semibold text-white/90">{nice(it.label) || (it.kind === "video" ? "Video" : "Photo")} · {i + 1}/{n}</span>
        {(it.kind === "image" || it.kind === "video") && <>
          <button type="button" className={btn} onClick={() => setRot((r) => r - 90)} title="Turn left (Shift+R)" aria-label="Turn left">⟲</button>
          <button type="button" className={btn} onClick={() => setRot((r) => r + 90)} title="Turn right (R)" aria-label="Turn right">⟳</button>
          <button type="button" className={btn} onClick={() => zoomBy(0.8)} disabled={zoom <= ZMIN} title="Zoom out (−)" aria-label="Zoom out">−</button>
          <button type="button" className="min-w-[52px] rounded-full bg-white/10 px-2 py-1.5 text-center text-[11px] font-bold" onClick={reset} title="Fit (0)">{Math.round(zoom * 100)}%</button>
          <button type="button" className={btn} onClick={() => zoomBy(1.25)} disabled={zoom >= ZMAX} title="Zoom in (+)" aria-label="Zoom in">+</button>
        </>}
        <button type="button" className={`${btn} ml-1 bg-red-500/80 hover:bg-red-500`} onClick={onClose} title="Close (Esc)" aria-label="Close">✕</button>
      </div>
      {/* the picture / video */}
      <div ref={box} className={`relative min-h-0 flex-1 overflow-hidden ${canDrag ? "cursor-grab active:cursor-grabbing" : ""}`} style={{ touchAction: "none" }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onWheel={(e) => { if (it.kind === "image" || it.kind === "video") zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15); }}
        onDoubleClick={() => (zoom > 1 ? reset() : zoomBy(2.5))}>
        <div className="absolute inset-0 grid place-items-center">
          {it.kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={it.url} src={it.url} alt={nice(it.label)} referrerPolicy="no-referrer" draggable={false} style={media} className="max-w-none select-none object-contain"
              onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
          ) : it.kind === "video" ? (
            <video key={it.url} src={it.url} controls autoPlay playsInline preload="metadata" style={media} className="max-w-none bg-black object-contain"
              onLoadedMetadata={(e) => setNat({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })} />
          ) : it.kind === "audio" ? (
            <audio key={it.url} src={it.url} controls autoPlay />
          ) : (
            <a href={it.url} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-900">Open {nice(it.label) || "the file"} ↗</a>
          )}
        </div>
        {n > 1 && <>
          <button type="button" aria-label="Previous" onClick={(e) => { e.stopPropagation(); go(-1); }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
            className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 px-4 py-3 text-2xl leading-none hover:bg-white/30">‹</button>
          <button type="button" aria-label="Next" onClick={(e) => { e.stopPropagation(); go(1); }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 px-4 py-3 text-2xl leading-none hover:bg-white/30">›</button>
        </>}
      </div>
      {/* the strip of every photo and video */}
      {n > 1 && (
        <div className="flex gap-1.5 overflow-x-auto px-3 py-2">
          {items.map((x, k) => (
            <button key={`${x.url}-${k}`} type="button" onClick={() => onIndex(k)} title={nice(x.label)}
              className={`relative h-12 w-16 shrink-0 overflow-hidden rounded-lg ${k === i ? "ring-2 ring-amber-400" : "opacity-60 ring-1 ring-white/20 hover:opacity-100"}`}>
              {x.kind === "image" ? <img src={x.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                : x.kind === "video" ? <><video src={`${x.url}#t=0.5`} preload="metadata" muted className="h-full w-full bg-black object-cover" /><span className="absolute inset-0 grid place-items-center text-sm drop-shadow">▶</span></>
                  : <span className="grid h-full w-full place-items-center bg-white/10 text-[9px] font-bold">{x.kind === "audio" ? "♪" : "File"}</span>}
            </button>
          ))}
        </div>
      )}
      <p className="pb-2 text-center text-[10px] text-white/50">‹ › or ← → next · R turn · + − or wheel zoom · drag to move when zoomed · Esc close</p>
    </div>,
    document.body,
  );
}
