"use client";
// The right-hand panel as a guided wizard: one question at a time. Answered questions fold into a short
// summary line above (tap to change); questions not reached yet are not shown; below sits only the price.
// Order: building height → roof (RCC / tin shed + which way it slopes) → panels → inverter → structure (low / high
// rise, or the sheet-roof mount) → single / double tier → nuts & bolts → lightning arrester → LA extender → earthing.
// The answers are kept in the selection (answers.rq_<step>) so a saved quote reopens where it was.
import { useEffect, useRef, useState } from "react";
import { findOption, inr, inrSigned, toBengaliDigits, type PriceResult, type Selection } from "../engine";
import { mft, t, tx, type Lang } from "../i18n";
import { SlotSheet } from "./SlotSheet";
import type { ClientCatalog } from "./types";
import { usePricer, type Pricer } from "./pricer";

/** Total of a selection (with the same discount) minus the current total; NaN while the price is on its way, 0 when it
 *  cannot be priced. */
const diffOf = (pricer: Pricer, s: Selection, now: PriceResult) => { const r = pricer.run(s, { discount: now.discount }); return r === undefined ? NaN : r ? r.total - now.total : 0; };
/** inrSigned that shows "…" for a price on its way. */
const signed = (v: number, bd: boolean) => (Number.isNaN(v) ? "…" : inrSigned(v, { bengaliDigits: bd }));
import { optionKey, questionKey } from "../voice/scripts";
import { useVoice } from "./voice";

export const REQUIRED_STEPS = [
  { slot: "building", q: "rq.building" },
  { slot: "roof", q: "rq.roof" },
  { slot: "panels", q: "rq.panels" },
  { slot: "inverter", q: "rq.inverter" },
  { slot: "structure", q: "rq.structure" },
  { slot: "tier", q: "rq.tier" },
  { slot: "walkway", q: "rq.walkway" },
  { slot: "hardware", q: "rq.hardware" },
  { slot: "la", q: "rq.la" },
  { slot: "la_ext", q: "rq.laExt" },
  { slot: "earthing", q: "rq.earthing" },
] as const;
/** Steps that are not a catalogue slot of their own → the slot they belong to (3D focus, locks). */
export const STEP_SLOT: Record<string, string> = { la_ext: "la", roof: "building", tier: "structure" };
const TIN = ["TIN_SHED", "ASBESTOS"];
export const isSheetRoof = (sel: Selection) => TIN.includes(String(sel.roofType ?? ""));
/** Single vs double tier is a question only where the structure has designs of both kinds for this panel count. */
const hasTierChoice = (r: PriceResult) => !!r.structure && r.structure.alternatives.some((a) => a.tiers !== r.structure!.tiers);

const flag = (slot: string) => `rq_${slot}`;
export function requiredSteps(data: ClientCatalog, result: PriceResult) {
  return REQUIRED_STEPS.filter((s) => {
    const slot = STEP_SLOT[s.slot] ?? s.slot;
    if (!data.catalog.slots.some((x) => x.key === slot)) return false;
    if (result.lines.find((l) => l.slotKey === slot)?.locked) return false;
    if (s.slot === "tier") return hasTierChoice(result);
    // Walkway: a question on sheet roofs only. LA extender: not on sheet roofs (the arrester sits on the shed frame).
    if (s.slot === "walkway") return TIN.includes(String(result.roofType ?? ""));
    return s.slot !== "la_ext" || (!!result.la && !TIN.includes(String(result.roofType ?? "")));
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
  const pricer = usePricer(data.catalog);
  const steps = requiredSteps(data, result);
  const firstOpen = steps.find((s) => !isAnswered(selection, s.slot))?.slot ?? null;
  const active = readOnly ? null : (open && steps.some((s) => s.slot === open) ? open : firstOpen);
  const pending = steps.filter((s) => !isAnswered(selection, s.slot)).length;
  const answered = steps.filter((s) => isAnswered(selection, s.slot)).length;
  const N = (n: number) => (bd ? toBengaliDigits(String(n)) : String(n));
  const M = (m: number) => (bd ? toBengaliDigits(mft(m, lang)) : mft(m, lang));
  const la = result.la;
  const laLine = result.lines.find((l) => l.slotKey === "la")?.amount ?? 0;

  // ---- voice guide: the question when it opens, then a word on each choice made in it
  const voice = useVoice();
  const sheet = isSheetRoof(selection);
  const clipOf = (step: string | null): string | null => {
    if (!step) return null;
    if (step === "roof") return selection.roofType ? `o.roof.${sheet ? "TIN_SHED" : "RCC"}` : null;
    if (step === "tier") return result.structure ? `o.tier.${result.structure.tiers === 1 ? 1 : 2}` : null;
    if (step === "la_ext") return result.la ? `o.la_ext.${result.la.units > 0 ? "yes" : "no"}` : null;
    const o = findOption(data.catalog, step, result.choices[step]);
    return o ? optionKey(step, o.key, o.spec, data.brands.find((b) => b.key === o.brandKey)?.name) : null;
  };
  const clip = clipOf(active);
  const heard = useRef<{ step: string | null; clip: string | null; intro: boolean }>({ step: null, clip: null, intro: false });
  useEffect(() => {
    const h = heard.current;
    if (readOnly || !active) { h.step = active; return; }
    if (h.step !== active) {
      const first = !h.intro && answered === 0;
      h.intro = true;
      h.step = active; h.clip = clip;
      voice.play([first ? "intro" : null, questionKey(active, sheet)]);
    } else if (clip !== h.clip) {
      h.clip = clip;
      voice.play(clip, { onTap: true });
    }
  }, [active, clip]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (step === "roof") return selection.roofType ? `${t(lang, `roof.${selection.roofType}` as "roof.RCC")}${isSheetRoof(selection) && selection.answers?.roofFacing ? ` · ${t(lang, `facing.${selection.answers.roofFacing}` as "facing.S")}` : ""}` : "—";
    if (step === "tier") return result.structure ? t(lang, result.structure.tiers === 1 ? "str.tier1" : "str.tierN", { n: result.structure.tiers }, { bengaliDigits: bd }) : "—";
    if (step === "building") return `${floorName(result.floors, lang, bd)} · ${tx(lang, o?.name)}`;
    if (step === "la_ext") return la?.units ? `${N(la.units)} × ${M(la.unitM)}${la.mandatory ? ` · ${t(lang, "laq.compulsory")}` : ""}` : t(lang, "la.noShort");
    if (step === "structure") return `${tx(lang, o?.name)}${spaceShort ? ` · ${spaceShort}` : ""}`;
    return tx(lang, o?.name);
  };
  const amountOf = (step: string) => {
    if (step === "la") return laLine - (la?.amount ?? 0);
    if (step === "building") { // building work + the longer cable, against the floors in the base price
      const d = diffOf(pricer, { ...selection, floors: null }, result);
      return d === 0 ? 0 : -d;
    }
    if (step === "la_ext") return la?.amount ?? 0;
    if (step === "roof") return 0;
    if (step === "tier") { // against the band's default design
      const st = result.structure; if (!st) return 0;
      const r = pricer.run({ ...selection, structureTiers: null });
      if (r === undefined) return NaN;
      const b = r?.structure; return b ? st.cost - b.cost : 0;
    }
    return result.lines.find((l) => l.slotKey === step)?.amount ?? 0;
  };
  const Amt = ({ v }: { v: number }) => (
    <span className={`num shrink-0 text-xs font-bold ${v > 0 ? "text-ink" : v < 0 ? "text-money-600" : "text-muted"}`}>{v === 0 ? t(lang, "comp.included") : signed(v, bd)}</span>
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
                  className="tip-in flex w-full items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left ring-1 ring-slate-200 transition hover:shadow-sm hover:ring-slate-300">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-money-500 text-[11px] font-bold text-white">✓</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted">{s.slot === "la_ext" ? t(lang, "la.title") : s.slot === "roof" ? t(lang, "roof.label") : s.slot === "tier" ? t(lang, "tier.label") : tx(lang, slot.name)}</span>
                    <span className="block truncate text-[13px] font-semibold text-ink">{summaryOf(s.slot)}</span>
                  </span>
                  <Amt v={amountOf(s.slot)} />
                  {!readOnly && <span className="text-xs font-semibold text-brand-600">{t(lang, "rq.change")}</span>}
                </button>
              </li>
            );
          }
          return (
            <li key={s.slot} className="cq-question reveal rounded-3xl bg-white p-4 shadow-[0_10px_30px_rgba(15,30,69,0.10)] ring-2 ring-brand-500 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-600">{t(lang, "rq.step", { n: i + 1, of: steps.length }, { bengaliDigits: bd })}</span>
                <Amt v={amountOf(s.slot)} />
              </div>
              <h3 className="mt-2 text-base font-bold leading-snug text-ink">{t(lang, s.slot === "structure" && isSheetRoof(selection) ? "rq.structureTin" : s.q)}</h3>
              <div className="mt-3">
                {s.slot === "building" && <FloorsQuestion data={data} result={result} selection={selection} lang={lang} bd={bd} onChange={onChange} />}
                {s.slot === "roof" ? <RoofQuestion data={data} selection={selection} lang={lang} onChange={onChange} />
                  : s.slot === "walkway" ? <WalkwayQuestion data={data} result={result} selection={selection} lang={lang} bd={bd} onChange={onChange} />
                  : s.slot === "tier" ? <TierQuestion result={result} selection={selection} lang={lang} bd={bd} onChange={onChange} />
                  : s.slot === "la_ext"
                  ? <LaExtenderQuestion result={result} selection={selection} lang={lang} bd={bd} staff={staff} onChange={onChange} />
                  : <SlotSheet embedded staff={staff} slotKey={s.slot} data={data} selection={selection} result={result} lang={lang} locked={readOnly} onChange={onChange} onClose={() => onOpen(null)} bd={bd} spaceText={spaceText} />}
                {s.slot === "building" && <div className="mt-3"><IncludedMaterials data={data} lang={lang} /></div>}
              </div>
              <div className="mt-4 flex gap-2">
                {i > 0 && <button type="button" onClick={() => back(i)} className="btn h-11 bg-white px-4 ring-1 ring-slate-200">← {t(lang, "rq.back")}</button>}
                <button type="button" onClick={() => confirm(s.slot, i)} disabled={s.slot === "roof" && (!selection.roofType || (isSheetRoof(selection) && !selection.answers?.roofFacing))} className="btn btn-primary h-11 flex-1 disabled:opacity-50">
                  {pending <= 1 && !steps.slice(i + 1).some((x) => !isAnswered(selection, x.slot)) ? t(lang, "rq.confirmLast") : t(lang, "rq.confirm")} →
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {(pending === 0 || readOnly) && !active ? (
        <div className="pt-2">
          <div className="mb-3"><IncludedMaterials data={data} lang={lang} /></div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, "rq.others")}</p>
          {others}
        </div>
      ) : null}
    </div>
  );
}

/** "Do you need an LA extender?" — one 3 m piece; compulsory on high-rise. Staff may enter the site's metres. */
/** What the base price includes (up to G+1), with the make — admins edit the list. */
export function IncludedMaterials({ data, lang, open = false }: { data: ClientCatalog; lang: Lang; open?: boolean }) {
  const list = data.catalog.settings.includedMaterials ?? [];
  if (!list.length) return null;
  return (
    <details open={open} className="group rounded-2xl bg-money-50/60 p-3 ring-1 ring-money-500/20">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-bold text-ink">
        <span>✓ {t(lang, "inc.title")}</span><span className="text-xs font-semibold text-money-600 group-open:hidden">{t(lang, "inc.show")}</span>
      </summary>
      <ul className="mt-2 space-y-1.5">
        {list.map((m, i) => (
          <li key={i} className="flex gap-2 text-[13px]">
            <span className="mt-0.5 text-money-600">✓</span>
            <span><b className="text-ink">{tx(lang, m.name)}</b> <span className="text-muted">— {tx(lang, m.detail)}</span></span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const Choice = ({ on, title, sub, right, onClick, icon }: { on: boolean; title: string; sub?: string; right?: string; onClick: () => void; icon?: React.ReactNode }) => (
  <button type="button" aria-pressed={on} onClick={onClick}
    className={`w-full rounded-2xl p-3.5 text-left ring-1 transition duration-200 active:scale-[0.985] ${on ? "bg-brand-50 shadow-sm ring-2 ring-brand-500" : "bg-white ring-slate-200 hover:-translate-y-px hover:shadow-md hover:ring-slate-300"}`}>
    <div className="flex items-center gap-3">
      {icon ?? <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ring-2 ${on ? "bg-brand-600 ring-brand-600" : "ring-slate-300"}`}>{on && <i className="h-1.5 w-1.5 rounded-full bg-white" />}</span>}
      <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{title}</span>{sub && <span className="mt-0.5 block text-xs text-muted">{sub}</span>}</span>
      {right && <span className={`num shrink-0 text-sm font-bold ${on ? "text-brand-600" : "text-ink"}`}>{right}</span>}
    </div>
  </button>
);

/** Small roof pictogram: flat RCC with parapet, or a sheet roof sloping the given way (seen from the south). */
function RoofIcon({ kind }: { kind: string }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinejoin: "round" as const };
  return (
    <svg viewBox="0 0 48 32" className="h-8 w-12 shrink-0 text-brand-600" aria-hidden>
      {kind === "RCC" ? <><path d="M6 12h36v16H6z" {...p} /><path d="M4 12V8h40v4" {...p} /></>
        : kind === "EW" ? <><path d="M8 16h32v12H8z" {...p} /><path d="M4 18 24 5l20 13" {...p} /></>
        : kind === "NS" ? <><path d="M8 14h32v14H8z" {...p} /><path d="M4 14h40M8 14l4-8h24l4 8" {...p} /></>
        : kind === "E" ? <><path d="M8 12h32v16H8z" {...p} /><path d="M6 6l38 8" {...p} /></>
        : kind === "W" ? <><path d="M8 12h32v16H8z" {...p} /><path d="M4 14 42 6" {...p} /></>
        : kind === "N" ? <><path d="M8 12h32v16H8z" {...p} /><path d="M4 14h40M6 14l2-6h32l2 6" {...p} opacity={0.5} /></>
        : <><path d="M8 12h32v16H8z" {...p} /><path d="M4 12h40M6 12l2-6h32l2 6" {...p} /></>}
    </svg>
  );
}

const FACINGS = ["S", "N", "EW", "E", "W", "NS"] as const;
function RoofQuestion({ data, selection, lang, onChange }: { data: ClientCatalog; selection: Selection; lang: Lang; onChange: (s: Selection) => void }) {
  const tin = isSheetRoof(selection);
  const has = (k: string) => data.catalog.options.some((o) => o.slotKey === "structure" && o.key === k);
  const setRoof = (rt: "RCC" | "TIN_SHED") => {
    const choices = { ...selection.choices };
    const cur = choices.structure;
    const sheetMounts = ["tin_rail", "flush"];
    if (rt === "TIN_SHED" && !sheetMounts.includes(cur ?? "") && has("tin_rail")) choices.structure = "tin_rail";
    if (rt === "RCC" && sheetMounts.includes(cur ?? "")) delete choices.structure;
    if (rt === "RCC") delete choices.walkway; // no walkway on a slab roof
    onChange({ ...selection, roofType: rt, choices, answers: { ...(selection.answers ?? {}), roofType: rt, ...(rt === "RCC" ? { roofFacing: null, walkway: null, rq_walkway: null } : {}) } });
  };
  const setFacing = (f: string) => onChange({ ...selection, answers: { ...(selection.answers ?? {}), roofFacing: f } });
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Choice on={selection.roofType === "RCC"} title={t(lang, "roof.RCC")} sub={t(lang, "roof.RCCSub")} onClick={() => setRoof("RCC")} icon={<RoofIcon kind="RCC" />} />
        <Choice on={tin} title={t(lang, "roof.TIN_SHED")} sub={t(lang, "roof.TINSub")} onClick={() => setRoof("TIN_SHED")} icon={<RoofIcon kind="S" />} />
      </div>
      {tin && (
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-sm font-bold text-ink">{t(lang, "rq.facing")}</p>
          <p className="mt-0.5 text-xs text-muted">{t(lang, "rq.facingSub")}</p>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {FACINGS.map((f) => {
              const on = selection.answers?.roofFacing === f;
              return (
                <button key={f} type="button" aria-pressed={on} onClick={() => setFacing(f)}
                  className={`flex flex-col items-center gap-1 rounded-xl p-2 text-center text-xs font-semibold ring-1 ${on ? "bg-brand-50 text-brand-700 ring-2 ring-brand-500" : "bg-white text-ink ring-slate-200 hover:ring-slate-300"}`}>
                  <RoofIcon kind={f} />{t(lang, `facing.${f}` as "facing.S")}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function TierQuestion({ result, selection, lang, bd, onChange }: { result: PriceResult; selection: Selection; lang: Lang; bd: boolean; onChange: (s: Selection) => void }) {
  const st = result.structure;
  if (!st) return null;
  const all = [{ designKey: st.designKey, tiers: st.tiers, maxPanels: st.maxPanels, cost: st.cost }, ...st.alternatives]
    .filter((d, k, arr) => arr.findIndex((x) => x.tiers === d.tiers) === k).sort((a, b) => a.tiers - b.tiers);
  return (
    <div className="space-y-2">
      {all.map((d) => (
        <Choice key={d.designKey} on={d.tiers === st.tiers} onClick={() => onChange({ ...selection, structureTiers: d.tiers })}
          title={t(lang, d.tiers === 1 ? "str.tier1" : "str.tierN", { n: d.tiers }, { bengaliDigits: bd })}
          sub={t(lang, d.tiers === 1 ? "tier.oneSub" : "tier.twoSub")}
          right={d.tiers === st.tiers ? "✓" : inrSigned(d.cost - st.cost, { bengaliDigits: bd })}
          icon={<TierIcon n={d.tiers} />} />
      ))}
    </div>
  );
}
/** Sheet roofs only: a GI walkway along the rows lets a person walk over the shed to clean the panels;
 *  without it nobody can step on the sheet. The price comes from the walkway slot's own option. */
function WalkwayQuestion({ data, result, selection, lang, bd, onChange }: { data: ClientCatalog; result: PriceResult; selection: Selection; lang: Lang; bd: boolean; onChange: (s: Selection) => void }) {
  const pricer = usePricer(data.catalog);
  const opts = data.catalog.options.filter((o) => o.slotKey === "walkway" && result.optionStatus.walkway?.[o.key] !== "HIDDEN" && result.optionStatus.walkway?.[o.key] !== "INCOMPATIBLE");
  const yes = opts.find((o) => o.key !== "none");
  const no = opts.find((o) => o.key === "none");
  if (!yes || !no) return null;
  const cur = result.choices.walkway;
  const set = (key: string, v: "YES" | "NO") => onChange({ ...selection, choices: { ...selection.choices, walkway: key }, answers: { ...(selection.answers ?? {}), walkway: v } });
  const delta = (key: string) => diffOf(pricer, { ...selection, choices: { ...selection.choices, walkway: key } }, result);
  return (
    <div className="space-y-2">
      <Choice on={cur === yes.key} onClick={() => set(yes.key, "YES")} title={t(lang, "walk.yes")} sub={t(lang, "walk.yesSub")}
        right={cur === yes.key ? "✓" : signed(delta(yes.key), bd)} icon={<WalkIcon walk />} />
      <Choice on={cur !== yes.key} onClick={() => set(no.key, "NO")} title={t(lang, "walk.no")} sub={t(lang, "walk.noSub")}
        right={cur !== yes.key ? "✓" : signed(delta(no.key), bd)} icon={<WalkIcon walk={false} />} />
    </div>
  );
}
function WalkIcon({ walk }: { walk: boolean }) {
  return (
    <svg viewBox="0 0 48 32" className={`h-8 w-12 shrink-0 ${walk ? "text-brand-600" : "text-slate-400"}`} aria-hidden>
      <path d="M2 28 L24 18 L46 28" fill="none" stroke="currentColor" strokeWidth={2} />
      {walk && <rect x={10} y={21.5} width={28} height={2} rx={1} fill="currentColor" />}
      <circle cx={24} cy={4} r={2.2} fill="currentColor" />
      <path d="M24 6.5 V13 M24 13 L21 18 M24 13 L27 18 M24 8.5 L20.5 11.5 M24 8.5 L27.5 11.5" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" fill="none" />
      {!walk && <path d="M14 2 L34 20 M34 2 L14 20" stroke="#dc2626" strokeWidth={2} strokeLinecap="round" />}
    </svg>
  );
}

function TierIcon({ n }: { n: number }) {
  return (
    <svg viewBox="0 0 48 32" className="h-8 w-12 shrink-0 text-brand-600" aria-hidden>
      {Array.from({ length: n === 1 ? 4 : 3 }, (_, c) => Array.from({ length: Math.min(n, 2) }, (_, r) => (
        <rect key={`${c}${r}`} x={4 + c * (n === 1 ? 10.5 : 14)} y={n === 1 ? 10 : 4 + r * 13} width={n === 1 ? 9 : 12} height={n === 1 ? 14 : 11} rx={1} fill="currentColor" opacity={0.85} />
      )))}
    </svg>
  );
}

function LaExtenderQuestion({ result, selection, lang, bd, onChange }: { result: PriceResult; selection: Selection; lang: Lang; bd: boolean; staff?: boolean; onChange: (s: Selection) => void }) {
  const la = result.la;
  if (!la) return null;
  const N = (n: number) => (bd ? toBengaliDigits(String(n)) : String(n));
  const piece = mft(la.unitM, lang);
  const want = la.units > 0;
  // a choice clears any earlier staff metres so the two cards always do what they say
  const set = (v: boolean) => onChange({ ...selection, laExtensionM: null, answers: { ...(selection.answers ?? {}), laExtender: v } });
  const card = (on: boolean, title: string, sub: string, price: string, onClick: () => void) => (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={`w-full rounded-2xl p-3.5 text-left ring-1 transition ${on ? "bg-brand-50 ring-2 ring-brand-500" : "bg-white ring-slate-200 hover:ring-slate-300"}`}>
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ring-2 ${on ? "bg-brand-600 ring-brand-600" : "ring-slate-300"}`}>{on && <i className="h-1.5 w-1.5 rounded-full bg-white" />}</span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{title}</span><span className="mt-0.5 block text-xs text-muted">{sub}</span></span>
        <span className={`num shrink-0 text-sm font-bold ${on ? "text-brand-600" : "text-ink"}`}>{price}</span>
      </div>
    </button>
  );
  return (
    <div className="space-y-2">
      {la.mandatory && <p className="rounded-xl bg-energy-50 px-3 py-2 text-[13px] font-semibold text-energy-600">⚡ {t(lang, "la.needed", { m: piece }, { bengaliDigits: bd })}</p>}
      {card(!want, t(lang, "laq.no"), t(lang, "laq.noSub"), t(lang, "comp.included"), () => set(false))}
      {card(want, la.units > 1 ? t(lang, "laq.many", { n: N(la.units), m: piece }) : t(lang, "laq.yes", { m: piece }), t(lang, la.mandatory ? "laq.yesHighrise" : "laq.yesSub"),
        `+${inr(Math.max(la.units, 1) * la.rate, { bengaliDigits: bd })}`, () => set(true))}
      {la.note && <p className="text-xs text-muted">📝 {la.note}</p>}
    </div>
  );
}

const floorName = (n: number, lang: Lang, bd: boolean) => (n === 0 ? t(lang, "comp.ground") : t(lang, "comp.floorsLabel", { n }, { bengaliDigits: bd }));

/** "How tall is your building?" — G+1 is in the base price; every floor above adds building work and cable. */
function FloorsQuestion({ data, result, selection, lang, bd, onChange }: { data: ClientCatalog; result: PriceResult; selection: Selection; lang: Lang; bd: boolean; onChange: (s: Selection) => void }) {
  const cur = result.floors;
  const choices = [0, 1, 2, 3, 4, ...(cur > 4 ? [cur] : [])];
  const pricer = usePricer(data.catalog);
  const delta = (n: number) => diffOf(pricer, { ...selection, floors: n }, result);
  const base = pricer.run({ ...selection, floors: null }, { discount: result.discount })?.floors; // floors in the base price (G+1)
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
                {on ? (included(n) ? t(lang, "comp.included") : "✓") : d === 0 ? t(lang, "comp.included") : signed(d, bd)}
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
      <p className="mt-2 text-xs text-muted">{t(lang, "fq.note", { amt: (() => { const v = delta(3) - delta(2); return Number.isNaN(v) ? "…" : inr(Math.max(0, v), { bengaliDigits: bd }); })(), m: t(lang, "comp.cableM", { m: mft(result.cableM, lang) }) }, { bengaliDigits: bd })}</p>
      <p className="mt-3 text-[13px] font-semibold text-ink">{t(lang, "fq.access")}</p>
    </div>
  );
}
