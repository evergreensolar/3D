"use client";
// Price editor console for the 3D quotation: packages (kW tiers), slots, options (prices + EN/BN texts + rules),
// guided-assistant rules (questions, recommendations, presets), brands and module settings. Quick fields for the
// common edits; every row also has a full JSON editor validated on the server. CSV export/import for price tables.
import { useEffect, useMemo, useState } from "react";
import { inr } from "../engine/format";

type Entity = "packages" | "slots" | "options" | "rules" | "brands" | "settings";
type Row = Record<string, unknown> & { key?: string };
const TABS: { id: Entity; label: string }[] = [
  { id: "packages", label: "Packages & kW tiers" }, { id: "options", label: "Options & prices" }, { id: "slots", label: "Component slots" },
  { id: "rules", label: "Assistant rules" }, { id: "brands", label: "Brands" }, { id: "settings", label: "Settings" },
];
const STRIP = ["id", "createdAt", "updatedAt"];
const clean = (r: Row) => Object.fromEntries(Object.entries(r).filter(([k]) => !STRIP.includes(k)));

async function api(entity: Entity, init?: RequestInit & { query?: string }) {
  const res = await fetch(`/api/cq/admin/${entity}${init?.query ?? ""}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `Failed (${res.status})`);
  return j;
}

export function AdminConsole() {
  const [tab, setTab] = useState<Entity>("packages");
  const [rows, setRows] = useState<Row[]>([]);
  const [settings, setSettings] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<{ text: string; isNew: boolean } | null>(null);
  const [slotFilter, setSlotFilter] = useState("");

  const load = async (t = tab) => {
    setMsg(null);
    try {
      if (t === "settings") setSettings(JSON.stringify(await api("settings"), null, 2));
      else setRows((await api(t)).items);
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  useEffect(() => { void load(tab); setEditing(null); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (body: unknown, entity: Entity = tab) => {
    try {
      const r = await api(entity, { method: "POST", body: JSON.stringify(body) });
      setMsg(r.warning ? { ok: false, text: `Saved, but: ${r.warning}` } : { ok: true, text: "Saved" });
      await load();
      return true;
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false; }
  };
  const deactivate = async (r: Row) => {
    if (!confirm(`Deactivate ${r.key}? Existing quotes keep their own prices.`)) return;
    const q = new URLSearchParams({ key: String(r.key) });
    if (tab === "options") q.set("slotKey", String(r.slotKey));
    if (tab === "rules") q.set("type", String(r.type));
    try { await api(tab, { method: "DELETE", query: `?${q}` }); await load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const importCsv = async (file: File) => {
    const text = await file.text();
    const res = await fetch(`/api/cq/admin/${tab}?format=csv`, { method: "POST", headers: { "content-type": "text/csv" }, body: text });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) setMsg({ ok: false, text: j.error ?? "Import failed" });
    else setMsg({ ok: !j.errors.length, text: `Imported ${j.saved} rows${j.errors.length ? ` · ${j.errors.length} problems: ${j.errors.slice(0, 5).join("; ")}` : ""}` });
    await load();
  };

  const slots = useMemo(() => [...new Set(rows.map((r) => String(r.slotKey ?? "")))].filter(Boolean), [rows]);
  const shown = tab === "options" && slotFilter ? rows.filter((r) => r.slotKey === slotFilter) : rows;

  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-2" aria-label="Catalogue sections">
        {TABS.map((t) => <button key={t.id} type="button" onClick={() => setTab(t.id)} aria-pressed={tab === t.id} className={`btn px-3 py-2 text-sm ${tab === t.id ? "btn-primary" : "bg-white ring-1 ring-slate-200"}`}>{t.label}</button>)}
      </nav>
      {msg && <p role="status" className={`rounded-xl px-3 py-2 text-sm font-semibold ${msg.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{msg.text}</p>}

      {tab === "settings" ? (
        <div className="card space-y-3 p-5">
          <p className="text-sm text-muted">
            Module settings: roles that see Mode B (<code>enabledRoles</code>), price editors, discount limits per role (%), validity days, share-link days,
            OTP limits, access-code option, branding, the Standard Offering badges and the pricing engine (DC/AC band, three-phase threshold, floors → cable metres,
            GST %, subsidy slabs, savings, EMI). Every field is validated on save.
          </p>
          <textarea value={settings} onChange={(e) => setSettings(e.target.value)} rows={30} spellCheck={false} className="w-full rounded-xl bg-slate-50 p-3 font-mono text-xs ring-1 ring-slate-200" aria-label="Settings JSON" />
          <button type="button" className="btn btn-primary" onClick={() => { try { void save(JSON.parse(settings), "settings"); } catch { setMsg({ ok: false, text: "Not valid JSON" }); } }}>Save settings</button>
        </div>
      ) : (
        <div className="card overflow-x-auto p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {tab === "options" && (
              <select value={slotFilter} onChange={(e) => setSlotFilter(e.target.value)} className="h-9 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" aria-label="Filter by slot">
                <option value="">All slots</option>{slots.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => setEditing({ text: JSON.stringify(TEMPLATE[tab as Exclude<Entity, "settings">], null, 2), isNew: true })}>+ Add</button>
            {(tab === "packages" || tab === "options") && <>
              <a href={`/api/cq/admin/${tab}?format=csv`} className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Export CSV</a>
              <label className="btn cursor-pointer bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Import CSV<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = ""; }} /></label>
            </>}
            <span className="ml-auto text-xs text-muted">{shown.length} rows · changes apply to new prices immediately; finalized quotes never change.</span>
          </div>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr>{COLUMNS[tab as Exclude<Entity, "settings">].map((c) => <th key={c.label} className="px-2 py-1 font-semibold">{c.label}</th>)}<th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <QuickRow key={`${r.type ?? ""}${r.slotKey ?? ""}:${r.key}`} row={r} entity={tab as Exclude<Entity, "settings">} onSave={(x) => save(x)} onEdit={() => setEditing({ text: JSON.stringify(clean(r), null, 2), isNew: false })} onDeactivate={() => deactivate(r)} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <div role="dialog" aria-modal="true" aria-label="Edit row" className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
          <div className="card w-full max-w-3xl space-y-3 p-5">
            <h3 className="text-base font-bold text-ink">{editing.isNew ? "Add" : "Edit"} — {tab}</h3>
            <p className="text-xs text-muted">
              Price terms: <code>{`{"type":"FIXED|PER_PANEL|PER_KW|PER_FLOOR|PER_METRE|DELTA_VS_BASELINE_SKU","rate":1500}`}</code>. Rules use conditions like
              <code>{` {"field":"roofType","op":"eq","value":"TIN"}`}</code>. Texts are pairs <code>{`{"en":"…","bn":"…"}`}</code> or <code>nameEn/nameBn</code> columns.
            </p>
            <textarea value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} rows={22} spellCheck={false} className="w-full rounded-xl bg-slate-50 p-3 font-mono text-xs ring-1 ring-slate-200" aria-label="Row JSON" />
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary" onClick={async () => { let v: unknown; try { v = JSON.parse(editing.text); } catch { setMsg({ ok: false, text: "Not valid JSON" }); return; } if (await save(v)) setEditing(null); }}>Save</button>
              <button type="button" className="btn bg-white ring-1 ring-slate-200" onClick={() => setEditing(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ quick-edit rows

type Col = { label: string; get: (r: Row) => string; field?: string; numeric?: boolean };
const termRate = (r: Row) => ((r.terms as { type: string; rate: number }[] | undefined) ?? []).map((t) => `${t.type} ${inr(t.rate)}`).join(" + ") || "—";
const COLUMNS: Record<Exclude<Entity, "settings">, Col[]> = {
  packages: [
    { label: "Key", get: (r) => String(r.key) }, { label: "Type", get: (r) => String(r.type) },
    { label: "Name (EN)", get: (r) => String(r.nameEn), field: "nameEn" }, { label: "নাম (BN)", get: (r) => String(r.nameBn), field: "nameBn" },
    { label: "kW", get: (r) => String(r.kwTier), field: "kwTier", numeric: true }, { label: "Base price ₹", get: (r) => String(r.basePrice), field: "basePrice", numeric: true },
    { label: "Panels incl.", get: (r) => String(r.baselinePanelCount), field: "baselinePanelCount", numeric: true },
    { label: "Extra panel ₹", get: (r) => String(r.extraPanelRate), field: "extraPanelRate", numeric: true },
  ],
  options: [
    { label: "Slot", get: (r) => String(r.slotKey) }, { label: "Key", get: (r) => String(r.key) },
    { label: "Name (EN)", get: (r) => String(r.nameEn), field: "nameEn" }, { label: "নাম (BN)", get: (r) => String(r.nameBn), field: "nameBn" },
    { label: "Price terms", get: termRate },
  ],
  slots: [
    { label: "Key", get: (r) => String(r.key) }, { label: "Kind", get: (r) => String(r.kind) },
    { label: "Name (EN)", get: (r) => String(r.nameEn), field: "nameEn" }, { label: "নাম (BN)", get: (r) => String(r.nameBn), field: "nameBn" },
    { label: "Sort", get: (r) => String(r.sort), field: "sort", numeric: true },
  ],
  rules: [
    { label: "Type", get: (r) => String(r.type) }, { label: "Key", get: (r) => String(r.key) },
    { label: "Summary", get: (r) => JSON.stringify(r.data).slice(0, 90) }, { label: "Sort", get: (r) => String(r.sort), field: "sort", numeric: true },
  ],
  brands: [
    { label: "Key", get: (r) => String(r.key) }, { label: "Name", get: (r) => String(r.name), field: "name" },
    { label: "Authorised partner", get: (r) => (r.authorisedPartner ? "yes" : "no") },
  ],
};

function QuickRow({ row, entity, onSave, onEdit, onDeactivate }: { row: Row; entity: Exclude<Entity, "settings">; onSave: (r: unknown) => Promise<boolean>; onEdit: () => void; onDeactivate: () => void }) {
  const [draft, setDraft] = useState<Row>(row);
  const [rates, setRates] = useState<number[]>(((row.terms as { rate: number }[] | undefined) ?? []).map((t) => t.rate));
  useEffect(() => { setDraft(row); setRates(((row.terms as { rate: number }[] | undefined) ?? []).map((t) => t.rate)); }, [row]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(row) || (entity === "options" && JSON.stringify(rates) !== JSON.stringify(((row.terms as { rate: number }[] | undefined) ?? []).map((t) => t.rate)));
  const terms = (row.terms as { type: string; rate: number }[] | undefined) ?? [];
  return (
    <tr className={`border-t border-slate-100 align-top ${row.active === false ? "opacity-50" : ""}`}>
      {COLUMNS[entity].map((c) => (
        <td key={c.label} className="px-2 py-1.5">
          {c.field ? (
            <input value={String(draft[c.field] ?? "")} inputMode={c.numeric ? "decimal" : undefined} aria-label={`${c.label} for ${row.key}`}
              onChange={(e) => setDraft({ ...draft, [c.field!]: c.numeric ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value })}
              className={`h-8 rounded-lg bg-white px-2 ring-1 ring-slate-200 ${c.numeric ? "num w-24 text-right" : "w-40"}`} />
          ) : c.label === "Price terms" && entity === "options" ? (
            <div className="flex flex-wrap gap-1">
              {terms.length ? terms.map((t, i) => (
                <label key={i} className="flex items-center gap-1 text-xs"><span className="text-muted">{t.type}</span>
                  <input value={String(rates[i] ?? "")} inputMode="decimal" aria-label={`${t.type} rate for ${row.key}`} onChange={(e) => setRates(rates.map((x, j) => (j === i ? Number(e.target.value) : x)))} className="num h-8 w-24 rounded-lg bg-white px-2 text-right ring-1 ring-slate-200" />
                </label>
              )) : <span className="text-xs text-muted">included / info</span>}
            </div>
          ) : <span className="text-xs">{c.get(row)}</span>}
        </td>
      ))}
      <td className="whitespace-nowrap px-2 py-1.5 text-right">
        {dirty && <button type="button" className="btn btn-primary mr-1 px-2 py-1 text-xs" onClick={() => void onSave({ ...clean(draft), ...(entity === "options" ? { terms: terms.map((t, i) => ({ ...t, rate: rates[i] })) } : {}) })}>Save</button>}
        <button type="button" className="mr-1 text-xs font-semibold text-energy-600 underline" onClick={onEdit}>Edit all</button>
        {row.active !== false ? <button type="button" className="text-xs text-alert-600 underline" onClick={onDeactivate}>Deactivate</button>
          : <button type="button" className="text-xs underline" onClick={() => void onSave({ ...clean(row), active: true })}>Re-activate</button>}
      </td>
    </tr>
  );
}

const TEMPLATE: Record<Exclude<Entity, "settings">, Row> = {
  packages: { key: "pkg-9", type: "CONFIGURABLE", nameEn: "9 kW package", nameBn: "৯ কিলোওয়াট প্যাকেজ", kwTier: 9, basePrice: 450000, defaults: {}, baselinePanelCount: 17, includedFloors: 1, includedCableM: 30, extraPanelRate: 1500, lockedSlots: [], sort: 9, active: true },
  options: { slotKey: "panels", key: "new-panel", nameEn: "New panel", nameBn: "নতুন প্যানেল", spec: { wp: 550 }, terms: [{ type: "PER_PANEL", rate: 10000 }], warrantyEn: "", warrantyBn: "", sort: 10, active: true },
  slots: { key: "new_slot", kind: "CHOICE", nameEn: "New component", nameBn: "নতুন উপকরণ", modelKey: "box", badges: [], sort: 99, active: true },
  rules: { type: "RECOMMEND", key: "new-rule", sort: 10, active: true, data: { key: "new-rule", when: [{ field: "roofType", op: "eq", value: "TIN" }], slotKey: "structure", optionKey: "tin_rail", reason: { en: "Why…", bn: "কেন…" }, priority: 10 } },
  brands: { key: "brand", name: "Brand", authorisedPartner: false, active: true },
};
