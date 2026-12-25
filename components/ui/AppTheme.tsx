"use client";
// The phone look (dark / light / same as phone): the frame that carries it, and the switch in the account menu.
// Colours: app/styles/app-dark.css, only below Tailwind lg. See lib/ui-theme.ts for how the choice is kept.
import { useEffect, useLayoutEffect, useState } from "react";
import { BAR_COLOR, parseTheme, THEME_COOKIE, themeValue, type ThemeChoice } from "@/lib/ui-theme";
import { Segmented } from "./Segmented";

const DARK = "(prefers-color-scheme: dark)";
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const cookieValue = () => document.cookie.split("; ").find((c) => c.startsWith(`${THEME_COOKIE}=`))?.slice(THEME_COOKIE.length + 1);
const stored = () => { try { return localStorage.getItem(THEME_COOKIE); } catch { return null; } };

function apply(choice: ThemeChoice) {
  const v = themeValue(choice, matchMedia(DARK).matches);
  const { look } = parseTheme(v);
  document.cookie = `${THEME_COOKIE}=${v}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
  try { localStorage.setItem(THEME_COOKIE, choice); } catch { /* private window: the cookie is enough */ }
  document.querySelectorAll<HTMLElement>("[data-evg]").forEach((el) => { el.dataset.evg = look; });
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"][media*="max-width"]').forEach((m) => { m.content = BAR_COLOR[look]; });
}
const current = (): ThemeChoice => { const s = stored(); return s === "dark" || s === "light" || s === "auto" ? s : parseTheme(cookieValue()).choice; };

/** Keeps the page in step with the saved choice and, with "same as phone", with the phone's own setting. */
export function ThemeSync() {
  useIsoLayoutEffect(() => {
    if (stored() || cookieValue()) apply(current());
    const mq = matchMedia(DARK);
    const on = () => { if (current() === "auto") apply("auto"); };
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return null;
}

export function ThemeSwitch() {
  const [v, setV] = useState<ThemeChoice>("dark");
  useEffect(() => setV(current()), []);
  return (
    <Segmented<ThemeChoice> ariaLabel="Colours on this phone" value={v} stretch size="sm" itemClassName="rounded-full min-h-10"
      onChange={(c) => { setV(c); apply(c); }}
      options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }, { value: "auto", label: "Same as phone" }]} />
  );
}
