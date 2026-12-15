"use client";
import { useState } from "react";

export function FieldLogin() {
  const [mobile, setMobile] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [dev, setDev] = useState<string | null>(null);

  async function call(action: "send" | "verify") {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/field/otp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, mobile, code }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : { error: "No network. Try again." };
    setBusy(false);
    // asked again too soon: a code was sent a moment ago, so the box to type it stays open
    if (!r?.ok) { if (action === "send" && r?.status === 429) setSent(true); setMsg(j.error ?? "Something went wrong"); return; }
    if (action === "send") { setSent(true); setDev(j.devCode ?? null); setMsg("If this number belongs to a site engineer, a code is on its way."); }
    else {
      // back to where the engineer was going (only the survey app or a field page: never another site)
      const next = new URLSearchParams(window.location.search).get("next") ?? "";
      window.location.href = /^\/(survey-app|field)(\/[\w-]*)*$/.test(next) ? next : "/field";
    }
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); call(sent ? "verify" : "send"); }}>
      <div>
        <label className="label" htmlFor="m">Mobile number</label>
        <input id="m" className="input text-lg" inputMode="tel" autoComplete="tel" placeholder="98XXXXXXXX" value={mobile} onChange={(e) => { setMobile(e.target.value); setSent(false); }} required />
      </div>
      {sent && (
        <div>
          <label className="label" htmlFor="c">6-digit code</label>
          <input id="c" className="input num text-center text-2xl tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus required />
          {dev && <p className="mt-1 text-xs text-sun-600">Test mode — code: {dev}</p>}
        </div>
      )}
      {msg && <p className="text-sm text-slate-600">{msg}</p>}
      <button className="btn-primary w-full py-3 text-base" disabled={busy}>{busy ? "Please wait…" : sent ? "Sign in" : "Send code"}</button>
      {sent && <button type="button" className="btn-ghost w-full" disabled={busy} onClick={() => call("send")}>Send the code again</button>}
    </form>
  );
}
