"use client";
// The right-hand panel as required questions: 1 panels, 2 inverter brand, 3 structure (+ LA extension).
// Each must be confirmed in order before the quote can go to review; the answers are kept in the
// selection (answers.rq_<slot>) so a saved quote reopens where it was. Everything else stays below as
// "included — change if needed".
import { findOption, inrSigned, toBengaliDigits, type PriceResult, type Selection } from "../engine";
import { mft, t, tx, type Lang } from "../i18n";
import { SlotSheet } from "./SlotSheet";
import type { ClientCatalog } from "./types";

export const REQUIRED_STEPS = [
  { slot: "panels", q: "rq.panels" },
  { slot: "inverter", q: "rq.inverter" },
  { slot: "structure", q: "rq.structure" },
  { slot: "hardware", q: "rq.hardware" },
  { slot: "la", q: "rq.la" },
  { slot: "earthing", q: "rq.earthing" },
] as const;

const flag = (slot: string) => `rq_${slot}`;

/** Required steps that exist in this catalogue and are not locked by a kit. */
export function requiredSteps(data: ClientCatalog, result: PriceResult) {
  return REQUIRED_STEPS.filter((s) => data.catalog.slots.some((x) => x.key === s.slot) && !result.lines.find((l) => l.slotKey === s.slot)?.locked);
}
export const isAnswered = (sel: Selection, slot: string) => sel.answers?.[flag(slot)] === true;
export function pendingCount(data: ClientCatalog, sel: Selection, result: PriceResult) {
  return requiredSteps(data, result).filter((s) => !isAnswered(sel, s.slot)).length;
}

export function QuestionFlow({ data, selection, result, lang, bd, readOnly, staff, open, onOpen, onChange, others, spaceText, spaceShort }: {
  data: ClientCatalog; selection: Selection; result: PriceResult; lang: Lang; bd: boolean; readOnly: boolean; staff: boolean;
  /** Roof space the chosen structure needs (metres and feet). */
  spaceText?: string | null; spaceShort?: string | null;
  /** The step shown open (null: the first unanswered one). */
  open: string | null; onOpen: (slot: string | null) => void;
  onChange: (s: Selection) => void;
  /** The list of the other components, shown once the questions are answered. */
  others: React.ReactNode;
}) {
  const steps = requiredSteps(data, result);
  const firstOpen = steps.find((s) => !isAnswered(selection, s.slot))?.slot ?? null;
  const active = readOnly ? null : (open ?? firstOpen);
  const pending = steps.filter((s) => !isAnswered(selection, s.slot)).length;
  const N = (n: number) => (bd ? toBengaliDigits(String(n)) : String(n));

  const confirm = (slot: string, i: number) => {
    onChange({ ...selection, answers: { ...(selection.answers ?? {}), [flag(slot)]: true } });
    const next = steps.slice(i + 1).find((s) => !isAnswered(selection, s.slot));
    onOpen(next ? next.slot : null);
  };

  return (
    <div className="space-y-2.5 px-4 pb-4">
      {!readOnly && pending > 0 && <p className="pt-1 text-sm font-bold text-ink">{t(lang, "rq.title", { n: steps.length }, { bengaliDigits: bd })}</p>}
      <ol className="space-y-2.5">
        {steps.map((s, i) => {
          const slot = data.catalog.slots.find((x) => x.key === s.slot)!;
          const done = readOnly || isAnswered(selection, s.slot);
          const blocked = !done && steps.slice(0, i).some((p) => !isAnswered(selection, p.slot));
          const isOpen = active === s.slot && !blocked;
          const o = findOption(data.catalog, s.slot, result.choices[s.slot]);
          const amt = result.lines.find((l) => l.slotKey === s.slot)?.amount ?? 0;
          const summary = s.slot === "panels" ? `${tx(lang, o?.name)} × ${N(result.panelCount)}`
            : s.slot === "inverter" ? `${data.brands.find((b) => b.key === o?.brandKey)?.name ?? tx(lang, o?.name)} · ${N(result.inverter?.acKw ?? 0)} kW`
            : s.slot === "la" ? `${tx(lang, o?.name)} · ${result.la?.units ? `${t(lang, "la.short")} ${N(result.la.units)} × ${bd ? toBengaliDigits(mft(result.la.unitM, lang)) : mft(result.la.unitM, lang)}` : t(lang, "la.noShort")}`
            : s.slot !== "structure" ? tx(lang, o?.name)
            : `${tx(lang, o?.name)}${result.structure ? ` · ${t(lang, result.structure.tiers === 1 ? "str.tier1" : "str.tierN", { n: result.structure.tiers }, { bengaliDigits: bd })}` : ""}$${spaceShort ? ` · ${spaceShort}` : ""}`;
          return (
            <li key={s.slot} className={`rounded-2xl bg-white ring-1 ${isOpen ? "ring-2 ring-brand-500 shadow-sm" : "ring-slate-200"} ${blocked ? "opacity-60" : ""}`}>
              <button type="button" disabled={blocked || readOnly} onClick={() => onOpen(isOpen ? null : s.slot)} aria-expanded={isOpen}
                className="flex w-full items-start gap-3 p-3 text-left">
                <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${done ? "bg-money-500 text-white" : isOpen ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-500"}`}>{done ? "✓" : N(i + 1)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted">
                    {t(lang, "rq.step", { n: i + 1, of: steps.length }, { bengaliDigits: bd })} · {tx(lang, slot.name)}
                    {!done && <span className="ml-1 text-alert-600">· {t(lang, "rq.required")}</span>}
                  </span>
                  <span className="block text-sm font-bold text-ink">{t(lang, s.q)}</span>
                  {(done || !isOpen) && !blocked && <span className="mt-0.5 block truncate text-xs text-muted">{summary}</span>}
                  {blocked && <span className="mt-0.5 block text-xs text-muted">{t(lang, "rq.locked", { n: i }, { bengaliDigits: bd })}</span>}
                </span>
                <span className={`num shrink-0 text-xs font-bold ${amt > 0 ? "text-ink" : amt < 0 ? "text-money-600" : "text-muted"}`}>
                  {amt === 0 ? t(lang, "comp.included") : inrSigned(amt, { bengaliDigits: bd })}
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-slate-100 px-3 pb-3 pt-3">
                  <SlotSheet embedded staff={staff} slotKey={s.slot} data={data} selection={selection} result={result} lang={lang} locked={readOnly} onChange={onChange} onClose={() => onOpen(null)} bd={bd} spaceText={spaceText} />
                  <button type="button" onClick={() => confirm(s.slot, i)} className="btn btn-primary mt-3 h-11 w-full">
                    {i === steps.length - 1 ? t(lang, "rq.confirmLast") : t(lang, "rq.confirm")} →
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {(pending === 0 || readOnly) ? (
        <div className="pt-2">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, "rq.others")}</p>
          {others}
        </div>
      ) : null}
    </div>
  );
}
