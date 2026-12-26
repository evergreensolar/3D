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

/** A point typed or pasted: "22.5726, 88.3639", or a Google Maps link (…@22.57,88.36… / ?q=22.57,88.36 / !3d22.57!4d88.36). */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const t = decodeURIComponent(text.trim());
  const m = t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ?? t.match(/[@=](-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ?? t.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export function ImageryPicker({ d, project, update, onClose, projectId, onMoved, wide, setWide }: {
  /** The map is a small piece around the site; `wide` shows about 1.6 km, to find the building. */
  wide: boolean; setWide: (on: boolean) => void;
  d: Design;
  /** Set: the designer can correct the site's latitude / longitude (saved to the project and its design request). */
  projectId?: string;
  /** After a correction is saved (the page reloads the project's location). */
  onMoved?: () => void;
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
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const typed = text ? parseLatLng(text) : null;
  const moveBy = typed ? metresBetween(d.site, typed) : 0;
  async function saveLocation() {
    if (!typed || !projectId) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/team/projects/${projectId}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(typed) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, t: j.error ?? "Could not save the location" }); return; }
      // the design is worked out at the corrected point from now on: map, satellite photo, sun path and shade
      update((x) => ({ ...x, site: { ...x.site, lat: j.lat, lng: j.lng } }));
      setMsg({ ok: true, t: "Saved. The map, sun path and shade now use this point (the project and its design request too)." });
      setEdit(false); setText("");
      onMoved?.();
    } catch { setMsg({ ok: false, t: "No connection — try again" }); }
    finally { setBusy(false); }
  }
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
        {projectId && !edit && (
          <button className="mt-1.5 rounded-lg bg-white px-2 py-1 font-semibold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50" onClick={() => { setEdit(true); setText(`${d.site.lat.toFixed(6)}, ${d.site.lng.toFixed(6)}`); setMsg(null); }}>
            ✎ Wrong point? Correct the latitude / longitude
          </button>
        )}
        {projectId && edit && (
          <div className="mt-1.5 rounded-lg bg-white p-2 ring-1 ring-brand-200">
            <label className="block text-[11px] text-slate-600" htmlFor="site-latlng">Latitude, longitude — or paste a Google Maps link of the roof</label>
            <input id="site-latlng" value={text} onChange={(e) => setText(e.target.value)} placeholder="22.572600, 88.363900" autoFocus
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") saveLocation(); if (e.key === "Escape") setEdit(false); }}
              className={`mt-1 w-full rounded-md px-2 py-1 font-mono text-[12px] ring-1 ${text && !typed ? "ring-red-400" : "ring-slate-300"}`} />
            {text && !typed && <div className="mt-1 text-[11px] text-red-700">Write it as 22.5726, 88.3639 (latitude first), or paste a Google Maps link.</div>}
            {typed && moveBy >= 0.5 && <div className="mt-1 text-[11px] text-slate-600">Moves the site {moveBy < 1000 ? `${Math.round(moveBy)} m` : `${(moveBy / 1000).toFixed(1)} km`}. What is drawn stays put on the screen; the map, sun path and shade move to the new point.</div>}
            <div className="mt-1.5 flex gap-1.5">
              <button disabled={!typed || busy || moveBy < 0.05} onClick={saveLocation} className="rounded-lg bg-brand-600 px-2.5 py-1 font-semibold text-white disabled:opacity-50">{busy ? "Saving…" : "Save the location"}</button>
              <button onClick={() => setEdit(false)} className="rounded-lg px-2 py-1 text-slate-600 hover:bg-slate-100">Cancel</button>
            </div>
          </div>
        )}
        {msg && <div className={`mt-1.5 text-[11px] ${msg.ok ? "text-green-700" : "text-red-700"}`}>{msg.t}</div>}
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

      <label className="mt-2 flex items-start gap-2 rounded-xl bg-slate-50 p-2">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={wide} onChange={(e) => setWide(e.target.checked)} />
        <span><b>Wider map</b> <span className="text-slate-500">— only to find the building when the GPS point is off. Normally the map shows just the site and its neighbours.</span></span>
      </label>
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
