"use client";
// Admin: set the prices the way a customer builds a quote — one question per screen, in the customer's order.
// First the one standard kit, then the panel prices per watt-peak, the cost of each extra panel, the inverters,
// and then every customer question with what each answer adds. Saves through the same validated admin API.
import { useEffect, useMemo, useState } from "react";
import { inr } from "../engine/format";
import { t } from "../i18n";
import { QuestionPrices, api, clean, num, post, type Msg, type Opt, type Pkg, type Slot } from "./AdminPricing";

type Go = (tab: "structures" | "library" | "options") => void;
type Brand = { key: string; name: string };
const STEPS = [
  { id: "kit", en: "Your standard kit", bn: "আপনার স্ট্যান্ডার্ড কিট", help: "The one system every price starts from: its size, its price and what the price already includes (free)." },
  { id: "panels", en: "Which panel? Price per watt-peak", bn: "কোন প্যানেল? প্রতি ওয়াট-পিক দাম", help: "The price of each panel you sell, per Wp. Another panel than the kit's own adds or takes off the difference." },
  { id: "extra", en: "One panel more or less", bn: "একটা প্যানেল বাড়লে বা কমলে", help: "The panel's own price is added by itself. Enter what else one more panel costs: cable and installation." },
  { id: "inverter", en: "Which inverter?", bn: "কোন ইনভার্টার?", help: "The price of each inverter. A bigger or different inverter than the kit's own adds the difference." },
  { id: "building", q: "rq.building", help: "Floors included in the kit price, and what each floor above adds." },
  { id: "structure", q: "rq.structure", help: "What each structure costs." },
  { id: "walkway", q: "rq.walkway", help: "Walkway on sheet roofs." },
  { id: "hardware", q: "rq.hardware", help: "Nuts, bolts and hardware." },
  { id: "la", q: "rq.la", help: "Lightning arrester and its extender." },
  { id: "earthing", q: "rq.earthing", help: "Earthing: the included one and the extras." },
] as const;
const rateOf = (o?: Opt) => Number(o?.terms.find((x) => x.type === "DELTA_VS_BASELINE_SKU")?.rate ?? 0);
const signed = (n: number) => (n === 0 ? "same" : `${n > 0 ? "+" : "−"}${inr(Math.abs(Math.round(n)))}`);

export function PriceWizard({ onMsg, onGo }: { onMsg: Msg; onGo: Go }) {
  const [i, setI] = useState(0);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [kitKey, setKitKey] = useState<string | null>(null);
  const [kitEdit, setKitEdit] = useState<Pkg | null>(null);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [brand, setBrand] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const [o, p, s, b, st] = await Promise.all([api("options"), api("packages"), api("slots"), api("brands"), api("settings")]);
    setOpts(o.items); setPkgs(p.items); setSlots(s.items); setBrands(b.items); setSettings(st);
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const eng = (settings?.engine ?? {}) as Record<string, unknown>;
  const anchor = typeof eng.sizeAnchor === "string" ? eng.sizeAnchor : "";
  const tiers = useMemo(() => pkgs.filter((p) => p.type === "CONFIGURABLE" && p.active).sort((a, b) => a.kwTier - b.kwTier), [pkgs]);
  const saved = tiers.find((p) => p.key === (kitKey ?? anchor)) ?? tiers.find((p) => p.kwTier === 2) ?? tiers[0];
  const kit = kitEdit && saved && kitEdit.key === saved.key ? kitEdit : saved;
  const setKit = (patch: Partial<Pkg>) => saved && setKitEdit({ ...(kit ?? saved), ...patch });
  const of = (slot: string) => opts.filter((o) => o.slotKey === slot && !JSON.stringify(o.rules ?? "").includes("FIXED_KIT"));
  const kitPanel = opts.find((o) => o.slotKey === "panels" && o.key === kit?.defaults.panels);
  const kitInv = opts.find((o) => o.slotKey === "inverter" && o.key === kit?.defaults.inverter);
  const wp = (o?: Opt) => Number(o?.spec?.wp ?? 0);
  const brandName = (k: unknown) => brands.find((b) => b.key === k)?.name ?? (k ? String(k) : "Other");
  const step = STEPS[i];

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try { await fn(); onMsg({ ok: true, text: ok }); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const saveKit = () => kit && run(async () => { await post("packages", clean(kit)); setKitEdit(null); }, `Saved the standard kit: ${kit.nameEn}`);
  const saveRate = (o: Opt, rate: number) => run(async () => {
    const spec = { ...o.spec }; delete spec.pricePlaceholder;
    const has = o.terms.some((x) => x.type === "DELTA_VS_BASELINE_SKU");
    const terms = has ? o.terms.map((x) => (x.type === "DELTA_VS_BASELINE_SKU" ? { ...x, rate } : x)) : [...o.terms, { type: "DELTA_VS_BASELINE_SKU", rate }];
    await post("options", { ...clean(o), spec, terms });
    setRates((r) => { const n = { ...r }; delete n[`${o.slotKey}|${o.key}`]; return n; });
  }, `Saved ${o.nameEn}`);
  const saveSizing = (useKit: boolean, rate: number) => kit && settings && run(async () => {
    await post("packages", { ...clean(saved!), extraPanelRate: Math.max(0, Math.round(rate)) });
    const engine: Record<string, unknown> = { ...eng, sizePricing: "WP" };
    if (useKit) engine.sizeAnchor = saved!.key; else delete engine.sizeAnchor;
    await post("settings", { ...settings, engine });
    setExtra(null);
  }, useKit ? "Saved — every size is now worked out from this kit" : "Saved — sizes follow the package price list");

  if (!kit || !settings) return <div className="card p-6 text-sm text-muted">Loading…</div>;
  const unit = rateOf(kitPanel), perPanel = unit + (extra !== null ? num(extra) : kit.extraPanelRate);
  const priceAt = (n: number) => Math.max(0, kit.basePrice + (n - kit.baselinePanelCount) * perPanel);

  /** Customer-style list: brand chips, then one card per model with its price box. */
  const priced = (slot: "panels" | "inverter") => {
    const all = of(slot).filter((o) => o.active).sort((a, b) => (slot === "panels" ? wp(a) - wp(b) : Number(a.spec?.acKw ?? 0) - Number(b.spec?.acKw ?? 0)));
    const base = slot === "panels" ? kitPanel : kitInv;
    const bks = [...new Set(all.map((o) => String(o.brandKey ?? "")))];
    const curB = brand[slot] ?? String(base?.brandKey ?? bks[0] ?? "");
    const noPrice = all.filter((o) => !rateOf(o)).length;
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted">In the kit: <b className="text-ink">{base?.nameEn ?? "—"}</b>{base ? (slot === "panels" ? ` · ₹${(rateOf(base) / (wp(base) || 1)).toFixed(2)}/Wp · ${inr(rateOf(base))} a panel` : ` · ${inr(rateOf(base))}`) : ""}.
          {noPrice > 0 && <span className="ml-1 font-semibold text-sun-600">⚠ {noPrice} without a price</span>}</p>
        <div className="flex flex-wrap gap-2">
          {bks.map((b) => <button key={b} type="button" onClick={() => setBrand({ ...brand, [slot]: b })} className={`rounded-full px-3 py-1.5 text-sm font-semibold ring-1 ${b === curB ? "bg-ink text-white ring-ink" : "bg-white ring-slate-200"}`}>{brandName(b)}{all.some((o) => String(o.brandKey ?? "") === b && !rateOf(o)) ? " ⚠" : ""}</button>)}
        </div>
        {all.filter((o) => String(o.brandKey ?? "") === curB).map((o) => {
          const k = `${o.slotKey}|${o.key}`, w = wp(o), cur = rateOf(o);
          const typed = rates[k];
          const now = typed === undefined ? cur : Math.round(slot === "panels" ? num(typed) * w : num(typed));
          const diff = slot === "panels" ? (now / (w || 1) - rateOf(base) / (wp(base) || 1)) * kit.baselinePanelCount * wp(base) : now - rateOf(base);
          return (
            <div key={o.key} className={`flex flex-wrap items-center gap-3 rounded-2xl p-3 ring-1 ${o.key === base?.key ? "bg-brand-50 ring-brand-500/40" : "bg-white ring-slate-200"}`}>
              <div className="min-w-[14rem] flex-1">
                <div className="font-semibold text-ink">{o.nameEn}</div>
                <div className="text-xs text-muted">{slot === "panels" ? `${w} Wp` : `${Number(o.spec?.acKw ?? 0)} kW`}{o.key === base?.key ? " · in the kit (included)" : ""}</div>
              </div>
              <label className="flex items-center gap-1 text-sm">₹
                <input aria-label={`Price of ${o.nameEn}`} inputMode="decimal" value={typed ?? (slot === "panels" ? (cur / (w || 1)).toFixed(2) : String(cur))} onChange={(e) => setRates({ ...rates, [k]: e.target.value.replace(/[^0-9.]/g, "") })}
                  className={`num h-10 w-28 rounded-xl px-2 text-right text-base ring-1 ${now ? "ring-slate-200" : "ring-sun-500"}`} />
                <span className="text-xs text-muted">{slot === "panels" ? "per Wp" : "each"}</span>
              </label>
              <div className="w-44 text-right text-xs">
                {slot === "panels" && <div className="num text-muted">{inr(now)} a panel</div>}
                <div className={`num font-bold ${now ? (diff > 0 ? "text-alert-600" : "text-money-600") : "text-sun-600"}`}>{!now ? "enter price" : o.key === base?.key ? "included" : `${signed(diff)}${slot === "panels" ? " on the kit" : ""}`}</div>
              </div>
              {typed !== undefined && <button type="button" disabled={busy} className="btn btn-primary px-3 py-2 text-xs" onClick={() => void saveRate(o, now)}>Save</button>}
            </div>
          );
        })}
        <p className="text-xs text-muted">Missing a model, or want to hide one? <button type="button" className="font-semibold text-energy-600 underline" onClick={() => onGo("library")}>Panels &amp; inverters (Library)</button></p>
      </div>
    );
  };

  const sel = (label: string, value: string, list: Opt[], on: (v: string) => void) => (
    <label className="flex min-w-[14rem] flex-1 flex-col text-xs font-semibold text-muted">{label}
      <select value={value} onChange={(e) => on(e.target.value)} className="mt-1 h-10 rounded-xl bg-white px-2 text-sm font-normal text-ink ring-1 ring-slate-200">
        {!list.some((o) => o.key === value) && <option value={value}>{value || "—"}</option>}
        {list.map((o) => <option key={o.key} value={o.key}>{o.nameEn}</option>)}
      </select>
    </label>
  );
  const numBox = (label: string, f: "basePrice" | "kwTier" | "baselinePanelCount" | "includedFloors", w = "w-28") => (
    <label className="flex flex-col text-xs font-semibold text-muted">{label}
      <input aria-label={label} inputMode="decimal" value={String(kit[f] ?? "")} onChange={(e) => setKit({ [f]: num(e.target.value) } as Partial<Pkg>)} className={`num mt-1 h-10 ${w} rounded-xl px-2 text-right text-base font-normal text-ink ring-1 ring-slate-200`} />
    </label>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <div className="card p-4">
        <div className="flex items-center justify-between text-sm font-bold text-ink"><span>Set your prices, one question at a time — the same order your customer sees</span><span className="num text-xs text-muted">{i + 1}/{STEPS.length}</span></div>
        <div className="mt-2 flex gap-1">{STEPS.map((s, n) => <button key={s.id} type="button" aria-label={`Step ${n + 1}`} onClick={() => setI(n)} className={`h-2 flex-1 rounded-full ${n < i ? "bg-money-500" : n === i ? "bg-brand-500" : "bg-slate-200"}`} />)}</div>
      </div>
      <section className="rounded-3xl bg-white p-5 ring-2 ring-brand-600">
        <span className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-600">Question {i + 1} of {STEPS.length}</span>
        <h2 className="mt-2 text-xl font-bold text-ink">{"q" in step ? t("en", step.q) : step.en}</h2>
        <p className="text-sm text-muted">{"q" in step ? t("bn", step.q) : step.bn}</p>
        <p className="mb-4 mt-1 text-sm text-muted">{step.help}</p>

        {step.id === "kit" && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {tiers.map((p) => <button key={p.key} type="button" onClick={() => { setKitKey(p.key); setKitEdit(null); }} className={`rounded-2xl px-4 py-2 text-left ring-1 ${p.key === kit.key ? "bg-brand-50 ring-2 ring-brand-600" : "bg-white ring-slate-200"}`}>
                <div className="text-sm font-bold text-ink">{p.kwTier} kW{p.key === anchor ? " ★" : ""}</div><div className="num text-xs text-muted">{inr(p.basePrice)}</div></button>)}
            </div>
            <div className="flex flex-wrap gap-3">
              {numBox("Kit price ₹ (with GST)", "basePrice", "w-36")}{numBox("Size kW", "kwTier", "w-20")}{numBox("Panels in the kit", "baselinePanelCount", "w-24")}
              <label className="flex flex-col text-xs font-semibold text-muted">Building height included
                <select value={kit.includedFloors} onChange={(e) => setKit({ includedFloors: Number(e.target.value) })} className="mt-1 h-10 rounded-xl bg-white px-2 text-sm font-normal text-ink ring-1 ring-slate-200">{[0, 1, 2, 3, 4].map((f) => <option key={f} value={f}>{f === 0 ? "Ground only" : `up to G+${f}`}</option>)}</select>
              </label>
            </div>
            <div className="flex flex-wrap gap-3">
              {sel("Panel in the kit", kit.defaults.panels ?? "", of("panels").filter((o) => o.active), (v) => setKit({ defaults: { ...kit.defaults, panels: v } }))}
              {sel("Inverter in the kit", kit.defaults.inverter ?? "", of("inverter").filter((o) => o.active), (v) => setKit({ defaults: { ...kit.defaults, inverter: v } }))}
            </div>
            <p className="num text-sm text-ink">{kit.baselinePanelCount} × {wp(kitPanel)} Wp = <b>{((kit.baselinePanelCount * wp(kitPanel)) / 1000).toFixed(2)} kWp</b></p>
            <div>
              <h3 className="text-sm font-bold text-ink">Free in this price (already included)</h3>
              <div className="mt-2 flex flex-wrap gap-3">
                {slots.filter((s) => s.active && s.kind === "CHOICE" && s.key !== "building" && of(s.key).length > 0).sort((a, b) => a.sort - b.sort).map((s) => <div key={s.key} className="min-w-[14rem] flex-1">{sel(s.nameEn, kit.defaults[s.key] ?? "", of(s.key).filter((o) => o.active), (v) => setKit({ defaults: { ...kit.defaults, [s.key]: v } }))}</div>)}
              </div>
            </div>
            <button type="button" disabled={busy || !kitEdit} className="btn btn-primary px-5 py-2.5 text-sm disabled:opacity-40" onClick={() => void saveKit()}>Save this kit</button>
          </div>
        )}

        {step.id === "panels" && priced("panels")}
        {step.id === "inverter" && priced("inverter")}

        {step.id === "extra" && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-slate-50 p-4 text-sm">
              <div className="flex flex-wrap items-center gap-2"><span className="w-64">Panel itself ({kitPanel?.nameEn ?? "—"})</span><b className="num">{inr(unit)}</b><span className="text-xs text-muted">worked out from its ₹ per Wp</span>{!unit && <span className="text-xs font-semibold text-sun-600">⚠ set the kit panel&apos;s price in the question before</span>}</div>
              <label className="mt-2 flex flex-wrap items-center gap-2"><span className="w-64">+ Cable and installation for one more panel ₹</span>
                <input aria-label="Cable and installation per extra panel" inputMode="numeric" value={extra ?? String(kit.extraPanelRate)} onChange={(e) => setExtra(e.target.value.replace(/[^0-9]/g, ""))} className="num h-10 w-28 rounded-xl px-2 text-right text-base ring-1 ring-slate-200" /></label>
              <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2"><span className="w-64 font-bold">= One panel more or less</span><b className="num text-lg">{inr(perPanel)}</b></div>
            </div>
            <div className="overflow-x-auto"><table className="text-sm"><tbody>
              <tr className="text-xs text-muted">{[-2, -1, 0, 1, 2, 3, 4, 6, 8].map((d) => <td key={d} className="px-2 py-1 text-right">{kit.baselinePanelCount + d} panels<br />{(((kit.baselinePanelCount + d) * wp(kitPanel)) / 1000).toFixed(2)} kWp</td>)}</tr>
              <tr>{[-2, -1, 0, 1, 2, 3, 4, 6, 8].map((d) => <td key={d} className={`num px-2 py-1 text-right font-bold ${d === 0 ? "text-brand-600" : "text-ink"}`}>{kit.baselinePanelCount + d > 0 ? inr(priceAt(kit.baselinePanelCount + d)) : "—"}</td>)}</tr>
            </tbody></table></div>
            <p className="text-xs text-muted">A bigger inverter, a bigger structure and the other answers are added on top by the questions that follow. {anchor === kit.key ? <b className="text-money-600">Every size is worked out from this kit now.</b> : anchor ? <b>Sizes are worked out from another kit now ({anchor}).</b> : <b>Now: sizes follow the line through your package price list ({tiers.length} packages); the amount above is not used until you choose the first button.</b>}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || !unit} className="btn btn-primary px-5 py-2.5 text-sm disabled:opacity-40" onClick={() => { if (confirm(`Work out every size from the ${kit.kwTier} kW kit (${inr(kit.basePrice)}), ${inr(perPanel)} for each panel more or less? New quotes use this at once.`)) void saveSizing(true, num(extra ?? String(kit.extraPanelRate))); }}>Save — work out every size from this kit</button>
              {anchor && <button type="button" disabled={busy} className="btn bg-white px-4 py-2.5 text-sm ring-1 ring-slate-200" onClick={() => void saveSizing(false, num(extra ?? String(kit.extraPanelRate)))}>Go back to the package price list</button>}
            </div>
          </div>
        )}

        {!["kit", "panels", "extra", "inverter"].includes(step.id) && <QuestionPrices key={step.id} only={step.id} onMsg={onMsg} onGo={onGo} />}

        <div className="mt-5 flex gap-2">
          <button type="button" disabled={i === 0} className="btn bg-white px-4 py-3 text-sm ring-1 ring-slate-200 disabled:opacity-40" onClick={() => setI(i - 1)}>← Back</button>
          <button type="button" disabled={i === STEPS.length - 1} className="btn btn-primary flex-1 px-4 py-3 text-sm disabled:opacity-40" onClick={() => { setI(i + 1); window.scrollTo({ top: 0 }); }}>{i === STEPS.length - 1 ? "All questions done" : "Next question →"}</button>
        </div>
      </section>
    </div>
  );
}
