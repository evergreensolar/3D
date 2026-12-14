"use client";
// The site point and the satellite photo under the design. The sun path, shade and map all come from the site
// point (the project's latitude / longitude). The photo can be the newest one or an older capture from Esri's free
// archive that is sharper or clearer at this site.
import { useEffect, useState } from "react";
import { siteCaptures, type Capture } from "@/lib/design/imagery";
import type { Design } from "@/lib/design/types";

const fmtDate = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "date not known");
/** Metres between two lat/lng points (near each other). */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const k = 111320, dx = (b.lng - a.lng) * k * Math.cos((a.lat * Math.PI) / 180), dz = (b.lat - a.lat) * k;
  return Math.hypot(dx, dz);
}

export function ImageryPicker({ d, project, update, onClose }: {
  d: Design;
  /** The project's latitude / longitude (new project form, the site survey or the ERP). */
  project: { lat: number; lng: number };
  update: (fn: (x: Design) => Design) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<Capture[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let on = true;
    setList(null); setErr(false);
    siteCaptures(d.site.lat, d.site.lng).then((c) => on && setList(c)).catch(() => on && setErr(true));
    return () => { on = false; };
  }, [d.site.lat, d.site.lng]);
  const away = metresBetween(d.site, project);
  const sharpest = list?.length ? Math.min(...list.map((c) => c.res ?? 99)) : null;
  const pick = (release: number | null) => update((x) => ({ ...x, site: { ...x.site, imagery: release } }));
  const chosen = d.site.imagery ?? null;
  return (
    <div className="absolute left-0 top-full z-50 mt-2 w-[22rem] max-w-[95vw] rounded-2xl bg-white p-3 text-xs shadow-xl ring-1 ring-slate-200">
      <div className="mb-2 flex items-center justify-between">
        <b className="text-sm">🛰 Site location &amp; satellite photo</b>
        <button onClick={onClose} className="rounded px-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close">✕</button>
      </div>
      <div className="rounded-xl bg-slate-50 p-2">
        <div className="text-slate-600">Sun path, shade and map are worked out at:</div>
        <div className="mt-0.5 font-mono text-[12px] font-semibold">{d.site.lat.toFixed(6)}, {d.site.lng.toFixed(6)}
          <a className="ml-2 font-sans font-normal text-brand-600 underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${d.site.lat},${d.site.lng}`}>Google Maps ↗</a></div>
        {away < 0.5 ? (
          <div className="mt-1 text-green-700">✓ The project&apos;s location (from the new-project form / site survey).</div>
        ) : (
          <div className="mt-1.5 rounded-lg bg-amber-50 p-2 text-amber-900 ring-1 ring-amber-200">
            The project&apos;s location was changed after this design was started: it is now {project.lat.toFixed(6)}, {project.lng.toFixed(6)},
            {" "}{away < 1000 ? `${Math.round(away)} m` : `${(away / 1000).toFixed(1)} km`} away.
            <button className="mt-1.5 block rounded-lg bg-amber-600 px-2 py-1 font-semibold text-white" onClick={() => update((x) => ({ ...x, site: { ...x.site, lat: project.lat, lng: project.lng } }))}>
              Use the project&apos;s location
            </button>
            <span className="mt-1 block text-[11px]">What is drawn stays where it is on the screen; the map, sun path and shade move to the new point (move the drawing onto the roof again if needed).</span>
          </div>
        )}
      </div>

      <div className="mt-3 font-semibold">Satellite photo</div>
      <p className="text-[11px] text-slate-500">Free photos of this site taken on different days. Pick the sharpest or clearest one to draw on; it is kept with the design.</p>
      <div className="mt-1.5 max-h-64 space-y-1 overflow-y-auto">
        <button onClick={() => pick(null)} className={`block w-full rounded-lg px-2 py-1.5 text-left ring-1 ${chosen == null ? "bg-brand-50 ring-2 ring-brand-500" : "ring-slate-200 hover:bg-slate-50"}`}>
          <b>Default map</b> <span className="text-slate-500">(always the newest photo)</span>
        </button>
        {!list && !err && <div className="px-2 py-2 text-slate-500">Looking for photos of this site…</div>}
        {err && <div className="px-2 py-2 text-red-700">Could not reach the photo archive just now. Try again later.</div>}
        {list?.length === 0 && <div className="px-2 py-2 text-slate-500">No other photos of this site.</div>}
        {list?.map((c, i) => (
          <button key={c.release} onClick={() => pick(c.release)}
            className={`block w-full rounded-lg px-2 py-1.5 text-left ring-1 ${chosen === c.release ? "bg-brand-50 ring-2 ring-brand-500" : "ring-slate-200 hover:bg-slate-50"}`}>
            <b>{fmtDate(c.date)}</b>
            {c.res != null && <span className="ml-1.5">{Math.round(c.res * 100)} cm per pixel</span>}
            {i === 0 && <span className="ml-1.5 rounded bg-sky-100 px-1 text-[10px] font-semibold text-sky-800">newest</span>}
            {c.res != null && c.res === sharpest && <span className="ml-1.5 rounded bg-green-100 px-1 text-[10px] font-semibold text-green-800">sharpest</span>}
            {c.source && <span className="block text-[11px] text-slate-500">{c.source}</span>}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-slate-500">Free satellite photos are 30–60 cm per pixel (a panel is a few pixels), so draw the outline here and check the details against the site survey. Imagery © Esri, Maxar / Vantor, Earthstar Geographics.</p>
    </div>
  );
}
