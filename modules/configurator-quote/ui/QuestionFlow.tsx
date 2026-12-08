"use client";
// The right-hand panel as a guided wizard: one question at a time. Answered questions fold into a short
// summary line above (tap to change); questions not reached yet are not shown; below sits only the price.
// Order: building height → panels → inverter → structure → nuts & bolts → lightning arrester type → LA extender → earthing.
// The answers are kept in the selection (answers.rq_<step>) so a saved quote reopens where it was.
import { useState } from "react";
import { findOption, inr, inrSigned, price, toBengaliDigits, type PriceResult, type Selection } from "../engine";
import { mft, t, tx, type Lang } from "../i18n";
import { SlotSheet } from "./SlotSheet";
import type { ClientCatalog } from "./types";

export const REQUIRED_STEPS = [
  { slot: "building", q: "rq.building" },
  { slot: "panels", q: "rq.panels" },
  { slot: "inverter", q: "rq.inverter" },
  { slot: "structure", q: "rq.structure" },
  { slot: "hardware", q: "rq.hardware" },
  { slot: "la", q: "rq.la" },
  { slot: "la_ext", q: "rq.laExt" },
  { slot: "earthing", q: "rq.earthing" },
] as const;
/** Steps that are not a catalogue slot of their own → the slot they belong to (3D focus, locks). */
export const STEP_SLOT: Record<string, string> = { la_ext: "la" };

const flag = (slot: string) => `rq_${slot}`;
export function requiredSteps(data: ClientCatalog, result: PriceResult) {
  return REQUIRED_STEPS.filter((s) => {
    const slot = STEP_SLOT[s.slot] ?? s.slot;
    if (!data.catalog.slots.some((x) => x.key === slot)) return false;
    if (result.lines.find((l) => l.slotKey === slot)?.locked) return false;
    return s.slot !== "la_ext" || !!result.la;
  });
}
export const isAnswered = (sel: Selection, slot: string) => sel.answers?.[flag(slot)] === true;
export function pendingCount(data: ClientCatalog, sel: Selection, result: PriceResult) {
  return requiredSteps(data, result).filter((s) => !isAnswered(sel, s.slot)).length;
}
/** The step the wizard shows (the first unanswered one), as a slot key for the 3D focus. */
export function activeSlot(data: ClientCatalog, sel: Selection, result: PriceResult) {
  const s = requiredSteps(data, result).find((x) => !isAnswered(sel, x.slot))?.slot;
  return s ? (STEP_SLOT[s] ?? s) : null;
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
  const active = readOnly ? null : (open && steps.some((s) => s.slot === open) ? open : firstOpen);
  const pending = steps.filter((s) => !isAnswered(selection, s.slot)).length;
  const answered = steps.filter((s) => isAnswered(selection, s.slot)).length;
  const N = (n: number) => (bd ? toBengaliDigits(String(n)) : String(n));
  const M = (m: number) => (bd ? toBengaliDigits(mft(m, lang)) : mft(m, lang));
  const la = result.la;
  const laLine = result.lines.find((l) => l.slotKey === "la")?.amount ?? 0;

  const confirm = (slot: string, i: number) => {
    onChange({ ...selection, answers: { ...(selection.answers ?? {}), [flag(slot)]: true } });
    const next = steps.slice(i + 1).find((s) => !isAnswered(selection, s.slot));
    onOpen(next ? next.slot : null);
  };
  const back = (i: number) => { const prev = steps[i - 1]; if (prev) onOpen(prev.slot); };

  const summaryOf = (step: string) => {
    const slot = STEP_SLOT[step] ?? step;
    const o = findOption(data.catalog, slot, result.choices[slot]);
    if (step === "panels") return `${tx(lang, o?.name)} × ${N(result.panelCount)}`;
    if (step === "inverter") return `${data.brands.find((b) => b.key === o?.brandKey)?.name ?? tx(lang, o?.name)} · ${N(result.inverter?.acKw ?? 0)} kW`;
    if (step === "building") return `${floorName(result.floors, lang, bd)} · ${tx(lang, o?.name)}`;
    if (step === "la_ext") return la?.units ? `${N(la.units)} × ${M(la.unitM)}${la.mandatory ? ` · ${t(lang, "laq.compulsory")}` : ""}` : t(lang, "la.noShort");
    if (step === "structure") return `${tx(lang, o?.name)}${result.structure ? ` · ${t(lang, result.structure.tiers === 1 ? "str.tier1" : "str.tierN", { n: result.structure.tiers }, { bengaliDigits: bd })}` : ""}${spaceShort ? ` · ${spaceShort}` : ""}`;
    return tx(lang, o?.name);
  };
  const amountOf = (step: string) => {
    if (step === "la") return laLine - (la?.amount ?? 0);
    if (step === "building") { // building work + the longer cable, against the floors in the base price
      try { return result.total - price(data.catalog, { ...selection, floors: null }).total; } catch { return 0; }
    }
    if (step === "la_ext") return la?.amount ?? 0;
    return result.lines.find((l) => l.slotKey === step)?.amount ?? 0;
  };
  const Amt = ({ v }: { v: number }) => (
    <span className={`num shrink-0 text-xs font-bold ${v > 0 ? "text-ink" : v < 0 ? "text-money-600" : "text-muted"}`}>{v === 0 ? t(lang, "comp.included") : inrSigned(v, { bengaliDigits: bd })}</span>
  );

  return (
    <div className="space-y-2.5 px-4 pb-4">
      {!readOnly && pending > 0 && (
        <div className="pt-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm font-bold text-ink">{t(lang, "rq.title", { n: steps.length }, { bengaliDigits: bd })}</p>
            <span className="num text-xs font-semibold text-muted">{N(answered)}/{N(steps.length)}</span>
          </div>
          <div className="mt-1.5 flex gap-1" aria-hidden>
            {steps.map((s) => <span key={s.slot} className={`h-1.5 flex-1 rounded-full ${isAnswered(selection, s.slot) ? "bg-money-500" : s.slot === active ? "bg-brand-500" : "bg-slate-200"}`} />)}
          </div>
        </div>
      )}
      <ol className="space-y-2">
        {steps.map((s, i) => {
          const done = readOnly || isAnswered(selection, s.slot);
          const isOpen = active === s.slot;
          if (!done && !isOpen) return null; // not reached yet: not shown
          const slotKey = STEP_SLOT[s.slot] ?? s.slot;
          const slot = data.catalog.slots.find((x) => x.key === slotKey)!;
          if (!isOpen) {
            return (
              <li key={s.slot}>
                <button type="button" disabled={readOnly} onClick={() => onOpen(s.slot)} aria-label={`${t(lang, "rq.change")}: ${t(lang, s.q)}`}
                  className="flex w-full items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left ring-1 ring-slate-200 hover:ring-slate-300">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-money-500 text-[11px] font-bold text-white">✓</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted">{s.slot === "la_ext" ? t(lang, "la.title") : tx(lang, slot.name)}</span>
                    <span className="block truncate text-[13px] font-semibold text-ink">{summaryOf(s.slot)}</span>
                  </span>
                  <Amt v={amountOf(s.slot)} />
                  {!readOnly && <span className="text-xs font-semibold text-brand-600">{t(lang, "rq.change")}</span>}
                </button>
              </li>
            );
          }
          return (
            <li key={s.slot} className="cq-question rounded-2xl bg-white p-4 shadow-sm ring-2 ring-brand-500">
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-600">{t(lang, "rq.step", { n: i + 1, of: steps.length }, { bengaliDigits: bd })}</span>
                <Amt v={amountOf(s.slot)} />
              </div>
              <h3 className="mt-2 text-base font-bold leading-snug text-ink">{t(lang, s.q)}</h3>
              <div className="mt-3">
                {s.slot === "building" && <FloorsQuestion data={data} result={result} selection={selection} lang={lang} bd={bd} onChange={onChange} />}
                {s.slot === "la_ext"
                  ? <LaExtenderQuestion result={result} selection={selection} lang={lang} bd={bd} staff={staff} onChange={onChange} />
                  : <SlotSheet embedded staff={staff} slotKey={s.slot} data={data} selection={selection} result={result} lang={lang} locked={readOnly} onChange={onChange} onClose={() => onOpen(null)} bd={bd} spaceText={spaceText} />}
              </div>
              <div className="mt-4 flex gap-2">
                {i > 0 && <button type="button" onClick={() => back(i)} className="btn h-11 bg-white px-4 ring-1 ring-slate-200">← {t(lang, "rq.back")}</button>}
                <button type="button" onClick={() => confirm(s.slot, i)} className="btn btn-primary h-11 flex-1">
                  {pending <= 1 && !steps.slice(i + 1).some((x) => !isAnswered(selection, x.slot)) ? t(lang, "rq.confirmLast") : t(lang, "rq.confirm")} →
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {(pending === 0 || readOnly) && !active ? (
        <div className="pt-2">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, "rq.others")}</p>
          {others}
        </div>
      ) : null}
    </div>
  );
}

/** "Do you need an LA extender?" — one 3 m piece; compulsory on high-rise. Staff may enter the site's metres. */
function LaExtenderQuestion({ result, selection, lang, bd, staff, onChange }: { result: PriceResult; selection: Selection; lang: Lang; bd: boolean; staff: boolean; onChange: (s: Selection) => void }) {
  const la = result.la;
  const [m, setM] = useState(selection.laExtensionM != null ? String(selection.laExtensionM) : "");
  const [note, setNote] = useState(selection.laNote ?? "");
  if (!la) return null;
  const N = (n: number) => (bd ? toBengaliDigits(String(n)) : String(n));
  const piece = mft(la.unitM, lang);
  const want = la.units > 0;
  const set = (v: boolean) => onChange({ ...selection, answers: { ...(selection.answers ?? {}), laExtender: v } });
  const card = (on: boolean, title: string, sub: string, price: string, onClick?: () => void, disabled = false) => (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
      className={`w-full rounded-2xl p-3.5 text-left ring-1 transition ${on ? "bg-brand-50 ring-2 ring-brand-500" : "bg-white ring-slate-200 hover:ring-slate-300"} ${disabled && !on ? "opacity-50" : ""}`}>
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ring-2 ${on ? "bg-brand-600 ring-brand-600" : "ring-slate-300"}`}>{on && <i className="h-1.5 w-1.5 rounded-full bg-white" />}</span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{title}</span><span className="mt-0.5 block text-xs text-muted">{sub}</span></span>
        <span className={`num shrink-0 text-sm font-bold ${on ? "text-brand-600" : "text-ink"}`}>{price}</span>
      </div>
    </button>
  );
  const apply = () => {
    const v = m.trim() === "" ? null : Math.max(0, Math.min(30, Number(m.replace(",", "."))));
    onChange({ ...selection, laExtensionM: v != null && Number.isFinite(v) ? v : null, laNote: note.trim() || null });
  };
  return (
    <div className="space-y-2">
      {la.mandatory && <p className="rounded-xl bg-energy-50 px-3 py-2 text-[13px] font-semibold text-energy-600">⚡ {t(lang, "la.needed", { m: piece }, { bengaliDigits: bd })}</p>}
      {card(!want, t(lang, "laq.no"), t(lang, "laq.noSub"), t(lang, "comp.included"), () => set(false), la.mandatory || la.override)}
      {card(want, la.units > 1 ? t(lang, "laq.many", { n: N(la.units), m: piece }) : t(lang, "laq.yes", { m: piece }), t(lang, la.mandatory ? "laq.yesHighrise" : "laq.yesSub"),
        `+${inr(Math.max(la.units, 1) * la.rate, { bengaliDigits: bd })}`, () => set(true), la.override)}
      {la.note && <p className="text-xs text-muted">📝 {la.note}</p>}
      {staff && (
        <div className="mt-2 rounded-xl bg-slate-50 p-2.5">
          <div className="text-xs font-semibold text-muted">{t(lang, "la.staff")}</div>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <input inputMode="decimal" value={m} onChange={(e) => setM(e.target.value)} placeholder={N(la.metres)} aria-label={t(lang, "la.metres")} className="h-9 w-20 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" />
            <span className="self-center text-xs text-muted">{t(lang, "la.metres")}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={t(lang, "la.note")} aria-label={t(lang, "la.note")} className="h-9 min-w-[10rem] flex-1 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" />
            <button type="button" onClick={apply} className="btn h-9 bg-ink px-3 text-xs text-white">{t(lang, "la.apply")}</button>
          </div>
          {la.override && <button type="button" onClick={() => { setM(""); onChange({ ...selection, laExtensionM: null }); }} className="mt-1 text-xs font-semibold text-energy-600 underline">{t(lang, "la.reset")}</button>}
        </div>
      )}
    </div>
  );
}

const floorName = (n: number, lang: Lang, bd: boolean) => (n === 0 ? t(lang, "comp.ground") : t(lang, "comp.floorsLabel", { n }, { bengaliDigits: bd }));

/** "How tall is your building?" — G+1 is in the base price; every floor above adds building work and cable. */
function FloorsQuestion({ data, result, selection, lang, bd, onChange }: { data: ClientCatalog; result: PriceResult; selection: Selection; lang: Lang; bd: boolean; onChange: (s: Selection) => void }) {
  const cur = result.floors;
  const choices = [0, 1, 2, 3, 4, ...(cur > 4 ? [cur] : [])];
  const delta = (n: number) => { try { return price(data.catalog, { ...selection, floors: n }).total - result.total; } catch { return 0; } };
  const base = price(data.catalog, { ...selection, floors: null }).floors; // floors in the base price (G+1)
  const included = (n: number) => n === base;
  return (
    <div className="mb-4">
      <div className="grid grid-cols-3 gap-2">
        {choices.map((n) => {
          const on = n === cur;
          const d = delta(n);
          return (
            <button key={n} type="button" aria-pressed={on} onClick={() => onChange({ ...selection, floors: n })}
              className={`rounded-2xl p-3 text-center ring-1 transition ${on ? "bg-brand-50 ring-2 ring-brand-500" : "bg-white ring-slate-200 hover:ring-slate-300"}`}>
              <span className="block text-lg font-extrabold text-ink">{n === 0 ? "G" : `G+${bd ? toBengaliDigits(String(n)) : n}`}</span>
              <span className={`num mt-0.5 block text-[11px] font-semibold ${on ? "text-brand-600" : d > 0 ? "text-ink" : d < 0 ? "text-money-600" : "text-muted"}`}>
                {on ? (included(n) ? t(lang, "comp.included") : "✓") : d === 0 ? t(lang, "comp.included") : inrSigned(d, { bengaliDigits: bd })}
              </span>
            </button>
          );
        })}
        <button type="button" onClick={() => onChange({ ...selection, floors: Math.min(20, Math.max(5, cur + 1)) })}
          className="rounded-2xl bg-white p-3 text-center ring-1 ring-slate-200 hover:ring-slate-300">
          <span className="block text-lg font-extrabold text-ink">G+5+</span>
          <span className="mt-0.5 block text-[11px] font-semibold text-muted">{t(lang, "fq.more")}</span>
        </button>
      </div>
      <p className="mt-2 text-xs text-muted">{t(lang, "fq.note", { amt: inr(Math.max(0, delta(3) - delta(2)), { bengaliDigits: bd }), m: t(lang, "comp.cableM", { m: result.cableM }) }, { bengaliDigits: bd })}</p>
      <p className="mt-3 text-[13px] font-semibold text-ink">{t(lang, "fq.access")}</p>
    </div>
  );
}
