"use client";
// Admin list of modules / inverters with datasheet values: add, edit, hide.
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { InverterSpec, ModuleSpec } from "@/lib/engineering/types";
import { Chip } from "@/components/ui/kit";
import { BulkImport, type KindItem } from "./BulkImport";

type Kind = "module" | "inverter";
type Spec = ModuleSpec | InverterSpec;
export interface EqItem { id: string; make: string; model: string; spec: Spec; seeded: boolean; active: boolean }

type F = { k: string; label: string; type?: "text" | "num" | "bool" | "phase"; unit?: string };
const FIELDS: Record<Kind, F[]> = {
  module: [
    { k: "make", label: "Make" }, { k: "model", label: "Model" }, { k: "wp", label: "Power", type: "num", unit: "Wp" }, { k: "tech", label: "Technology" }, { k: "cells", label: "Cells" },
    { k: "voc", label: "Voc", type: "num", unit: "V" }, { k: "vmp", label: "Vmp", type: "num", unit: "V" }, { k: "isc", label: "Isc", type: "num", unit: "A" }, { k: "imp", label: "Imp", type: "num", unit: "A" },
    { k: "tkVoc", label: "Voc temp. coeff.", type: "num", unit: "%/°C" }, { k: "tkPmax", label: "Pmax temp. coeff.", type: "num", unit: "%/°C" }, { k: "tkIsc", label: "Isc temp. coeff.", type: "num", unit: "%/°C" },
    { k: "lengthMm", label: "Length", type: "num", unit: "mm" }, { k: "widthMm", label: "Width", type: "num", unit: "mm" }, { k: "weightKg", label: "Weight", type: "num", unit: "kg" },
    { k: "maxSeriesFuseA", label: "Max series fuse", type: "num", unit: "A" }, { k: "maxSystemV", label: "Max system voltage", type: "num", unit: "V" }, { k: "warrantyYears", label: "Power warranty", type: "num", unit: "years" },
    { k: "noct", label: "NOCT / NMOT", type: "num", unit: "°C" }, { k: "depthMm", label: "Frame depth", type: "num", unit: "mm" },
    { k: "tolLowPct", label: "Power tolerance −", type: "num", unit: "%" }, { k: "tolUpPct", label: "Power tolerance +", type: "num", unit: "%" },
    { k: "dcr", label: "DCR (domestic content)", type: "bool" }, { k: "bifacial", label: "Bifacial", type: "bool" }, { k: "bifaciality", label: "Bifaciality (rear ÷ front)", type: "num", unit: "e.g. 0.80" },
  ],
  inverter: [
    { k: "make", label: "Make" }, { k: "model", label: "Model" }, { k: "phase", label: "Phase", type: "phase" }, { k: "acKw", label: "Rated AC power", type: "num", unit: "kW" }, { k: "maxAcA", label: "Max AC current", type: "num", unit: "A" },
    { k: "maxDcV", label: "Max DC voltage", type: "num", unit: "V" }, { k: "mpptMinV", label: "MPPT min", type: "num", unit: "V" }, { k: "mpptMaxV", label: "MPPT max", type: "num", unit: "V" }, { k: "startV", label: "Start voltage", type: "num", unit: "V" },
    { k: "mpptCount", label: "Number of MPPTs", type: "num" }, { k: "stringsPerMppt", label: "Strings per MPPT", type: "num" }, { k: "maxInputA", label: "Max input current / MPPT", type: "num", unit: "A" },
    { k: "maxIscA", label: "Max Isc / MPPT", type: "num", unit: "A" }, { k: "effPct", label: "Max efficiency", type: "num", unit: "%" }, { k: "maxDcKw", label: "Max PV power", type: "num", unit: "kWp" }, { k: "nomDcV", label: "Nominal DC voltage", type: "num", unit: "V" },
  ],
};

const PAN_ONLY = ["cellLayout", "cellMm", "nDiodes", "frontSurface", "dataSource", "lidPct", "iam", "lowLight", "diode"] as const;

/** What the PAN file added beyond the datasheet fields (read-only). */
function PanExtras({ v }: { v: Partial<ModuleSpec> }) {
  const rows: [string, string][] = [];
  if (v.cellLayout || v.cellMm) rows.push(["Cells", [v.cellLayout, v.cellMm && `${v.cellMm[0]} × ${v.cellMm[1]} mm`].filter(Boolean).join(" · ")]);
  if (v.nDiodes) rows.push(["Bypass diodes", String(v.nDiodes)]);
  if (v.frontSurface) rows.push(["Front glass", v.frontSurface]);
  if (v.iam?.length) rows.push(["IAM", v.iam.filter(([a]) => a >= 50 && a < 90).map(([a, f]) => `${a}°: ${f}`).join(", ")]);
  if (v.lowLight?.length) rows.push(["Low light", v.lowLight.map(([g, x]) => `${g} W/m²: ${x > 0 ? "+" : ""}${x} %`).join(", ")]);
  if (v.diode) rows.push(["Diode model", `Rs ${v.diode.rs} Ω · Rsh ${v.diode.rsh} Ω${v.diode.rsh0 ? ` (${v.diode.rsh0} Ω at 0 W/m²)` : ""} · γ ${v.diode.gamma}`]);
  if (v.lidPct !== undefined) rows.push(["LID", `${v.lidPct} %`]);
  if (v.dataSource) rows.push(["Tested by", v.dataSource]);
  if (!rows.length) return null;
  return (
    <div className="mt-3 rounded-lg bg-energy-50 p-2 text-[11px] text-ink">
      <p className="mb-1 font-semibold">From the PVsyst file — used in the yield and voltage calculations</p>
      {rows.map(([k, x]) => <p key={k}><span className="text-muted">{k}:</span> {x}</p>)}
    </div>
  );
}

const BLANK: Record<Kind, Record<string, unknown>> = {
  module: { make: "", model: "", wp: 550, tech: "Mono PERC", cells: "144 half-cut", voc: 49.8, vmp: 41.8, isc: 13.9, imp: 13.1, tkVoc: -0.27, tkPmax: -0.35, tkIsc: 0.048, lengthMm: 2278, widthMm: 1134, weightKg: 27.5, maxSeriesFuseA: 25, maxSystemV: 1500, warrantyYears: 25, dcr: true },
  inverter: { make: "", model: "", phase: 1, acKw: 5, maxAcA: 22.7, maxDcV: 550, mpptMinV: 80, mpptMaxV: 550, startV: 100, mpptCount: 2, stringsPerMppt: 1, maxInputA: 13.5, maxIscA: 16.9, effPct: 97.6, maxDcKw: 7 },
};

export function EquipmentAdmin({ kind, items, all }: { kind: Kind; items: EqItem[]; all: KindItem[] }) {
  const router = useRouter();
  const [edit, setEdit] = useState<{ id: string | null; v: Record<string, unknown> } | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [check, setCheck] = useState<{ missing: string[]; guessed: string[] } | null>(null);

  const list = items.filter((i) => !q || `${i.make} ${i.model}`.toLowerCase().includes(q.toLowerCase()));

  async function save() {
    if (!edit) return;
    setBusy(true); setMsg(null);
    const spec: Record<string, unknown> = {};
    for (const f of FIELDS[kind]) {
      const raw = edit.v[f.k];
      if (f.type === "num") { if (raw === "" || raw == null) continue; spec[f.k] = Number(raw); }
      else if (f.type === "phase") spec[f.k] = Number(raw) === 3 ? 3 : 1;
      else if (f.type === "bool") spec[f.k] = !!raw;
      else spec[f.k] = String(raw ?? "");
    }
    if (typeof edit.v.source === "string") spec.source = edit.v.source;
    // data only a PAN file gives (IAM, low light, diode model …) is kept as it is
    for (const k of PAN_ONLY) if (edit.v[k] !== undefined && edit.v[k] !== null && edit.v[k] !== "") spec[k] = edit.v[k];
    const res = edit.id
      ? await fetch(`/api/team/equipment/${edit.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ spec }) })
      : await fetch("/api/team/equipment", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, spec }) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg({ ok: false, text: j.error ?? "Could not save" }); return; }
    setMsg({ ok: true, text: "Saved" }); setEdit(null); router.refresh();
  }
  async function remove(i: EqItem) {
    if (!confirm(`Delete ${i.make} ${i.model}? Saved designs that use it keep their values.`)) return;
    const res = await fetch(`/api/team/equipment/${i.id}`, { method: "DELETE" });
    const j = await res.json().catch(() => ({}));
    setMsg(res.ok ? { ok: true, text: `Deleted ${i.make} ${i.model}` } : { ok: false, text: j.error ?? "Could not delete" });
    if (edit?.id === i.id) setEdit(null);
    router.refresh();
  }

  async function removeAll() {
    const word = kind === "module" ? "modules" : "inverters";
    if (prompt(`This deletes ALL ${items.length} ${word} from the list. Saved designs keep their values.\n\nType DELETE to confirm.`) !== "DELETE") return;
    const res = await fetch(`/api/team/equipment?kind=${kind}`, { method: "DELETE" });
    const j = await res.json().catch(() => ({}));
    setMsg(res.ok ? { ok: true, text: `Deleted ${j.deleted} ${word}. Import your PVsyst files or add them by hand.` } : { ok: false, text: j.error ?? "Could not delete" });
    setEdit(null);
    router.refresh();
  }

  async function toggle(i: EqItem) {
    await fetch(`/api/team/equipment/${i.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ active: !i.active }) });
    router.refresh();
  }

  const sub = (i: EqItem) => {
    if (kind === "module") { const m = i.spec as ModuleSpec; return `${m.wp} Wp · ${m.tech} · Voc ${m.voc} V · Isc ${m.isc} A`; }
    const v = i.spec as InverterSpec; return `${v.acKw} kW · ${v.phase === 1 ? "1-ph" : "3-ph"} · ${v.mpptCount} MPPT × ${v.stringsPerMppt} · ${v.mpptMinV}–${v.mpptMaxV} V · ${v.maxInputA} A`;
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px] [&>*]:min-w-0">
      <section className="card p-5">
        <div className="flex flex-wrap items-center gap-2">
          <input className="input max-w-xs" placeholder={`Search ${kind}s…`} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="text-xs text-muted">{items.filter((i) => i.active).length} in use · {items.length} total</span>
          <span className="ml-auto" />
          <BulkImport all={all} onEdit={(k, spec, chk) => {
            if (k !== kind) { setMsg({ ok: false, text: `That is ${k === "module" ? "a module" : "an inverter"} — open the ${k === "module" ? "Modules" : "Inverters"} tab to edit it there, or import it from this list.` }); return; }
            const ex = items.find((i) => i.make.toLowerCase() === String(spec.make ?? "").toLowerCase() && i.model.toLowerCase() === String(spec.model ?? "").toLowerCase());
            setEdit({ id: ex?.id ?? null, v: { ...BLANK[kind], ...spec } }); setCheck(chk); setMsg(null);
          }} />
          <button className="btn-primary" onClick={() => { setEdit({ id: null, v: { ...BLANK[kind] } }); setMsg(null); setCheck(null); }}>Add {kind}</button>
          {items.length > 0 && <button className="btn-ghost px-3 text-xs text-alert-600" onClick={removeAll}>Delete all</button>}
        </div>
        <ul className="mt-4 divide-y divide-slate-100">
          {list.map((i) => (
            <li key={i.id} className={`flex flex-wrap items-center gap-3 py-2.5 ${i.active ? "" : "opacity-50"}`}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink">{i.make} {i.model}
                  {kind === "module" && (i.spec as ModuleSpec).dcr && <Chip tone="money">DCR</Chip>}
                  {i.seeded && <Chip>Typical values</Chip>}
                  {(i.spec as { source?: string }).source && <Chip tone="energy">{(i.spec as { source?: string }).source === "pan" ? ".PAN" : ".OND"}</Chip>}
                  {kind === "module" && (i.spec as ModuleSpec).diode && <Chip tone="energy">Diode model · IAM</Chip>}
                </div>
                <div className="truncate text-xs text-muted">{sub(i)}</div>
              </div>
              <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => { setEdit({ id: i.id, v: { ...(i.spec as unknown as Record<string, unknown>) } }); setMsg(null); }}>Edit</button>
              <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => toggle(i)}>{i.active ? "Hide" : "Show"}</button>
              <button className="btn-ghost px-3 py-1.5 text-xs text-alert-600" onClick={() => remove(i)}>Delete</button>
            </li>
          ))}
        </ul>
      </section>

      <aside className="card p-5 lg:sticky lg:top-20 lg:self-start">
        {edit ? (
          <>
            <h2 className="text-[15px] font-semibold text-ink">{edit.id ? "Edit" : "Add"} {kind}</h2>
            <p className="text-xs text-muted">Copy the values from the manufacturer datasheet (STC), or import the manufacturer's PVsyst {kind === "module" ? ".PAN" : ".OND"} files (many at once, or their .zip).</p>
            {check && (check.missing.length > 0 || check.guessed.length > 0) && (
              <div className="mt-2 space-y-1 rounded-lg bg-sun-50 p-2 text-[11px] text-sun-600">
                {check.missing.length > 0 && <p><b>Not in the file — enter from the datasheet:</b> {check.missing.join(", ")}</p>}
                {check.guessed.length > 0 && <p><b>Filled with a typical value — check:</b> {check.guessed.join(", ")}</p>}
              </div>
            )}
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              {FIELDS[kind].map((f) => (
                <div key={f.k} className={f.k === "make" || f.k === "model" ? "col-span-2" : ""}>
                  <label className="label text-[11px]">{f.label}{f.unit ? ` (${f.unit})` : ""}</label>
                  {f.type === "bool" ? (
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!edit.v[f.k]} onChange={(e) => setEdit({ ...edit, v: { ...edit.v, [f.k]: e.target.checked } })} /> Yes</label>
                  ) : f.type === "phase" ? (
                    <select className="input" value={String(edit.v[f.k] ?? 1)} onChange={(e) => setEdit({ ...edit, v: { ...edit.v, [f.k]: Number(e.target.value) } })}><option value="1">Single phase</option><option value="3">Three phase</option></select>
                  ) : (
                    <input className="input" inputMode={f.type === "num" ? "decimal" : undefined} value={String(edit.v[f.k] ?? "")} onChange={(e) => setEdit({ ...edit, v: { ...edit.v, [f.k]: e.target.value } })} />
                  )}
                </div>
              ))}
            </div>
            {kind === "module" && <PanExtras v={edit.v as Partial<ModuleSpec>} />}
            <div className="mt-4 flex gap-2">
              <button className="btn-primary flex-1" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
              <button className="btn-ghost" onClick={() => { setEdit(null); setCheck(null); }}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            <h2 className="text-[15px] font-semibold text-ink">{kind === "module" ? "Modules" : "Inverters"}</h2>
            <p className="mt-1 text-sm text-muted">
              {kind === "module"
                ? "Designers pick from this list when tagging panels and in the electrical design. Wp, Voc, Isc and the temperature coefficient decide the string length."
                : "The electrical design recommends inverters from this list. MPPT count, voltage window and current per MPPT decide how the panels are strung."}
            </p>
            <p className="mt-2 text-xs text-muted">Items marked “Typical values” were added by the portal with typical datasheet values for that class — check them against the datasheet of the exact model you buy and edit if needed.</p>
          </>
        )}
        {msg && <p className={`mt-3 rounded-lg p-2 text-xs ${msg.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{msg.text}</p>}
      </aside>
    </div>
  );
}
