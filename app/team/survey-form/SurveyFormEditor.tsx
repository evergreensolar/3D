"use client";
// Admin / CTO editor for the survey phone app's photo, video and document slots (lib/survey/slot-config.ts).
import { useMemo, useState } from "react";
import { defaultConfig, groupFor, newSlotCode, type FormSlot, type ObstaclePhoto, type SlotGroup, type SurveyFormConfig } from "@/lib/survey/slot-config";
import type { Accept } from "@/lib/survey/form";
import { toast } from "@/components/ui/Toast";

const GROUPS: [SlotGroup, string][] = [["pverp", "Site photos"], ["roof", "Roof, sky & compass"], ["doc", "Documents"], ["video", "Videos"]];
const KINDS: [Accept, string][] = [["photo", "Photo"], ["video", "Video"], ["document", "Photo or PDF"]];
const input = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm disabled:bg-slate-50 disabled:text-slate-400";

export function SurveyFormEditor({ initial }: { initial: SurveyFormConfig }) {
  const [slots, setSlots] = useState<FormSlot[]>(initial.slots);
  const [obstaclePhoto, setObstaclePhoto] = useState<ObstaclePhoto>(initial.obstaclePhoto);
  const [saved, setSaved] = useState(JSON.stringify({ slots: initial.slots, obstaclePhoto: initial.obstaclePhoto }));
  const [meta, setMeta] = useState({ by: initial.by, at: initial.at });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [add, setAdd] = useState<{ en: string; label: string; accept: Accept; required: boolean }>({ en: "", label: "", accept: "photo", required: false });
  const dirty = JSON.stringify({ slots, obstaclePhoto }) !== saved;
  const counts = useMemo(() => ({ on: slots.filter((s) => s.enabled).length, req: slots.filter((s) => s.enabled && s.required).length }), [slots]);

  const patch = (i: number, p: Partial<FormSlot>) => setSlots((l) => l.map((s, k) => (k === i ? { ...s, ...p } : s)));
  const move = (i: number, d: -1 | 1) => setSlots((l) => { const j = i + d; if (j < 0 || j >= l.length) return l; const c = [...l]; [c[i], c[j]] = [c[j], c[i]]; return c; });
  // goes at once with Undo for a few seconds (nothing is sent until Save, so Undo simply puts it back in its place)
  const remove = (i: number) => {
    const s = slots[i];
    setSlots((l) => l.filter((x) => x.slot !== s.slot));
    toast.undo(`“${s.en}” removed — once you save, photos taken for it on phones are not sent`, {
      onUndo: () => setSlots((l) => (l.some((x) => x.slot === s.slot) ? l : [...l.slice(0, i), s, ...l.slice(i)])),
    });
  };
  const addSlot = () => {
    if (!add.en.trim() || !add.label.trim()) { setMsg({ ok: false, text: "Give the new slot an English and a Bengali name." }); return; }
    const slot = newSlotCode(add.en, slots.map((s) => s.slot));
    setSlots((l) => [...l, { slot, en: add.en.trim(), label: add.label.trim(), accept: add.accept, required: add.required, enabled: true, group: groupFor(add.accept), builtIn: false }]);
    setAdd({ en: "", label: "", accept: "photo", required: false });
    setMsg({ ok: true, text: `Added ${slot}. Save to send it to the phones.` });
  };
  const reset = () => { if (confirm("Go back to the original list? Your added slots are removed and every slot is switched on again.")) { const d = defaultConfig(); setSlots(d.slots); setObstaclePhoto(d.obstaclePhoto); } };
  const save = async () => {
    setBusy(true); setMsg(null);
    const body = { slots: slots.map(({ builtIn: _b, ...s }) => ({ ...s, tip: s.tip || undefined, tipEn: s.tipEn || undefined })), obstaclePhoto };
    const r = await fetch("/api/team/survey-form", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: j.error ?? "Could not save" }); return; }
    const c = j as SurveyFormConfig;
    setSlots(c.slots); setObstaclePhoto(c.obstaclePhoto); setMeta({ by: c.by, at: c.at });
    setSaved(JSON.stringify({ slots: c.slots, obstaclePhoto: c.obstaclePhoto }));
    setMsg({ ok: true, text: "Saved. The phones get it the next time the survey app is opened." });
  };

  return (
    <div className="space-y-6 text-sm" data-survey-form>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <span><b>{counts.on}</b> slots shown · <b>{counts.req}</b> required</span>
          <label className="flex items-center gap-2">Obstacle photos (one per obstacle drawn on the roof sketch):
            <select value={obstaclePhoto} onChange={(e) => setObstaclePhoto(e.target.value as ObstaclePhoto)} className="rounded-lg border border-slate-300 px-2 py-1">
              <option value="required">Required</option><option value="optional">Optional</option><option value="off">Not asked</option>
            </select>
          </label>
          {meta.at && <span className="text-xs text-slate-500">Last saved {new Date(meta.at).toLocaleString("en-IN")}{meta.by ? ` by ${meta.by}` : ""}</span>}
        </div>
        <p className="mt-2 text-xs text-slate-500">Making a built-in slot optional or switching it off also stops the portal asking PVERP&apos;s surveys for it. A new slot you add as required is asked for on the phone app only.</p>
      </section>

      <section className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[1100px]">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr><th className="p-2">Order</th><th className="p-2">Shown</th><th className="p-2">Required</th><th className="p-2">Name (English)</th><th className="p-2">Name (বাংলা)</th><th className="p-2">Kind</th><th className="p-2">Section</th><th className="p-2">Hint under it</th><th className="p-2" /></tr>
          </thead>
          <tbody>
            {slots.map((s, i) => (
              <tr key={s.slot} className={`border-t border-slate-100 align-top ${s.enabled ? "" : "bg-slate-50 text-slate-400"}`} data-slot={s.slot}>
                <td className="whitespace-nowrap p-2">
                  <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded px-1.5 py-0.5 hover:bg-slate-100 disabled:opacity-30" aria-label={`Move ${s.en} up`}>↑</button>
                  <button type="button" onClick={() => move(i, 1)} disabled={i === slots.length - 1} className="rounded px-1.5 py-0.5 hover:bg-slate-100 disabled:opacity-30" aria-label={`Move ${s.en} down`}>↓</button>
                </td>
                <td className="p-2"><input type="checkbox" checked={s.enabled} onChange={(e) => patch(i, { enabled: e.target.checked })} aria-label={`Show ${s.en}`} className="size-4" /></td>
                <td className="p-2"><input type="checkbox" checked={s.enabled && s.required} disabled={!s.enabled} onChange={(e) => patch(i, { required: e.target.checked })} aria-label={`${s.en} required`} className="size-4" /></td>
                <td className="p-2"><input value={s.en} maxLength={60} onChange={(e) => patch(i, { en: e.target.value })} className={input} aria-label="English name" /><div className="mt-0.5 font-mono text-[10px] text-slate-400">{s.slot}{s.builtIn ? " · built-in" : ""}</div></td>
                <td className="p-2"><input value={s.label} maxLength={60} onChange={(e) => patch(i, { label: e.target.value })} className={input} aria-label="Bengali name" /></td>
                <td className="p-2">
                  <select value={s.accept} disabled={s.builtIn} onChange={(e) => patch(i, { accept: e.target.value as Accept, group: groupFor(e.target.value as Accept) })} className={`${input} min-w-[130px]`} aria-label="Kind" title={s.builtIn ? "A built-in slot keeps its kind" : undefined}>
                    {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </td>
                <td className="p-2"><select value={s.group} onChange={(e) => patch(i, { group: e.target.value as SlotGroup })} className={`${input} min-w-[160px]`} aria-label="Section">{GROUPS.map(([g, l]) => <option key={g} value={g}>{l}</option>)}</select></td>
                <td className="p-2">
                  <input value={s.tipEn ?? ""} maxLength={120} placeholder="English hint" onChange={(e) => patch(i, { tipEn: e.target.value })} className={input} aria-label="English hint" />
                  <input value={s.tip ?? ""} maxLength={120} placeholder="বাংলা হিন্ট" onChange={(e) => patch(i, { tip: e.target.value })} className={`${input} mt-1`} aria-label="Bengali hint" />
                </td>
                <td className="p-2">{!s.builtIn && <button type="button" onClick={() => remove(i)} className="rounded px-2 py-1 text-red-700 hover:bg-red-50">Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-xl border border-dashed border-slate-300 bg-white p-4">
        <p className="font-semibold">Add a slot</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px_auto_auto]">
          <input value={add.en} maxLength={60} onChange={(e) => setAdd({ ...add, en: e.target.value })} placeholder="English name, e.g. Roof top view" className={input} aria-label="New slot English name" />
          <input value={add.label} maxLength={60} onChange={(e) => setAdd({ ...add, label: e.target.value })} placeholder="বাংলা নাম" className={input} aria-label="New slot Bengali name" />
          <select value={add.accept} onChange={(e) => setAdd({ ...add, accept: e.target.value as Accept })} className={input} aria-label="New slot kind">{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <label className="flex items-center gap-1.5 whitespace-nowrap"><input type="checkbox" checked={add.required} onChange={(e) => setAdd({ ...add, required: e.target.checked })} className="size-4" /> Required</label>
          <button type="button" onClick={addSlot} className="rounded-lg bg-slate-800 px-3 py-1.5 font-medium text-white hover:bg-slate-900">Add</button>
        </div>
      </section>

      <div className="sticky bottom-3 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur">
        <button type="button" onClick={save} disabled={busy || !dirty} className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-40">{busy ? "Saving…" : "Save survey form"}</button>
        <button type="button" onClick={reset} className="rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-100">Back to the original list</button>
        {dirty && !msg && <span className="text-amber-700">Not saved yet</span>}
        {msg && <span className={msg.ok ? "text-emerald-700" : "text-red-700"}>{msg.text}</span>}
      </div>
    </div>
  );
}
