"use client";
// বাংলা / English for the survey phone app. The choice is kept on the phone; every text in the app is written in
// both languages next to each other: t("বাংলা", "English"). English until the engineer picks বাংলা.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Segmented } from "@/components/ui/Segmented";

export type Lang = "bn" | "en";
const KEY = "evg.survey.lang";
const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: "en", setLang: () => {} });

export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, set] = useState<Lang>("en");
  useEffect(() => { try { const v = localStorage.getItem(KEY); if (v === "en" || v === "bn") set(v); } catch { /* default */ } }, []);
  useEffect(() => { document.documentElement.lang = lang === "en" ? "en" : "bn"; }, [lang]);
  const setLang = useCallback((l: Lang) => { set(l); try { localStorage.setItem(KEY, l); } catch { /* ignore */ } }, []);
  return <Ctx.Provider value={{ lang, setLang }}>{children}</Ctx.Provider>;
}

export const useLang = () => useContext(Ctx).lang;
/** t("বাংলা", "English") → the text in the chosen language. */
export function useT() {
  const { lang } = useContext(Ctx);
  return useCallback((bn: string, en: string) => (lang === "en" ? en : bn), [lang]);
}

/** The switch at the top of every screen. compact: "EN" in place of "English", for a tight header. */
export function LangSwitch({ compact }: { compact?: boolean }) {
  const { lang, setLang } = useContext(Ctx);
  return (
    <Segmented ariaLabel="Language / ভাষা" tone="sun" size="custom" value={lang} onChange={setLang} className="shrink-0"
      trackClassName="overflow-hidden rounded-lg border border-slate-300 bg-white text-xs" itemClassName={`${compact ? "px-1.5" : "px-2"} py-1.5`}
      options={([["bn", "বাংলা", "বাংলা"], ["en", compact ? "EN" : "English", "English"]] as const).map(([k, label, full]) => ({ value: k, label, ariaLabel: full, lang: k }))} />
  );
}
