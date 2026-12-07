"use client";
// Sales Coach (salesperson view only): plain-language talking points, objections with ready answers,
// "Do not oversell" when the customer picked something marked Not needed, and the guard-rail warnings.
import { useState } from "react";
import { findOption, type PriceResult } from "../engine";
import { t, tx, type Lang } from "../i18n";
import type { ClientCatalog } from "./types";

export function Coach({ data, result, focus, lang, reasons }: { data: ClientCatalog; result: PriceResult; focus: string | null; lang: Lang; reasons: Record<string, { en: string; bn: string }> }) {
  const [open, setOpen] = useState<number | null>(null);
  const cat = data.catalog;
  const oversell = Object.entries(result.choices).filter(([s, k]) => result.optionStatus[s]?.[k] === "NOT_NEEDED");
  const slot = focus ? cat.slots.find((s) => s.key === focus) : null;
  const opt = focus ? findOption(cat, focus, result.choices[focus]) : undefined;
  const points = [...(slot?.coach?.points ?? []), ...(opt?.coach?.points ?? [])];
  const objections = [...(slot?.coach?.objections ?? []), ...(opt?.coach?.objections ?? [])];
  return (
    <aside className="card space-y-3 p-4" aria-label="Sales coach">
      <div className="flex items-center gap-2"><span className="text-lg">🎓</span><h3 className="text-sm font-bold text-ink">Sales coach</h3><span className="chip bg-slate-50 text-slate-500 ring-slate-200">staff only</span></div>
      {oversell.length > 0 && (
        <div className="rounded-2xl bg-alert-50 p-3 text-xs text-alert-600 ring-1 ring-alert-500/20">
          <div className="font-bold">⚠ Do not oversell</div>
          {oversell.map(([s, k]) => <div key={s}>{tx(lang, cat.slots.find((x) => x.key === s)?.name)}: {tx(lang, findOption(cat, s, k)?.name)} — {t(lang, "comp.notNeeded").toLowerCase()}</div>)}
        </div>
      )}
      {result.warnings.filter((w) => w.severity !== "info").length > 0 && (
        <ul className="space-y-1 text-xs text-sun-600">{result.warnings.filter((w) => w.severity !== "info").map((w, i) => <li key={i}>• {t(lang, `warn.${w.code}` as "warn.ROOF_AREA", w.vars)}</li>)}</ul>
      )}
      {!slot && <p className="text-xs text-muted">Tap a component to see what to say about it.</p>}
      {slot && (
        <>
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">{tx(lang, slot.name)}</div>
          {reasons[slot.key] && <p className="rounded-xl bg-money-50 p-2.5 text-xs text-money-600">✓ {tx(lang, reasons[slot.key])}</p>}
          {points.length > 0 && <ul className="list-disc space-y-1 pl-4 text-[13px] text-ink">{points.map((p, i) => <li key={i}>{tx(lang, p)}</li>)}</ul>}
          {objections.length > 0 && (
            <div className="space-y-1.5">
              {objections.map((o, i) => (
                <div key={i} className="rounded-xl ring-1 ring-slate-200">
                  <button type="button" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} className="w-full px-3 py-2 text-left text-[13px] font-semibold text-ink">“{tx(lang, o.q)}”</button>
                  {open === i && <p className="border-t border-slate-100 px-3 py-2 text-[13px] text-slate-600">{tx(lang, o.a)}</p>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </aside>
  );
}
