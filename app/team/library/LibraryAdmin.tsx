"use client";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { analyzeTemplate, bomFromUrl, type AnalyzedTemplate } from "@/lib/design/analyzeTemplate";
import { fmtLen } from "@/lib/design/units";

type Item = { id: string; name: string; wp: number; panelCount: number; w: number; d: number; h: number; thumbUrl?: string; modelUrl?: string; active: boolean; description: string | null; hasBom?: boolean };

const TrimModel = dynamic(() => import("@/components/viewer/TrimModel").then((m) => m.TrimModel), { ssr: false });
const GlbPreview = dynamic(() => import("@/components/viewer/GlbPreview").then((m) => m.GlbPreview), { ssr: false });

export function LibraryAdmin({ items }: { items: Item[] }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [a, setA] = useState<AnalyzedTemplate | null>(null);
  const [name, setName] = useState("");
  const [wp, setWp] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [view, setView] = useState<Item | null>(null);
  const [trim, setTrim] = useState<Item | null>(null);

  // Structures uploaded before the steel list existed: work it out once, quietly, and keep it with the structure.
  const tried = useRef(new Set<string>());
  useEffect(() => {
    let off = false;
    void (async () => {
      for (const it of items) {
        if (off || it.hasBom || !it.modelUrl || tried.current.has(it.id)) continue;
        tried.current.add(it.id);
        try {
          const bom = await bomFromUrl(it.modelUrl);
          await fetch(`/api/team/library/${it.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ bom }) });
        } catch { /* a model that cannot be read simply has no steel list */ }
      }
    })();
    return () => { off = true; };
  }, [items]);

  async function sendChunks(f: File) {
    const start = await fetch("/api/team/uploads", { method: "POST" }).then((r) => r.json());
    if (!start.id) throw new Error(start.error ?? "Upload failed");
    const n = Math.ceil(f.size / start.chunkBytes);
    for (let i = 0; i < n; i++) {
      const r = await fetch(`/api/team/uploads/${start.id}?index=${i}`, { method: "PUT", body: f.slice(i * start.chunkBytes, (i + 1) * start.chunkBytes) });
      if (!r.ok) throw new Error("Upload interrupted — try again");
    }
    return { uploadId: start.id as string, chunks: n };
  }

  /** Saves a model with parts removed in place of the stored one (same library entry, so nothing that uses it breaks). */
  async function saveTrimmed(it: Item, f: File) {
    const { thumb, suggestedWp: _s, warning: _w, ...meta } = await analyzeTemplate(f);
    const up = await sendChunks(f);
    const r = await fetch(`/api/team/library/${it.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...up, meta, thumb }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? "Could not save the model");
    setMsg({ ok: true, text: `“${it.name}” saved without the removed parts (${meta.panelCount} modules).` });
    setTrim(null); router.refresh();
  }

  async function remove(it: Item) {
    if (!confirm(`Delete “${it.name}” from the library? This cannot be undone.`)) return;
    setBusy(`Deleting “${it.name}”…`);
    let r = await fetch(`/api/team/library/${it.id}`, { method: "DELETE" });
    let j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.used && confirm(`${j.error}\n\nDelete it anyway? Those designs will open without this structure.`)) {
      r = await fetch(`/api/team/library/${it.id}?force=1`, { method: "DELETE" });
      j = await r.json().catch(() => ({}));
    }
    setBusy(null);
    setMsg(r.ok ? { ok: true, text: `Deleted “${it.name}”.` } : { ok: false, text: j.error ?? "Could not delete" });
    if (r.ok) router.refresh();
  }

  async function savePicture(it: Item, png: string) {
    const r = await fetch(`/api/team/library/${it.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ thumb: png }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: `Picture saved for “${it.name}”.` } : { ok: false, text: j.error ?? "Could not save the picture" });
    if (r.ok) { setView(null); router.refresh(); }
  }

  async function choose(f: File | null) {
    setFile(f); setA(null); setMsg(null);
    if (!f) return;
    setBusy("Reading the model…");
    try {
      const r = await analyzeTemplate(f);
      setA(r);
      setName((n) => n || f.name.replace(/\.glb$/i, "").replace(/[_-]+/g, " "));
      setWp((w) => w || String(r.suggestedWp ?? ""));
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setBusy(null);
  }

  async function save() {
    if (!file || !a) return;
    setBusy("Uploading…"); setMsg(null);
    try {
      const up = await sendChunks(file);
      const { thumb, suggestedWp: _s, warning: _w, ...meta } = a;
      const r = await fetch("/api/team/library", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...up, name, wp: Number(wp), description: desc || undefined, meta, thumb }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "Could not save");
      setMsg({ ok: true, text: `Added “${name}” to the library.` });
      setFile(null); setA(null); setName(""); setWp(""); setDesc("");
      router.refresh();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setBusy(null);
  }

  async function toggle(it: Item) {
    await fetch(`/api/team/library/${it.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ active: !it.active }) });
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <section className="card p-4">
        <h2 className="font-semibold">Add a structure with modules</h2>
        <p className="mt-1 text-xs text-slate-500">Export the structure + panels from SketchUp as <b>.glb</b>, with the panels facing south. Name each module “Solar Panel …” or “Module …” (e.g. “Module 550Wp”).</p>
        <input type="file" accept=".glb" className="mt-3 block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
        {a && (
          <div className="mt-4 grid gap-4 sm:grid-cols-[240px_1fr]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.thumb} alt="" className="w-full rounded-lg ring-1 ring-slate-200" />
            <div className="space-y-3">
              <p className="text-sm"><b>{a.panelCount} modules</b> found · footprint {fmtLen(a.w, "ft")} × {fmtLen(a.d, "ft")} · height {fmtLen(a.h, "ft")}</p>
              {a.warning && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{a.warning}</p>}
              <input className="input" placeholder="Name, e.g. Elevated GI 2×3 (6 × 550 Wp)" value={name} onChange={(e) => setName(e.target.value)} />
              <div className="flex items-center gap-2">
                <input className="input w-32" inputMode="numeric" placeholder="Wp" value={wp} onChange={(e) => setWp(e.target.value)} />
                <span className="text-sm text-slate-600">Wp per module = {wp ? ((a.panelCount * Number(wp)) / 1000).toFixed(2) : "–"} kWp per structure</span>
              </div>
              <input className="input" placeholder="Description (optional)" value={desc} onChange={(e) => setDesc(e.target.value)} />
              <button className="btn-primary" disabled={!!busy || name.length < 2 || !(Number(wp) >= 50)} onClick={save}>Add to library</button>
            </div>
          </div>
        )}
        {busy && <p className="mt-3 text-sm text-slate-600">{busy}</p>}
        {msg && <p className={`mt-3 rounded-lg p-2 text-sm ${msg.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`}>{msg.text}</p>}
      </section>

      <section>
        <h2 className="mb-2 font-semibold">Library ({items.length})</h2>
        {items.length === 0 && <p className="text-sm text-slate-500">No structures yet.</p>}
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((it) => (
            <li key={it.id} className={`card overflow-hidden ${it.active ? "" : "opacity-50"}`}>
              <button type="button" className="group relative block w-full" onClick={() => it.modelUrl && setView(it)} disabled={!it.modelUrl} aria-label={`3D preview of ${it.name}`}>
                <Thumb url={it.thumbUrl} panels={it.panelCount} />
                {it.modelUrl && <span className="absolute bottom-2 right-2 rounded-full bg-ink/80 px-2.5 py-1 text-[11px] font-semibold text-white group-hover:bg-ink">👁 3D preview</span>}
              </button>
              <div className="p-3 text-sm">
                <div className="font-semibold">{it.name}</div>
                <div className="text-xs text-slate-500">{it.panelCount} × {it.wp} Wp = {((it.panelCount * it.wp) / 1000).toFixed(2)} kWp · {fmtLen(it.w, "ft")} × {fmtLen(it.d, "ft")}</div>
                {(() => { const n = Number(/(\d+)\s*P\b/i.exec(it.name)?.[1]); return n > 0 && n !== it.panelCount ? <div className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-[11px] text-amber-900">The name says {n} panels but {it.panelCount} modules were found in the model. Check it with “Remove parts”.</div> : null; })()}
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                  {it.modelUrl && <button className="text-xs font-semibold text-brand-700" onClick={() => setView(it)}>👁 3D preview{it.thumbUrl ? "" : " · make picture"}</button>}
                  <button className="text-xs font-semibold text-brand-700" onClick={() => toggle(it)}>{it.active ? "Hide from studio" : "Show in studio"}</button>
                  {it.modelUrl && <button className="text-xs font-semibold text-brand-700" onClick={() => setTrim(it)}>✂ Remove parts</button>}
                  <button className="text-xs font-semibold text-red-600" onClick={() => remove(it)}>🗑 Delete</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>
      {/* results are shown where the admin is looking, not only at the top of a long page */}
      {(msg || busy) && (
        <div role="status" className={`fixed bottom-4 left-1/2 z-40 flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold shadow-lg ${busy ? "bg-ink text-white" : msg?.ok ? "bg-green-600 text-white" : "bg-red-600 text-white"}`}>
          <span>{busy ?? msg?.text}</span>
          {!busy && <button type="button" aria-label="Dismiss" className="opacity-80" onClick={() => setMsg(null)}>✕</button>}
        </div>
      )}
      {trim?.modelUrl && <TrimModel url={trim.modelUrl} title={trim.name} onClose={() => setTrim(null)} onSave={(f) => saveTrimmed(trim, f)} />}
      {view?.modelUrl && <GlbPreview url={view.modelUrl} title={view.name} onClose={() => setView(null)} onPicture={(png) => savePicture(view, png)} />}
    </div>
  );
}

/** Structure preview; when the picture is missing or cannot be loaded, a clean drawing instead of a broken image. */
function Thumb({ url, panels }: { url?: string; panels: number }) {
  const [bad, setBad] = useState(!url);
  if (!bad && url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" onError={() => setBad(true)} className="aspect-[3/2] w-full bg-slate-50 object-cover" />;
  }
  const n = Math.max(1, Math.min(12, panels));
  const cols = Math.min(n, 6), rows = Math.ceil(n / cols);
  return (
    <div className="flex aspect-[3/2] w-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-sky-50 to-slate-100 text-slate-400">
      <svg viewBox="0 0 120 60" className="h-20 w-40" aria-hidden>
        {Array.from({ length: n }, (_, i) => (
          <rect key={i} x={10 + (i % cols) * 17} y={8 + Math.floor(i / cols) * 22} width={15} height={20} rx={1.5} fill="#1e3a8a" opacity={0.75} />
        ))}
        <line x1={6} y1={10 + rows * 22} x2={114} y2={10 + rows * 22} stroke="#64748b" strokeWidth={2} />
      </svg>
      <span className="text-[11px] font-semibold">No picture yet — open the 3D preview to make one</span>
    </div>
  );
}
