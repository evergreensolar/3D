"use client";
// Create a 3D quotation: customer + either a kW figure or the guided questionnaire (for staff who are not
// solar experts), optionally a fixed kit.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { parseCapacity } from "../engine/parse";
import { subsidyBreakdown } from "../engine/finance";
import { groupIndian } from "../engine/format";
import type { EngineSettings } from "../engine/types";
import type { Answers, Question } from "../engine/recommend";
import { Questionnaire } from "./Questionnaire";

export function NewQuoteForm({ prefill, kits, questions, limits, defaultLanguage, subsidy }: {
  prefill: Record<string, string>; kits: { key: string; name: string }[]; questions: Question[]; limits: { minKw: number; maxKw: number }; defaultLanguage: "bn" | "en";
  subsidy: EngineSettings["subsidy"];
}) {
  const router = useRouter();
  const [f, setF] = useState({ customerSalutation: "NONE", customerName: prefill.customerName, customerMobile: prefill.customerMobile, customerEmail: "", address: prefill.address, erpInquiryId: prefill.erpInquiryId, erpCustomerId: prefill.erpCustomerId, kw: prefill.kw || "3", packageKey: "", language: defaultLanguage, subsidyScheme: (subsidy.enabled ? "PM_SURYA_GHAR" : "NONE") as "PM_SURYA_GHAR" | "NONE" });
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [guided, setGuided] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async () => {
    setErr(null);
    const cap = parseCapacity(f.kw, limits);
    if (!answers && !cap.ok) { setErr(`Size: ${cap.error === "TOO_LARGE" ? `max ${limits.maxKw} kW` : cap.error === "TOO_SMALL" ? `min ${limits.minKw} kW` : "type a number of kW"}`); return; }
    setBusy(true);
    const res = await fetch("/api/cq/quotes", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...f, requestedKw: cap.ok ? cap.kw : undefined, answers: answers ?? undefined }),
    });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setErr(j.error ?? "Could not create the quotation"); return; }
    router.push(`/team/quotes/${j.id}`);
  };

  if (guided) {
    return <div className="card mt-6 h-[640px]"><Questionnaire questions={questions} lang={f.language === "en" ? "en" : "bn"} initial={answers ?? {}} onCancel={() => setGuided(false)} onDone={(a) => { setAnswers(a); setGuided(false); }} /></div>;
  }
  const input = "h-11 w-full rounded-xl bg-white px-3 text-sm ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500";
  return (
    <form className="card mt-6 grid gap-4 p-5 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="grid gap-1 text-sm font-semibold">Salutation
        <select value={f.customerSalutation} onChange={set("customerSalutation")} className={input}>
          {[["NONE", "Sir/Ma'am"], ["MR", "Mr."], ["MRS", "Mrs."], ["MS", "Ms."], ["DR", "Dr."]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">Customer name<input required value={f.customerName} onChange={set("customerName")} className={input} /></label>
      <label className="grid gap-1 text-sm font-semibold">Mobile (registered)<input required inputMode="tel" value={f.customerMobile} onChange={set("customerMobile")} className={input} placeholder="98XXXXXXXX" /></label>
      <label className="grid gap-1 text-sm font-semibold">Email (optional)<input type="email" value={f.customerEmail} onChange={set("customerEmail")} className={input} /></label>
      <label className="grid gap-1 text-sm font-semibold sm:col-span-2">Address (optional)<input value={f.address} onChange={set("address")} className={input} /></label>
      <label className="grid gap-1 text-sm font-semibold">PVERP inquiry id<input value={f.erpInquiryId} onChange={set("erpInquiryId")} className={input} placeholder="e.g. INQ-2026-0412" /></label>
      <label className="grid gap-1 text-sm font-semibold">Customer language
        <select value={f.language} onChange={set("language")} className={input}><option value="bn">বাংলা (Bengali)</option><option value="en">English</option></select>
      </label>
      <div className="sm:col-span-2 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-100">
        <div className="text-sm font-bold text-ink">System size</div>
        {answers ? (
          <p className="mt-1 text-sm text-money-600">✓ Questionnaire answered — the system will be sized and configured for you. <button type="button" className="underline" onClick={() => setAnswers(null)}>Clear</button></p>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input value={f.kw} onChange={set("kw")} className={`${input} w-32`} aria-label="kW" placeholder="3 kW" />
            <span className="text-sm text-muted">or</span>
            <button type="button" onClick={() => setGuided(true)} className="btn bg-white text-ink ring-1 ring-slate-200">🧭 Ask the guided questions</button>
          </div>
        )}
        {kits.length > 0 && (
          <label className="mt-3 grid gap-1 text-sm font-semibold">Package type
            <select value={f.packageKey} onChange={set("packageKey")} className={input}>
              <option value="">Configurable package (upgrades allowed)</option>
              {kits.map((k) => <option key={k.key} value={k.key}>Fixed kit: {k.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <SubsidyChoice value={f.subsidyScheme} onChange={(v) => setF({ ...f, subsidyScheme: v })} subsidy={subsidy} kw={answers ? null : (() => { const c = parseCapacity(f.kw, limits); return c.ok ? c.kw : null; })()} />
      {err && <p className="text-sm font-semibold text-alert-600 sm:col-span-2" role="alert">{err}</p>}
      <div className="sm:col-span-2"><button type="submit" disabled={busy} className="btn btn-primary">{busy ? "Creating…" : "Create and open in 3D"}</button></div>
    </form>
  );
}

/** PM Surya Ghar (subsidy) or not, with what the subsidy comes to for the size typed (the quote works it out exactly
 *  from the panels chosen: panel watt-peak × count). */
function SubsidyChoice({ value, onChange, subsidy, kw }: { value: "PM_SURYA_GHAR" | "NONE"; onChange: (v: "PM_SURYA_GHAR" | "NONE") => void; subsidy: EngineSettings["subsidy"]; kw: number | null }) {
  const b = kw ? subsidyBreakdown(kw, subsidy) : null;
  const opts: { v: "PM_SURYA_GHAR" | "NONE"; label: string; sub: string }[] = [
    { v: "PM_SURYA_GHAR", label: "PM Surya Ghar (with subsidy)", sub: subsidy.enabled ? `Price after subsidy, payback and profit after subsidy. Up to Rs. ${groupIndian(subsidy.maxAmount)}.${subsidy.requiresDcr ? " Needs DCR panels." : ""}` : "Subsidy is turned off in Settings" },
    { v: "NONE", label: "Without subsidy (non PM Surya Ghar)", sub: "Commercial, non-DCR panels, or the customer does not apply. Full price, payback on the full price." },
  ];
  return (
    <div className="sm:col-span-2 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-100" role="radiogroup" aria-label="PM Surya Ghar subsidy">
      <div className="text-sm font-bold text-ink">PM Surya Ghar subsidy</div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {opts.map((o) => (
          <button key={o.v} type="button" role="radio" aria-checked={value === o.v} disabled={o.v === "PM_SURYA_GHAR" && !subsidy.enabled} onClick={() => onChange(o.v)}
            className={`rounded-xl p-3 text-left ring-1 disabled:opacity-50 ${value === o.v ? "bg-white ring-2 ring-brand-500" : "bg-white/60 ring-slate-200 hover:ring-slate-300"}`}>
            <span className="block text-sm font-semibold text-ink">{value === o.v ? "● " : "○ "}{o.label}</span>
            <span className="block text-[11px] text-muted">{o.sub}</span>
          </button>
        ))}
      </div>
      {value === "PM_SURYA_GHAR" && subsidy.enabled && b && (
        <p className="mt-2 text-xs text-money-600">
          For {kw} kW: {b.steps.map((x) => `${x.kw} kW × Rs. ${groupIndian(x.perKw)}`).join(" + ")} = <b>Rs. {groupIndian(b.total)}</b>{b.capped ? ` (capped at Rs. ${groupIndian(subsidy.maxAmount)})` : ""}.
          {" "}The quote works it out from the panels chosen (panel Wp × number of panels).
        </p>
      )}
    </div>
  );
}
