"use client";
// Admin switch for the master test code (111222): confirms a survey on the phone app only — never sign-in or forgot password.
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
          <p className="font-semibold text-slate-900">Master test code for survey confirmation {live ? <span className="text-amber-700">· ON ({code})</span> : <span className="text-slate-500">· off</span>}</p>
          <p className="mt-1 text-slate-600">
            While on, the code {code ?? "111222"} works only to confirm a survey on the phone app (without the customer&apos;s code); never for sign-in or forgot password.
            It does not sign in site engineers, the team or customers, and never works for customers&apos; design links, approvals or quotations.
          </p>
          {live && <p className="mt-1 font-medium text-amber-800">A signed-in site engineer can mark a survey as confirmed without the customer. Turn it off once WhatsApp is connected and testing is done.</p>}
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
