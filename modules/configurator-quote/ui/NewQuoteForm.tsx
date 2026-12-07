"use client";
// Create a 3D quotation: customer + either a kW figure or the guided questionnaire (for staff who are not
// solar experts), optionally a fixed kit.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { parseCapacity } from "../engine/parse";
import type { Answers, Question } from "../engine/recommend";
import { Questionnaire } from "./Questionnaire";

export function NewQuoteForm({ prefill, kits, questions, limits, defaultLanguage }: {
  prefill: Record<string, string>; kits: { key: string; name: string }[]; questions: Question[]; limits: { minKw: number; maxKw: number }; defaultLanguage: "bn" | "en";
}) {
  const router = useRouter();
  const [f, setF] = useState({ customerSalutation: "NONE", customerName: prefill.customerName, customerMobile: prefill.customerMobile, customerEmail: "", address: prefill.address, erpInquiryId: prefill.erpInquiryId, erpCustomerId: prefill.erpCustomerId, kw: prefill.kw || "3", packageKey: "", language: defaultLanguage });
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
      {err && <p className="text-sm font-semibold text-alert-600 sm:col-span-2" role="alert">{err}</p>}
      <div className="sm:col-span-2"><button type="submit" disabled={busy} className="btn btn-primary">{busy ? "Creating…" : "Create and open in 3D"}</button></div>
    </form>
  );
}
