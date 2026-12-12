"use client";
// The customer's own start: name, mobile, rough size → their quotation link (OTP on the next page).
import { useState } from "react";
import { t, type Lang } from "../i18n";
import { Brand, HeroCard } from "./HeroArt";

export const SELF_MOBILE_KEY = "evg_self_mobile";

export function SelfStart({ lang: initial, minKw, maxKw }: { lang: Lang; minKw: number; maxKw: number }) {
  const [lang, setLang] = useState<Lang>(initial);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [kw, setKw] = useState("3");
  const [hp, setHp] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/cq/self-quote", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ customerName: name, customerMobile: mobile, requestedKw: Number(kw) || undefined, language: lang, website: hp || undefined }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok || typeof j.path !== "string" || !j.path.startsWith("/q/")) { setErr(j.error ?? t(lang, "err.generic")); return; }
      try { sessionStorage.setItem(SELF_MOBILE_KEY, mobile); } catch {}
      window.location.assign(j.path);
    } finally { setBusy(false); }
  };
  const ok = name.trim().length >= 2 && mobile.replace(/\D/g, "").length >= 10;
  return (
    <div className="min-h-[100dvh]">
      <div className="sticky top-0 z-30 flex h-14 items-center border-b border-slate-200/70 bg-white/85 px-4 backdrop-blur-md">
        <Brand />
        <button type="button" onClick={() => setLang(lang === "bn" ? "en" : "bn")} className="btn ml-auto bg-white px-3 py-1.5 text-xs text-ink ring-1 ring-slate-200">{t(lang, "lang.toggle")}</button>
      </div>
      <form className="page-in mx-auto max-w-sm px-5 pb-10 pt-5" onSubmit={(e) => { e.preventDefault(); if (ok) void submit(); }}>
        <HeroCard title={t(lang, "hero.title")} />
        <h1 className="mt-6 text-2xl font-bold text-ink">{t(lang, "self.title")}</h1>
        <p className="mt-1 text-sm text-muted">{t(lang, "self.sub")}</p>
        <label className="mt-6 block text-sm font-semibold text-ink" htmlFor="sn">{t(lang, "self.name")}</label>
        <input id="sn" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="mt-1 h-12 w-full rounded-2xl bg-white px-4 text-lg ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" />
        <label className="mt-4 block text-sm font-semibold text-ink" htmlFor="sm">{t(lang, "self.mobile")}</label>
        <input id="sm" inputMode="tel" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} maxLength={20} placeholder="98XXXXXXXX" className="mt-1 h-12 w-full rounded-2xl bg-white px-4 text-lg font-semibold ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" />
        <label className="mt-4 block text-sm font-semibold text-ink" htmlFor="sk">{t(lang, "self.kw")}</label>
        <input id="sk" type="number" inputMode="decimal" min={minKw} max={maxKw} step={0.5} value={kw} onChange={(e) => setKw(e.target.value)} className="mt-1 h-12 w-full rounded-2xl bg-white px-4 text-lg ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" />
        <p className="mt-1 text-xs text-muted">{t(lang, "self.kwHelp")}</p>
        <input aria-hidden tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} className="absolute -left-[9999px] h-0 w-0 opacity-0" name="website" />
        {err && <p className="mt-3 text-sm font-semibold text-alert-600" role="alert">{err}</p>}
        <button type="submit" disabled={!ok || busy} className="btn btn-primary mt-6 h-12 w-full disabled:opacity-50">{t(lang, "self.go")} →</button>
        <p className="mt-3 text-xs text-muted">{t(lang, "self.note")}</p>
      </form>
    </div>
  );
}
