"use client";
// Customer sign-in for a quote link: registered mobile → OTP (SMS or WhatsApp), or the optional access code.
// While no SMS provider is connected (or an admin chose it), the registered mobile number alone opens the quote.
import { useEffect, useState } from "react";
import { t, type Lang } from "../i18n";
import { Brand, HeroCard } from "./HeroArt";

export function QuoteGate({ token, lang: initialLang, maskedMobile, accessCodeEnabled, mobileOnly = false }: { token: string; lang: Lang; maskedMobile: string; accessCodeEnabled: boolean; mobileOnly?: boolean }) {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [mobile, setMobile] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [useAccess, setUseAccess] = useState(false);
  const [wait, setWait] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [dev, setDev] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // prefill the mobile typed on the self-start page (kept in this tab only, never in the URL)
  useEffect(() => { try { const m = sessionStorage.getItem("evg_self_mobile"); if (m) { setMobile(m); sessionStorage.removeItem("evg_self_mobile"); } } catch {} }, []);
  useEffect(() => { if (wait <= 0) return; const id = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(id); }, [wait]);

  const call = async (action: string, body: unknown) => {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/q/${token}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(j.error ?? t(lang, "err.generic")); if (j.retryInSec) setWait(j.retryInSec); return null; }
      return j;
    } finally { setBusy(false); }
  };
  const send = async (channel: "SMS" | "WHATSAPP") => {
    const j = await call("otp", { mobile, channel });
    if (j) { setSent(true); setWait(j.resendInSec ?? 45); setDev(j.devCode ?? null); }
  };
  const openWithMobile = async () => {
    const j = await call("mobile", { mobile });
    if (j) window.location.reload();
  };
  const verify = async () => {
    const j = await call(useAccess ? "access-code" : "verify", { mobile, code });
    if (j) window.location.reload();
  };

  return (
    <div className="min-h-[100dvh]">
      <div className="sticky top-0 z-30 flex h-14 items-center border-b border-slate-200/70 bg-white/85 px-4 backdrop-blur-md">
        <Brand />
        <button type="button" onClick={() => setLang(lang === "bn" ? "en" : "bn")} className="btn ml-auto bg-white px-3 py-1.5 text-xs text-ink ring-1 ring-slate-200">{t(lang, "lang.toggle")}</button>
      </div>
      <div className="page-in mx-auto max-w-sm px-5 pb-10 pt-5">
        <HeroCard title={t(lang, "hero.title")} />
        <h1 className="mt-6 text-2xl font-bold text-ink">{t(lang, mobileOnly ? "gate.title" : "otp.title")}</h1>
        <p className="mt-1 text-sm text-muted">{mobileOnly ? `${t(lang, "gate.help")} ${maskedMobile}` : maskedMobile}</p>
        <label className="mt-6 block text-sm font-semibold text-ink" htmlFor="m">{t(lang, "otp.mobile")}</label>
        <input id="m" inputMode="tel" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} className="mt-1 h-14 w-full rounded-2xl bg-white px-4 text-xl font-semibold ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" placeholder="98XXXXXXXX" />
        {mobileOnly && !useAccess && (
          <form className="mt-3" onSubmit={(e) => { e.preventDefault(); if (mobile.replace(/\D/g, "").length >= 10) void openWithMobile(); }}>
            <button type="submit" disabled={busy || mobile.replace(/\D/g, "").length < 10} className="btn btn-primary h-12 w-full">{t(lang, "gate.open")} →</button>
          </form>
        )}
        {!mobileOnly && !useAccess && (
          <div className="mt-3 grid gap-2">
            <button type="button" disabled={busy || wait > 0 || mobile.replace(/\D/g, "").length < 10} onClick={() => send("SMS")} className="btn btn-primary h-12">{wait > 0 && sent ? t(lang, "otp.resend", { s: wait }) : t(lang, "otp.send")}</button>
            <button type="button" disabled={busy || wait > 0 || mobile.replace(/\D/g, "").length < 10} onClick={() => send("WHATSAPP")} className="btn h-12 bg-money-500 text-white">{t(lang, "otp.sendWa")}</button>
          </div>
        )}
        {(sent || useAccess) && (
          <form className="mt-5" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
            <label className="block text-sm font-semibold text-ink" htmlFor="c">{t(lang, useAccess ? "otp.accessCodeLabel" : "otp.code")}</label>
            <input id="c" autoFocus inputMode={useAccess ? "text" : "numeric"} autoComplete="one-time-code" maxLength={useAccess ? 12 : 6} value={code} onChange={(e) => setCode(e.target.value)}
              className="mt-1 h-14 w-full rounded-2xl bg-white px-4 text-center text-2xl font-bold tracking-[0.4em] ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" />
            {dev && <p className="mt-1 text-xs text-sun-600">Test mode code: {dev}</p>}
            <button type="submit" disabled={busy || code.length < (useAccess ? 6 : 6)} className="btn btn-primary mt-3 h-12 w-full">{t(lang, "otp.verify")}</button>
          </form>
        )}
        {err && <p className="mt-3 text-sm font-semibold text-alert-600" role="alert">{err}</p>}
        {accessCodeEnabled && <button type="button" onClick={() => { setUseAccess(!useAccess); setErr(null); }} className="mt-6 text-sm font-semibold text-energy-600 underline">{t(lang, useAccess ? "otp.send" : "otp.accessCode")}</button>}
      </div>
    </div>
  );
}
