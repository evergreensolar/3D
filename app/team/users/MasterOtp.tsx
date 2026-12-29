"use client";
// Admin: the shared test code (seen and changed here) and the switch for its use as master code: confirming a survey
// on the phone app only — never sign-in or forgot password.
import { useState } from "react";

export function MasterOtp({ on: start, code: startCode, masterEnv, fixedEnv }: {
  on: boolean; code: string;
  /** What the server's own settings say instead: "off", another code, or null (nothing set). */
  masterEnv: string | null; fixedEnv: string | null;
}) {
  const [on, setOn] = useState(start);
  const [code, setCode] = useState(startCode);
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const envOff = masterEnv === "off", live = on && !envOff;
  async function post(body: { on: boolean } | { code: string }) {
    setBusy(true); setErr(null); setNote(null);
    const r = await fetch("/api/team/master-otp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const j = await r?.json().catch(() => ({})) ?? {};
    setBusy(false);
    if (!r?.ok) { setErr(j.error ?? "Could not save"); return false; }
    setOn(j.on); setCode(j.code);
    return true;
  }
  return (
    <section className={`mb-6 rounded-xl border p-4 text-sm ${live ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`} data-master-otp={live ? "on" : "off"}>
      <p className="font-semibold text-slate-900">Master OTP (shared test code): <span className="font-mono text-base tracking-widest" data-test-code>{code}</span></p>
      <p className="mt-1 text-slate-600">
        While neither WhatsApp nor email is connected, this is the code customers and site engineers type. As soon as one of them can reach a person, that person gets a new random code each time. It never works for forgot password.
      </p>
      <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={async (e) => { e.preventDefault(); if (await post({ code: next })) { setNote(`The code is now ${next}. The old one no longer works for new requests.`); setNext(""); } }}>
        <label htmlFor="newcode" className="text-slate-700">Change it to</label>
        <input id="newcode" value={next} onChange={(e) => setNext(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="off" placeholder="6 digits" className="input w-32 font-mono tracking-widest" />
        <button type="submit" disabled={busy || next.length !== 6} className="rounded-lg bg-emerald-700 px-3 py-2 font-medium text-white hover:bg-emerald-800 disabled:opacity-50">Save code</button>
      </form>
      {fixedEnv && <p className="mt-2 text-slate-500">{fixedEnv === "off" ? "The server setting OTP_FIXED_CODE=off is in force: customers and engineers never get this code." : `The server setting OTP_FIXED_CODE is in force: customers' code is ${fixedEnv}, not the one above.`}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
        <div className="min-w-0 flex-1 basis-64">
          <p className="font-semibold text-slate-900">Confirm a survey with it {live ? <span className="text-amber-700">· ON{masterEnv ? ` (${masterEnv})` : ""}</span> : <span className="text-slate-500">· off</span>}</p>
          <p className="mt-1 text-slate-600">
            While on, a signed-in site engineer can confirm a survey on the phone app with this code, without the customer. It is not accepted this way for sign-in, customers&apos; design links, approvals or quotations.
          </p>
          {live && <p className="mt-1 font-medium text-amber-800">Turn it off once WhatsApp is connected and testing is done.</p>}
          {envOff && <p className="mt-1 text-slate-500">Switched off on the server (OTP_MASTER_CODE=off), whatever this switch says.</p>}
        </div>
        <button type="button" onClick={() => post({ on: !on })} disabled={busy} className={`shrink-0 rounded-lg px-3 py-2 font-medium text-white disabled:opacity-50 ${on ? "bg-slate-700 hover:bg-slate-800" : "bg-emerald-700 hover:bg-emerald-800"}`}>
          {busy ? "Saving…" : on ? "Turn off" : "Turn on"}
        </button>
      </div>
      {note && <p className="mt-2 font-medium text-emerald-800" role="status">{note}</p>}
      {err && <p className="mt-2 text-red-700" role="alert">{err}</p>}
    </section>
  );
}
