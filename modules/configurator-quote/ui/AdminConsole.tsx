"use client";
// Price editor console for the 3D quotation: packages (kW tiers), slots, options (prices + EN/BN texts + rules),
// guided-assistant rules (questions, recommendations, presets), brands and module settings. Quick fields for the
// common edits; every row also has a full JSON editor validated on the server. CSV export/import for price tables.
import { useEffect, useMemo, useRef, useState } from "react";
import { VOICE_SCRIPTS } from "../voice/scripts";
import { voiceOverrideOf } from "../voice/override";
import { clipUrl } from "./voice";
import dynamic from "next/dynamic";

const GlbPreview = dynamic(() => import("@/components/viewer/GlbPreview").then((m) => m.GlbPreview), { ssr: false });
import type { VoiceOverride } from "./types";
import { inr } from "../engine/format";
import { KitsAdmin, QuestionPrices } from "./AdminPricing";
import { CpAdmin } from "./CpAdmin";
import { PriceWizard } from "./PriceWizard";
import { PortfolioAdmin } from "./PortfolioAdmin";
import { erpIdOf, withErpId } from "./erp-id";
import { Segmented } from "@/components/ui/Segmented";

type Entity = "packages" | "slots" | "options" | "rules" | "brands" | "settings" | "structures" | "included";
type Tab = Entity | "voice" | "portfolio" | "library" | "questions" | "kits" | "cp" | "wizard";
type Row = Record<string, unknown> & { key?: string };
/** The everyday screens, in the order an admin sets things up; each with one line on what it is for. */
const MAIN: { id: Tab; label: string; hint: string }[] = [
  { id: "wizard", label: "★ Set prices step by step", hint: "The easy way: choose a package, then one question per screen in the order your customer sees them. Every answer shows what the customer pays extra — type the amount you want." },
  { id: "packages", label: "1 · Package prices", hint: "The price of each package (1 kW, 2 kW, 3 kW …) and what it includes. A size in between is priced by its watt-peak, on a straight line between the two nearest packages — so the same panels always cost the same. Everything else is an extra on top." },
  { id: "questions", label: "2 · Answer prices", hint: "What each answer adds: floors (G+2, G+3 …), structure, walkway, earthing … and its PVERP ID." },
  { id: "library", label: "3 · Panels & inverters", hint: "Come from the Library by themselves. Type each one's PVERP product ID; hide what you do not sell." },
  { id: "kits", label: "4 · Kits", hint: "Fixed kits such as Reliance: one price, their own panels and inverter, and the PVERP kit ID." },
  { id: "cp", label: "5 · Channel partner", hint: "What a channel partner earns on each package, floor and answer, and their top-up limit." },
];
/** Set once and rarely touched. */
const MORE: { id: Tab; label: string }[] = [
  { id: "structures", label: "Structure designs" }, { id: "included", label: "Included materials" }, { id: "brands", label: "Brands" }, { id: "voice", label: "Voice guide" }, { id: "portfolio", label: "Portfolio photos (PDF)" },
  { id: "rules", label: "Assistant rules" }, { id: "settings", label: "Settings" }, { id: "slots", label: "Component slots" }, { id: "options", label: "All options (expert)" },
];
const STRIP = ["id", "createdAt", "updatedAt"];
const clean = (r: Row) => Object.fromEntries(Object.entries(r).filter(([k]) => !STRIP.includes(k)));

async function api(entity: Entity | "library-sync" | "library", init?: RequestInit & { query?: string }) {
  const res = await fetch(`/api/cq/admin/${entity}${init?.query ?? ""}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `Failed (${res.status})`);
  return j;
}

/** How customers open their quotation link: OTP, or the registered mobile number only (until WhatsApp is connected). */
function CustomerLogin({ onMsg, onSaved }: { onMsg: (m: { ok: boolean; text: string }) => void; onSaved: () => void }) {
  const [st, setSt] = useState<{ setting: "AUTO" | "OTP" | "MOBILE"; now: "OTP" | "MOBILE"; provider: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => api("settings", { query: "?login=1" }).then(setSt).catch((e) => onMsg({ ok: false, text: (e as Error).message }));
  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = async (v: "AUTO" | "OTP" | "MOBILE") => {
    setBusy(true);
    try {
      const all = await api("settings");
      await api("settings", { method: "POST", body: JSON.stringify({ ...all, customerLogin: v }) });
      await refresh(); onSaved(); onMsg({ ok: true, text: "Saved" });
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  if (!st) return null;
  const opts: { v: "AUTO" | "OTP" | "MOBILE"; label: string; sub: string }[] = [
    { v: "AUTO", label: "Automatic", sub: "Mobile number only until a WhatsApp provider is connected, then OTP" },
    { v: "MOBILE", label: "Mobile number only", sub: "No code: the registered mobile number opens the link" },
    { v: "OTP", label: "OTP", sub: "A code on WhatsApp (+ email when given; never SMS). Needs WhatsApp connected" },
  ];
  return (
    <section className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200" aria-label="Customer sign-in">
      <div className="text-sm font-bold text-ink">Customer sign-in</div>
      <p className="mt-0.5 text-xs text-muted">
        Now: <b className={st.now === "OTP" ? "text-money-600" : "text-sun-600"}>{st.now === "OTP" ? "OTP code" : "mobile number only (no OTP)"}</b>
        {" · "}WhatsApp provider: {st.provider ? "connected" : "not connected"}
      </p>
      {st.now === "OTP" && !st.provider && <p className="mt-1 text-xs font-semibold text-alert-600">No provider is connected: customers cannot receive a code and cannot open their quotation. Choose Automatic or Mobile number only.</p>}
      <div className="mt-2 grid gap-2 sm:grid-cols-3" role="radiogroup">
        {opts.map((o) => (
          <button key={o.v} type="button" role="radio" aria-checked={st.setting === o.v} disabled={busy} onClick={() => void choose(o.v)}
            className={`rounded-xl p-2.5 text-left ring-1 ${st.setting === o.v ? "bg-white ring-2 ring-brand-500" : "bg-white/60 ring-slate-200 hover:ring-slate-300"}`}>
            <span className="block text-sm font-semibold text-ink">{st.setting === o.v ? "● " : "○ "}{o.label}</span>
            <span className="block text-[11px] text-muted">{o.sub}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function AdminConsole() {
  const [tab, setTab] = useState<Tab>("packages");
  const [more, setMore] = useState(false);
  // rows are kept with the tab they belong to, so a tab switch never draws the old rows with the new columns
  const [loaded, setLoaded] = useState<{ tab: Tab; rows: Row[] }>({ tab: "packages", rows: [] });
  const rows = loaded.tab === tab ? loaded.rows : [];
  const setRows = (r: Row[], t: Tab = tab) => setLoaded({ tab: t, rows: Array.isArray(r) ? r : [] });
  const [settings, setSettings] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<{ text: string; isNew: boolean } | null>(null);
  const [slotFilter, setSlotFilter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const load = async (t = tab) => {
    setMsg(null);
    if (t === "structures" || t === "included" || t === "voice" || t === "portfolio" || t === "library" || t === "questions" || t === "kits" || t === "cp" || t === "wizard") return;
    try {
      if (t === "settings") setSettings(JSON.stringify(await api("settings"), null, 2));
      else setRows((await api(t)).items, t);
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  useEffect(() => { void load(tab); setEditing(null); setPicked(new Set()); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  const [inclPkg, setInclPkg] = useState<Row | null>(null);
  const save = async (body: unknown, entity: Entity = tab as Entity) => {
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
    try { await api(tab as Entity, { method: "DELETE", query: `?${q}` }); await load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const importCsv = async (file: File) => {
    const text = await file.text();
    const res = await fetch(`/api/cq/admin/${tab}?format=csv`, { method: "POST", headers: { "content-type": "text/csv" }, body: text });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) setMsg({ ok: false, text: j.error ?? "Import failed" });
    else setMsg({ ok: !j.errors.length, text: `Imported ${j.saved} rows${j.errors.length ? ` · ${j.errors.length} problems: ${j.errors.slice(0, 5).join("; ")}` : ""}` });
    await load();
  };

  const syncLibrary = async () => {
    if (!confirm("Replace the panel and inverter options with the design-portal Library? Kit items stay; matched prices are kept, new ones get a placeholder price.")) return;
    try {
      const r = await api("library-sync", { method: "POST", body: "{}" });
      setMsg({ ok: !r.placeholders, text: `Library synced: ${r.panels} panels, ${r.inverters} inverters, ${r.removed} old options removed${r.newBrands?.length ? `, new brands: ${r.newBrands.join(", ")}` : ""}${r.batteries ? `, ${r.batteries} batteries` : ""}${r.placeholders ? ` · ${r.placeholders} need a real price (marked "price needed"; new hybrid inverters and batteries are not offered until priced)` : ""}` });
      await load();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };

  const bulkAct = async (action: "deactivate" | "activate" | "delete") => {
    const sel = shown.filter((r) => picked.has(rowId(r)));
    if (!sel.length) return;
    const words = { deactivate: "Deactivate", activate: "Activate", delete: "Permanently DELETE" }[action];
    if (!confirm(`${words} ${sel.length} row(s)?${action === "delete" ? " This cannot be undone. Rows still in use (package defaults, brands with options) are skipped." : " Existing quotes keep their own prices."}`)) return;
    try {
      const r = await api(tab as Entity, { method: "POST", query: "?bulk=1", body: JSON.stringify({ action, rows: sel.map((x) => ({ key: x.key, ...(x.slotKey ? { slotKey: x.slotKey } : {}), ...(x.type && tab === "rules" ? { type: x.type } : {}) })) }) });
      setPicked(new Set());
      await load();
      setMsg({ ok: !r.skipped?.length, text: `${words}: ${r.done} done${r.skipped?.length ? ` · skipped ${r.skipped.length}: ${r.skipped.slice(0, 6).join("; ")}` : ""}` });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };

  const slots = useMemo(() => [...new Set(rows.map((r) => String(r.slotKey ?? "")))].filter(Boolean), [rows]);
  const shown = tab === "options" && slotFilter ? rows.filter((r) => r.slotKey === slotFilter) : rows;

  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap items-center gap-2 max-lg:mt-5" aria-label="Catalogue sections">
        <Segmented kind="tabs" tone="brand" wrap size="custom" ariaLabel="Main sections" value={tab} onChange={setTab}
          trackClassName="gap-1 rounded-3xl bg-white p-1 ring-1 ring-slate-200" itemClassName="rounded-full px-3 py-2 text-sm"
          options={MAIN.map((t) => ({ value: t.id, label: t.label }))} />
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={`btn ml-auto px-3 py-2 text-sm ${MORE.some((t) => t.id === tab) ? "bg-ink/10 text-ink" : "bg-transparent text-muted"}`}>More settings {more ? "▴" : "▾"}</button>
      </nav>
      {more && (
        <nav className="flex flex-wrap gap-2 rounded-xl bg-slate-50 p-2" aria-label="More catalogue settings">
          {MORE.map((t) => <button key={t.id} type="button" onClick={() => setTab(t.id)} aria-pressed={tab === t.id} className={`btn px-3 py-1.5 text-xs ${tab === t.id ? "btn-primary" : "bg-white ring-1 ring-slate-200"}`}>{t.label}</button>)}
        </nav>
      )}
      {MAIN.find((t) => t.id === tab) && <p className="text-sm text-muted">{MAIN.find((t) => t.id === tab)!.hint}</p>}
      {msg && <p role="status" className={`rounded-xl px-3 py-2 text-sm font-semibold ${msg.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{msg.text}</p>}

      {tab === "wizard" ? <PriceWizard onMsg={setMsg} onGo={setTab} /> : tab === "questions" ? <QuestionPrices onMsg={setMsg} onGo={setTab} /> : tab === "cp" ? <CpAdmin onMsg={setMsg} /> : tab === "kits" ? <KitsAdmin onMsg={setMsg} onGo={setTab} /> : tab === "structures" ? <StructureDesigns onMsg={setMsg} /> : tab === "included" ? <IncludedEditor onMsg={setMsg} /> : tab === "voice" ? <VoiceAdmin onMsg={setMsg} /> : tab === "portfolio" ? <PortfolioAdmin onMsg={setMsg} /> : tab === "library" ? <LibraryPrices onMsg={setMsg} /> : tab === "settings" ? (
        <div className="card space-y-3 p-5">
          <p className="text-sm text-muted">
            Module settings: roles that see Mode B (<code>enabledRoles</code>), price editors, discount limits per role (%), validity days, share-link days,
            OTP limits, access-code option, branding, the Standard Offering badges and the pricing engine (DC/AC band, three-phase threshold, floors → cable metres,
            GST %, subsidy slabs, savings, EMI). Every field is validated on save.
          </p>
          <p className="text-xs text-muted">
            Savings: <code>unitsPerKwpPerDay</code> is the expected generation (P50, an average year) shown on quotes and used for the savings;
            the poor-year (P90) line follows from it. <code>sizingUnitsPerKwpPerDay</code> (next to it) only sizes the system from the bill, so
            changing the generation figure does not change recommended sizes or prices. <code>co2KgPerUnit</code>: 0.716 is the CEA grid factor.
          </p>
          <CustomerLogin onMsg={setMsg} onSaved={() => void load("settings")} />
          <textarea value={settings} onChange={(e) => setSettings(e.target.value)} rows={30} spellCheck={false} className="w-full rounded-xl bg-slate-50 p-3 font-mono text-xs ring-1 ring-slate-200" aria-label="Settings JSON" />
          <button type="button" className="btn btn-primary" onClick={() => { try { void save(JSON.parse(settings), "settings"); } catch { setMsg({ ok: false, text: "Not valid JSON" }); } }}>Save settings</button>
        </div>
      ) : (
        <div className="card overflow-x-auto p-4">
          {inclPkg && <PackageIncluded pkg={inclPkg} all={rows} onClose={() => setInclPkg(null)} onMsg={setMsg} onSaved={async () => { setInclPkg(null); await load(); }} />}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {tab === "options" && (
              <select value={slotFilter} onChange={(e) => setSlotFilter(e.target.value)} className="h-9 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" aria-label="Filter by slot">
                <option value="">All slots</option>{slots.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => setEditing({ text: JSON.stringify(TEMPLATE[tab as Exclude<Entity, "settings" | "structures" | "included">], null, 2), isNew: true })}>+ Add</button>
            {(tab === "packages" || tab === "options") && <>
              <a href={`/api/cq/admin/${tab}?format=csv`} className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Export CSV</a>
              {tab === "options" && <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => void syncLibrary()}>Sync panels &amp; inverters from Library</button>}
              <label className="btn cursor-pointer bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Import CSV<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = ""; }} /></label>
            </>}
            {picked.size > 0 && (
              <span className="flex flex-wrap items-center gap-1 rounded-lg bg-energy-50 px-2 py-1 text-xs font-semibold text-energy-700 ring-1 ring-energy-200">
                {picked.size} selected
                <button type="button" className="btn bg-white px-2 py-1 text-xs ring-1 ring-slate-200" onClick={() => void bulkAct("deactivate")}>Deactivate</button>
                <button type="button" className="btn bg-white px-2 py-1 text-xs ring-1 ring-slate-200" onClick={() => void bulkAct("activate")}>Activate</button>
                {tab !== "slots" && <button type="button" className="btn bg-alert-600 px-2 py-1 text-xs text-white" onClick={() => void bulkAct("delete")}>Delete</button>}
                <button type="button" className="px-1 underline" onClick={() => setPicked(new Set())}>Clear</button>
              </span>
            )}
            <span className="ml-auto text-xs text-muted">{shown.length} rows · changes apply to new prices immediately; finalized quotes never change.</span>
          </div>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr><th className="w-8 px-2 py-1"><input type="checkbox" aria-label="Select all rows" checked={shown.length > 0 && shown.every((r) => picked.has(rowId(r)))} onChange={(e) => setPicked(e.target.checked ? new Set(shown.map(rowId)) : new Set())} /></th>{COLUMNS[tab as Exclude<Entity, "settings" | "structures" | "included">].map((c) => <th key={c.label} className="px-2 py-1 font-semibold">{c.label}</th>)}<th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <QuickRow key={rowId(r)} picked={picked.has(rowId(r))} onPick={(on) => { const n = new Set(picked); if (on) n.add(rowId(r)); else n.delete(rowId(r)); setPicked(n); }} row={r} entity={tab as Exclude<Entity, "settings" | "structures" | "included">} onSave={(x) => save(x)} onEdit={() => setEditing({ text: JSON.stringify(clean(r), null, 2), isNew: false })} onIncluded={tab === "packages" ? () => setInclPkg(r) : undefined} onDeactivate={() => deactivate(r)} />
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

// ------------------------------------------------------------------ what a package includes

/**
 * What the package price already covers, question by question: floors, structure, nuts and bolts, lightning
 * arrester, cables, earthing … Whatever is picked here costs nothing extra; every other answer is priced as
 * the difference to it.
 */
function PackageIncluded({ pkg, all, onClose, onSaved, onMsg }: { pkg: Row; all: Row[]; onClose: () => void; onSaved: () => Promise<void>; onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  type S = { key: string; nameEn: string; kind: string; sort: number; active: boolean };
  type O = { slotKey: string; key: string; nameEn: string; sort: number; active: boolean; terms?: { type: string; rate: number }[] };
  const [slots, setSlots] = useState<S[]>([]);
  const [opts, setOpts] = useState<O[]>([]);
  const [defs, setDefs] = useState<Record<string, string>>({ ...((pkg.defaults as Record<string, string>) ?? {}) });
  const [floors, setFloors] = useState(Number(pkg.includedFloors ?? 1));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void Promise.all([api("slots"), api("options")]).then(([s, o]) => { setSlots((s.items as S[]).filter((x) => x.active).sort((a, b) => a.sort - b.sort)); setOpts((o.items as O[]).filter((x) => x.active)); }).catch((e) => onMsg({ ok: false, text: (e as Error).message }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const kit = pkg.type === "FIXED_KIT";
  const same = all.filter((p) => p.type === pkg.type && p.active !== false && p.key !== pkg.key);
  const rate = (o: O) => { const f = (o.terms ?? []).filter((t) => t.type === "FIXED"); return f.length && f.length === (o.terms ?? []).length ? inr(f.reduce((a, t) => a + t.rate, 0)) : ""; };
  const saveTo = async (list: Row[]) => {
    setBusy(true);
    try {
      for (const p of list) {
        // panels and the inverter depend on the size, so they are only changed on the package being edited
        const own = p.key === pkg.key;
        const d = { ...((p.defaults as Record<string, string>) ?? {}) };
        for (const [k, v] of Object.entries(defs)) if (own || (k !== "panels" && k !== "inverter")) d[k] = v;
        await api("packages", { method: "POST", body: JSON.stringify({ ...clean(p), defaults: d, includedFloors: floors }) });
      }
      onMsg({ ok: true, text: list.length > 1 ? `Saved for ${list.length} packages` : `Saved what ${String(pkg.nameEn)} includes` });
      await onSaved();
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  return (
    <div role="dialog" aria-modal="true" aria-label={`What ${String(pkg.nameEn)} includes`} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-3">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="border-b border-slate-100 px-4 py-3">
          <b className="text-sm">What is included · {String(pkg.nameEn)} · {inr(Number(pkg.basePrice))}</b>
          <p className="mt-0.5 text-xs text-muted">The package price already covers what you pick here. If the customer picks something else, only the difference is added (or taken off).</p>
        </div>
        <div className="space-y-2 overflow-y-auto px-4 py-3">
          <label className="grid grid-cols-[11rem_1fr] items-center gap-2 text-sm">
            <span className="font-semibold">Building height included</span>
            <select aria-label="Floors included" value={floors} onChange={(e) => setFloors(Number(e.target.value))} className="h-9 rounded-lg bg-white px-2 ring-1 ring-slate-200">
              {[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n === 0 ? "Ground floor only (G)" : `Up to G+${n}`}</option>)}
            </select>
          </label>
          {slots.map((sl) => {
            const list = opts.filter((o) => o.slotKey === sl.key).sort((a, b) => a.sort - b.sort);
            if (!list.length) return null;
            return (
              <label key={sl.key} className="grid grid-cols-[11rem_1fr] items-center gap-2 text-sm">
                <span className="font-semibold">{sl.nameEn}</span>
                <select aria-label={`Included ${sl.key}`} value={defs[sl.key] ?? ""} onChange={(e) => setDefs({ ...defs, [sl.key]: e.target.value })} className="h-9 min-w-0 rounded-lg bg-white px-2 ring-1 ring-slate-200">
                  {!defs[sl.key] && <option value="">— not set —</option>}
                  {list.map((o) => <option key={o.key} value={o.key}>{o.nameEn}{rate(o) ? ` (+${rate(o)})` : ""}</option>)}
                </select>
              </label>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void saveTo([pkg])}>Save this package</button>
          {!kit && same.length > 0 && <button type="button" className="btn bg-white ring-1 ring-slate-200" disabled={busy} onClick={() => { if (confirm(`Use the same choices on all ${same.length + 1} standard packages? (Panels and inverter stay as each package has them.)`)) void saveTo([pkg, ...same]); }}>Save for all {same.length + 1} packages</button>}
          <button type="button" className="btn bg-white ring-1 ring-slate-200" disabled={busy} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ quick-edit rows

type Col = { label: string; get: (r: Row) => string; field?: string; numeric?: boolean };
const termRate = (r: Row) => ((r.terms as { type: string; rate: number }[] | undefined) ?? []).map((t) => `${t.type} ${inr(t.rate)}`).join(" + ") || "—";
const COLUMNS: Record<Exclude<Entity, "settings" | "structures" | "included" | "voice">, Col[]> = {
  packages: [
    { label: "Key", get: (r) => String(r.key) }, { label: "Type", get: (r) => String(r.type) },
    { label: "Name (EN)", get: (r) => String(r.nameEn), field: "nameEn" }, { label: "নাম (BN)", get: (r) => String(r.nameBn), field: "nameBn" },
    { label: "kW", get: (r) => String(r.kwTier), field: "kwTier", numeric: true }, { label: "Base price ₹", get: (r) => String(r.basePrice), field: "basePrice", numeric: true },
    { label: "Panels incl.", get: (r) => String(r.baselinePanelCount), field: "baselinePanelCount", numeric: true },
    { label: "Extra panel ₹", get: (r) => String(r.extraPanelRate), field: "extraPanelRate", numeric: true },
  ],
  options: [
    { label: "Slot", get: (r) => String(r.slotKey) }, { label: "Key", get: (r) => String(r.key) + ((r.spec as { awaitingPrice?: boolean } | undefined)?.awaitingPrice ? "  ⚠ waiting for a price (not offered to customers)" : (r.spec as { pricePlaceholder?: boolean } | undefined)?.pricePlaceholder ? "  ⚠ price needed" : "") },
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
    { label: "Summary", get: (r) => (JSON.stringify(r.data ?? null) ?? "").slice(0, 90) }, { label: "Sort", get: (r) => String(r.sort), field: "sort", numeric: true },
  ],
  brands: [
    { label: "Key", get: (r) => String(r.key) }, { label: "Name", get: (r) => String(r.name), field: "name" },
    { label: "Authorised partner", get: (r) => (r.authorisedPartner ? "yes" : "no") },
  ],
};

/** One odd row must never take the whole page down. */
const safeCell = (c: Col, r: Row) => { try { return c.get(r); } catch { return "—"; } };

const rowId = (r: Row) => `${r.type ?? ""}|${r.slotKey ?? ""}|${r.key}`;

function QuickRow({ row, entity, onSave, onEdit, onIncluded, onDeactivate, picked, onPick }: { onIncluded?: () => void; picked: boolean; onPick: (on: boolean) => void; row: Row; entity: Exclude<Entity, "settings" | "structures" | "included">; onSave: (r: unknown) => Promise<boolean>; onEdit: () => void; onDeactivate: () => void }) {
  const [draft, setDraft] = useState<Row>(row);
  const [rates, setRates] = useState<number[]>(((row.terms as { rate: number }[] | undefined) ?? []).map((t) => t.rate));
  useEffect(() => { setDraft(row); setRates(((row.terms as { rate: number }[] | undefined) ?? []).map((t) => t.rate)); }, [row]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(row) || (entity === "options" && JSON.stringify(rates) !== JSON.stringify(((row.terms as { rate: number }[] | undefined) ?? []).map((t) => t.rate)));
  const terms = (row.terms as { type: string; rate: number }[] | undefined) ?? [];
  return (
    <tr className={`border-t border-slate-100 align-top ${row.active === false ? "opacity-50" : ""}`}>
      <td className="px-2 py-1.5"><input type="checkbox" checked={picked} onChange={(e) => onPick(e.target.checked)} aria-label={`Select ${row.key}`} /></td>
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
          ) : <span className="text-xs">{safeCell(c, row)}</span>}
        </td>
      ))}
      <td className="whitespace-nowrap px-2 py-1.5 text-right">
        {dirty && <button type="button" className="btn btn-primary mr-1 px-2 py-1 text-xs" onClick={() => void onSave({ ...clean(draft), ...(entity === "options" ? { terms: terms.map((t, i) => ({ ...t, rate: rates[i] })) } : {}) })}>Save</button>}
        {onIncluded && <button type="button" className="btn mr-1 bg-energy-50 px-2 py-1 text-xs font-semibold text-energy-600 ring-1 ring-energy-200" onClick={onIncluded}>What is included</button>}
        <button type="button" className="mr-1 text-xs font-semibold text-energy-600 underline" onClick={onEdit}>Edit all</button>
        {row.active !== false ? <button type="button" className="text-xs text-alert-600 underline" onClick={onDeactivate}>Deactivate</button>
          : <button type="button" className="text-xs underline" onClick={() => void onSave({ ...clean(row), active: true })}>Re-activate</button>}
      </td>
    </tr>
  );
}

const TEMPLATE: Record<Exclude<Entity, "settings" | "structures" | "included" | "voice">, Row> = {
  packages: { key: "pkg-9", type: "CONFIGURABLE", nameEn: "9 kW package", nameBn: "৯ কিলোওয়াট প্যাকেজ", kwTier: 9, basePrice: 450000, defaults: {}, baselinePanelCount: 17, includedFloors: 1, includedCableM: 30, extraPanelRate: 1500, lockedSlots: [], sort: 9, active: true },
  options: { slotKey: "panels", key: "new-panel", nameEn: "New panel", nameBn: "নতুন প্যানেল", spec: { wp: 550 }, terms: [{ type: "PER_PANEL", rate: 10000 }], warrantyEn: "", warrantyBn: "", sort: 10, active: true },
  slots: { key: "new_slot", kind: "CHOICE", nameEn: "New component", nameBn: "নতুন উপকরণ", modelKey: "box", badges: [], sort: 99, active: true },
  rules: { type: "RECOMMEND", key: "new-rule", sort: 10, active: true, data: { key: "new-rule", when: [{ field: "roofType", op: "eq", value: "TIN" }], slotKey: "structure", optionKey: "tin_rail", reason: { en: "Why…", bn: "কেন…" }, priority: 10 } },
  brands: { key: "brand", name: "Brand", authorisedPartner: false, active: true },
};

// ------------------------------------------------------------------ structure designs (panel-count bands + .BEN files)

type DesignRow = { key: string; sort: number; active: boolean; data: { optionKey: string; minPanels: number; maxPanels: number; tiers: number; cost: number;
  name: { en: string; bn: string }; layout?: { en: string; bn: string }; steelKg?: number; files?: { name: string; key: string; size: number; uploadedAt: string }[];
  kitKey?: string; libraryId?: string; footprintWM?: number; footprintDM?: number; heightFrontM?: number; heightRearM?: number; laExtensionM?: number } };

const NEW_DESIGN = (): DesignRow => ({ key: "lowrise-12p-2t", sort: 0, active: true, data: { optionKey: "lowrise", minPanels: 11, maxPanels: 12, tiers: 2, cost: 36000,
  name: { en: "Low-rise structure for up to 12 panels (2 tiers)", bn: "লো-রাইজ স্ট্রাকচার, ১২টি প্যানেল পর্যন্ত (২ টায়ার)" }, layout: { en: "2 rows × 6 panels, east–west", bn: "২ সারি × ৬টি প্যানেল, পূর্ব–পশ্চিম" } } });

/** The list of what the base price includes (up to G+1), with makes — shown to customers instead of per-metre rates. */
type Mat = { name: { en: string; bn: string }; detail: { en: string; bn: string } };
function IncludedEditor({ onMsg }: { onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  const [all, setAll] = useState<Record<string, unknown> | null>(null);
  const [list, setList] = useState<Mat[]>([]);
  useEffect(() => {
    api("settings").then((s) => { setAll(s); setList(((s.engine as { includedMaterials?: Mat[] })?.includedMaterials ?? []).map((m) => ({ ...m }))); })
      .catch((e) => onMsg({ ok: false, text: (e as Error).message }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, part: "name" | "detail", lang: "en" | "bn", v: string) =>
    setList(list.map((m, j) => (j === i ? { ...m, [part]: { ...m[part], [lang]: v } } : m)));
  const move = (i: number, d: number) => { const n = [...list]; const [x] = n.splice(i, 1); n.splice(Math.max(0, Math.min(n.length, i + d)), 0, x); setList(n); };
  const save = async () => {
    if (!all) return;
    try {
      await api("settings", { method: "POST", body: JSON.stringify({ ...all, engine: { ...(all.engine as object), includedMaterials: list.filter((m) => m.name.en.trim() || m.name.bn.trim()) } }) });
      onMsg({ ok: true, text: "Saved — customers see the new list on their next price check" });
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  const inp = "h-8 w-full rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200";
  return (
    <div className="card space-y-3 overflow-x-auto p-4">
      <p className="text-sm text-muted">What the base price includes for a building up to G+1 — material and make (DC cable, AC cable, conduit, ACDB/DCDB, earthing …). Customers see this list instead of per-metre rates.</p>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted"><tr><th className="px-1 py-1">Item (EN)</th><th className="px-1">আইটেম (BN)</th><th className="px-1">Make / detail (EN)</th><th className="px-1">বিবরণ (BN)</th><th /></tr></thead>
        <tbody>
          {list.map((m, i) => (
            <tr key={i} className="border-t border-slate-100 align-top">
              <td className="w-40 px-1 py-1.5"><input aria-label={`Item ${i + 1} EN`} className={inp} value={m.name.en} onChange={(e) => set(i, "name", "en", e.target.value)} /></td>
              <td className="w-40 px-1 py-1.5"><input aria-label={`Item ${i + 1} BN`} className={inp} value={m.name.bn} onChange={(e) => set(i, "name", "bn", e.target.value)} /></td>
              <td className="px-1 py-1.5"><input aria-label={`Detail ${i + 1} EN`} className={inp} value={m.detail.en} onChange={(e) => set(i, "detail", "en", e.target.value)} /></td>
              <td className="px-1 py-1.5"><input aria-label={`Detail ${i + 1} BN`} className={inp} value={m.detail.bn} onChange={(e) => set(i, "detail", "bn", e.target.value)} /></td>
              <td className="whitespace-nowrap px-1 py-1.5 text-xs">
                <button type="button" className="px-1" onClick={() => move(i, -1)} aria-label="Move up">↑</button>
                <button type="button" className="px-1" onClick={() => move(i, 1)} aria-label="Move down">↓</button>
                <button type="button" className="px-1 text-alert-600 underline" onClick={() => setList(list.filter((_, j) => j !== i))}>Remove</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex gap-2">
        <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => setList([...list, { name: { en: "", bn: "" }, detail: { en: "", bn: "" } }])}>+ Add item</button>
        <button type="button" className="btn btn-primary px-4 py-2 text-sm" onClick={() => void save()} disabled={!all}>Save list</button>
      </div>
    </div>
  );
}

/** Panels and inverters straight from the Library (Library → Modules / Inverters), each with its quotation price.
 *  Prices are edited here (₹ per panel, ₹ per inverter); "Bring in" adds Library items that are not in the quotation
 *  yet (the same as "Sync panels & inverters from Library"). Turning a row off hides it from customers. */
/** Panels and inverters = the Library's modules and inverters. Here: show / hide each in quotes and enter its PVERP
 *  product id (sent to the ERP with the final quotation). Prices come from the packages; a difference is optional. */
function LibraryPrices({ onMsg }: { onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  type Opt = Row & { slotKey: string; key: string; nameEn: string; brandKey: string | null; active: boolean; terms: { type: string; rate: number; label?: unknown }[]; spec: Record<string, unknown>; erpMaterials?: unknown };
  type Eq = { id: string; kind: "module" | "inverter"; make: string; model: string; rating: number; active: boolean };
  const [kind, setKind] = useState<"module" | "inverter">("module");
  const [opts, setOpts] = useState<Opt[]>([]);
  const [lib, setLib] = useState<Eq[]>([]);
  const [q, setQ] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [ids, setIds] = useState<Record<string, string>>({});
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const synced = useRef(false);
  const load = async () => {
    const [o, l] = await Promise.all([api("options"), api("library")]);
    const all = (o.items as Opt[]).filter((x) => x.slotKey === "panels" || x.slotKey === "inverter");
    const eq = l.items as Eq[];
    setOpts(all); setLib(eq);
    // The Library is the one list: anything new there comes in by itself (once per visit).
    const linked = new Set(all.map((x) => String(x.spec?.equipmentId ?? "")));
    if (!synced.current && eq.some((e) => e.active && !linked.has(e.id))) {
      synced.current = true;
      setBusy(true);
      try {
        const r = await api("library-sync", { method: "POST", body: "{}" });
        onMsg({ ok: true, text: `Brought in from the Library: ${r.panels} panels, ${r.inverters} inverters.` });
        const o2 = await api("options");
        setOpts((o2.items as Opt[]).filter((x) => x.slotKey === "panels" || x.slotKey === "inverter"));
      } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
      setBusy(false);
    }
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const slotKey = kind === "module" ? "panels" : "inverter";
  const byEq = new Map(opts.filter((o) => o.spec?.equipmentId).map((o) => [String(o.spec.equipmentId), o]));
  const items = lib.filter((e) => e.kind === kind && byEq.has(e.id));
  const rateOf = (o: Opt) => Number(o.terms.find((t) => t.type === "DELTA_VS_BASELINE_SKU")?.rate ?? 0);
  const missingIds = items.filter((e) => !erpIdOf(byEq.get(e.id)!)).length;
  const shown = items.filter((e) => (!onlyMissing || !erpIdOf(byEq.get(e.id)!)) && (!q || `${e.make} ${e.model}`.toLowerCase().includes(q.toLowerCase())));
  const makes = [...new Set(shown.map((e) => e.make))];
  const other = opts.filter((o) => o.slotKey === slotKey && !o.spec?.equipmentId); // kit items etc.

  const save = async (o: Opt, patch: { erpId?: string; rate?: number; active?: boolean }) => {
    const { id: _i, createdAt: _c, updatedAt: _u, ...row0 } = o as Opt & { id?: string; createdAt?: string; updatedAt?: string };
    let row = { ...row0, spec: { ...o.spec } } as Opt;
    if (patch.erpId !== undefined) row = withErpId(row, patch.erpId, kind === "module" ? "PANEL" : "UNIT");
    if (patch.rate !== undefined) {
      delete row.spec.pricePlaceholder;
      if (patch.rate > 0) delete row.spec.awaitingPrice; // an admin's price: from now on it is offered
      const has = row.terms.some((t) => t.type === "DELTA_VS_BASELINE_SKU");
      row.terms = has ? row.terms.map((t) => (t.type === "DELTA_VS_BASELINE_SKU" ? { ...t, rate: patch.rate! } : t)) : [...row.terms, { type: "DELTA_VS_BASELINE_SKU", rate: patch.rate }];
    }
    try {
      const r = await api("options", { method: "POST", body: JSON.stringify({ ...row, active: patch.active ?? o.active }) });
      onMsg(r.warning ? { ok: false, text: `Saved, but: ${r.warning}` } : { ok: true, text: `Saved ${o.nameEn}` });
      setIds((e) => { const n = { ...e }; delete n[o.key]; return n; });
      setPrices((e) => { const n = { ...e }; delete n[o.key]; return n; });
      await load();
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };

  return (
    <div className="card space-y-3 p-4">
      <div className="rounded-xl bg-brand-50 px-3 py-2 text-sm text-ink ring-1 ring-brand-500/20">
        These are the panels and inverters switched on in <b>Library</b> — they come in by themselves. For each one, type its <b>PVERP product ID</b>
        (the item code in PVERP&apos;s inventory): it is sent with the final quotation so PVERP knows exactly which stock item was sold.
        Use <b>Hide</b> for an item you do not want to offer in quotations.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented tone="brand" ariaLabel="Equipment kind" value={kind} onChange={setKind} trackClassName="rounded-full bg-white p-1 ring-1 ring-slate-200"
          options={(["module", "inverter"] as const).map((k) => ({ value: k, label: `${k === "module" ? "Panels (modules)" : "Inverters"} · ${lib.filter((e) => e.kind === k && byEq.has(e.id)).length}` }))} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search make or model" className="h-9 rounded-lg px-3 text-sm ring-1 ring-slate-200" />
        <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> only without PVERP ID ({missingIds})</label>
        {busy && <span className="text-xs text-muted">Bringing in from the Library…</span>}
      </div>
      {makes.length === 0 && <p className="text-sm text-muted">{busy ? "Loading…" : `No ${kind === "module" ? "panels" : "inverters"} in the Library${q || onlyMissing ? " for this filter" : ""}. Add them in Library → ${kind === "module" ? "Modules" : "Inverters"}.`}</p>}
      {makes.map((make) => (
        <section key={make} className="rounded-xl ring-1 ring-slate-200">
          <h4 className="border-b border-slate-100 px-3 py-2 text-sm font-bold text-ink">{make}</h4>
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {shown.filter((e) => e.make === make).map((e) => {
                const o = byEq.get(e.id)!;
                const cur = erpIdOf(o) ?? "";
                const v = ids[o.key] ?? cur;
                const rate = rateOf(o);
                return (
                  <tr key={e.id} className={!o.active ? "bg-slate-50 opacity-60" : ""}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-ink">{e.model}</div>
                      <div className="text-xs text-muted">{kind === "module" ? `${e.rating} Wp` : `${(e.rating / 1000).toFixed(1)} kW`}{o.spec.tech ? ` · ${String(o.spec.tech)}` : o.spec.phase ? ` · ${String(o.spec.phase)}-phase` : ""}{!o.active ? " · hidden from quotes" : ""}</div>
                      {o.active && o.spec.awaitingPrice === true && <span className="mt-1 inline-block rounded-full bg-sun-50 px-2 py-0.5 text-[11px] font-bold text-sun-600" title="Not offered to customers until a price is saved. The price shown is only a guess.">⚠ waiting for a price</span>}
                    </td>
                    <td className="px-2 py-2">
                      <label className="block text-[11px] font-semibold text-muted">PVERP product ID</label>
                      <span className="inline-flex items-center gap-1.5">
                        <input aria-label={`PVERP product ID of ${e.model}`} value={v} maxLength={64} placeholder="e.g. ITM-00123" onChange={(x) => setIds({ ...ids, [o.key]: x.target.value })}
                          className={`h-9 w-44 rounded-lg px-2 font-mono text-sm ring-1 ${cur ? "ring-slate-200" : "ring-sun-500"}`} />
                        {ids[o.key] !== undefined && ids[o.key] !== cur && <button type="button" className="btn btn-primary px-3 py-1.5 text-xs" onClick={() => void save(o, { erpId: ids[o.key] })}>Save</button>}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <details className="inline-block text-left">
                        <summary className="cursor-pointer text-xs text-muted">{rate ? (kind === "module" ? `₹${(rate / e.rating).toFixed(2)}/Wp · ₹${rate.toLocaleString("en-IN")}/panel` : `price ₹${rate.toLocaleString("en-IN")}/unit`) : "price"}</summary>
                        <div className="mt-1 flex items-center gap-1 text-xs">
                          ₹<input aria-label={`Price of ${e.model}`} value={prices[o.key] ?? String(rate)} inputMode="numeric" onChange={(x) => setPrices({ ...prices, [o.key]: x.target.value.replace(/[^0-9]/g, "") })} className="num h-8 w-24 rounded-lg px-2 text-right ring-1 ring-slate-200" />
                          {prices[o.key] !== undefined && <button type="button" className="btn btn-primary px-2 py-1 text-xs" onClick={() => void save(o, { rate: Number(prices[o.key] || 0) })}>Save</button>}
                        </div>
                        {kind === "module" && (
                          <div className="mt-1 flex items-center gap-1 text-xs">
                            ₹<input aria-label={`Price per Wp of ${e.model}`} placeholder={(rate / e.rating).toFixed(2)} inputMode="decimal" onChange={(x) => { const w = Number(x.target.value); if (Number.isFinite(w) && w > 0) setPrices({ ...prices, [o.key]: String(Math.round(w * e.rating)) }); }} className="num h-8 w-24 rounded-lg px-2 text-right ring-1 ring-slate-200" /> per Wp
                          </div>
                        )}
                        <p className="mt-1 max-w-[14rem] text-[11px] text-muted">{kind === "module" ? "Another panel than the package's own adds (or takes off) the difference per Wp, for the Wp installed." : "Optional. Only used to price a different inverter than the package's own."}</p>
                      </details>
                    </td>
                    <td className="w-24 px-2 py-2 text-right">
                      <button type="button" className="text-xs font-semibold text-brand-600 underline" onClick={() => void save(o, { active: !o.active })}>{o.active ? "Hide" : "Show"}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
      {other.length > 0 && <p className="text-xs text-muted">Kit items (not from the Library): {other.map((o) => `${o.nameEn}${erpIdOf(o) ? ` — ${erpIdOf(o)}` : ""}`).join(", ")} — sold inside the kit (PVERP kit ID in the Kits tab).</p>}
    </div>
  );
}

/** Voice guide: every clip with its words; play it, upload your own recording (.wav or .mp3) per language, or change the
 *  caption. Built-in clips: SYSPIN voices (IISc / ARTPARK), CC BY 4.0. */
function VoiceAdmin({ onMsg }: { onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  const [ov, setOv] = useState<Record<string, VoiceOverride>>({});
  const [lang, setLang] = useState<"bn" | "en">("bn");
  const [filter, setFilter] = useState("");
  const [edit, setEdit] = useState<Record<string, string>>({});
  const audio = useRef<HTMLAudioElement | null>(null);
  const load = async () => {
    const items = ((await api("rules")).items ?? []) as { type: string; key: string; data: unknown }[];
    setOv(Object.fromEntries(items.filter((r) => r.type === "VOICE").map((r) => [r.key, voiceOverrideOf(r.data)])));
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hear = (key: string) => {
    if (!audio.current) audio.current = new Audio();
    audio.current.src = clipUrl(key, lang, ov);
    audio.current.play().catch(() => onMsg({ ok: false, text: "This clip could not be played" }));
  };
  const [rec, setRec] = useState<{ key: string; r: MediaRecorder } | null>(null);
  const record = async (key: string) => {
    if (rec) { rec.r.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const r = new MediaRecorder(stream);
      const parts: Blob[] = [];
      r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRec(null);
        const blob = new Blob(parts, { type: r.mimeType || "audio/webm" });
        if (blob.size > 2000) void up(key, blob);
      };
      r.start();
      setRec({ key, r });
    } catch { onMsg({ ok: false, text: "Microphone not available — allow the microphone for this site, or upload a .wav / .mp3" }); }
  };
  /** A big .wav (studio export: stereo, 44.1/48 kHz) is made lighter in the browser — mono, 22.05 kHz, 16-bit —
   *  so customers on mobile data do not wait for it. Speech sounds the same. Anything else goes up as it is. */
  const lighter = async (f: Blob): Promise<Blob> => {
    if (!/wav/i.test(f.type) && !/\.wav$/i.test((f as File).name ?? "")) return f;
    if (f.size < 700_000) return f;
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      const src = await ctx.decodeAudioData(await f.arrayBuffer());
      void ctx.close();
      const rate = 22050;
      const off = new OfflineAudioContext(1, Math.ceil(src.duration * rate), rate);
      const node = off.createBufferSource(); node.buffer = src; node.connect(off.destination); node.start();
      const pcm = (await off.startRendering()).getChannelData(0);
      const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
      const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
      str(0, "RIFF"); out.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE"); str(12, "fmt "); out.setUint32(16, 16, true);
      out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true);
      out.setUint16(32, 2, true); out.setUint16(34, 16, true); str(36, "data"); out.setUint32(40, pcm.length * 2, true);
      for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
      const w = new Blob([out.buffer], { type: "audio/wav" });
      return w.size < f.size ? w : f;
    } catch { return f; }
  };
  const up = async (key: string, file: Blob) => {
    const f = await lighter(file);
    const r = await fetch(`/api/cq/voice?key=${encodeURIComponent(key)}&lang=${lang}`, { method: "POST", body: f });
    const j = await r.json().catch(() => ({}));
    onMsg(r.ok ? { ok: true, text: `Your recording is used for “${key}” (${lang})` } : { ok: false, text: j.error ?? "Upload failed" });
    if (r.ok) await load();
  };
  const del = async (key: string) => {
    if (!confirm("Remove your recording? The built-in clip plays again.")) return;
    const r = await fetch(`/api/cq/voice?key=${encodeURIComponent(key)}&lang=${lang}`, { method: "DELETE" });
    if (r.ok) { onMsg({ ok: true, text: "Removed" }); await load(); }
  };
  const saveCaption = async (key: string) => {
    const r = await fetch("/api/cq/voice", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, [lang]: edit[key] ?? "" }) });
    const j = await r.json().catch(() => ({}));
    onMsg(r.ok ? { ok: true, text: "Caption saved" } : { ok: false, text: j.error ?? "Save failed" });
    if (r.ok) { setEdit((e) => { const n = { ...e }; delete n[key]; return n; }); await load(); }
  };
  const keys = Object.keys(VOICE_SCRIPTS).filter((k) => !filter || k.includes(filter) || VOICE_SCRIPTS[k][lang].toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-slate-50 p-3 text-sm text-muted">
        The customer hears these when a question opens (<b>q.*</b>), when they pick an option (<b>o.*</b>) and on the review page
        (<b>u.*</b> = upgrade reminders). For the most natural voice, record your own: press 🎙 Record, read the words below calmly, then Stop & save
        (or upload a .wav or .mp3 file).
        Changing a caption changes only the text shown — upload a new recording for the voice to match.
        Built-in voices: SYSPIN (IISc / ARTPARK), licence CC BY 4.0.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented tone="brand" ariaLabel="Voice language" value={lang} onChange={setLang} trackClassName="rounded-full bg-white p-1 ring-1 ring-slate-200"
          options={(["bn", "en"] as const).map((l) => ({ value: l, label: l === "bn" ? "বাংলা" : "English", lang: l }))} />
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search clips" className="h-9 rounded-lg px-3 text-sm ring-1 ring-slate-200" />
      </div>
      <ul className="divide-y divide-slate-100 rounded-xl bg-white ring-1 ring-slate-200">
        {keys.map((k) => {
          const own = !!ov[k]?.files?.[lang];
          const cap = ov[k]?.caption?.[lang];
          return (
            <li key={k} className="space-y-1.5 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <code className="text-xs font-bold text-ink">{k}</code>
                {own && <span className="chip bg-money-50 text-money-600 ring-money-500/30">your recording</span>}
                {cap && <span className="chip bg-sun-50 text-sun-600 ring-sun-500/30">caption changed</span>}
                <span className="ml-auto flex items-center gap-2">
                  <button type="button" onClick={() => hear(k)} className="btn bg-white px-2.5 py-1 text-xs ring-1 ring-slate-200">▶ Play</button>
                  <button type="button" onClick={() => void record(k)} disabled={!!rec && rec.key !== k}
                    className={`btn px-2.5 py-1 text-xs ring-1 ${rec?.key === k ? "bg-alert-600 text-white ring-alert-600" : "bg-white ring-slate-200"}`}>{rec?.key === k ? "■ Stop & save" : "🎙 Record"}</button>
                  <label className="btn cursor-pointer bg-white px-2.5 py-1 text-xs ring-1 ring-slate-200">Upload .wav / .mp3<input type="file" accept=".wav,.mp3,audio/wav,audio/x-wav,audio/mpeg" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void up(k, f); e.target.value = ""; }} /></label>
                  {own && <button type="button" onClick={() => void del(k)} className="text-xs text-alert-600 underline">Remove recording</button>}
                </span>
              </div>
              {edit[k] !== undefined ? (
                <div className="flex gap-2">
                  <textarea value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} rows={3} maxLength={600} className="min-w-0 flex-1 rounded-lg p-2 text-sm ring-1 ring-slate-200" />
                  <div className="flex flex-col gap-1">
                    <button type="button" onClick={() => void saveCaption(k)} className="btn btn-primary px-3 py-1 text-xs">Save</button>
                    <button type="button" onClick={() => setEdit((e) => { const n = { ...e }; delete n[k]; return n; })} className="btn bg-slate-100 px-3 py-1 text-xs">Cancel</button>
                  </div>
                </div>
              ) : (
                <p className="text-[13px] text-ink">{cap ?? VOICE_SCRIPTS[k][lang]} <button type="button" onClick={() => setEdit({ ...edit, [k]: cap ?? VOICE_SCRIPTS[k][lang] })} className="text-xs font-semibold text-brand-600 underline">edit text</button></p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The person walking under the structure in 3D: the drawn walking person, or an uploaded human (.glb, ~1.78 m)
 *  while it is switched on. */
function PersonModel({ onMsg }: { onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  const [info, setInfo] = useState<{ uploaded: boolean; name?: string; size?: number; uploadedAt?: string; turn?: number; use?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(false);
  const turn = async () => {
    const next = ((info?.turn ?? 0) + 90) % 360;
    const r = await fetch(`/api/cq/scene-model?name=person&turn=${next}`, { method: "PATCH" });
    onMsg(r.ok ? { ok: true, text: `Person turned to ${next}° — open a quote to see which way it faces` } : { ok: false, text: "Could not turn the model" });
    await load();
  };
  const show = async (use: boolean) => {
    const r = await fetch(`/api/cq/scene-model?name=person&use=${use ? 1 : 0}`, { method: "PATCH" });
    onMsg(r.ok ? { ok: true, text: use ? "3D now shows the uploaded person" : "3D now shows the drawn walking person" } : { ok: false, text: "Could not change the person" });
    await load();
  };
  const load = () => fetch("/api/cq/scene-model?name=person&info=1").then((r) => r.json()).then(setInfo).catch(() => setInfo({ uploaded: false }));
  useEffect(() => { void load(); }, []);
  const up = async (f: File) => {
    setBusy(true);
    const r = await fetch("/api/cq/scene-model?name=person", { method: "POST", body: f });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    onMsg(r.ok ? { ok: true, text: `Person model “${f.name}” uploaded — it is in the 3D view now` } : { ok: false, text: j.error ?? "Upload failed" });
    await load();
  };
  const del = async () => {
    if (!confirm("Remove the uploaded person? The drawn walking person is shown instead.")) return;
    const r = await fetch("/api/cq/scene-model?name=person", { method: "DELETE" });
    if (r.ok) { onMsg({ ok: true, text: "Removed" }); await load(); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm">
      <span className="font-semibold text-ink">3D person (scale figure):</span>
      {info === null ? <span className="text-muted">checking…</span> : info.uploaded ? (
        <span className="chip bg-money-50 text-money-600 ring-money-500/30">✓ Uploaded: {info.name ?? "person.glb"}{info.size ? ` · ${(info.size / 1024 / 1024).toFixed(1)} MB` : ""}{info.uploadedAt ? ` · ${new Date(info.uploadedAt).toLocaleString("en-IN")}` : ""}</span>
      ) : <span className="chip bg-slate-100 text-muted ring-slate-200">Not uploaded — the drawn walking person is shown</span>}
      {info?.uploaded && <span className="text-xs font-semibold text-ink">In 3D now: {info.use ? "the uploaded model" : "the drawn walking person"}</span>}
      <span className="text-xs text-muted">.glb, 1.78 m tall. A new upload is shown at once.</span>
      <label className="btn cursor-pointer bg-white px-3 py-1.5 text-xs ring-1 ring-slate-200">{busy ? "Uploading…" : info?.uploaded ? "Replace .glb" : "Upload .glb"}<input type="file" accept=".glb,model/gltf-binary" disabled={busy} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void up(f); e.target.value = ""; }} /></label>
      {info?.uploaded && <button type="button" className="btn bg-white px-3 py-1.5 text-xs ring-1 ring-slate-200" onClick={() => setView(true)}>👁 Preview</button>}
      {info?.uploaded && <button type="button" className="btn bg-white px-3 py-1.5 text-xs ring-1 ring-slate-200" onClick={() => void show(!info.use)}>{info.use ? "Show the drawn person" : "Show the uploaded model"}</button>}
      {info?.uploaded && info.use && <button type="button" className="btn bg-white px-3 py-1.5 text-xs ring-1 ring-slate-200" onClick={() => void turn()}>↻ Turn 90° (now {info.turn ?? 0}°)</button>}
      {info?.uploaded && <button type="button" className="text-xs text-alert-600 underline" onClick={() => void del()}>Remove</button>}
      {view && <GlbPreview url={`/api/cq/scene-model?name=person&v=${encodeURIComponent(info?.uploadedAt ?? "")}`} title="3D person" onClose={() => setView(false)} />}
    </div>
  );
}

const bnNum = (n: number) => String(n).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]);
/** Standard name and layout of a band ("… for up to 6 panels (2 tiers)") from its panel count and tiers; null for hand-written names. */
function bandName(d: DesignRow["data"]): Pick<DesignRow["data"], "name" | "layout"> | null {
  const en = /^(.*?) for up to \d+ panels/.exec(d.name.en)?.[1];
  if (!en) return null;
  const bn = /^(.*?),\s*[০-৯\d]+টি প্যানেল পর্যন্ত/.exec(d.name.bn)?.[1] ?? en;
  const per = Math.ceil(d.maxPanels / Math.max(1, d.tiers));
  return {
    name: { en: `${en} for up to ${d.maxPanels} panels (${d.tiers === 1 ? "single tier" : `${d.tiers} tiers`})`, bn: `${bn}, ${bnNum(d.maxPanels)}টি প্যানেল পর্যন্ত (${d.tiers === 1 ? "সিঙ্গল টায়ার" : `${bnNum(d.tiers)} টায়ার`})` },
    layout: { en: `${d.tiers} row${d.tiers === 1 ? "" : "s"} × ${per} panels, east–west`, bn: `${bnNum(d.tiers)} সারি × ${bnNum(per)}টি প্যানেল, পূর্ব–পশ্চিম` },
  };
}

function StructureDesigns({ onMsg }: { onMsg: (m: { ok: boolean; text: string } | null) => void }) {
  const [rows, setRows] = useState<DesignRow[]>([]);
  const [edit, setEdit] = useState<Record<string, Partial<DesignRow["data"]>>>({});
  const [json, setJson] = useState<string | null>(null);
  const [view, setView] = useState<{ url: string; title: string } | null>(null);
  const [kits, setKits] = useState<{ key: string; nameEn: string }[]>([]);
  const [measuring, setMeasuring] = useState<string | null>(null);
  useEffect(() => { void api("packages").then((r) => setKits((r.items as { key: string; nameEn: string; type: string }[]).filter((p) => p.type === "FIXED_KIT"))).catch(() => {}); }, []);
  const load = async () => setRows(((await api("rules")).items as DesignRow[] & { type: string }[]).filter((r) => (r as unknown as { type: string }).type === "STRUCTURE_DESIGN"));
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (r: DesignRow, patch: Partial<DesignRow["data"]> = {}) => {
    const { files: _files, ...data } = { ...r.data, ...patch };
    // The standard name follows the panels and tiers, so the customer never reads "up to 14 panels" on a 4-panel band.
    if (!data.libraryId) Object.assign(data, bandName(data as DesignRow["data"]) ?? {});
    try {
      const res = await api("rules", { method: "POST", body: JSON.stringify({ type: "STRUCTURE_DESIGN", key: r.key, sort: r.sort, active: r.active, data }) });
      onMsg(res.warning ? { ok: false, text: `Saved, but: ${res.warning}` } : { ok: true, text: `Saved ${r.key}` });
      setEdit((e) => { const n = { ...e }; delete n[r.key]; return n; });
      await load();
      return true;
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); return false; }
  };
  /** Reads the roof space (W × D) and the front / rear heights from the design's .glb and saves them on the design. */
  const measure = async (r: DesignRow, url: string) => {
    setMeasuring(r.key);
    try {
      const [{ loadModel }, { measureObject }] = await Promise.all([import("@/lib/scene/load"), import("../scene/measure")]);
      const m = measureObject(await loadModel(url, "GLB"));
      if (!m) throw new Error("No geometry in this file");
      const ok = await save(r, { footprintWM: m.widthM, footprintDM: m.depthM, heightFrontM: m.heightFrontM, heightRearM: m.heightRearM });
      if (ok) onMsg({ ok: true, text: `${r.key}: ${m.widthM} × ${m.depthM} m on the roof · front ${m.heightFrontM} m · rear ${m.heightRearM} m above the roof${m.unit !== "m" ? ` (file was in ${m.unit})` : ""}. Check and correct if needed.` });
    } catch (e) { onMsg({ ok: false, text: `Could not measure: ${(e as Error).message}` }); }
    setMeasuring(null);
  };
  const upload = async (r: DesignRow, file: File) => {
    const res = await fetch(`/api/cq/structure-files?design=${encodeURIComponent(r.key)}&name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
    const j = await res.json().catch(() => ({}));
    onMsg(res.ok ? { ok: true, text: `Uploaded ${file.name} to ${r.key}` } : { ok: false, text: j.error ?? "Upload failed" });
    await load();
    // A 3D model: read its size and heights straight away.
    if (res.ok && /\.glb$/i.test(file.name)) {
      const key = ((j.files ?? []) as { name: string; key: string }[]).filter((x) => x.name === file.name).at(-1)?.key;
      if (key) await measure(r, `/api/cq/structure-files?design=${encodeURIComponent(r.key)}&key=${encodeURIComponent(key)}`);
    }
  };
  const removeFile = async (r: DesignRow, key: string) => {
    if (!confirm("Remove this file?")) return;
    await fetch(`/api/cq/structure-files?design=${encodeURIComponent(r.key)}&key=${encodeURIComponent(key)}`, { method: "DELETE" });
    await load();
  };
  const stale = rows.filter((r) => { const n = r.data.libraryId ? null : bandName(r.data); return n && (n.name.en !== r.data.name.en || n.layout?.en !== r.data.layout?.en); });
  const renameAll = async () => { for (const r of stale) await save(r); onMsg({ ok: true, text: `Renamed ${stale.length} designs to match their panels` }); };
  // Hand-made bands are only a fallback now that structures come from the Library: kept, but folded away.
  const [showOld, setShowOld] = useState(false);
  const oldCount = rows.filter((r) => !r.data.libraryId && !r.data.kitKey).length;
  const visible = rows.filter((r) => showOld || r.data.libraryId || r.data.kitKey);
  const byOption = [...new Set(visible.map((r) => r.data.optionKey))];
  const num = (v: string) => (v === "" ? 0 : Number(v));

  // ---- Library structures (Library → Structures): the models the company really builds
  type Tpl = { id: string; name: string; panelCount: number; wp: number; thumbUrl?: string };
  const [tpls, setTpls] = useState<Tpl[] | null>(null);
  const [types, setTypes] = useState<{ key: string; nameEn: string }[]>([]);
  const [pick, setPick] = useState<Record<string, { optionKey?: string; cost?: string }>>({});
  useEffect(() => {
    void fetch("/api/team/library").then((r) => r.json()).then((j) => setTpls(j.templates ?? [])).catch(() => setTpls([]));
    void api("options").then((r) => setTypes((r.items as { slotKey: string; key: string; nameEn: string; active: boolean }[]).filter((o) => o.slotKey === "structure" && o.active))).catch(() => {});
  }, []);
  const linked = (id: string) => rows.filter((r) => r.data.libraryId === id && r.active);
  /** Structure types that use Library structures: their hand-made bands are not used any more. */
  const libTypes = new Set(rows.filter((r) => r.active && r.data.libraryId && !r.data.kitKey).map((r) => r.data.optionKey));
  const guessType = (name: string) => types.find((o) => name.toLowerCase().replace(/[^a-z]/g, "").includes(o.key.toLowerCase().replace(/[^a-z]/g, "")))?.key ?? "";
  /** "6P Low Rise" read with 7 modules: the name says how many panels the structure really holds. */
  const namedPanels = (t: Tpl) => { const n = Number(/(\d+)\s*P\b/i.exec(t.name)?.[1]); return n > 0 && n < t.panelCount ? n : null; };
  const useInQuote = async (t: Tpl) => {
    const p = pick[t.id] ?? {};
    const optionKey = p.optionKey ?? guessType(t.name);
    const cost = Number(p.cost);
    if (!optionKey) return onMsg({ ok: false, text: "Pick the structure type first" });
    if (!p.cost || !Number.isFinite(cost) || cost < 0) return onMsg({ ok: false, text: "Enter the structure cost first" });
    const holds = namedPanels(t) ?? t.panelCount;
    const smaller = rows.filter((r) => r.active && r.data.libraryId && !r.data.kitKey && r.data.optionKey === optionKey && r.data.maxPanels < holds).map((r) => r.data.maxPanels);
    const row: DesignRow = { key: `lib-${t.id.slice(-12).toLowerCase()}-${optionKey}`.slice(0, 60), sort: 0, active: true, data: {
      optionKey, minPanels: smaller.length ? Math.max(...smaller) + 1 : 1, maxPanels: holds, tiers: 1, cost: Math.round(cost), libraryId: t.id,
      name: { en: t.name, bn: t.name }, layout: { en: `${holds} panels`, bn: `${holds}টি প্যানেল` } } };
    if (await save(row)) setPick((x) => { const n = { ...x }; delete n[t.id]; return n; });
  };

  return (
    <div className="card space-y-4 p-4">
      {view && <GlbPreview url={view.url} title={view.title} onClose={() => setView(null)} />}
      <p className="text-sm text-muted">
        A system is priced with the <b>smallest structure that holds all its panels</b> — e.g. 5 panels use the 6-panel structure. Add the structures from the
        Library below; each one then appears in the table, where you can change its cost and attach the design files (<code>.BEN</code>, drawing PDF/DWG)
        for the sales team.
      </p>
      <div className="rounded-2xl bg-energy-50/60 p-3 ring-1 ring-energy-100">
        <h3 className="text-sm font-bold text-ink">Structures from the Library</h3>
        <p className="mt-0.5 text-xs text-muted">
          These are the structures uploaded in <a className="font-semibold text-brand-600 underline" href="/team/library">Library → Structures</a>. Pick the type and the cost, then
          “Use in quotations”. Customers then see <b>that 3D model</b>, and a structure type that has Library structures offers <b>only those</b>: with more panels than
          the largest one, the quotation says the structure is not available. A structure hidden or deleted in the Library drops out here by itself.
        </p>
        {tpls === null ? <p className="mt-2 text-xs text-muted">Loading…</p> : tpls.length === 0 ? <p className="mt-2 text-xs text-muted">No structures in the Library yet.</p> : (
          <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {[...tpls].sort((a, b) => a.panelCount - b.panelCount || a.name.localeCompare(b.name)).map((t) => {
              const on = linked(t.id);
              const p = pick[t.id] ?? {};
              return (
                <div key={t.id} className="flex gap-2 rounded-xl bg-white p-2 ring-1 ring-slate-200">
                  {t.thumbUrl ? <img src={t.thumbUrl} alt="" className="h-16 w-20 shrink-0 rounded-lg bg-slate-50 object-cover" /> : <div className="h-16 w-20 shrink-0 rounded-lg bg-slate-100" />}
                  <div className="min-w-0 flex-1 text-xs">
                    <div className="truncate text-sm font-semibold text-ink">{t.name}</div>
                    <div className="text-muted">{t.panelCount} panels · {t.wp} Wp</div>
                    {namedPanels(t) && <div className="text-sun-600">The model was read with {t.panelCount} modules but the name says {namedPanels(t)}: it is used for up to {namedPanels(t)} panels. Use “Remove parts” in the Library if a spare module is drawn in the file.</div>}
                    {on.length ? on.map((r) => <div key={r.key} className="mt-1"><span className="chip bg-energy-100 text-energy-600 ring-energy-200">In quotations · {r.data.optionKey} · ₹{r.data.cost.toLocaleString("en-IN")}</span></div>) : null}
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <select aria-label={`Structure type for ${t.name}`} value={p.optionKey ?? guessType(t.name)} onChange={(x) => setPick({ ...pick, [t.id]: { ...p, optionKey: x.target.value } })} className="h-7 w-full min-w-0 rounded-md bg-white px-1 ring-1 ring-slate-200">
                        <option value="">Type…</option>
                        {types.map((o) => <option key={o.key} value={o.key}>{o.nameEn}</option>)}
                      </select>
                      <input aria-label={`Cost for ${t.name}`} placeholder="Cost ₹" inputMode="numeric" value={p.cost ?? ""} onChange={(x) => setPick({ ...pick, [t.id]: { ...p, cost: x.target.value.replace(/[^0-9]/g, "") } })} className="num h-7 w-20 rounded-md px-1 text-right ring-1 ring-slate-200" />
                      <button type="button" className="btn btn-primary px-2 py-1 text-[11px]" onClick={() => void useInQuote(t)}>{on.length ? "Add for another type" : "Use in quotations"}</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <PersonModel onMsg={onMsg} />
      <div className="flex flex-wrap items-center gap-2">
        {oldCount > 0 && <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => setShowOld(!showOld)}>{showOld ? "Hide" : "Show"} hand-made bands ({oldCount}) {showOld ? "▴" : "▾"}</button>}
        {!showOld && oldCount > 0 && <span className="text-xs text-muted">Not needed when the structures come from the Library. They still price a structure type that has no Library structure yet.</span>}
        {showOld && <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => setJson(JSON.stringify(NEW_DESIGN(), null, 2))}>+ Add design</button>}
        {showOld && stale.length > 0 && <button type="button" className="btn bg-sun-50 px-3 py-2 text-xs text-sun-600 ring-1 ring-sun-200" onClick={() => void renameAll()}>{stale.length} names do not match their panels — fix names</button>}
      </div>
      {byOption.map((opt) => (
        <div key={opt}>
          <h3 className="mb-1 text-sm font-bold text-ink">{opt}{libTypes.has(opt) && <span className="ml-2 text-xs font-normal text-muted">uses Library structures — the other rows of this type are not used</span>}</h3>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr><th className="px-2">Panels</th><th className="px-2">Tiers</th><th className="px-2">Structure cost ₹</th><th className="px-2">Sort</th><th className="px-2">Name / layout</th><th className="px-2">Roof space · height (m)</th><th className="px-2">Design files</th><th /></tr></thead>
            <tbody>
              {visible.filter((r) => r.data.optionKey === opt).sort((a, b) => a.data.minPanels - b.data.minPanels || a.sort - b.sort).map((r) => {
                const e = edit[r.key] ?? {};
                const v = { ...r.data, ...e };
                const dirty = Object.keys(e).length > 0;
                const set = (k: keyof DesignRow["data"], val: number) => setEdit({ ...edit, [r.key]: { ...e, [k]: val } });
                return (
                  <tr key={r.key} className={`border-t border-slate-100 align-top ${r.active && (r.data.libraryId || r.data.kitKey || !libTypes.has(opt)) ? "" : "opacity-50"}`}>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      <input aria-label={`From panels ${r.key}`} value={v.minPanels} onChange={(x) => set("minPanels", num(x.target.value))} className="num h-8 w-14 rounded-lg px-1 text-right ring-1 ring-slate-200" /> –{" "}
                      <input aria-label={`To panels ${r.key}`} value={v.maxPanels} onChange={(x) => set("maxPanels", num(x.target.value))} className="num h-8 w-14 rounded-lg px-1 text-right ring-1 ring-slate-200" />
                    </td>
                    <td className="px-2 py-1.5"><input aria-label={`Tiers ${r.key}`} value={v.tiers} onChange={(x) => set("tiers", num(x.target.value))} className="num h-8 w-12 rounded-lg px-1 text-right ring-1 ring-slate-200" /></td>
                    <td className="px-2 py-1.5"><input aria-label={`Cost ${r.key}`} value={v.cost} inputMode="numeric" onChange={(x) => set("cost", num(x.target.value))} className="num h-8 w-28 rounded-lg px-2 text-right ring-1 ring-slate-200" /></td>
                    <td className="px-2 py-1.5 text-xs">{r.sort}</td>
                    <td className="px-2 py-1.5 text-xs">{r.data.name.en}{r.data.libraryId && <span className="chip ml-1 bg-energy-100 text-energy-600 ring-energy-200">Library{tpls && !tpls.some((t) => t.id === r.data.libraryId) ? " · hidden, not offered" : ""}</span>}<div className="text-muted">{r.data.layout?.en}</div>
                      <select aria-label={`Kit of ${r.key}`} value={v.kitKey ?? ""} onChange={(x) => setEdit({ ...edit, [r.key]: { ...e, kitKey: x.target.value || undefined } })} className="mt-1 h-7 max-w-[14rem] rounded-md bg-white px-1 text-[11px] ring-1 ring-slate-200">
                        <option value="">All standard packages</option>
                        {kits.map((k) => <option key={k.key} value={k.key}>Only kit: {k.nameEn}</option>)}
                      </select>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-xs">
                      {(["footprintWM", "footprintDM"] as const).map((f, i) => <span key={f}>{i ? " × " : ""}<input aria-label={`${f} ${r.key}`} value={v[f] ?? ""} onChange={(x) => set(f, num(x.target.value))} className="num h-7 w-12 rounded-md px-1 text-right ring-1 ring-slate-200" /></span>)}
                      <div className="mt-1 text-muted">front <input aria-label={`Front height ${r.key}`} value={v.heightFrontM ?? ""} onChange={(x) => set("heightFrontM", num(x.target.value))} className="num h-7 w-12 rounded-md px-1 text-right ring-1 ring-slate-200" />
                        {" "}rear <input aria-label={`Rear height ${r.key}`} value={v.heightRearM ?? ""} onChange={(x) => set("heightRearM", num(x.target.value))} className="num h-7 w-12 rounded-md px-1 text-right ring-1 ring-slate-200" /></div>
                    </td>
                    <td className="px-2 py-1.5 text-xs">
                      {(r.data.files ?? []).map((f) => (
                        <div key={f.key} className="flex items-center gap-1">
                          <a className="font-semibold text-brand-600 underline" href={`/api/cq/structure-files?design=${encodeURIComponent(r.key)}&key=${encodeURIComponent(f.key)}`}>{f.name}</a>
                          <span className="text-muted">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                          {/\.glb$/i.test(f.name) && <button type="button" className="font-semibold text-energy-600 underline" onClick={() => setView({ url: `/api/cq/structure-files?design=${encodeURIComponent(r.key)}&key=${encodeURIComponent(f.key)}`, title: `${r.data.name.en} — ${f.name}` })}>👁 3D</button>}
                          {/\.glb$/i.test(f.name) && <button type="button" disabled={measuring === r.key} className="font-semibold text-energy-600 underline" onClick={() => void measure(r, `/api/cq/structure-files?design=${encodeURIComponent(r.key)}&key=${encodeURIComponent(f.key)}`)}>{measuring === r.key ? "measuring…" : "📐 Read size"}</button>}
                          <button type="button" aria-label={`Remove ${f.name}`} className="text-alert-600" onClick={() => void removeFile(r, f.key)}>✕</button>
                        </div>
                      ))}
                      <label className="mt-1 inline-block cursor-pointer font-semibold text-energy-600 underline">Upload .BEN / drawing / 3D .glb
                        <input type="file" className="sr-only" onChange={(x) => { const f = x.target.files?.[0]; if (f) void upload(r, f); x.target.value = ""; }} />
                      </label>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      {dirty && <button type="button" className="btn btn-primary mr-1 px-2 py-1 text-xs" onClick={() => void save(r, e)}>Save</button>}
                      <button type="button" className="mr-1 text-xs font-semibold text-energy-600 underline" onClick={() => setJson(JSON.stringify({ key: r.key, sort: r.sort, active: r.active, data: { ...r.data, files: undefined } }, null, 2))}>Edit all</button>
                      <button type="button" className="text-xs underline" onClick={() => void save({ ...r, active: !r.active })}>{r.active ? "Deactivate" : "Re-activate"}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {json !== null && (
        <div role="dialog" aria-modal="true" aria-label="Edit structure design" className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
          <div className="card w-full max-w-2xl space-y-3 p-5">
            <h3 className="text-base font-bold text-ink">Structure design</h3>
            <p className="text-xs text-muted"><code>optionKey</code> is the structure option (lowrise, highrise, …). Names and layout are shown to customers in English and Bengali.</p>
            <textarea value={json} onChange={(e) => setJson(e.target.value)} rows={18} spellCheck={false} className="w-full rounded-xl bg-slate-50 p-3 font-mono text-xs ring-1 ring-slate-200" aria-label="Design JSON" />
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary" onClick={async () => { let v: DesignRow; try { v = JSON.parse(json); } catch { onMsg({ ok: false, text: "Not valid JSON" }); return; } if (await save(v)) setJson(null); }}>Save</button>
              <button type="button" className="btn bg-white ring-1 ring-slate-200" onClick={() => setJson(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
