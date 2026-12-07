"use client";
// Guided questionnaire: one question per screen, big buttons, Bengali first, every question skippable.
import { useMemo, useState } from "react";
import { fromBengaliDigits } from "../engine/format";
import { readField } from "../engine/conditions";
import type { Answers, Question } from "../engine/recommend";
import type { ConditionList } from "../engine/types";
import { t, tx, type Lang } from "../i18n";

function visible(q: Question, answers: Answers) {
  const list: ConditionList = q.showIf ?? [];
  return list.every((c) => {
    if ("any" in c) return true;
    const v = readField({ answers }, c.field);
    return v === undefined || v === null || (c.op === "eq" ? v === c.value : c.op === "in" ? Array.isArray(c.value) && (c.value as unknown[]).includes(v) : true);
  });
}

export function Questionnaire({ questions, lang, initial, onDone, onCancel }: {
  questions: Question[]; lang: Lang; initial?: Answers; onDone: (a: Answers) => void; onCancel: () => void;
}) {
  const [answers, setAnswers] = useState<Answers>(initial ?? {});
  const [i, setI] = useState(0);
  const list = useMemo(() => [...questions].sort((a, b) => a.sort - b.sort).filter((q) => visible(q, answers)), [questions, answers]);
  const q = list[i];
  const [num, setNum] = useState("");
  const next = (a: Answers) => {
    setAnswers(a);
    setNum("");
    if (i + 1 >= list.length) onDone(a);
    else setI(i + 1);
  };
  if (!q) return null;
  return (
    <div className="flex h-full flex-col px-5 py-5" role="dialog" aria-label={t(lang, "q.title")}>
      <div className="flex items-center justify-between text-xs font-semibold text-muted">
        <span>{t(lang, "q.step", { i: i + 1, n: list.length })}</span>
        <button type="button" onClick={onCancel} className="underline">✕</button>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-sun-400 transition-all" style={{ width: `${((i + 1) / list.length) * 100}%` }} /></div>
      <h2 className="mt-6 text-2xl font-bold leading-snug text-ink">{tx(lang, q.text)}</h2>
      {q.help && <p className="mt-1 text-sm text-muted">{tx(lang, q.help)}</p>}
      <div className="mt-6 flex-1">
        {q.type === "NUMBER" ? (
          <form onSubmit={(e) => { e.preventDefault(); const n = parseFloat(fromBengaliDigits(num)); next({ ...answers, [q.key]: Number.isFinite(n) && n > 0 ? n : null }); }}>
            <div className="flex items-center gap-2">
              <input autoFocus inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)} className="h-14 w-full rounded-2xl bg-white px-4 text-2xl font-bold ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" aria-label={tx(lang, q.text)} />
              {q.unit && <span className="text-base font-semibold text-muted">{tx(lang, q.unit)}</span>}
            </div>
            <button type="submit" className="btn-primary btn mt-4 h-14 w-full text-base">{t(lang, "q.next")}</button>
          </form>
        ) : (
          <div className="grid gap-3">
            {(q.choices ?? []).map((c) => (
              <button key={String(c.value)} type="button" onClick={() => next({ ...answers, [q.key]: c.value })}
                className={`flex h-16 items-center gap-3 rounded-2xl px-5 text-left text-lg font-semibold ring-1 transition active:scale-[0.98] ${answers[q.key] === c.value ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-ink ring-slate-200 hover:ring-slate-300"}`}>
                {c.icon && <span className="text-2xl">{c.icon}</span>}{tx(lang, c.label)}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="mt-4 flex gap-2">
        <button type="button" disabled={i === 0} onClick={() => setI(i - 1)} className="btn bg-slate-100 text-ink">{t(lang, "q.back")}</button>
        <button type="button" onClick={() => next({ ...answers, [q.key]: answers[q.key] ?? null })} className="btn ml-auto bg-slate-100 text-ink">{t(lang, i + 1 >= list.length ? "q.done" : "q.skip")}</button>
      </div>
    </div>
  );
}
