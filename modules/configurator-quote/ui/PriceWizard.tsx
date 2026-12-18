"use client";
// Admin: set the prices the way a customer builds a quote. Pick a package, then one question per screen in the
// customer's order; every answer shows what the customer would pay extra on that package (worked out by the same
// engine) and a box to type the amount directly. Saves through the validated admin API.
import { useEffect, useMemo, useState } from "react";
import { BATTERY_SLOT, isAwaitingPrice, isBatteryOption, isHybridInverter } from "../engine/battery";
import { inr } from "../engine/format";
import { packageKwp, packageProblems, price } from "../engine/pricing";
import type { Catalog, RoofType, Selection } from "../engine/types";
import { t } from "../i18n";
import { QuestionPrices, api, clean, num, post, type Msg, type Opt, type Pkg, type Slot } from "./AdminPricing";

type Go = (tab: "structures" | "library" | "options") => void;
type Brand = { key: string; name: string };
const STEPS = [
  { id: "kit", en: "This package", bn: "এই প্যাকেজ", help: "Its price and everything the price already includes (free for the customer)." },
  { id: "count", en: "Fewer or more panels?", bn: "প্যানেল কম বা বেশি?", help: "How far the customer may go inside this package, and what one more panel costs. Outside these limits the customer is told to take the next package." },
  { id: "panels", en: "Which panel?", bn: "কোন প্যানেল?", help: "Type each panel's price per Wp. The number of panels follows by itself for the same watt-peak; you see what the customer pays more or less." },
  { id: "inverter", en: "Which inverter?", bn: "কোন ইনভার্টার?", help: "Type each inverter's price. Another inverter than the package's own adds the difference. Hybrid inverters (🔋) take a battery; a new one is not offered to customers until you save its price." },
  { id: "battery", en: "Battery backup?", bn: "ব্যাটারি ব্যাকআপ?", help: "Type each battery's price with its rack, DC breaker and cable — the same on every package. A battery is not offered to customers until you save its price. Choosing a battery moves the customer to a hybrid inverter; the difference is added too." },
  { id: "building", q: "rq.building", help: "For each height, type what the customer pays extra on this package. The amount covers lifting, labour and all accessories for that height." },
  { id: "structure", q: "rq.structure", help: "Type what the customer pays extra for each structure on this package." },
  { id: "walkway", q: "rq.walkway", help: "Sheet roofs only. Type what each walkway adds on this package." },
  { id: "hardware", q: "rq.hardware", help: "Type what each choice adds on this package." },
  { id: "la", q: "rq.la", help: "Type what each lightning arrester adds on this package." },
  { id: "earthing", q: "rq.earthing", help: "Type what each earthing adds on this package." },
  { id: "test", en: "Test run: what does the customer pay?", bn: "টেস্ট রান: কাস্টমার কত দেবে?", help: "Choose like a customer and see the price, line by line. Nothing is saved here." },
] as const;
const DIRECT = ["structure", "walkway", "hardware", "la", "earthing"];
const rateOf = (o?: { terms: { type: string; rate: number }[] }) => Number(o?.terms.find((x) => x.type === "DELTA_VS_BASELINE_SKU")?.rate ?? 0);
const signed = (n: number) => (n === 0 ? "no extra" : `${n > 0 ? "+" : "−"}${inr(Math.abs(Math.round(n)))}`);
const MODE: Record<string, string> = { WP: "by watt-peak, on the line through all package prices", PANEL: "package + a fixed amount per panel (old rule)", PACKAGE: "package rules (this screen)" };

export function PriceWizard({ onMsg, onGo }: { onMsg: Msg; onGo: Go }) {
  const [i, setI] = useState(0);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null);
  const [kitKey, setKitKey] = useState<string | null>(null);
  const [kitEdit, setKitEdit] = useState<Pkg | null>(null);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState<Record<string, string>>({});
  const [brand, setBrand] = useState<Record<string, string>>({});
  const [lim, setLim] = useState<{ less?: string; more?: string; rate?: string }>({});
  const [floorsTyped, setFloorsTyped] = useState<Record<string, string>>({});
  // the model the admin clicked on the panel / inverter question, to see it as the customer would (per package)
  const [pick, setPick] = useState<Record<string, string>>({});
  const [sim, setSim] = useState<{ panel?: string; count?: number | null; inverter?: string; floors?: number; roof?: RoofType; choices: Record<string, string> }>({ choices: {} });
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const [o, p, s, b, st, c] = await Promise.all([api("options"), api("packages"), api("slots"), api("brands"), api("settings"), api("catalog")]);
    setOpts(o.items); setPkgs(p.items); setSlots(s.items); setBrands(b.items); setSettings(st); setCat((c as { catalog: Catalog }).catalog);
  };
  useEffect(() => { void load().catch((e) => onMsg({ ok: false, text: (e as Error).message })); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const eng = (settings?.engine ?? {}) as Record<string, unknown>;
  const mode = String(eng.sizePricing ?? "WP");
  const floorExtra = (eng.floorExtra ?? {}) as Record<string, Record<string, number>>;
  const limits = (eng.panelLimits ?? {}) as Record<string, { less: number; more: number }>;
  const tiers = useMemo(() => pkgs.filter((p) => p.type === "CONFIGURABLE" && p.active).sort((a, b) => a.kwTier - b.kwTier), [pkgs]);
  const saved = tiers.find((p) => p.key === kitKey) ?? tiers.find((p) => p.kwTier === 3) ?? tiers[0];
  const kit = kitEdit && saved && kitEdit.key === saved.key ? kitEdit : saved;
  const setKit = (patch: Partial<Pkg>) => saved && setKitEdit({ ...(kit ?? saved), ...patch });
  const of = (slot: string) => opts.filter((o) => o.slotKey === slot && !JSON.stringify(o.rules ?? "").includes("FIXED_KIT"));
  const wp = (o?: Opt) => Number(o?.spec?.wp ?? 0);
  const brandName = (k: unknown) => brands.find((b) => b.key === k)?.name ?? (k ? String(k) : "Other");
  const step = STEPS[i];
  const less = Math.max(0, Math.round(num(lim.less ?? String(limits[saved?.key ?? ""]?.less ?? 1))));
  const more = Math.max(0, Math.round(num(lim.more ?? String(limits[saved?.key ?? ""]?.more ?? 1))));
  const rate = Math.max(0, Math.round(num(lim.rate ?? String(saved?.extraPanelRate ?? 0))));

  /** The catalogue as it would be with what is typed on this screen, always under the package rules. */
  const draft = useMemo(() => {
    if (!cat || !saved) return null;
    const c: Catalog = structuredClone(cat);
    c.settings.sizePricing = "PACKAGE";
    c.settings.panelLimits = { ...(c.settings.panelLimits ?? {}), [saved.key]: { less, more } };
    const p = c.packages.find((x) => x.key === saved.key);
    if (p) p.extraPanelRate = rate;
    const typedFloors = Object.entries(floorsTyped).filter(([, v]) => v !== "");
    if (typedFloors.length) c.settings.floorExtra = { ...(c.settings.floorExtra ?? {}), [saved.key]: { ...(c.settings.floorExtra?.[saved.key] ?? {}), ...Object.fromEntries(typedFloors.map(([f, v]) => [f, Math.round(num(v))])) } };
    for (const [k, v] of Object.entries(rates)) {
      const [slotKey, key] = k.split("|");
      const o = c.options.find((x) => x.slotKey === slotKey && x.key === key);
      if (!o) continue;
      const r = Math.round(slotKey === "panels" ? num(v) * Number(o.spec?.wp ?? 0) : num(v));
      // a price typed here: show the option as it will be once saved (a priced option is offered)
      if (r > 0) delete o.spec.awaitingPrice;
      if (slotKey === BATTERY_SLOT) { o.terms = [{ ...(o.terms.find((x) => x.type === "FIXED") ?? { type: "FIXED" as const }), rate: r }, ...o.terms.filter((x) => x.type !== "FIXED")]; continue; }
      o.terms = o.terms.some((x) => x.type === "DELTA_VS_BASELINE_SKU") ? o.terms.map((x) => (x.type === "DELTA_VS_BASELINE_SKU" ? { ...x, rate: r } : x)) : [...o.terms, { type: "DELTA_VS_BASELINE_SKU", rate: r }];
    }
    return c;
  }, [cat, saved, less, more, rate, rates, floorsTyped]);
  const quote = (patch: Partial<Selection> = {}) => {
    if (!draft || !saved) return null;
    try { return price(draft, { requestedKw: saved.kwTier, choices: {}, floors: saved.includedFloors, roofType: "RCC" as RoofType, ...patch }); } catch { return null; }
  };
  const base = quote();

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try { await fn(); onMsg({ ok: true, text: ok }); await load(); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const saveKit = () => kit && run(async () => { await post("packages", clean(kit)); setKitEdit(null); }, `Saved the ${kit.kwTier} kW package`);
  const saveRate = (o: Opt, r: number) => run(async () => {
    const spec = { ...o.spec }; delete spec.pricePlaceholder;
    if (r > 0) delete spec.awaitingPrice; // the admin's price: from now on it is offered to customers
    const has = o.terms.some((x) => x.type === "DELTA_VS_BASELINE_SKU");
    await post("options", { ...clean(o), spec, terms: has ? o.terms.map((x) => (x.type === "DELTA_VS_BASELINE_SKU" ? { ...x, rate: r } : x)) : [...o.terms, { type: "DELTA_VS_BASELINE_SKU", rate: r }] });
    setRates((x) => { const n = { ...x }; delete n[`${o.slotKey}|${o.key}`]; return n; });
  }, `Saved ${o.nameEn}`);
  /** A battery's price (one FIXED amount for every package). 0 keeps it off the customer's page. */
  const saveBattery = (o: Opt, r: number) => run(async () => {
    const spec = { ...o.spec }; if (r > 0) delete spec.awaitingPrice;
    const has = o.terms.some((x) => x.type === "FIXED");
    await post("options", { ...clean(o), spec, terms: has ? o.terms.map((x) => (x.type === "FIXED" ? { ...x, rate: r } : x)) : [...o.terms, { type: "FIXED", rate: r }] });
    setRates((x) => { const n = { ...x }; delete n[`${o.slotKey}|${o.key}`]; return n; });
  }, r > 0 ? `Saved ${o.nameEn} — customers can now choose it` : `Saved ${o.nameEn} — not offered until it has a price`);
  const saveCount = (allPkgs: boolean) => saved && settings && run(async () => {
    const keys = allPkgs ? tiers : [saved];
    for (const p of keys) await post("packages", { ...clean(p), extraPanelRate: rate });
    const panelLimits = { ...limits }; for (const p of keys) panelLimits[p.key] = { less, more };
    const engine: Record<string, unknown> = { ...eng, sizePricing: "PACKAGE", panelLimits }; delete engine.sizeAnchor;
    await post("settings", { ...settings, engine });
    setLim({});
  }, allPkgs ? "Saved for every package — customers now stay inside their package" : `Saved for the ${saved.kwTier} kW package — customers now stay inside their package`);
  const saveFloors = (allPkgs: boolean) => saved && settings && run(async () => {
    const mine = Object.fromEntries(Object.entries(floorsTyped).filter(([, v]) => v !== "").map(([f, v]) => [f, Math.round(num(v))]));
    const next = { ...floorExtra };
    for (const p of allPkgs ? tiers : [saved]) next[p.key] = { ...(next[p.key] ?? {}), ...mine };
    await post("settings", { ...settings, engine: { ...eng, floorExtra: next } });
    setFloorsTyped({});
  }, allPkgs ? "Building height amounts saved for every package" : `Building height amounts saved for the ${saved.kwTier} kW package`);
  const clearFloors = () => saved && settings && run(async () => {
    const next = { ...floorExtra }; delete next[saved.key];
    await post("settings", { ...settings, engine: { ...eng, floorExtra: next } });
    setFloorsTyped({});
  }, "Your amounts removed — the per-floor rates apply again");
  /** amount = null removes the typed amount (the formula applies again). */
  const saveExtra = (o: Opt, amount: number | null, allPkgs: boolean) => saved && run(async () => {
    const by = { ...((o.spec?.extraByPkg as Record<string, number> | undefined) ?? {}) };
    for (const p of allPkgs ? tiers : [saved]) { if (amount === null) delete by[p.key]; else by[p.key] = Math.round(amount); }
    const spec: Record<string, unknown> = { ...o.spec, extraByPkg: by }; delete spec.pricePlaceholder;
    if (!Object.keys(by).length) delete spec.extraByPkg;
    await post("options", { ...clean(o), spec });
    setExtras((x) => { const n = { ...x }; delete n[`${o.slotKey}|${o.key}`]; return n; });
  }, amount === null ? `${o.nameEn}: your amount removed` : `${o.nameEn}: ${signed(amount)} ${allPkgs ? "on every package" : `on the ${saved.kwTier} kW package`}`);

  if (!kit || !saved || !settings || !cat || !base) return <div className="card p-6 text-sm text-muted">Loading…</div>;
  const kitPanel = opts.find((o) => o.slotKey === "panels" && o.key === kit.defaults.panels);
  const kitInv = opts.find((o) => o.slotKey === "inverter" && o.key === base.choices.inverter);

  /** Customer-style list: brand chips, then one card per model with its price box and what the customer pays. */
  const priced = (slot: "panels" | "inverter") => {
    const st = base.optionStatus[slot] ?? {};
    // options waiting for a price are hidden from customers, but this is where the admin prices them
    const all = of(slot).filter((o) => o.active && (isAwaitingPrice(o) || (st[o.key] !== "HIDDEN" && (slot === "panels" || st[o.key] !== "INCOMPATIBLE"))))
      .sort((a, b) => (slot === "panels" ? wp(a) - wp(b) : Number(a.spec?.acKw ?? 0) - Number(b.spec?.acKw ?? 0)));
    const own = slot === "panels" ? kitPanel : kitInv;
    const bks = [...new Set(all.map((o) => String(o.brandKey ?? "")))];
    const curB = brand[slot] ?? String(own?.brandKey ?? bks[0] ?? "");
    const pickKey = `${saved.key}|${slot}`;
    const picked = all.find((o) => o.key === pick[pickKey]) ?? own;
    const pr = picked ? quote({ choices: { [slot]: picked.key }, ...(slot === "inverter" ? { inverterMode: "MANUAL" as const } : {}) }) : null;
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted">In the package: <b className="text-ink">{own?.nameEn ?? "—"}</b>{slot === "panels" ? ` × ${base.panelCount} = ${base.dcKwp} kWp` : ""}</p>
        {picked && pr && (
          <div className="rounded-2xl bg-ink px-4 py-3 text-white" aria-live="polite">
            <div className="text-[11px] uppercase tracking-wide text-white/70">The customer picks (click a model below to try it)</div>
            <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">{picked.nameEn}{slot === "panels" ? ` × ${pr.panelCount} = ${pr.dcKwp} kWp` : ""}</span>
              <span className="num text-lg font-bold">{inr(pr.total)} <span className={`text-sm ${pr.total - base.total > 0 ? "text-sun-300" : "text-white/80"}`}>{picked.key === own?.key ? "(package price)" : `(${signed(pr.total - base.total)})`}</span></span>
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {bks.map((b) => <button key={b} type="button" onClick={() => setBrand({ ...brand, [slot]: b })} className={`rounded-full px-3 py-1.5 text-sm font-semibold ring-1 ${b === curB ? "bg-ink text-white ring-ink" : "bg-white ring-slate-200"}`}>{brandName(b)}{all.some((o) => String(o.brandKey ?? "") === b && !rateOf(o)) ? " ⚠" : ""}</button>)}
        </div>
        {all.filter((o) => String(o.brandKey ?? "") === curB).map((o) => {
          const k = `${o.slotKey}|${o.key}`, w = wp(o), cur = rateOf(o), typed = rates[k];
          const now = typed === undefined ? cur : Math.round(slot === "panels" ? num(typed) * w : num(typed));
          const r = quote({ choices: { [slot]: o.key }, ...(slot === "inverter" ? { inverterMode: "MANUAL" as const } : {}) });
          const diff = r ? r.total - base.total : 0;
          const isOwn = o.key === own?.key;
          const on = o.key === picked?.key;
          const waiting = isAwaitingPrice(o) && (typed === undefined || !now);
          return (
            <div key={o.key} role="button" tabIndex={0} aria-pressed={on} onClick={() => setPick({ ...pick, [pickKey]: o.key })} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setPick({ ...pick, [pickKey]: o.key }); } }}
              className={`flex cursor-pointer flex-wrap items-center gap-3 rounded-2xl p-3 transition ${on ? "bg-brand-50 ring-2 ring-brand-600" : isOwn ? "bg-brand-50/50 ring-1 ring-brand-500/40" : "bg-white ring-1 ring-slate-200 hover:ring-slate-400"}`}>
              <div className="min-w-[14rem] flex-1">
                <div className="font-semibold text-ink">{o.nameEn}{isHybridInverter(o) ? " 🔋" : ""}</div>
                <div className="text-xs text-muted">{slot === "panels" ? `${w} Wp${r ? ` · customer gets ${r.panelCount} panels = ${r.dcKwp} kWp` : ""}` : `${Number(o.spec?.acKw ?? 0)} kW`}{isOwn ? " · in the package" : ""}</div>
              </div>
              <label className="flex items-center gap-1 text-sm" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>₹
                <input aria-label={`Price of ${o.nameEn}`} inputMode="decimal" value={typed ?? (slot === "panels" ? (cur / (w || 1)).toFixed(2) : String(cur))} onChange={(e) => setRates({ ...rates, [k]: e.target.value.replace(/[^0-9.]/g, "") })}
                  className={`num h-10 w-28 rounded-xl px-2 text-right text-base ring-1 ${now ? "ring-slate-200" : "ring-sun-500"}`} />
                <span className="text-xs text-muted">{slot === "panels" ? "per Wp" : "each"}</span>
              </label>
              <div className="w-44 text-right text-xs">
                {slot === "panels" && <div className="num text-muted">{inr(now)} a panel</div>}
                <div className={`num text-sm font-bold ${!now || waiting ? "text-sun-600" : diff > 0 ? "text-alert-600" : "text-money-600"}`}>{!now ? "enter price" : waiting ? "⚠ waiting for a price — not offered to customers" : isOwn ? "included" : `customer pays ${signed(diff)}`}</div>
              </div>
              {typed !== undefined && <button type="button" disabled={busy} className="btn btn-primary px-3 py-2 text-xs" onClick={(e) => { e.stopPropagation(); void saveRate(o, now); }}>Save</button>}
            </div>
          );
        })}
        <p className="text-xs text-muted">Missing a model, or want to hide one? <button type="button" className="font-semibold text-energy-600 underline" onClick={() => onGo("library")}>Panels &amp; inverters (Library)</button></p>
      </div>
    );
  };

  /** Batteries: one price each (with rack, breaker and cable), the same on every package. */
  const batteries = () => {
    const list = of(BATTERY_SLOT).filter((o) => o.active && isBatteryOption(o)).sort((a, b) => a.sort - b.sort);
    if (!slots.some((x) => x.key === BATTERY_SLOT)) return <p className="text-sm text-muted">This catalogue has no battery question yet.</p>;
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted">No battery is always the default; a customer only sees the batteries that have a price.</p>
        {list.map((o) => {
          const k = `${o.slotKey}|${o.key}`, typed = rates[k];
          const cur = Number(o.terms.find((x) => x.type === "FIXED")?.rate ?? 0);
          const now = typed === undefined ? cur : Math.round(num(typed));
          const waiting = isAwaitingPrice(o) && (typed === undefined || !now);
          const r = now > 0 ? quote({ choices: { [BATTERY_SLOT]: o.key } }) : null;
          const on = r?.choices[BATTERY_SLOT] === o.key;
          const sp = o.spec ?? {};
          return (
            <div key={o.key} className="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-3 ring-1 ring-slate-200">
              <div className="min-w-[14rem] flex-1">
                <div className="font-semibold text-ink">{o.nameEn}</div>
                <div className="text-xs text-muted">{Number(sp.kwh ?? 0)} kWh ({Number(sp.usableKwh ?? 0)} kWh usable) · {String(sp.chem ?? "")} · {String(sp.bus ?? "")}{sp.source === "generic" ? " · typical values" : ""}</div>
              </div>
              <label className="flex items-center gap-1 text-sm">₹
                <input aria-label={`Price of ${o.nameEn}`} inputMode="numeric" value={typed ?? String(cur)} onChange={(e) => setRates({ ...rates, [k]: e.target.value.replace(/[^0-9]/g, "") })}
                  className={`num h-10 w-28 rounded-xl px-2 text-right text-base ring-1 ${now ? "ring-slate-200" : "ring-sun-500"}`} />
                <span className="text-xs text-muted">all packages</span>
              </label>
              <div className="w-56 text-right text-xs">
                {waiting ? <div className="text-sm font-bold text-sun-600">⚠ waiting for a price — not offered to customers</div>
                  : !r ? <div className="text-sm font-bold text-sun-600">enter price</div>
                  : !on ? <div className="text-sm font-bold text-alert-600">not possible on this package ({r.warnings.find((x) => x.slotKey === BATTERY_SLOT)?.code ?? "hidden"})</div>
                  : <>
                    <div className={`num text-sm font-bold ${r.total - base.total > 0 ? "text-alert-600" : "text-money-600"}`}>customer pays {signed(r.total - base.total)}</div>
                    {r.choices.inverter !== base.choices.inverter && <div className="text-muted">incl. a hybrid inverter ({opts.find((x) => x.slotKey === "inverter" && x.key === r.choices.inverter)?.nameEn ?? r.choices.inverter})</div>}
                  </>}
              </div>
              {typed !== undefined && <button type="button" disabled={busy} className="btn btn-primary px-3 py-2 text-xs" onClick={() => void saveBattery(o, now)}>Save</button>}
            </div>
          );
        })}
      </div>
    );
  };

  /** One card per answer, like the customer's choice cards, with the extra typed in directly. */
  const direct = (slot: string) => {
    const roof = (slot === "walkway" ? "TIN_SHED" : "RCC") as RoofType;
    const b0 = quote({ roofType: roof }) ?? base;
    const st = b0.optionStatus[slot] ?? {};
    const list = of(slot).filter((o) => o.active).sort((a, b) => Number(b.key === b0.choices[slot]) - Number(a.key === b0.choices[slot]) || a.sort - b.sort);
    return (
      <div className="space-y-3">
        {slot === "walkway" && <p className="text-xs text-muted">Shown for a tin / sheet roof.</p>}
        {list.map((o) => {
          const k = `${o.slotKey}|${o.key}`;
          const incl = o.key === kit.defaults[slot];
          const off = st[o.key] === "HIDDEN" || st[o.key] === "INCOMPATIBLE";
          const r = off ? null : quote({ roofType: roof, choices: { [slot]: o.key } });
          const now = r && r.choices[slot] === o.key ? r.total - b0.total : null;
          const mine = (o.spec?.extraByPkg as Record<string, number> | undefined)?.[saved.key];
          const typed = extras[k];
          return (
            <div key={o.key} className={`rounded-2xl p-3 ring-1 ${incl ? "bg-brand-50 ring-brand-500/40" : "bg-white ring-slate-200"}`}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-[14rem] flex-1">
                  <div className="font-semibold text-ink">{o.nameEn}</div>
                  <div className="text-xs text-muted">{o.nameBn}</div>
                </div>
                {incl ? <span className="rounded-full bg-money-50 px-3 py-1 text-xs font-bold text-money-600">Included in the {saved.kwTier} kW price</span> : off || now === null ? <span className="text-xs text-muted">not offered for this package / roof</span> : (
                  <>
                    <label className="flex items-center gap-1 text-sm">Customer pays extra ₹
                      <input aria-label={`Extra for ${o.nameEn}`} inputMode="numeric" value={typed ?? String(now)} onChange={(e) => setExtras({ ...extras, [k]: e.target.value.replace(/[^0-9-]/g, "") })} className="num h-10 w-28 rounded-xl px-2 text-right text-base ring-1 ring-slate-200" />
                    </label>
                    <span className="w-28 text-right text-[11px] text-muted">{mine !== undefined ? "your amount" : "worked out"}</span>
                  </>
                )}
              </div>
              {!incl && (typed !== undefined || mine !== undefined) && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {typed !== undefined && <button type="button" disabled={busy} className="btn btn-primary px-3 py-1.5 text-xs" onClick={() => void saveExtra(o, num(typed), false)}>Save for {saved.kwTier} kW</button>}
                  {typed !== undefined && <button type="button" disabled={busy} className="btn bg-white px-3 py-1.5 text-xs ring-1 ring-slate-200" onClick={() => { if (confirm(`Set ${signed(num(typed))} for "${o.nameEn}" on all ${tiers.length} packages?`)) void saveExtra(o, num(typed), true); }}>Save for all packages</button>}
                  {mine !== undefined && typed === undefined && <button type="button" disabled={busy} className="text-xs underline" onClick={() => void saveExtra(o, null, false)}>Remove my amount (use the worked-out price)</button>}
                </div>
              )}
            </div>
          );
        })}
        <details className="rounded-2xl bg-slate-50 p-3">
          <summary className="cursor-pointer text-xs font-semibold text-muted">Advanced: names, add an answer, price formula, PVERP ID</summary>
          <div className="mt-3"><QuestionPrices key={slot} only={slot} onMsg={onMsg} onGo={onGo} /></div>
        </details>
      </div>
    );
  };

  /** Choose like a customer; the engine prices it line by line. Nothing is saved. */
  const testRun = () => {
    const pick: Partial<Selection> = {
      roofType: sim.roof ?? ("RCC" as RoofType), floors: sim.floors ?? saved.includedFloors, panelCount: sim.count ?? null,
      choices: { ...sim.choices, ...(sim.panel ? { panels: sim.panel } : {}), ...(sim.inverter ? { inverter: sim.inverter } : {}) },
      ...(sim.inverter ? { inverterMode: "MANUAL" as const } : {}),
    };
    const r = quote(pick);
    if (!r) return <p className="text-sm text-alert-600">This combination cannot be priced.</p>;
    const name = (slot: string, key: string) => opts.find((o) => o.slotKey === slot && o.key === key)?.nameEn ?? key;
    const slotName = (k: string) => slots.find((x) => x.key === k)?.nameEn ?? k;
    const pr = r.panelRange ?? { min: 1, max: 99 };
    const design = (draft?.structureDesigns ?? []).find((d) => d.key === r.structure?.designKey);
    const baseDesign = (draft?.structureDesigns ?? []).find((d) => d.key === base.structure?.designKey);
    const usable = (slot: string) => of(slot).filter((o) => o.active && r.optionStatus[slot]?.[o.key] !== "HIDDEN" && r.optionStatus[slot]?.[o.key] !== "INCOMPATIBLE");
    const box = "mt-1 h-10 w-full rounded-xl bg-white px-2 text-sm font-normal text-ink ring-1 ring-slate-200";
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-muted">Panel
            <select aria-label="Test panel" value={r.panelOptionKey} onChange={(e) => setSim({ ...sim, panel: e.target.value, count: null })} className={box}>
              {usable("panels").sort((a, b) => String(a.brandKey).localeCompare(String(b.brandKey)) || wp(a) - wp(b)).map((o) => <option key={o.key} value={o.key}>{o.nameEn}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3 rounded-2xl bg-slate-50 p-3">
            <div className="flex-1 text-sm"><b>{r.panelCount} panels</b> · {r.dcKwp} kWp<div className="text-xs text-muted">this package allows {pr.min} to {pr.max}</div></div>
            <button type="button" aria-label="Fewer panels" disabled={r.panelCount <= pr.min} className="btn h-10 w-10 bg-white p-0 text-xl ring-1 ring-slate-200 disabled:opacity-40" onClick={() => setSim({ ...sim, count: r.panelCount - 1 })}>−</button>
            <button type="button" aria-label="More panels" disabled={r.panelCount >= pr.max} className="btn h-10 w-10 bg-white p-0 text-xl ring-1 ring-slate-200 disabled:opacity-40" onClick={() => setSim({ ...sim, count: r.panelCount + 1 })}>+</button>
          </div>
          <label className="block text-xs font-semibold text-muted">Inverter
            <select aria-label="Test inverter" value={r.choices.inverter ?? ""} onChange={(e) => setSim({ ...sim, inverter: e.target.value })} className={box}>
              {usable("inverter").map((o) => <option key={o.key} value={o.key}>{o.nameEn}</option>)}
            </select>
          </label>
          <div className="flex gap-3">
            <label className="block flex-1 text-xs font-semibold text-muted">Building
              <select aria-label="Test floors" value={r.floors} onChange={(e) => setSim({ ...sim, floors: Number(e.target.value) })} className={box}>{[0, 1, 2, 3, 4, 5].map((f) => <option key={f} value={f}>{f === 0 ? "Ground" : `G+${f}`}</option>)}</select>
            </label>
            <label className="block flex-1 text-xs font-semibold text-muted">Roof
              <select aria-label="Test roof" value={sim.roof ?? "RCC"} onChange={(e) => setSim({ ...sim, roof: e.target.value as RoofType })} className={box}><option value="RCC">RCC roof</option><option value="TIN_SHED">Tin shed</option></select>
            </label>
          </div>
          {slots.filter((x) => x.active && x.kind === "CHOICE" && usable(x.key).length > 1).sort((a, b) => a.sort - b.sort).map((x) => (
            <label key={x.key} className="block text-xs font-semibold text-muted">{x.nameEn}
              <select aria-label={`Test ${x.key}`} value={r.choices[x.key] ?? ""} onChange={(e) => setSim({ ...sim, choices: { ...sim.choices, [x.key]: e.target.value } })} className={box}>
                {usable(x.key).map((o) => <option key={o.key} value={o.key}>{o.nameEn}</option>)}
              </select>
            </label>
          ))}
          <button type="button" className="text-xs underline" onClick={() => setSim({ choices: {} })}>Start again from the package</button>
        </div>
        <div className="rounded-2xl bg-slate-50 p-4 text-sm">
          <div className="flex justify-between"><span>{saved.kwTier} kW package</span><b className="num">{inr(r.basePrice)}</b></div>
          {r.lines.filter((l) => l.amount !== 0).map((l) => (
            <div key={l.slotKey} className="mt-1 flex justify-between gap-3"><span className="min-w-0">{slotName(l.slotKey)}: <span className="text-muted">{name(l.slotKey, l.optionKey)}{l.slotKey === "panels" ? ` × ${r.panelCount}` : ""}</span></span><b className={`num whitespace-nowrap ${l.amount > 0 ? "text-alert-600" : "text-money-600"}`}>{signed(l.amount)}</b></div>
          ))}
          {r.extraPanels.amount !== 0 && <div className="mt-1 flex justify-between"><span>Cable + installation ({r.extraPanels.count > 0 ? "+" : ""}{r.extraPanels.count} panel)</span><b className="num">{signed(r.extraPanels.amount)}</b></div>}
          <div className="mt-2 flex justify-between border-t border-slate-300 pt-2 text-base"><b>Customer pays</b><b className="num">{inr(r.total)}</b></div>
          <div className="num text-right text-xs text-muted">{signed(r.total - saved.basePrice)} against the package price</div>
          <div className="mt-3 space-y-1 text-xs text-ink">
            {r.structure && <p>🏗 Structure: <b>{design?.name.en ?? r.structure.designKey}</b> — holds up to {r.structure.maxPanels} panels{r.structure.spare > 0 ? `, ${r.structure.spare} place${r.structure.spare > 1 ? "s" : ""} empty` : ""}.{base.structure && r.structure.designKey !== base.structure.designKey ? <b className="text-alert-600"> Changed from the package&apos;s own ({baseDesign?.name.en ?? base.structure.designKey}).</b> : " Same as the package's own."}</p>}
            {r.inverter && <p>⚡ Inverter: <b>{name("inverter", r.choices.inverter)}</b>{r.choices.inverter !== base.choices.inverter ? <b className="text-alert-600"> — changed from the package&apos;s own.</b> : ""}</p>}
            {r.warnings.filter((w) => w.severity !== "info").map((w, n) => <p key={n} className="rounded-lg bg-sun-50 px-2 py-1">⚠ {t("en", `warn.${w.code}` as Parameters<typeof t>[1], w.vars)}</p>)}
          </div>
        </div>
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
  const numBox = (label: string, f: "basePrice" | "kwTier" | "baselinePanelCount", w = "w-28") => (
    <label className="flex flex-col text-xs font-semibold text-muted">{label}
      <input aria-label={label} inputMode="decimal" value={String(kit[f] ?? "")} onChange={(e) => setKit({ [f]: num(e.target.value) } as Partial<Pkg>)} className={`num mt-1 h-10 ${w} rounded-xl px-2 text-right text-base font-normal text-ink ring-1 ring-slate-200`} />
    </label>
  );
  const small = (label: string, f: "less" | "more" | "rate", v: number, w = "w-20") => (
    <label className="flex flex-col text-xs font-semibold text-muted">{label}
      <input aria-label={label} inputMode="numeric" value={lim[f] ?? String(v)} onChange={(e) => setLim({ ...lim, [f]: e.target.value.replace(/[^0-9]/g, "") })} className={`num mt-1 h-10 ${w} rounded-xl px-2 text-right text-base font-normal text-ink ring-1 ring-slate-200`} />
    </label>
  );
  const range = base.panelRange ?? { min: base.panelCount, max: base.panelCount };
  const counts = Array.from({ length: range.max - range.min + 1 }, (_, n) => range.min + n);
  const idx = tiers.findIndex((p) => p.key === saved.key);

  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <div className="card space-y-3 p-4">
        <div className="text-sm font-bold text-ink">1. Choose the package you are setting up — like the customer chooses a size</div>
        <div className="flex flex-wrap gap-2">
          {tiers.map((p) => <button key={p.key} type="button" onClick={() => { setKitKey(p.key); setKitEdit(null); setLim({}); setExtras({}); setFloorsTyped({}); setSim({ choices: {} }); }} className={`rounded-2xl px-4 py-2 text-left ring-1 ${p.key === saved.key ? "bg-brand-50 ring-2 ring-brand-600" : "bg-white ring-slate-200"}`}>
            <div className="text-sm font-bold text-ink">{p.kwTier} kW</div><div className="num text-xs text-muted">{inr(p.basePrice)}</div></button>)}
        </div>
        <div className="flex items-center justify-between text-xs text-muted"><span>2. Answer each question for the <b className="text-ink">{saved.kwTier} kW</b> package</span><span className="num">{i + 1}/{STEPS.length}</span></div>
        <div className="flex gap-1">{STEPS.map((s, n) => <button key={s.id} type="button" aria-label={`Step ${n + 1}`} onClick={() => setI(n)} className={`h-2 flex-1 rounded-full ${n < i ? "bg-money-500" : n === i ? "bg-brand-500" : "bg-slate-200"}`} />)}</div>
        {(() => {
          const probs = draft ? packageProblems(draft) : [];
          return probs.length ? (
            <div className="rounded-xl bg-alert-50 px-3 py-2 text-xs text-ink ring-1 ring-alert-500/30">
              <b className="text-alert-600">⚠ Fix these packages — sizes in between are priced from them:</b>
              <ul className="mt-1 list-disc pl-5">{probs.map((x, n) => <li key={n}><button type="button" className="font-semibold underline" onClick={() => { setKitKey(x.key); setKitEdit(null); setI(0); }}>{x.kw} kW</button>: {x.text}
                {x.fixPanel && (() => { const p = pkgs.find((q) => q.key === x.key); return p ? <button type="button" disabled={busy} className="btn ml-2 bg-white px-2 py-0.5 text-[11px] ring-1 ring-slate-300" onClick={() => void run(async () => { await post("packages", clean({ ...p, defaults: { ...p.defaults, panels: x.fixPanel! } })); }, `The ${x.kw} kW package now uses the same panel as the others (price unchanged)`)}>Use the same panel as the others</button> : null; })()}</li>)}</ul>
            </div>
          ) : null;
        })()}
        {draft && <p className="text-[11px] text-muted">Package sizes: {tiers.map((p) => `${p.kwTier} kW = ${p.baselinePanelCount} panels = ${Math.round(packageKwp(draft, draft.packages.find((x) => x.key === p.key) ?? draft.packages[0]) * 100) / 100} kWp → ${inr(p.basePrice)}`).join(" · ")}</p>}
        {mode !== "PACKAGE" && <p className="rounded-xl bg-sun-50 px-3 py-2 text-xs text-ink">Customers are priced <b>{MODE[mode] ?? mode}</b> today. The amounts on this screen are shown under the <b>package rules</b>; they start for customers when you press Save in question 2 (Fewer or more panels).</p>}
      </div>
      <section className="rounded-3xl bg-white p-5 ring-2 ring-brand-600">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-600">Question {i + 1} of {STEPS.length}</span>
          <span className="num text-sm text-muted">{saved.kwTier} kW package as set: <b className="text-ink">{inr(base.total)}</b></span>
        </div>
        <h2 className="mt-2 text-xl font-bold text-ink">{"q" in step ? t("en", step.q) : step.en}</h2>
        <p className="text-sm text-muted">{"q" in step ? t("bn", step.q) : step.bn}</p>
        <p className="mb-4 mt-1 text-sm text-muted">{step.help}</p>

        {step.id === "kit" && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3">
              {numBox("Package price ₹ (with GST)", "basePrice", "w-40")}{numBox("Size kW", "kwTier", "w-20")}{numBox("Panels in the package", "baselinePanelCount", "w-24")}
              <label className="flex flex-col text-xs font-semibold text-muted">Building height included
                <select value={kit.includedFloors} onChange={(e) => setKit({ includedFloors: Number(e.target.value) })} className="mt-1 h-10 rounded-xl bg-white px-2 text-sm font-normal text-ink ring-1 ring-slate-200">{[0, 1, 2, 3, 4].map((f) => <option key={f} value={f}>{f === 0 ? "Ground only" : `up to G+${f}`}</option>)}</select>
              </label>
            </div>
            <div className="flex flex-wrap gap-3">
              {sel("Panel in the package", kit.defaults.panels ?? "", of("panels").filter((o) => o.active), (v) => setKit({ defaults: { ...kit.defaults, panels: v } }))}
              {sel("Inverter in the package", kit.defaults.inverter ?? "", of("inverter").filter((o) => o.active), (v) => setKit({ defaults: { ...kit.defaults, inverter: v } }))}
            </div>
            <p className="num text-sm text-ink">{kit.baselinePanelCount} × {wp(kitPanel)} Wp = <b>{((kit.baselinePanelCount * wp(kitPanel)) / 1000).toFixed(2)} kWp</b></p>
            <div>
              <h3 className="text-sm font-bold text-ink">Free in this price (already included)</h3>
              <div className="mt-2 flex flex-wrap gap-3">
                {slots.filter((s) => s.active && s.kind === "CHOICE" && s.key !== "building" && of(s.key).length > 0).sort((a, b) => a.sort - b.sort).map((s) => <div key={s.key} className="min-w-[14rem] flex-1">{sel(s.nameEn, kit.defaults[s.key] ?? "", of(s.key).filter((o) => o.active), (v) => setKit({ defaults: { ...kit.defaults, [s.key]: v } }))}</div>)}
              </div>
            </div>
            <button type="button" disabled={busy || !kitEdit} className="btn btn-primary px-5 py-2.5 text-sm disabled:opacity-40" onClick={() => void saveKit()}>Save this package</button>
          </div>
        )}

        {step.id === "count" && (
          <div className="space-y-4">
            <p className="text-sm text-ink">The package has <b>{saved.baselinePanelCount} panels</b> ({kitPanel?.nameEn ?? "—"}).</p>
            <div className="flex flex-wrap items-end gap-3">
              {small("Customer may take fewer, up to", "less", less)}
              {small("Customer may take more, up to", "more", more)}
              {small("Cable + installation for each extra panel ₹ (0 = free)", "rate", rate, "w-32")}
            </div>
            <div className="overflow-x-auto rounded-2xl bg-slate-50 p-3">
              <div className="mb-1 text-xs font-semibold text-muted">What the customer sees with the package&apos;s own panel</div>
              <table className="text-sm"><tbody>
                <tr className="text-xs text-muted">{counts.map((n) => <td key={n} className="px-3 py-1 text-right">{n} panels</td>)}</tr>
                <tr>{counts.map((n) => { const r = quote({ panelCount: n }); return <td key={n} className={`num px-3 py-1 text-right font-bold ${n === saved.baselinePanelCount ? "text-brand-600" : "text-ink"}`}>{r ? inr(r.total) : "—"}<div className="text-[11px] font-normal text-muted">{r ? `${r.dcKwp} kWp · ${n === saved.baselinePanelCount ? "package" : signed(r.total - base.total)}` : ""}</div></td>; })}</tr>
              </tbody></table>
            </div>
            <ul className="space-y-1 text-xs text-muted">
              <li>• One panel more = the panel&apos;s own price ({inr(rateOf(kitPanel))}, from its ₹ per Wp) + {rate ? inr(rate) : "nothing (free)"} for cable and installation. One panel fewer takes the same off. If the panel count needs a bigger or smaller structure or inverter, that difference is in the amounts above too.</li>
              <li>• More than {range.max} panels: the customer is told &quot;{t("en", "warn.PACKAGE_PANEL_MAX", { kw: saved.kwTier, max: range.max, next: tiers[idx + 1]?.kwTier ?? saved.kwTier })}&quot;</li>
              <li>• Fewer than {range.min}: &quot;{t("en", "warn.PACKAGE_PANEL_MIN", { kw: saved.kwTier, min: range.min, prev: tiers[idx - 1]?.kwTier ?? saved.kwTier })}&quot;</li>
              <li>• A panel of another watt-peak: the count follows by itself for the same total watt-peak (see the next question).</li>
            </ul>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} className="btn btn-primary px-5 py-2.5 text-sm" onClick={() => { if (mode === "PACKAGE" || confirm("Start the package rules for customers now? New quotes will be priced this way at once.")) void saveCount(false); }}>Save for {saved.kwTier} kW</button>
              <button type="button" disabled={busy} className="btn bg-white px-4 py-2.5 text-sm ring-1 ring-slate-200" onClick={() => { if (confirm(`Set "${less} fewer, ${more} more, ${inr(rate)} per extra panel" on all ${tiers.length} packages${mode === "PACKAGE" ? "" : " and start the package rules for customers now"}?`)) void saveCount(true); }}>Save the same for all packages</button>
            </div>
          </div>
        )}

        {step.id === "panels" && priced("panels")}
        {step.id === "inverter" && priced("inverter")}
        {step.id === "battery" && batteries()}
        {step.id === "building" && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              {[0, 1, 2, 3, 4, 5].map((f) => {
                const incl = f <= saved.includedFloors;
                const r = incl ? null : quote({ floors: f });
                const mine = floorExtra[saved.key]?.[String(f)];
                return (
                  <div key={f} className={`rounded-2xl p-3 ring-1 ${incl ? "bg-brand-50 ring-brand-500/40" : "bg-white ring-slate-200"}`}>
                    <div className="text-lg font-bold text-ink">{f === 0 ? "G" : `G+${f}`}{f === 5 ? "+" : ""}</div>
                    {incl ? <div className="mt-2 text-xs font-bold text-money-600">Included in the price</div> : (
                      <label className="mt-1 block text-xs text-muted">Customer pays extra ₹
                        <input aria-label={`Extra for G+${f}`} inputMode="numeric" value={floorsTyped[String(f)] ?? String(r ? r.total - base.total : 0)} onChange={(e) => setFloorsTyped({ ...floorsTyped, [String(f)]: e.target.value.replace(/[^0-9]/g, "") })} className="num mt-1 h-10 w-full rounded-xl px-2 text-right text-base text-ink ring-1 ring-slate-200" />
                        <span className="text-[11px]">{floorsTyped[String(f)] !== undefined ? "not saved yet" : mine !== undefined ? "your amount" : "worked out from the per-floor rates (with the longer cable)"}</span>
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted">Included up to G+{saved.includedFloors} (change it in question 1). G+5 is also used for taller buildings the customer enters. An amount you type covers everything for that height — no separate cable charge is added.</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={busy || !Object.keys(floorsTyped).length} className="btn btn-primary px-5 py-2.5 text-sm disabled:opacity-40" onClick={() => void saveFloors(false)}>Save for {saved.kwTier} kW</button>
              <button type="button" disabled={busy || !Object.keys(floorsTyped).length} className="btn bg-white px-4 py-2.5 text-sm ring-1 ring-slate-200 disabled:opacity-40" onClick={() => { if (confirm(`Use these building height amounts on all ${tiers.length} packages?`)) void saveFloors(true); }}>Save the same for all packages</button>
              {floorExtra[saved.key] && <button type="button" disabled={busy} className="text-xs underline" onClick={() => void clearFloors()}>Remove my amounts for {saved.kwTier} kW</button>}
            </div>
            <details className="rounded-2xl bg-slate-50 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-muted">Advanced: roof without stairs, per-floor rates, names</summary>
              <div className="mt-3"><QuestionPrices key="building" only="building" onMsg={onMsg} onGo={onGo} /></div>
            </details>
          </div>
        )}
        {step.id === "test" && testRun()}
        {DIRECT.includes(step.id) && direct(step.id)}

        <div className="mt-5 flex gap-2">
          <button type="button" disabled={i === 0} className="btn bg-white px-4 py-3 text-sm ring-1 ring-slate-200 disabled:opacity-40" onClick={() => setI(i - 1)}>← Back</button>
          <button type="button" disabled={i === STEPS.length - 1} className="btn btn-primary flex-1 px-4 py-3 text-sm disabled:opacity-40" onClick={() => { setI(i + 1); window.scrollTo({ top: 0 }); }}>{i === STEPS.length - 1 ? "All questions done" : "Next question →"}</button>
        </div>
      </section>
    </div>
  );
}
