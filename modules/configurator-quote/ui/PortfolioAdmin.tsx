"use client";
// Portfolio photos for the quotation PDF ("Our work"): upload pictures of finished installations, write a short
// caption (English + Bengali), the place and size, choose the order and which ones show. The first 6 shown go into
// every quotation PDF. A photo is made smaller in the browser (JPEG, longest side 1600 px) before upload.
import { useEffect, useState } from "react";

interface Photo { id: string; type: string; at: string; caption?: { en?: string; bn?: string }; place?: string; kw?: number | null; sort: number; active: boolean }

/** Longest side 1600 px, JPEG ~82 %: a phone photo of 4–8 MB becomes ~300 KB, plenty for an A4 PDF. */
async function smaller(f: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d");
    if (!g) return f;
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const b = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.82));
    return b ?? f;
  } catch { return f; }
}

export function PortfolioAdmin({ onMsg }: { onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  const [items, setItems] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ en: "", bn: "", place: "", kw: "" });
  const [edit, setEdit] = useState<Record<string, { en: string; bn: string; place: string; kw: string }>>({});
  const load = async () => {
    const r = await fetch("/api/cq/portfolio");
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? "Could not load the photos");
    setItems(j.items ?? []);
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      for (const f of Array.from(files)) {
        const q = new URLSearchParams({ en: draft.en, bn: draft.bn, place: draft.place, ...(draft.kw ? { kw: draft.kw } : {}) });
        const r = await fetch(`/api/cq/portfolio?${q}`, { method: "POST", body: await smaller(f) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { onMsg({ ok: false, text: `${f.name}: ${j.error ?? "upload failed"}` }); break; }
      }
      setDraft({ en: "", bn: "", place: "", kw: "" });
      await load();
      onMsg({ ok: true, text: "Photo added" });
    } finally { setBusy(false); }
  };
  const put = async (body: Record<string, unknown>, ok = "Saved") => {
    const r = await fetch("/api/cq/portfolio", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    onMsg(r.ok ? { ok: true, text: ok } : { ok: false, text: j.error ?? "Save failed" });
    if (r.ok) await load();
    return r.ok;
  };
  const move = async (i: number, d: -1 | 1) => {
    const a = items[i], b = items[i + d];
    if (!a || !b) return;
    await put({ id: a.id, sort: b.sort === a.sort ? b.sort + d : b.sort }, "Order changed");
    await put({ id: b.id, sort: a.sort }, "Order changed");
  };
  const del = async (id: string) => {
    if (!confirm("Remove this photo from the portfolio?")) return;
    const r = await fetch(`/api/cq/portfolio?id=${id}`, { method: "DELETE" });
    if (r.ok) { onMsg({ ok: true, text: "Removed" }); await load(); }
  };
  const inp = "h-9 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200";
  const shown = items.filter((p) => p.active);
  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-slate-50 p-3 text-sm text-muted">
        Photos of installations you have finished. The first <b>6 shown</b> photos go into every quotation PDF under “Our work”, with
        their caption, place and size. Use your own photos only (taken by your team or with the customer’s permission); no
        faces or house numbers. Large photos are made smaller before upload.
        {shown.length === 0 && <b className="mt-1 block text-sun-600">No photos yet — the PDF leaves the “Our work” section out until you add some.</b>}
      </div>
      <div className="grid gap-2 rounded-xl bg-white p-3 ring-1 ring-slate-200 sm:grid-cols-5">
        <input className={inp} placeholder="Caption (English)" maxLength={160} value={draft.en} onChange={(e) => setDraft({ ...draft, en: e.target.value })} />
        <input className={inp} placeholder="ক্যাপশন (বাংলা)" maxLength={160} value={draft.bn} onChange={(e) => setDraft({ ...draft, bn: e.target.value })} />
        <input className={inp} placeholder="Place, e.g. Barasat" maxLength={80} value={draft.place} onChange={(e) => setDraft({ ...draft, place: e.target.value })} />
        <input className={inp} placeholder="kW, e.g. 3" inputMode="decimal" value={draft.kw} onChange={(e) => setDraft({ ...draft, kw: e.target.value.replace(/[^0-9.]/g, "") })} />
        <label className={`btn btn-primary cursor-pointer justify-center ${busy ? "opacity-50" : ""}`}>{busy ? "Uploading…" : "＋ Add photo(s)"}
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" disabled={busy} onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
        </label>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((p, i) => {
          const e = edit[p.id];
          return (
            <li key={p.id} className={`overflow-hidden rounded-xl bg-white ring-1 ring-slate-200 ${p.active ? "" : "opacity-60"}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/cq/portfolio?id=${p.id}`} alt={p.caption?.en ?? "Portfolio photo"} className="aspect-[4/3] w-full object-cover" loading="lazy" />
              <div className="space-y-1.5 p-2.5 text-sm">
                {e ? (
                  <div className="grid gap-1.5">
                    <input className={inp} value={e.en} maxLength={160} onChange={(x) => setEdit({ ...edit, [p.id]: { ...e, en: x.target.value } })} placeholder="Caption (English)" />
                    <input className={inp} value={e.bn} maxLength={160} onChange={(x) => setEdit({ ...edit, [p.id]: { ...e, bn: x.target.value } })} placeholder="ক্যাপশন (বাংলা)" />
                    <div className="flex gap-1.5">
                      <input className={`${inp} flex-1`} value={e.place} maxLength={80} onChange={(x) => setEdit({ ...edit, [p.id]: { ...e, place: x.target.value } })} placeholder="Place" />
                      <input className={`${inp} w-20`} value={e.kw} inputMode="decimal" onChange={(x) => setEdit({ ...edit, [p.id]: { ...e, kw: x.target.value.replace(/[^0-9.]/g, "") } })} placeholder="kW" />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={async () => { if (await put({ id: p.id, en: e.en, bn: e.bn, place: e.place, kw: e.kw ? Number(e.kw) : null })) setEdit((s) => { const n = { ...s }; delete n[p.id]; return n; }); }}>Save</button>
                      <button type="button" className="text-xs underline" onClick={() => setEdit((s) => { const n = { ...s }; delete n[p.id]; return n; })}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="font-semibold text-ink">{p.caption?.en || <span className="text-muted">No caption</span>}</div>
                    {p.caption?.bn && <div className="text-ink">{p.caption.bn}</div>}
                    <div className="text-xs text-muted">{[p.place, p.kw ? `${p.kw} kW` : null].filter(Boolean).join(" · ") || "—"}</div>
                  </>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                  <button type="button" disabled={i === 0} onClick={() => void move(i, -1)} className="btn bg-white px-2 py-0.5 ring-1 ring-slate-200 disabled:opacity-40" aria-label="Move earlier">↑</button>
                  <button type="button" disabled={i === items.length - 1} onClick={() => void move(i, 1)} className="btn bg-white px-2 py-0.5 ring-1 ring-slate-200 disabled:opacity-40" aria-label="Move later">↓</button>
                  <label className="flex items-center gap-1"><input type="checkbox" checked={p.active} onChange={(x) => void put({ id: p.id, active: x.target.checked }, x.target.checked ? "Shown in the PDF" : "Hidden from the PDF")} /> In PDF</label>
                  {!e && <button type="button" className="underline" onClick={() => setEdit({ ...edit, [p.id]: { en: p.caption?.en ?? "", bn: p.caption?.bn ?? "", place: p.place ?? "", kw: p.kw ? String(p.kw) : "" } })}>Edit</button>}
                  <button type="button" className="ml-auto text-alert-600 underline" onClick={() => void del(p.id)}>Remove</button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
