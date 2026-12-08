"use client";
// Voice guide player: one audio element for the whole configurator. A clip plays when a question opens or an
// option is chosen (see voice/scripts.ts), with its words shown as a caption. Clips are static files made offline
// (public/cq-voice/<lang>/<key>.mp3); an admin's own recording (Prices & rules → Voice guide) replaces a clip.
// Browsers only allow sound after the person has tapped the page, so nothing plays before the first tap.
// Off by default for staff, on for customers; the choice is remembered on the device.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { VOICE_SCRIPTS } from "../voice/scripts";
import type { Lang } from "../i18n";
import type { ClientCatalog } from "./types";

export type VoiceOverrides = NonNullable<ClientCatalog["voice"]>;

interface VoiceApi {
  on: boolean;
  toggle: () => void;
  /** Plays the clips one after another (a new call stops what was playing). With `onTap`, only right after the
   *  person tapped something — so a price update or an automatic choice never cuts a clip short. */
  play: (keys: string | null | undefined | (string | null | undefined)[], o?: { onTap?: boolean }) => void;
  stop: () => void;
  caption: string | null;
  setLang: (l: Lang) => void;
}

const Ctx = createContext<VoiceApi>({ on: false, toggle: () => {}, play: () => {}, stop: () => {}, caption: null, setLang: () => {} });
export const useVoice = () => useContext(Ctx);

const STORE = "cq-voice";

export function captionOf(key: string, lang: Lang, overrides: VoiceOverrides = {}): string | null {
  const o = overrides[key]?.caption?.[lang];
  if (o) return o;
  const l = VOICE_SCRIPTS[key];
  return l ? l[lang] : null;
}

export function clipUrl(key: string, lang: Lang, overrides: VoiceOverrides = {}): string {
  const f = overrides[key]?.files?.[lang];
  if (f) return `/api/cq/voice?key=${encodeURIComponent(key)}&lang=${lang}&v=${encodeURIComponent(f)}`;
  return `/cq-voice/${lang}/${key}.mp3`;
}

export function VoiceProvider({ staff, overrides, children }: { staff: boolean; overrides?: VoiceOverrides; children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>("bn");
  const [on, setOn] = useState(false);
  const [caption, setCaption] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const queue = useRef<string[]>([]);
  const tapped = useRef(false);
  const lastTap = useRef(0);
  const pending = useRef<string[] | null>(null);
  const langRef = useRef(lang);
  langRef.current = lang;
  const ov = useRef(overrides ?? {});
  ov.current = overrides ?? {};
  const onRef = useRef(on);
  onRef.current = on;

  useEffect(() => {
    let v: boolean | null = null;
    try { const s = localStorage.getItem(STORE); if (s === "1" || s === "0") v = s === "1"; } catch {}
    setOn(v ?? !staff);
  }, [staff]);

  const stop = useCallback(() => {
    queue.current = [];
    const a = audio.current;
    if (a) { a.pause(); a.removeAttribute("src"); a.load(); }
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    setCaption(null);
  }, []);

  const next = useCallback(() => {
    const key = queue.current.shift();
    if (!key) { setCaption(null); return; }
    const l = langRef.current;
    const text = captionOf(key, l, ov.current);
    if (!text) { next(); return; }
    setCaption(text);
    if (!audio.current) audio.current = new Audio();
    const a = audio.current;
    a.onended = () => next();
    a.onerror = () => { // no clip: read the caption with the device's own voice if it has one for the language
      const synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null;
      const v = synth?.getVoices().find((x) => x.lang.toLowerCase().startsWith(l === "bn" ? "bn" : "en"));
      if (!synth || !v) { setTimeout(next, Math.min(9000, 1500 + text.length * 45)); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.voice = v; u.lang = v.lang; u.rate = 0.95;
      u.onend = () => next();
      synth.speak(u);
    };
    a.src = clipUrl(key, l, ov.current);
    a.play().catch(() => {});
  }, []);

  const play = useCallback((keys: string | null | undefined | (string | null | undefined)[], o?: { onTap?: boolean }) => {
    if (o?.onTap && Date.now() - lastTap.current > 1500) return;
    const list = (Array.isArray(keys) ? keys : [keys]).filter((k): k is string => !!k && !!VOICE_SCRIPTS[k]);
    if (!list.length) return;
    if (!onRef.current) return;
    if (!tapped.current) { pending.current = list; return; } // played after the first tap
    stop();
    queue.current = list;
    next();
  }, [next, stop]);

  // The first tap anywhere unlocks sound; the latest clip asked for before it then plays.
  useEffect(() => {
    const unlock = () => {
      lastTap.current = Date.now();
      if (tapped.current) return;
      tapped.current = true;
      const p = pending.current; pending.current = null;
      if (p && onRef.current) { queue.current = p; next(); }
    };
    window.addEventListener("pointerdown", unlock, { capture: true });
    window.addEventListener("keydown", unlock, { capture: true });
    return () => { window.removeEventListener("pointerdown", unlock, { capture: true }); window.removeEventListener("keydown", unlock, { capture: true }); };
  }, [next]);

  useEffect(() => () => stop(), [stop]);
  useEffect(() => { stop(); }, [lang, stop]);

  const toggle = useCallback(() => {
    setOn((v) => {
      const n = !v;
      try { localStorage.setItem(STORE, n ? "1" : "0"); } catch {}
      if (!n) stop();
      return n;
    });
  }, [stop]);

  const setLang = useCallback((l: Lang) => setLangState(l), []);
  const api = useMemo(() => ({ on, toggle, play, stop, caption, setLang }), [on, toggle, play, stop, caption, setLang]);
  return <Ctx.Provider value={api}>{children}<VoiceCaption /></Ctx.Provider>;
}

/** The speaker on/off button (in the top bar). */
export function VoiceToggle({ lang }: { lang: Lang }) {
  const v = useVoice();
  const label = lang === "bn" ? (v.on ? "গাইড চালু" : "গাইড বন্ধ") : (v.on ? "Voice guide on" : "Voice guide off");
  return (
    <button type="button" onClick={v.toggle} aria-pressed={v.on} title={label} aria-label={label}
      className={`btn px-3 py-1.5 text-xs ring-1 ${v.on ? "bg-brand-50 text-brand-700 ring-brand-500/40" : "bg-white text-muted ring-slate-200"}`}>
      {v.on ? "🔊" : "🔇"}<span className="ml-1 hidden sm:inline">{label}</span>
    </button>
  );
}

/** What is being said, as a caption bubble (also for people who cannot hear it). */
function VoiceCaption() {
  const v = useVoice();
  if (!v.on || !v.caption) return null;
  return (
    <div role="status" aria-live="polite" className="cq-voice-caption pointer-events-none fixed inset-x-0 top-16 z-40 flex justify-center px-3">
      <div className="flex max-w-md items-start gap-2.5 rounded-2xl bg-ink/90 px-3.5 py-2.5 text-[13px] leading-snug text-white shadow-lg backdrop-blur">
        <span aria-hidden className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-money-500 text-xs">🔊</span>
        <span className="min-w-0 flex-1">{v.caption}</span>
        <button type="button" onClick={v.stop} aria-label="Stop" className="pointer-events-auto shrink-0 rounded-full px-1.5 text-white/70 hover:text-white">✕</button>
      </div>
    </div>
  );
}
