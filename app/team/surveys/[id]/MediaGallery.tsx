"use client";
// The survey's photos, drawings, videos and documents from PVERP: tabs, a big preview with a filmstrip, and a
// viewer over the page (turn, zoom, ← → through every photo and video, Esc / ✕ to close; never a new tab). The links are PVERP's own short-lived links; nothing is stored here.
import { useCallback, useState } from "react";
import { MediaViewer } from "@/components/MediaViewer";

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
  const [open, setOpen] = useState<number | null>(null); // index in every photo and video of the survey
  const items = shown.find((t) => t.key === tab)?.items ?? [];
  const cur = items[Math.min(i, items.length - 1)];
  const go = useCallback((d: number) => setI((v) => (items.length ? (v + d + items.length) % items.length : 0)), [items.length]);
  // the viewer goes through every tab's photos and videos, one after another
  const all = shown.flatMap((t) => t.items.filter((x) => x.kind !== "file"));
  const view = (it: GalleryItem | undefined) => { const k = it ? all.indexOf(it) : -1; if (k >= 0) setOpen(k); };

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
            <Big it={cur} onOpen={() => view(cur)} />
            <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur">{nice(cur.label)} · {Math.min(i, items.length - 1) + 1}/{items.length}</span>
            {items.length > 1 && <>
              <button type="button" aria-label="Previous" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-white backdrop-blur hover:bg-black/70">‹</button>
              <button type="button" aria-label="Next" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-white backdrop-blur hover:bg-black/70">›</button>
            </>}
            {cur.kind !== "file" && <button type="button" onClick={() => view(cur)} className="absolute right-3 top-3 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur hover:bg-black/75" title="Open in the viewer: turn, zoom, next / previous">⤢ View · turn · zoom</button>}
          </div>
          <div className="mt-3 flex gap-2 overflow-x-auto p-1 pb-2">
            {items.map((it, k) => <Thumb key={it.url} it={it} active={it === cur} onClick={() => setI(k)} />)}
          </div>
        </>
      )}
      {note && <p className="mt-1 text-[11px] text-white/45">{note}</p>}
      {open != null && all.length > 0 && (
        <MediaViewer items={all} index={open} onClose={() => setOpen(null)}
          onIndex={(k) => { setOpen(k); const it = all[k]; const t = shown.find((x) => x.items.includes(it)); if (t) { setTab(t.key); setI(t.items.indexOf(it)); } }} />
      )}
    </div>
  );
}
