"use client";
import { useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { analyzeTemplate, type AnalyzedTemplate } from "@/lib/design/analyzeTemplate";
import { fmtLen } from "@/lib/design/units";

type Item = { id: string; name: string; wp: number; panelCount: number; w: number; d: number; h: number; thumbUrl?: string; modelUrl?: string; active: boolean; description: string | null };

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
      const start = await fetch("/api/team/uploads", { method: "POST" }).then((r) => r.json());
      if (!start.id) throw new Error(start.error ?? "Upload failed");
      const n = Math.ceil(file.size / start.chunkBytes);
      for (let i = 0; i < n; i++) {
        const r = await fetch(`/api/team/uploads/${start.id}?index=${i}`, { method: "PUT", body: file.slice(i * start.chunkBytes, (i + 1) * start.chunkBytes) });
        if (!r.ok) throw new Error("Upload interrupted — try again");
      }
      const { thumb, suggestedWp: _s, warning: _w, ...meta } = a;
      const r = await fetch("/api/team/library", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadId: start.id, chunks: n, name, wp: Number(wp), description: desc || undefined, meta, thumb }),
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
                <div className="mt-2 flex gap-3">
                  {it.modelUrl && <button className="text-xs font-semibold text-brand-700" onClick={() => setView(it)}>👁 3D preview{it.thumbUrl ? "" : " · make picture"}</button>}
                  <button className="text-xs font-semibold text-brand-700" onClick={() => toggle(it)}>{it.active ? "Hide from studio" : "Show in studio"}</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>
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
