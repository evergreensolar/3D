"use client";
// Detail sheet for one component: what's included, the options with their price difference and status,
// "How is this price calculated?", warranty / badges, and slot-specific controls (panel count, floors, inverter mode).
import { useMemo, useState } from "react";
import { price, inr, inrSigned, findOption, type CatalogOption, type PriceResult, type Selection, type OptionStatus } from "../engine";
import { t, tx, type Lang } from "../i18n";
import type { ClientCatalog } from "./types";

const STATUS_CHIP: Partial<Record<OptionStatus, { key: "comp.recommended" | "comp.notNeeded" | "comp.incompatible"; cls: string }>> = {
  RECOMMENDED: { key: "comp.recommended", cls: "bg-money-50 text-money-600 ring-money-500/20" },
  NOT_NEEDED: { key: "comp.notNeeded", cls: "bg-slate-100 text-slate-500 ring-slate-200" },
  INCOMPATIBLE: { key: "comp.incompatible", cls: "bg-alert-50 text-alert-600 ring-alert-500/20" },
};

export function SlotSheet({ slotKey, data, selection, result, lang, locked, onChange, onClose, bd }: {
  slotKey: string; data: ClientCatalog; selection: Selection; result: PriceResult; lang: Lang; locked: boolean;
  onChange: (s: Selection) => void; onClose: () => void; bd: boolean;
}) {
  const cat = data.catalog;
  const slot = cat.slots.find((s) => s.key === slotKey);
  const [how, setHow] = useState(false);
  const opts = useMemo(() => cat.options.filter((o) => o.slotKey === slotKey).sort((a, b) => a.sort - b.sort), [cat, slotKey]);
  const line = result.lines.find((l) => l.slotKey === slotKey);
  const current = findOption(cat, slotKey, result.choices[slotKey]);
  const slotLocked = locked || !!line?.locked;
  const statuses = result.optionStatus[slotKey] ?? {};

  // Price difference of each option against the current total (runs the same pure engine).
  const deltas = useMemo(() => {
    const out: Record<string, number> = {};
    for (const o of opts) {
      if (statuses[o.key] === "HIDDEN") continue;
      const s: Selection = { ...selection, choices: { ...selection.choices, [slotKey]: o.key }, ...(slot?.kind === "INVERTER" ? { inverterMode: "MANUAL" as const } : {}) };
      try { out[o.key] = price(cat, s).total - result.total; } catch { /* option not priceable */ }
    }
    return out;
  }, [opts, selection, result.total, cat, slotKey, slot?.kind, statuses]);

  if (!slot) return null;
  const choose = (o: CatalogOption) => {
    if (slotLocked || statuses[o.key] === "INCOMPATIBLE") return;
    onChange({ ...selection, choices: { ...selection.choices, [slotKey]: o.key }, ...(slot.kind === "INVERTER" ? { inverterMode: "MANUAL" as const } : {}) });
  };
  const brand = (k?: string | null) => data.brands.find((b) => b.key === k);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start gap-3 border-b border-slate-100 px-5 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">{t(lang, line && line.amount !== 0 ? "comp.upgrade" : "comp.included")}</p>
          <h2 className="text-lg font-bold text-ink">{tx(lang, slot.name)}</h2>
          {slot.desc && <p className="mt-0.5 text-[13px] text-muted">{tx(lang, slot.desc)}</p>}
        </div>
        <button type="button" onClick={onClose} className="btn bg-slate-100 px-3 py-1.5 text-xs text-ink hover:bg-slate-200" aria-label={t(lang, "comp.back")}>✕</button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {/* what's included now */}
        {current && (
          <section className="rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-100">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, "comp.selected")}</div>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-semibold text-ink">{tx(lang, current.name)}</span>
              {brand(current.brandKey)?.authorisedPartner && <span className="chip bg-brand-50 text-brand-600 ring-brand-100">{t(lang, "comp.authorised")}</span>}
            </div>
            {current.warranty && <div className="mt-1 text-xs text-muted">🛡 {tx(lang, current.warranty)}</div>}
            {(slot.badges ?? []).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">{(slot.badges ?? []).map((b) => data.offering[b] && <span key={b} className="chip bg-white text-slate-600 ring-slate-200">✓ {tx(lang, data.offering[b])}</span>)}</div>
            )}
            {slotLocked && <div className="mt-2 text-xs font-semibold text-slate-500">🔒 {t(lang, "comp.locked")}</div>}
          </section>
        )}

        {/* slot-specific controls */}
        {slot.kind === "PANEL" && !slotLocked && (
          <Stepper label={t(lang, "comp.panels.count")} value={result.panelCount} min={cat.settings.minPanels} max={cat.settings.maxPanels}
            hint={`${result.dcKwp} kWp`} auto={result.panelCountAuto} autoLabel={t(lang, "comp.panels.auto")}
            onAuto={() => onChange({ ...selection, panelCount: null })} onChange={(n) => onChange({ ...selection, panelCount: n })} />
        )}
        {slot.key === "building" && !locked && (
          <Stepper label={t(lang, "comp.floors")} value={result.floors} min={0} max={10}
            format={(n) => (n === 0 ? t(lang, "comp.ground") : t(lang, "comp.floorsLabel", { n }))} hint={t(lang, "comp.cableM", { m: result.cableM })}
            onChange={(n) => onChange({ ...selection, floors: n })} />
        )}
        {slot.kind === "INVERTER" && !slotLocked && (
          <div className="inline-flex rounded-full bg-slate-100 p-1 text-xs font-semibold">
            {(["AUTO", "MANUAL"] as const).map((m) => (
              <button key={m} type="button" onClick={() => onChange({ ...selection, inverterMode: m, choices: { ...selection.choices, [slotKey]: result.choices[slotKey] } })}
                className={`rounded-full px-3 py-1.5 ${(selection.inverterMode ?? "AUTO") === m ? "bg-white text-ink shadow" : "text-muted"}`}>
                {t(lang, m === "AUTO" ? "comp.inverterAuto" : "comp.inverterManual")}
              </button>
            ))}
          </div>
        )}

        {/* options */}
        {opts.length > 1 && (
          <section>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, "comp.options")}</div>
            <ul className="space-y-2">
              {opts.filter((o) => statuses[o.key] !== "HIDDEN").map((o) => {
                const sel = result.choices[slotKey] === o.key;
                const st = statuses[o.key];
                const chip = st ? STATUS_CHIP[st] : undefined;
                const d = deltas[o.key] ?? 0;
                const disabled = slotLocked || st === "INCOMPATIBLE";
                return (
                  <li key={o.key}>
                    <button type="button" disabled={disabled} onClick={() => choose(o)} aria-pressed={sel}
                      className={`w-full rounded-2xl p-3.5 text-left ring-1 transition ${sel ? "bg-brand-50 ring-2 ring-brand-500" : "bg-white ring-slate-200 hover:ring-slate-300"} ${disabled && !sel ? "opacity-50" : ""}`}>
                      <div className="flex items-start gap-2">
                        <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ring-2 ${sel ? "bg-brand-600 ring-brand-600" : "ring-slate-300"}`}>{sel && <i className="h-1.5 w-1.5 rounded-full bg-white" />}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-semibold text-ink">{tx(lang, o.name)}</span>
                            {chip && <span className={`chip ${chip.cls}`}>{t(lang, chip.key)}</span>}
                            {brand(o.brandKey)?.authorisedPartner && <span className="chip bg-brand-50 text-brand-600 ring-brand-100">{t(lang, "comp.authorised")}</span>}
                          </div>
                          {o.benefit && <p className="mt-0.5 text-xs text-muted">{tx(lang, o.benefit)}</p>}
                          {st === "RECOMMENDED" && o.why && <p className="mt-1 text-xs text-money-600">✓ {tx(lang, o.why)}</p>}
                          {st === "INCOMPATIBLE" && o.rules?.incompatibleReason && <p className="mt-1 text-xs text-alert-600">{tx(lang, o.rules.incompatibleReason)}</p>}
                        </div>
                        <span className={`num shrink-0 text-sm font-bold ${sel ? "text-brand-600" : d < 0 ? "text-money-600" : d > 0 ? "text-ink" : "text-muted"}`}>
                          {sel ? "✓" : d === 0 ? "±₹0" : inrSigned(d, { bengaliDigits: bd })}
                        </span>
                      </div>
                      {!sel && d < 0 && <div className="mt-1 pl-6 text-xs font-semibold text-money-600">{t(lang, "comp.save", { amt: inr(-d, { bengaliDigits: bd }) })}</div>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* How is this price calculated? */}
        {line && line.parts.length > 0 && (
          <section className="rounded-2xl ring-1 ring-slate-200">
            <button type="button" onClick={() => setHow((h) => !h)} aria-expanded={how} className="flex w-full items-center justify-between px-3.5 py-3 text-sm font-semibold text-ink">
              {t(lang, "comp.how")}<span className="text-muted">{how ? "−" : "+"}</span>
            </button>
            {how && (
              <div className="space-y-1.5 border-t border-slate-100 px-3.5 py-3 text-[13px]">
                {(["selected", "included"] as const).map((side) => {
                  const parts = line.parts.filter((p) => p.side === side);
                  if (!parts.length) return null;
                  return (
                    <div key={side}>
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, side === "selected" ? "calc.selected" : "calc.included")}</div>
                      {parts.map((p, i) => (
                        <div key={i} className="flex justify-between gap-3">
                          <span className="text-slate-600">{p.label ? `${tx(lang, p.label)}: ` : ""}{p.type === "FIXED" ? "" : t(lang, `calc.${p.unit}` as "calc.panel", { qty: p.qty, rate: inr(p.rate, { bengaliDigits: bd }) })}</span>
                          <span className="num font-semibold">{inr(p.amount, { bengaliDigits: bd })}</span>
                        </div>
                      ))}
                    </div>
                  );
                })}
                <div className="flex justify-between border-t border-slate-100 pt-1.5 font-bold">
                  <span>{t(lang, "calc.difference")}</span><span className={`num ${line.amount < 0 ? "text-money-600" : ""}`}>{inrSigned(line.amount, { bengaliDigits: bd })}</span>
                </div>
                {line.facts && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {Object.entries(line.facts).filter(([k]) => k !== "panels").map(([k, v]) => (
                      <span key={k} className="chip bg-slate-50 text-slate-600 ring-slate-200">{t(lang, `calc.${k}` as "calc.steelKg", { v })}</span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function Stepper({ label, value, min, max, onChange, hint, format, auto, autoLabel, onAuto }: {
  label: string; value: number; min: number; max: number; onChange: (n: number) => void; hint?: string; format?: (n: number) => string;
  auto?: boolean; autoLabel?: string; onAuto?: () => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-white p-3 ring-1 ring-slate-200">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-ink">{label}</div>
        {hint && <div className="text-xs text-muted">{hint}</div>}
        {onAuto && (
          <button type="button" onClick={onAuto} disabled={auto} className={`mt-1 text-xs font-semibold ${auto ? "text-money-600" : "text-energy-600 underline"}`}>
            {auto ? "✓ " : ""}{autoLabel}
          </button>
        )}
      </div>
      <button type="button" aria-label="−" disabled={value <= min} onClick={() => onChange(value - 1)} className="btn h-11 w-11 bg-slate-100 p-0 text-xl text-ink">−</button>
      <span className="num w-16 text-center text-lg font-bold text-ink" aria-live="polite">{format ? format(value) : value}</span>
      <button type="button" aria-label="+" disabled={value >= max} onClick={() => onChange(value + 1)} className="btn h-11 w-11 bg-slate-100 p-0 text-xl text-ink">+</button>
    </div>
  );
}
