"use client";
// Admin switch for the master test code (000000): signs in any site engineer and confirms phone-app surveys.
import { useState } from "react";

export function MasterOtp({ on: start, envOff, code }: { on: boolean; envOff: boolean; code: string | null }) {
  const [on, setOn] = useState(start);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const live = on && !envOff;
  async function flip() {
    setBusy(true); setErr(null);
    const r = await fetch("/api/team/master-otp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: !on }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) setErr(j.error ?? "Could not save"); else setOn(j.on);
  }
  return (
    <section className={`mb-6 rounded-xl border p-4 text-sm ${live ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`} data-master-otp={live ? "on" : "off"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">Master test code for site engineers {live ? <span className="text-amber-700">· ON ({code})</span> : <span className="text-slate-500">· off</span>}</p>
          <p className="mt-1 text-slate-600">
            While on, the code {code ?? "111111"} signs in any active site engineer on the survey phone app and confirms a survey without the customer&apos;s code.
            It never works for customers&apos; design links, approvals, quotations or the team&apos;s password reset.
          </p>
          {live && <p className="mt-1 font-medium text-amber-800">Anyone who knows an engineer&apos;s number can sign in as them. Turn it off once WhatsApp is connected and testing is done.</p>}
          {envOff && <p className="mt-1 text-slate-500">Switched off on the server (OTP_MASTER_CODE=off), whatever this switch says.</p>}
        </div>
        <button type="button" onClick={flip} disabled={busy} className={`shrink-0 rounded-lg px-3 py-2 font-medium text-white disabled:opacity-50 ${on ? "bg-slate-700 hover:bg-slate-800" : "bg-emerald-700 hover:bg-emerald-800"}`}>
          {busy ? "Saving…" : on ? "Turn off" : "Turn on"}
        </button>
      </div>
      {err && <p className="mt-2 text-red-700">{err}</p>}
    </section>
  );
}
