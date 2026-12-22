"use client";
// Admin: the price of every answer to the customer questions (building floors, structure, walkway, nuts & bolts,
// lightning arrester, earthing) in one place, with previews (G+1 / G+2 / G+3 …, 1 / 3 / 5 / 10 kW), and the
// fixed kits (Reliance …). Everything is saved through the same validated admin API (price editors only); the
// engine reads it on the next price, so nothing here is hard-coded.
import { useEffect, useMemo, useState } from "react";
import { inr } from "../engine/format";
import { erpIdOf, withErpId } from "./erp-id";

export type Msg = (m: { ok: boolean; text: string } | null) => void;
export type T2 = { en: string; bn: string };
export type Term = { type: string; rate: number; label?: T2 };
export type Opt = Record<string, unknown> & { slotKey: string; key: string; nameEn: string; nameBn: string; terms: Term[]; spec: Record<string, unknown>; rules?: unknown; sort: number; active: boolean };
export type Pkg = Record<string, unknown> & { key: string; type: string; nameEn: string; nameBn: string; kwTier: number; basePrice: number; baselinePanelCount: number; includedFloors: number; extraPanelRate: number; defaults: Record<string, string>; lockedSlots: string[]; sort: number; active: boolean };
export type Slot = { key: string; kind: string; nameEn: string; sort: number; active: boolean };
type Design = { key: string; sort: number; active: boolean; type: string; data: { optionKey: string; minPanels: number; maxPanels: number; tiers: number; cost: number; name: T2; kitKey?: string } };

const STRIP = ["id", "createdAt", "updatedAt"];
export const clean = <R extends Record<string, unknown>>(r: R) => Object.fromEntries(Object.entries(r).filter(([k]) => !STRIP.includes(k)));
export async function api(entity: string, init?: RequestInit) {
  const res = await fetch(`/api/cq/admin/${entity}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `Failed (${res.status})`);
  return j;
}
export const post = (entity: string, body: unknown) => api(entity, { method: "POST", body: JSON.stringify(body) });

const TYPES: { id: string; label: string }[] = [
  { id: "FIXED", label: "₹ fixed (once)" }, { id: "PER_PANEL", label: "₹ per panel" }, { id: "PER_KW", label: "₹ per kW" }, { id: "PER_FLOOR", label: "₹ per extra floor" },
];
export const num = (v: string) => (v.trim() === "" ? 0 : Number(v.replace(/[,₹\s]/g, "")));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || `ans_${Date.now() % 100000}`;

/** The questions customers are asked, in the order they meet them. Others (cables, ACDB/DCDB) are spec-only. */
const QUESTIONS: { slot: string; title: string; help: string }[] = [
  { slot: "building", title: "Building height (floors)", help: "Package price includes the floors set below (G+1). Each floor above that adds the ₹ per extra floor items — lifting, aluminium armoured AC cable, conduit pipe …" },
  { slot: "structure", title: "Structure (low-rise / high-rise / tin shed)", help: "Low-rise and high-rise are priced per panel-count band in the Structure designs tab (shown here). Tin-shed mounts use the cost items below." },
  { slot: "walkway", title: "Walkway (tin / sheet roofs)", help: "Add as many walkway answers as you sell (e.g. one row, two rows). Preview shows the extra at each package size." },
  { slot: "hardware", title: "Nuts, bolts & hardware", help: "GI hardware is included; SS (stainless steel) is usually ₹ per kW." },
  { slot: "la", title: "Lightning arrester", help: "Brass / ESE are an extra over the included arrester. The LA extender (raised structures) is priced per piece below." },
  { slot: "earthing", title: "Earthing", help: "GI earthing is included; copper is the extra." },
];

/** Cost of one answer for a package size and floors, from its terms (the engine uses the same arithmetic). */
function termsCost(terms: Term[], q: { panels: number; kw: number; extraFloors: number }) {
  return terms.reduce((n, t) => n + t.rate * (t.type === "FIXED" ? 1 : t.type === "PER_PANEL" ? q.panels : t.type === "PER_KW" ? q.kw : t.type === "PER_FLOOR" ? q.extraFloors : 0), 0);
}

export function QuestionPrices({ onMsg, onGo, only }: { onMsg: Msg; onGo: (tab: "structures" | "library" | "options") => void; /** show one question only (the step-by-step screen) */ only?: string }) {
  const [opts, setOpts] = useState<Opt[]>([]);
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [designs, setDesigns] = useState<Design[]>([]);
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [edit, setEdit] = useState<Record<string, Opt>>({});
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const [o, p, s, r, st] = await Promise.all([api("options"), api("packages"), api("slots"), api("rules"), api("settings")]);
    setOpts(o.items); setPkgs(p.items); setSlots(s.items); setDesigns((r.items as Design[]).filter((d) => d.type === "STRUCTURE_DESIGN")); setSettings(st);
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const tiers = useMemo(() => pkgs.filter((p) => p.type === "CONFIGURABLE" && p.active).sort((a, b) => a.kwTier - b.kwTier), [pkgs]);
  const sample = useMemo(() => {
    const want = [1, 3, 5, 10];
    const got = want.map((k) => tiers.find((t) => t.kwTier === k)).filter(Boolean) as Pkg[];
    return got.length ? got : tiers.slice(0, 4);
  }, [tiers]);
  const std = tiers[0];
  const included = std?.includedFloors ?? 1;
  const defaultOf = (slot: string) => std?.defaults?.[slot];
  const cur = (o: Opt) => edit[`${o.slotKey}|${o.key}`] ?? o;
  const setO = (o: Opt, patch: Partial<Opt>) => setEdit((e) => ({ ...e, [`${o.slotKey}|${o.key}`]: { ...cur(o), ...patch } }));

  const saveOpt = async (o: Opt) => {
    setBusy(true);
    try {
      const v = cur(o);
      const spec = { ...v.spec };
      delete spec.pricePlaceholder;
      const r = await post("options", { ...clean(v), spec, terms: v.terms.map((t) => ({ type: t.type, rate: Math.round(t.rate), ...(t.label?.en ? { label: { en: t.label.en, bn: t.label.bn || t.label.en } } : {}) })) });
      onMsg(r.warning ? { ok: false, text: `Saved, but: ${r.warning}` } : { ok: true, text: `Saved: ${v.nameEn}` });
      setEdit((e) => { const n = { ...e }; delete n[`${o.slotKey}|${o.key}`]; return n; });
      await load();
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const addAnswer = async (slot: string) => {
    const name = prompt("Name of the new answer (English), e.g. \"Walkway — two rows\"");
    if (!name?.trim()) return;
    const bn = prompt("Bengali name (optional)") ?? "";
    const tmpl = opts.find((o) => o.slotKey === slot && o.key !== defaultOf(slot)) ?? opts.find((o) => o.slotKey === slot);
    let key = slug(name);
    while (opts.some((o) => o.slotKey === slot && o.key === key)) key = `${key}_2`;
    const row = tmpl ? { ...clean(tmpl), key, nameEn: name.trim(), nameBn: bn.trim() || name.trim(), terms: [], sort: Math.max(0, ...opts.filter((o) => o.slotKey === slot).map((o) => o.sort)) + 1, active: true, erpMaterials: null, coach: null }
      : { slotKey: slot, key, nameEn: name.trim(), nameBn: bn.trim() || name.trim(), terms: [], spec: {}, sort: 1, active: true };
    try { await post("options", row); onMsg({ ok: true, text: `Added "${name}" — now enter its price items and Save` }); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };

  const eng = (settings?.engine ?? {}) as Record<string, unknown>;
  const [laPrice, setLaPrice] = useState<string | null>(null);
  const [laLen, setLaLen] = useState<string | null>(null);
  const [incl, setIncl] = useState<string | null>(null);
  const saveSettings = async (patch: Record<string, unknown>) => {
    if (!settings) return;
    try { await post("settings", { ...settings, engine: { ...eng, ...patch } }); onMsg({ ok: true, text: "Saved" }); setLaPrice(null); setLaLen(null); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  const saveIncluded = async () => {
    const n = Math.max(0, Math.min(20, Math.round(num(incl ?? "1"))));
    if (!confirm(`Set "floors included in the package price" to G+${n} on all ${tiers.length} standard packages?`)) return;
    try { for (const p of tiers) await post("packages", { ...clean(p), includedFloors: n }); onMsg({ ok: true, text: `Packages now include up to G+${n}` }); setIncl(null); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };

  const slotName = (k: string) => slots.find((s) => s.key === k)?.nameEn ?? k;
  const otherChoice = slots.filter((s) => s.kind === "CHOICE" && s.active && !QUESTIONS.some((q) => q.slot === s.key));

  const answerCard = (o: Opt, slot: string) => {
    const v = cur(o);
    const dirty = !!edit[`${o.slotKey}|${o.key}`];
    const isDefault = defaultOf(slot) === o.key;
    const base = opts.find((x) => x.slotKey === slot && x.key === defaultOf(slot));
    const hasDesigns = designs.some((d) => d.data.optionKey === o.key && d.active);
    const setTerm = (i: number, patch: Partial<Term>) => setO(o, { terms: v.terms.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
    return (
      <div key={o.key} className={`rounded-xl p-3 ring-1 ${o.active ? "bg-white ring-slate-200" : "bg-slate-50 opacity-70 ring-slate-200"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label={`Name ${o.key}`} value={v.nameEn} onChange={(e) => setO(o, { nameEn: e.target.value })} className="h-8 min-w-[12rem] flex-1 rounded-lg px-2 text-sm font-semibold ring-1 ring-slate-200" />
          <input aria-label={`নাম ${o.key}`} value={v.nameBn} onChange={(e) => setO(o, { nameBn: e.target.value })} className="h-8 min-w-[10rem] flex-1 rounded-lg px-2 text-sm ring-1 ring-slate-200" />
          {isDefault && <span className="rounded-full bg-money-50 px-2 py-0.5 text-[11px] font-bold text-money-600">Included in package</span>}
          {o.spec?.awaitingPrice === true && <span className="rounded-full bg-sun-50 px-2 py-0.5 text-[11px] font-bold text-sun-600" title="Not offered to customers until a price is saved">⚠ waiting for a price</span>}
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={v.active} onChange={(e) => setO(o, { active: e.target.checked })} disabled={isDefault} /> Offered</label>
          <label className="flex items-center gap-1 text-xs text-muted">PVERP ID
            <input aria-label={`PVERP product ID ${o.key}`} value={erpIdOf(v) ?? ""} maxLength={64} placeholder="item code" onChange={(e) => { const n = withErpId(v, e.target.value, "UNIT"); setO(o, { spec: n.spec ?? {}, erpMaterials: n.erpMaterials } as Partial<Opt>); }}
              className={`h-8 w-32 rounded-lg px-2 font-mono text-xs ring-1 ${erpIdOf(v) || isDefault ? "ring-slate-200" : "ring-sun-500"}`} />
          </label>
          {dirty && <button type="button" disabled={busy} className="btn btn-primary px-3 py-1 text-xs" onClick={() => void saveOpt(o)}>Save</button>}
          {dirty && <button type="button" className="text-xs underline" onClick={() => setEdit((e) => { const n = { ...e }; delete n[`${o.slotKey}|${o.key}`]; return n; })}>Undo</button>}
        </div>
        {hasDesigns ? (
          <div className="mt-2 text-xs">
            <span className="text-muted">Priced per panel band (Structure designs): </span>
            {designs.filter((d) => d.data.optionKey === o.key && d.active && !d.data.kitKey).sort((a, b) => a.data.minPanels - b.data.minPanels || a.sort - b.sort).map((d) => (
              <span key={d.key} className="mr-1 inline-block rounded-md bg-slate-100 px-1.5 py-0.5 num">{d.data.minPanels}–{d.data.maxPanels}p{d.data.tiers > 1 ? ` ${d.data.tiers}-tier` : ""}: {inr(d.data.cost)}</span>
            ))}
            <button type="button" className="font-semibold text-energy-600 underline" onClick={() => onGo("structures")}>Edit band prices →</button>
          </div>
        ) : (
          <div className="mt-2 space-y-1">
            {v.terms.length === 0 && <p className="text-xs text-muted">{isDefault ? "No extra cost — this is in the package price." : "No price items yet → this answer costs nothing extra. Add one:"}</p>}
            {v.terms.map((t, i) => (
              <div key={i} className="flex flex-wrap items-center gap-1 text-xs">
                <select aria-label="Price type" value={t.type} onChange={(e) => setTerm(i, { type: e.target.value })} className="h-8 rounded-lg bg-white px-1 ring-1 ring-slate-200">
                  {TYPES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                  {!TYPES.some((x) => x.id === t.type) && <option value={t.type}>{t.type}</option>}
                </select>
                <input aria-label="Rate ₹" inputMode="numeric" value={String(t.rate)} onChange={(e) => setTerm(i, { rate: num(e.target.value) })} className={`num h-8 w-24 rounded-lg px-2 text-right ring-1 ${t.rate ? "ring-slate-200" : "ring-sun-500"}`} />
                <input aria-label="What it is (EN)" placeholder="What it is, e.g. Aluminium armoured AC cable" value={t.label?.en ?? ""} onChange={(e) => setTerm(i, { label: { en: e.target.value, bn: t.label?.bn ?? "" } })} className="h-8 min-w-[14rem] flex-1 rounded-lg px-2 ring-1 ring-slate-200" />
                <input aria-label="কী (BN)" placeholder="বাংলায়" value={t.label?.bn ?? ""} onChange={(e) => setTerm(i, { label: { en: t.label?.en ?? "", bn: e.target.value } })} className="h-8 w-44 rounded-lg px-2 ring-1 ring-slate-200" />
                {!t.rate && <span className="font-semibold text-sun-600">⚠ enter price</span>}
                <button type="button" aria-label="Remove this price item" className="px-1 text-alert-600" onClick={() => setO(o, { terms: v.terms.filter((_, j) => j !== i) })}>✕</button>
              </div>
            ))}
            <button type="button" className="text-xs font-semibold text-energy-600 underline" onClick={() => setO(o, { terms: [...v.terms, { type: slot === "building" ? "PER_FLOOR" : "FIXED", rate: 0, label: { en: "", bn: "" } }] })}>+ add price item</button>
          </div>
        )}
        {slot !== "building" && !hasDesigns && sample.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1 text-[11px]">
            <span className="text-muted">Extra over the package:</span>
            {sample.map((p) => {
              const q = { panels: p.baselinePanelCount, kw: p.kwTier, extraFloors: 0 };
              const d = Math.round(termsCost(v.terms, q) - (base && base.key !== o.key ? termsCost(base.terms, q) : isDefault ? termsCost(v.terms, q) : 0));
              return <span key={p.key} className="num rounded-md bg-slate-100 px-1.5 py-0.5">{p.kwTier} kW ({p.baselinePanelCount}p): <b>{d === 0 ? "included" : `${d > 0 ? "+" : "−"}${inr(Math.abs(d))}`}</b></span>;
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {!only && <div className="card p-4 text-sm text-muted">
        Every answer the customer can pick, with what it adds to the package price. The answer marked <b>Included in package</b> is already in the base
        price; any other answer adds its own price items (minus the included one). Change a ₹ and press <b>Save</b> — new prices use it at once; finalized quotes never change.
        Panels & inverters are priced in <button type="button" className="font-semibold text-energy-600 underline" onClick={() => onGo("library")}>Panels & inverters (Library)</button>.
      </div>}
      {QUESTIONS.filter((q) => slots.some((s) => s.key === q.slot) && (!only || q.slot === only)).map((q) => {
        const list = opts.filter((o) => o.slotKey === q.slot).sort((a, b) => Number(b.key === defaultOf(q.slot)) - Number(a.key === defaultOf(q.slot)) || Number(b.active) - Number(a.active) || a.sort - b.sort);
        return (
          <section key={q.slot} className="card space-y-2 p-4">
            <div className="flex flex-wrap items-baseline gap-2">
              <h3 className="text-base font-bold text-ink">{q.title}</h3>
              <span className="text-xs text-muted">{q.help}</span>
              <button type="button" className="btn ml-auto bg-white px-3 py-1.5 text-xs ring-1 ring-slate-200" onClick={() => void addAnswer(q.slot)}>+ Add answer</button>
            </div>
            {q.slot === "building" && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2 text-xs">
                Floors included in the package price: <b>G+</b>
                <input aria-label="Included floors" value={incl ?? String(included)} onChange={(e) => setIncl(e.target.value)} className="num h-8 w-12 rounded-lg px-1 text-right ring-1 ring-slate-200" />
                {incl !== null && <button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={() => void saveIncluded()}>Save</button>}
              </div>
            )}
            {q.slot === "la" && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2 text-xs">
                LA extender (for raised structures): ₹
                <input aria-label="LA extender price" value={laPrice ?? String(eng.laExtenderPrice ?? 2500)} onChange={(e) => setLaPrice(e.target.value)} className="num h-8 w-20 rounded-lg px-1 text-right ring-1 ring-slate-200" />
                per piece of
                <input aria-label="LA extender length" value={laLen ?? String(eng.laExtenderLengthM ?? 3)} onChange={(e) => setLaLen(e.target.value)} className="num h-8 w-14 rounded-lg px-1 text-right ring-1 ring-slate-200" /> m
                {(laPrice !== null || laLen !== null) && <button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={() => void saveSettings({ laExtenderPrice: Math.round(num(laPrice ?? String(eng.laExtenderPrice ?? 2500))), laExtenderLengthM: num(laLen ?? String(eng.laExtenderLengthM ?? 3)) })}>Save</button>}
              </div>
            )}
            <div className="space-y-2">{list.map((o) => answerCard(o, q.slot))}</div>
            {q.slot === "building" && (
              <div className="overflow-x-auto">
                <table className="text-xs">
                  <thead className="text-muted"><tr><th className="px-2 py-1 text-left">Extra over the package</th>{[0, 1, 2, 3, 4, 5].map((f) => <th key={f} className="px-2 py-1">{f === 0 ? "Ground" : `G+${f}`}</th>)}</tr></thead>
                  <tbody>
                    {list.filter((o) => cur(o).active).map((o) => {
                      const base = opts.find((x) => x.slotKey === "building" && x.key === defaultOf("building"));
                      return (
                        <tr key={o.key} className="border-t border-slate-100">
                          <td className="px-2 py-1 font-semibold">{cur(o).nameEn}</td>
                          {[0, 1, 2, 3, 4, 5].map((f) => {
                            const ex = Math.max(0, f - included);
                            const d = Math.round(termsCost(cur(o).terms, { panels: 0, kw: 0, extraFloors: ex }) - (base && base.key !== o.key ? termsCost(base.terms, { panels: 0, kw: 0, extraFloors: 0 }) : 0));
                            return <td key={f} className="num px-2 py-1 text-right">{d === 0 ? <span className="text-money-600">included</span> : `+${inr(d)}`}</td>;
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
      {!only && otherChoice.length > 0 && (
        <details className="card p-4">
          <summary className="cursor-pointer text-sm font-bold text-ink">Spec-only items (no question, no extra price): {otherChoice.map((s) => s.nameEn).join(", ")}</summary>
          <p className="mt-2 text-xs text-muted">These show the company / spec in the quote. Edit the names here; prices stay in the package.</p>
          <div className="mt-2 space-y-2">{otherChoice.map((s) => opts.filter((o) => o.slotKey === s.key && o.active).map((o) => <div key={`${s.key}${o.key}`}><div className="text-[11px] font-semibold text-muted">{slotName(s.key)}</div>{answerCard(o, s.key)}</div>))}</div>
        </details>
      )}
      {!only && <p className="text-xs text-muted">Need every field (rules, Bengali texts, 3D model)? <button type="button" className="font-semibold underline" onClick={() => onGo("options")}>Advanced: all options</button></p>}
    </div>
  );
}

// ------------------------------------------------------------------ kits

export function KitsAdmin({ onMsg, onGo }: { onMsg: Msg; onGo: (tab: "structures") => void }) {
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [designs, setDesigns] = useState<Design[]>([]);
  const [edit, setEdit] = useState<Record<string, Pkg>>({});
  const load = async () => {
    const [p, o, s, r] = await Promise.all([api("packages"), api("options"), api("slots"), api("rules")]);
    setPkgs(p.items); setOpts(o.items); setSlots(s.items); setDesigns((r.items as Design[]).filter((d) => d.type === "STRUCTURE_DESIGN"));
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const kits = pkgs.filter((p) => p.type === "FIXED_KIT").sort((a, b) => a.sort - b.sort || a.basePrice - b.basePrice);
  const std = pkgs.filter((p) => p.type === "CONFIGURABLE").sort((a, b) => a.kwTier - b.kwTier)[0];
  const cur = (k: Pkg) => edit[k.key] ?? k;
  const setK = (k: Pkg, patch: Partial<Pkg>) => setEdit((e) => ({ ...e, [k.key]: { ...cur(k), ...patch } }));
  const kitItems = (slot: string) => opts.filter((o) => o.slotKey === slot && JSON.stringify(o.rules ?? "").includes("FIXED_KIT"));

  const save = async (k: Pkg) => {
    try {
      const r = await post("packages", clean(cur(k)));
      onMsg(r.warning ? { ok: false, text: `Saved, but: ${r.warning}` } : { ok: true, text: `Saved ${cur(k).nameEn}` });
      setEdit((e) => { const n = { ...e }; delete n[k.key]; return n; });
      await load();
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  /** The kit's ON/OFF switch: saved at once (only "offered" changes; other edits not yet saved stay as they are). */
  const toggle = async (k: Pkg, on: boolean) => {
    try {
      await post("packages", clean({ ...k, active: on }));
      setEdit((e) => (e[k.key] ? { ...e, [k.key]: { ...e[k.key], active: on } } : e));
      onMsg({ ok: true, text: on ? `${k.nameEn} is ON — customers can pick it` : `${k.nameEn} is OFF — hidden from customers` });
      await load();
    } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  const addKit = async () => {
    const name = prompt("Kit name (English), e.g. \"Reliance DCR kit 5.4 kWp (9 × 600 Wp)\"");
    if (!name?.trim()) return;
    const from = kits[0] ?? std;
    if (!from) return;
    let key = `kit-${slug(name).replace(/_/g, "-")}`.slice(0, 60);
    while (pkgs.some((p) => p.key === key)) key = `${key}-2`;
    const row = { ...clean(from), key, type: "FIXED_KIT", nameEn: name.trim(), nameBn: name.trim(), extraPanelRate: 0, lockedSlots: kits[0]?.lockedSlots ?? ["panels", "inverter", "acdb_dcdb"], sort: (kits.at(-1)?.sort ?? 0) + 1, active: true };
    try { await post("packages", row); onMsg({ ok: true, text: `Added ${name} — set its price, panels and items, then Save` }); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  /** A kit item (panel / inverter) is a normal option that is shown only inside kits. Cloned from an existing kit item. */
  const addItem = async (slot: "panels" | "inverter") => {
    const tmpl = kitItems(slot)[0];
    if (!tmpl) { onMsg({ ok: false, text: `No kit ${slot} item to copy from — add one in Advanced: all options` }); return; }
    const name = prompt(slot === "panels" ? "Kit panel name, e.g. \"Reliance DCR 600 Wp (kit)\"" : "Kit inverter name, e.g. \"Reliance kit inverter 5 kW\"");
    if (!name?.trim()) return;
    const val = prompt(slot === "panels" ? "Watt-peak (Wp) of one panel" : "Inverter AC kW", slot === "panels" ? "600" : "5");
    if (!val || !(Number(val) > 0)) return;
    const spec = { ...tmpl.spec, ...(slot === "panels" ? { wp: Number(val) } : { acKw: Number(val) }) };
    const row = { ...clean(tmpl), key: `kit-${slug(name).replace(/_/g, "-")}`.slice(0, 60), nameEn: name.trim(), nameBn: name.trim(), spec, terms: [], equipmentId: null, modelUrl: null, imageUrl: null };
    try { await post("options", row); onMsg({ ok: true, text: `Added kit ${slot === "panels" ? "panel" : "inverter"} ${name}` }); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  const addDesign = async (k: Pkg) => {
    const opt = k.defaults.structure ?? "lowrise";
    const general = designs.filter((d) => d.data.optionKey === opt && !d.data.kitKey && d.data.minPanels <= k.baselinePanelCount && d.data.maxPanels >= k.baselinePanelCount).sort((a, b) => a.sort - b.sort)[0];
    const key = `${k.key}-${opt}`.slice(0, 64);
    const data = { optionKey: opt, minPanels: 1, maxPanels: k.baselinePanelCount, tiers: general?.data.tiers ?? 1, cost: general?.data.cost ?? 0, kitKey: k.key, name: { en: `${k.nameEn} — structure`, bn: `${k.nameBn} — স্ট্রাকচার` } };
    try { await post("rules", { type: "STRUCTURE_DESIGN", key, sort: -10, active: true, data }); onMsg({ ok: true, text: `Kit structure design "${key}" made — upload its .glb in Structure designs` }); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  };
  const nameOf = (slot: string, key?: string) => opts.find((o) => o.slotKey === slot && o.key === key)?.nameEn ?? key ?? "—";

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-2 p-4 text-sm text-muted">
        <span className="min-w-0 flex-1">Ready kits (Reliance …): one fixed price with fixed items. The customer can switch between our standard package and each kit
          and sees each price; inside a kit the <b>locked</b> items cannot be changed, every other question (roof, structure, walkway …) still applies.</span>
        <button type="button" className="btn btn-primary px-3 py-2 text-xs" onClick={() => void addKit()}>+ Add kit</button>
        <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => void addItem("panels")}>+ Kit panel</button>
        <button type="button" className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200" onClick={() => void addItem("inverter")}>+ Kit inverter</button>
      </div>
      {kits.length === 0 && <p className="card p-4 text-sm text-muted">No kits yet.</p>}
      {kits.map((k, idx) => {
        const v = cur(k);
        const dirty = !!edit[k.key];
        const own = designs.filter((d) => d.data.kitKey === k.key);
        const field = (label: string, f: keyof Pkg, w = "w-28") => (
          <label className="flex flex-col text-[11px] text-muted">{label}
            <input value={String(v[f] ?? "")} inputMode="numeric" onChange={(e) => setK(k, { [f]: num(e.target.value) } as Partial<Pkg>)} className={`num h-8 ${w} rounded-lg px-2 text-right text-sm text-ink ring-1 ring-slate-200`} />
          </label>
        );
        return (
          <section key={k.key} className={`card space-y-3 p-4 ${v.active ? "" : "opacity-60"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-energy-50 px-2 py-0.5 text-xs font-bold text-energy-700">Kit {idx + 1}</span>
              <input aria-label="Kit name" value={v.nameEn} onChange={(e) => setK(k, { nameEn: e.target.value })} className="h-9 min-w-[16rem] flex-1 rounded-lg px-2 text-sm font-semibold ring-1 ring-slate-200" />
              <input aria-label="কিটের নাম" value={v.nameBn} onChange={(e) => setK(k, { nameBn: e.target.value })} className="h-9 min-w-[12rem] flex-1 rounded-lg px-2 text-sm ring-1 ring-slate-200" />
              <KitSwitch on={k.active} name={v.nameEn} onChange={(on) => void toggle(k, on)} />
              <label className="flex items-center gap-1 text-xs text-muted">PVERP kit ID
                <input aria-label={`PVERP product ID of ${v.nameEn}`} maxLength={64} placeholder="item code" value={(Array.isArray(v.erpMaterials) ? (v.erpMaterials as { code: string }[])[0]?.code : "") ?? ""}
                  onChange={(e) => { const code = e.target.value.trim(); const rest = Array.isArray(v.erpMaterials) ? (v.erpMaterials as { code: string; name: string; qty: number; per: string }[]).slice(1) : []; setK(k, { erpMaterials: code ? [{ code, name: v.nameEn, qty: 1, per: "UNIT" }, ...rest] : rest.length ? rest : null } as Partial<Pkg>); }}
                  className="h-8 w-32 rounded-lg px-2 font-mono text-xs ring-1 ring-slate-200" />
              </label>
              {dirty && <button type="button" className="btn btn-primary px-3 py-1.5 text-xs" onClick={() => void save(k)}>Save</button>}
            </div>
            <div className="flex flex-wrap gap-3">
              {field("Kit price ₹", "basePrice")}{field("kW (shown)", "kwTier", "w-16")}{field("Panels in kit", "baselinePanelCount", "w-16")}{field("Floors incl. (G+)", "includedFloors", "w-16")}{field("Sort", "sort", "w-14")}
              <label className="flex flex-col text-[11px] text-muted">Panel
                <select value={v.defaults.panels ?? ""} onChange={(e) => setK(k, { defaults: { ...v.defaults, panels: e.target.value } })} className="h-8 max-w-[16rem] rounded-lg bg-white px-1 text-sm text-ink ring-1 ring-slate-200">
                  {[...new Set([v.defaults.panels, ...kitItems("panels").map((o) => o.key)])].filter(Boolean).map((key) => <option key={key} value={key}>{nameOf("panels", key)}</option>)}
                </select>
              </label>
              <label className="flex flex-col text-[11px] text-muted">Inverter
                <select value={v.defaults.inverter ?? ""} onChange={(e) => setK(k, { defaults: { ...v.defaults, inverter: e.target.value } })} className="h-8 max-w-[16rem] rounded-lg bg-white px-1 text-sm text-ink ring-1 ring-slate-200">
                  {[...new Set([v.defaults.inverter, ...kitItems("inverter").map((o) => o.key)])].filter(Boolean).map((key) => <option key={key} value={key}>{nameOf("inverter", key)}</option>)}
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-muted">🔒 Customer cannot change:</span>
              {slots.filter((s) => s.active && s.kind !== "INFO").map((s) => (
                <label key={s.key} className={`flex items-center gap-1 rounded-full px-2 py-1 ring-1 ${v.lockedSlots.includes(s.key) ? "bg-ink text-white ring-ink" : "bg-white ring-slate-200"}`}>
                  <input type="checkbox" className="sr-only" checked={v.lockedSlots.includes(s.key)} onChange={(e) => setK(k, { lockedSlots: e.target.checked ? [...v.lockedSlots, s.key] : v.lockedSlots.filter((x) => x !== s.key) })} />
                  {v.lockedSlots.includes(s.key) ? "🔒 " : ""}{s.nameEn}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-muted">Kit's own structure / 3D model:</span>
              {own.length ? own.map((d) => <span key={d.key} className="rounded-md bg-slate-100 px-2 py-0.5">{d.data.name.en} ({d.data.minPanels}–{d.data.maxPanels}p)</span>) : <span className="text-muted">none — the standard designs are used</span>}
              <button type="button" className="font-semibold text-energy-600 underline" onClick={() => (own.length ? onGo("structures") : void addDesign(k))}>{own.length ? "Upload / change .glb →" : "+ Make a kit structure design (then upload its .glb)"}</button>
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** A clear ON / OFF switch for one kit (on = offered to customers). */
function KitSwitch({ on, name, onChange }: { on: boolean; name: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={`Offer ${name} to customers`} onClick={() => onChange(!on)}
      title={on ? "Shown to customers — press to hide this kit" : "Hidden from customers — press to offer this kit"}
      className={`inline-flex items-center gap-2 rounded-full py-1 pl-1 pr-3 text-xs font-semibold ring-1 transition-colors ${on ? "bg-money-50 text-money-600 ring-money-500/40" : "bg-slate-100 text-slate-600 ring-slate-300"}`}>
      <span className={`relative h-5 w-9 rounded-full transition-colors ${on ? "bg-money-500" : "bg-slate-300"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-[left] ${on ? "left-[18px]" : "left-0.5"}`} />
      </span>
      {on ? "ON · offered" : "OFF · hidden"}
    </button>
  );
}
