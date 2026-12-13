"use client";
// The survey's photos, drawings, videos and documents from PVERP: tabs, a big preview with a filmstrip, and a
// full-screen viewer (← → to move, Esc to close). The links are PVERP's own short-lived links; nothing is stored here.
import { useCallback, useEffect, useState } from "react";

export interface GalleryItem { label: string; url: string; kind: "image" | "video" | "audio" | "file" }
export interface GalleryTab { key: string; title: string; items: GalleryItem[] }

const nice = (s: string) => s.replace(/[_-]+/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

function Thumb({ it, active, onClick }: { it: GalleryItem; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={nice(it.label)}
      className={`group relative h-16 w-24 shrink-0 overflow-hidden rounded-xl transition ${active ? "ring-2 ring-sun-400 ring-offset-2 ring-offset-ink" : "opacity-70 ring-1 ring-white/15 hover:opacity-100"}`}>
      {it.kind === "image" ? <img src={it.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        : it.kind === "video" ? <><video src={`${it.url}#t=0.5`} preload="metadata" muted className="h-full w-full bg-black object-cover" /><span className="absolute inset-0 grid place-items-center text-lg text-white drop-shadow">▶</span></>
          : <span className="grid h-full w-full place-items-center bg-white/10 text-[10px] font-bold text-white/80">{it.kind === "audio" ? "♪ Audio" : "File"}</span>}
    </button>
  );
}

function Big({ it, onOpen }: { it: GalleryItem; onOpen: () => void }) {
  if (it.kind === "video") return <video key={it.url} src={it.url} controls preload="metadata" className="h-full w-full rounded-2xl bg-black object-contain" />;
  if (it.kind === "audio") return <div className="grid h-full place-items-center"><audio src={it.url} controls /></div>;
  if (it.kind === "image") return (
    <button type="button" onClick={onOpen} className="h-full w-full cursor-zoom-in">
      <img key={it.url} src={it.url} alt={nice(it.label)} referrerPolicy="no-referrer" className="h-full w-full rounded-2xl object-contain [animation:fade_.35s_ease]" />
    </button>
  );
  return (
    <div className="grid h-full place-items-center">
      <a href={it.url} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-sun-400 px-4 py-2 text-sm font-bold text-ink">Open {nice(it.label)} ↗</a>
    </div>
  );
}

export function MediaGallery({ tabs, note }: { tabs: GalleryTab[]; note?: string | null }) {
  const shown = tabs.filter((t) => t.items.length);
  const [tab, setTab] = useState(shown[0]?.key ?? "");
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const items = shown.find((t) => t.key === tab)?.items ?? [];
  const cur = items[Math.min(i, items.length - 1)];
  const go = useCallback((d: number) => setI((v) => (items.length ? (v + d + items.length) % items.length : 0)), [items.length]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); if (e.key === "ArrowRight") go(1); if (e.key === "ArrowLeft") go(-1); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, go]);

  if (!shown.length) return <p className="text-sm text-white/60">No photos or videos came with this survey.</p>;
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((t) => (
          <button key={t.key} type="button" onClick={() => { setTab(t.key); setI(0); }}
            className={`rounded-full px-3 py-1 text-xs font-bold transition ${t.key === tab ? "bg-white text-ink" : "bg-white/10 text-white/75 hover:bg-white/20"}`}>
            {t.title} <span className={t.key === tab ? "text-muted" : "text-white/50"}>{t.items.length}</span>
          </button>
        ))}
      </div>
      {cur && (
        <>
          <div className="relative mt-3 h-[340px] rounded-2xl bg-black/40 ring-1 ring-white/10 sm:h-[420px]">
            <Big it={cur} onOpen={() => setOpen(true)} />
            <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur">{nice(cur.label)} · {Math.min(i, items.length - 1) + 1}/{items.length}</span>
            {items.length > 1 && <>
              <button type="button" aria-label="Previous" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-white backdrop-blur hover:bg-black/70">‹</button>
              <button type="button" aria-label="Next" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-white backdrop-blur hover:bg-black/70">›</button>
            </>}
            <a href={cur.url} target="_blank" rel="noopener noreferrer" className="absolute right-3 top-3 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur hover:bg-black/75">Open ↗</a>
          </div>
          <div className="mt-3 flex gap-2 overflow-x-auto p-1 pb-2">
            {items.map((it, k) => <Thumb key={it.url} it={it} active={it === cur} onClick={() => setI(k)} />)}
          </div>
        </>
      )}
      {note && <p className="mt-1 text-[11px] text-white/45">{note}</p>}
      {open && cur?.kind === "image" && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[100] grid place-items-center bg-black/90 p-4 backdrop-blur-sm [animation:fade_.2s_ease]" onClick={() => setOpen(false)}>
          <img src={cur.url} alt={nice(cur.label)} referrerPolicy="no-referrer" className="max-h-[88vh] max-w-[94vw] rounded-xl object-contain shadow-2xl" onClick={(e) => e.stopPropagation()} />
          <p className="absolute bottom-4 left-0 right-0 text-center text-sm font-semibold text-white/85">{nice(cur.label)} · {i + 1}/{items.length} · ← → to move, Esc to close</p>
          <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="absolute right-4 top-4 rounded-full bg-white/15 px-3 py-1.5 text-white hover:bg-white/25">✕</button>
          {items.length > 1 && <>
            <button type="button" aria-label="Previous" onClick={(e) => { e.stopPropagation(); go(-1); }} className="absolute left-4 top-1/2 rounded-full bg-white/15 px-4 py-3 text-xl text-white hover:bg-white/25">‹</button>
            <button type="button" aria-label="Next" onClick={(e) => { e.stopPropagation(); go(1); }} className="absolute right-4 top-1/2 rounded-full bg-white/15 px-4 py-3 text-xl text-white hover:bg-white/25">›</button>
          </>}
        </div>
      )}
    </div>
  );
}
