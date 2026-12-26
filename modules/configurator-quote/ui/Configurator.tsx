"use client";
// The 3D configurator, used by the customer link (/q/[token]) and the salesperson page (/team/quotes/[id]).
// Prices shown instantly come from the same pure engine the server uses; every change is re-checked by the
// server (debounced) and only the server's figure is ever saved or finalized.
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  parseCapacity, inr, inrSigned, num, findOption, financeFor, diffResults, recommend, applyPreset, toBengaliDigits, BATTERY_SLOT, isBatteryOption,
  type PriceResult, type Selection, type FinanceView, type Text2,
} from "../engine";
import type { Answers } from "../engine/recommend";
import { mft, t, tx, type Lang } from "../i18n";
import { p90Factor } from "@/lib/energy/losschain";
import { layoutScene, roofFootprint, type RoofFacing } from "../scene/layout";
import type { SceneTag } from "../scene/HouseScene";
import { AnimatedNumber, Brand, HERO_SKY, HeroArt, HeroCard, IntroArt, type ArtFacing } from "./HeroArt";
import { VoiceDock } from "./voice";
import { SlotSheet } from "./SlotSheet";
import { OfferPopup, OfferStrip } from "./Offers";
import { QuestionFlow, REQUIRED_STEPS, STEP_SLOT, pendingCount, activeSlot, requiredSteps, isAnswered } from "./QuestionFlow";
import { Questionnaire } from "./Questionnaire";
import { Coach } from "./Coach";
import { CpCard, type CpProps } from "./CpCard";
import { useRouter } from "next/navigation";
import { inFrame, tellParent } from "@/components/embed/EmbedBridge";
import type { ClientCatalog, ConfiguratorApi, QuoteInfo, ServerPriced } from "./types";
import { VoiceProvider, VoiceToggle, useVoice } from "./voice";
import { upsells } from "../voice/upsell";
import { PricerProvider, usePricer } from "./pricer";

const HouseScene = dynamic(() => import("../scene/HouseScene"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-sm text-muted">Loading 3D…</div>,
});

function webglOk() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch { return false; }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error ?? `HTTP ${res.status}`), { code: j.code, status: res.status });
  return j as T;
}

export interface ConfiguratorProps {
  mode: "customer" | "sales";
  data: ClientCatalog;
  quote: QuoteInfo;
  initial: ServerPriced;
  /** Version 1 (the package as created): compared with in "What you changed". */
  baseline: PriceResult | null;
  api: ConfiguratorApi;
  /** Sales only: maximum discount for the user's role, %. */
  discountMaxPct?: number;
  /** Sales only: a new / larger discount from this user waits for admin approval (not in the price until then). */
  discountNeedsApproval?: boolean;
  /** Sales only: the amount of a discount already waiting for admin approval. */
  discountPending?: number | null;
  startWithCapacity?: boolean;
  /** Staff only: channel partner earnings and top-up (the CP who owns the quote, and admins). */
  cp?: CpProps | null;
}

export function Configurator(p: ConfiguratorProps) {
  // customers: every price comes from the server (their page has no rates); staff: the engine runs here
  return (
    <PricerProvider cat={p.data.catalog} previewUrl={p.mode === "customer" ? p.api.preview : undefined}>
      <VoiceProvider staff={p.mode === "sales"} overrides={p.data.voice}><ConfiguratorMain {...p} /></VoiceProvider>
    </PricerProvider>
  );
}

function ConfiguratorMain(p: ConfiguratorProps) {
  const { data, mode } = p;
  const cat = data.catalog;
  const [lang, setLang] = useState<Lang>(p.quote.language);
  const bd = lang === "bn";
  const [selection, setSelection] = useState<Selection>(p.initial.selection);
  const [server, setServer] = useState<ServerPriced>(p.initial);
  const [checking, setChecking] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [blink, setBlink] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [lite, setLite] = useState(false);
  const [step, setStep] = useState<"capacity" | "questions" | "config" | "review" | "done">(p.startWithCapacity && !p.quote.locked ? "capacity" : "config");
  const [capText, setCapText] = useState(String(p.initial.selection.requestedKw));
  const [capErr, setCapErr] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, Text2>>({});
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [discount, setDiscount] = useState<{ amount: number; reason: string } | null>(p.initial.result.discount);
  const router = useRouter();
  const [confirmTick, setConfirmTick] = useState(false);
  // A discount this user asked for that needs an admin's approval: sent with the save, never in the price.
  const [asked, setAsked] = useState<{ amount: number; reason: string } | null | undefined>(undefined);
  // Only a discount changed on this page is sent with a save; otherwise the server keeps the one it has (an admin may
  // have approved one since this page was opened).
  const [discountEdited, setDiscountEdited] = useState(false);
  const discountOut = discountEdited ? { discount: asked !== undefined ? asked : discount } : {};
  const onDiscount = (v: { amount: number; reason: string } | null) => {
    setDiscountEdited(true);
    if (p.discountNeedsApproval && v && (!discount || v.amount > discount.amount)) { setAsked(v); return; }
    setAsked(undefined); setDiscount(v);
  };
  // the page was refreshed (an admin approved a discount on it): the price follows
  useEffect(() => { if (!discountEdited) setDiscount(p.initial.result.discount); }, [p.initial]); // eslint-disable-line react-hooks/exhaustive-deps
  const [shared, setShared] = useState<{ link: string; whatsappUrl: string; qr?: string; sent?: string } | null>(null);
  const [qOpen, setQOpen] = useState<string | null>(null);
  const [priceMove, setPriceMove] = useState<number | null>(null);
  const [offerPop, setOfferPop] = useState<{ keys: string[]; celebrate: boolean } | null>(null);
  const readOnly = p.quote.locked || (p.quote.expired && mode === "customer");
  // shown inside the main website's page (iframe): the PDF opens in a new tab instead of replacing the frame
  const [embedded, setEmbedded] = useState(false);
  useEffect(() => { setEmbedded(inFrame()); }, []);
  // inside the main website: a new step brings the whole frame into view there (not on the first screen)
  const firstStep = useRef(true);
  useEffect(() => { if (firstStep.current) { firstStep.current = false; return; } tellParent("step"); }, [step]);
  const pdfTarget = embedded ? { target: "_blank", rel: "noopener" } : {};

  useEffect(() => {
    try { const s = localStorage.getItem("cq-lang"); if (s === "en" || s === "bn") setLang(s); } catch {}
    try { if (localStorage.getItem("cq-lite") === "1") setLite(true); } catch {}
    if (!webglOk()) { setLite(true); setToast(t(lang, "err.webgl")); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const voice = useVoice();
  useEffect(() => { voice.setLang(lang); }, [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const switchLang = () => { const l = lang === "bn" ? "en" : "bn"; setLang(l); try { localStorage.setItem("cq-lang", l); } catch {} };
  const toggleLite = () => { setLite((v) => { try { localStorage.setItem("cq-lite", v ? "0" : "1"); } catch {} return !v; }); };

  // ---- instant (optimistic) price from the shared engine (staff: in the browser; customers: a quick server preview,
  // the last figure stays until it arrives)
  const pricer = usePricer(cat);
  const lastLocal = useRef<PriceResult>(p.initial.result);
  const local = useMemo<PriceResult>(() => {
    const r = pricer.run(selection, { discount });
    if (r) { lastLocal.current = r; return r; }
    return r === undefined ? lastLocal.current : server.result;
  }, [pricer, selection, discount, server.result]);
  const finance = useMemo<FinanceView>(() => financeFor(local, cat.settings, {
    panelIsDcr: !!findOption(cat, "panels", local.panelOptionKey)?.spec.dcr, scheme: selection.subsidyScheme,
    tariff: typeof selection.answers?.tariff === "number" ? selection.answers.tariff : null,
  }), [local, cat, selection.subsidyScheme, selection.answers]);
  // What is displayed: the local figure while typing; the server figure when it disagrees (authority).
  const shown = server && JSON.stringify(server.selection) === JSON.stringify(selection) ? server.result : local;
  // The size shown: the package's kW (or the kWp when a package's kW was typed wrongly and is far off).
  const shownKw = Math.abs(shown.kwTier - shown.dcKwp) <= Math.max(1, shown.dcKwp * 0.5) ? shown.kwTier : Math.round(shown.dcKwp * 10) / 10;
  // the kW box follows the panels: after the customer changes the panel count it shows the size they are now on
  useEffect(() => { if (!shown.panelCountAuto && !selection.packageKey) setCapText(String(shownKw)); }, [shownKw, shown.panelCountAuto, selection.packageKey]);
  const shownFinance = shown === server.result ? server.finance : finance;

  // ---- blink + toast when the engine changes something on its own (inverter, structure design, tier).
  // Everything is linked: more panels → bigger structure design → maybe a bigger inverter; each change is shown.
  const prev = useRef<PriceResult>(p.initial.result);
  useEffect(() => {
    const a = prev.current, b = local;
    prev.current = b;
    const blinks: string[] = [];
    const msgs: string[] = [];
    if (a.choices.inverter !== b.choices.inverter && b.inverter?.auto) {
      blinks.push("inverter");
      // a battery needs a hybrid inverter: say why it changed
      const forBattery = b.warnings.some((w) => w.code === "BATTERY_NEEDS_HYBRID");
      msgs.push(t(lang, forBattery ? "toast.battery" : "toast.inverter", { kw: b.inverter.acKw }, { bengaliDigits: bd }));
    }
    const sa = a.structure, sb = b.structure;
    if (sb && sa && sa.optionKey === sb.optionKey && sa.designKey !== sb.designKey && a.panelCount !== b.panelCount) {
      blinks.push("structure");
      msgs.push(t(lang, "toast.structure", {
        max: sb.maxPanels, tiers: t(lang, sb.tiers === 1 ? "str.tier1" : "str.tierN", { n: sb.tiers }, { bengaliDigits: bd }),
        amt: inrSigned(sb.cost - sa.cost, { bengaliDigits: bd }),
      }, { bengaliDigits: bd }));
    }
    // the package moves quietly when the customer's own change (panels, panel brand) takes the size there: the price
    // simply follows; a note only when the size itself was changed some other way
    const ownChange = a.requestedKw === b.requestedKw && a.packageType !== "FIXED_KIT" && b.packageType !== "FIXED_KIT";
    if (a.kwTier !== b.kwTier && !ownChange) msgs.push(t(lang, "toast.tier", { kw: b.kwTier }, { bengaliDigits: bd }));
    if (msgs.length) setToast(msgs.join(" · "));
    if (!blinks.length) return;
    setBlink(blinks);
    const id = setTimeout(() => setBlink([]), 4500);
    return () => clearTimeout(id);
  }, [local, lang, bd]);
  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(null), 4000); return () => clearTimeout(id); }, [toast]);

  // ---- server check (debounced). Keyed on what was last sent, not on the server's normalised echo,
  // so a selection the server rewrites (defaults, key order) never loops.
  const lastSent = useRef<string | null>(null);
  useEffect(() => {
    if (readOnly) return;
    const key = JSON.stringify([selection, discount?.amount ?? 0]);
    if (lastSent.current === null) { lastSent.current = key; return; } // the initial state came from the server
    if (key === lastSent.current) return;
    setChecking(true);
    let live = true;
    const id = setTimeout(async () => {
      lastSent.current = key;
      try {
        const r = await postJson<ServerPriced>(p.api.price, { selection, discount });
        if (live) { setServer(r); setError(null); }
        // the discount is the server's: one approved while a customer's page was open shows from here on
        if (live && mode === "customer") setDiscount(r.result.discount);
      } catch (e) { if (live) setError((e as Error).message); }
      finally { if (live) setChecking(false); }
    }, 450);
    return () => { live = false; clearTimeout(id); setChecking(false); };
  }, [selection, discount, p.api.price, readOnly, mode]);

  const change = useCallback((s: Selection) => { if (!readOnly) { setSelection(s); setSaving("idle"); } }, [readOnly]);

  // ---- free gifts (push selling): a magic pop-up when the customer opens the quote, and whenever a gift unlocks
  const offers = useMemo(() => shown.offers ?? [], [shown.offers]);
  const closeOffers = useCallback(() => setOfferPop(null), []);
  useEffect(() => {
    if (mode !== "customer" || step === "capacity" || !offers.length) return;
    const key = `cq-offers-${p.quote.id}`;
    try { if (sessionStorage.getItem(key)) return; } catch {}
    const list = readOnly ? offers.filter((o) => o.unlocked) : offers;
    if (!list.length) return;
    const id = setTimeout(() => {
      setOfferPop({ keys: list.map((o) => o.key), celebrate: false });
      try { sessionStorage.setItem(key, "1"); } catch {}
    }, 1200);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, step, offers.length > 0]);
  const unlockedRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(offers.filter((o) => o.unlocked).map((o) => o.key));
    const before = unlockedRef.current;
    unlockedRef.current = now;
    if (!before || readOnly) return;
    const fresh = [...now].filter((k) => !before.has(k));
    if (fresh.length) setOfferPop({ keys: fresh, celebrate: true });
  }, [offers, readOnly]);

  // ---- 3D data
  const structure = findOption(cat, "structure", shown.choices.structure);
  // The walkway is a sheet-roof (tin / asbestos) thing only: on RCC it is neither shown nor listed.
  const sheetRoof = ["TIN_SHED", "ASBESTOS"].includes(String(shown.roofType ?? ""));
  // the battery slot appears once an admin has priced a battery (until then only "no battery" exists for customers)
  const batteryOffered = !!shown.battery || cat.options.some((o) => o.slotKey === BATTERY_SLOT && isBatteryOption(o) && (shown.optionStatus[BATTERY_SLOT]?.[o.key] ?? "HIDDEN") !== "HIDDEN");
  const slotShown = (k: string) => (k !== "walkway" || sheetRoof) && (k !== BATTERY_SLOT || batteryOffered);
  // A design measured from its 3D model (admin "📐 Read size") gives the real heights and roof space.
  const design = (cat.structureDesigns ?? []).find((d) => d.key === shown.structure?.designKey);
  const designHeights = useMemo(() => (design?.heightFrontM != null && design?.heightRearM != null && design.heightRearM > 0
    ? { heightFrontM: design.heightFrontM, heightRearM: design.heightRearM } : null), [design?.heightFrontM, design?.heightRearM]);
  const layout = useMemo(() => layoutScene({
    panelCount: shown.panelCount, floors: shown.floors, roofType: shown.roofType, walkway: sheetRoof && shown.choices.walkway !== undefined && shown.choices.walkway !== "none",
    panelWp: shown.panelWp, structure: designHeights ?? (structure?.spec as { heightFrontM?: number; heightRearM?: number }), tiers: shown.structure?.tiers ?? null,
    designPanels: shown.structure?.maxPanels ?? null, laExtensionM: shown.la?.metres ?? 0,
    facing: (selection.answers?.roofFacing as RoofFacing | undefined) ?? null,
  }), [selection.answers?.roofFacing, shown.panelCount, shown.floors, shown.roofType, shown.choices.walkway, shown.panelWp, structure, shown.structure?.tiers, shown.structure?.maxPanels, shown.la?.metres, designHeights]);
  const tour = useMemo(() => ({
    rise: t(lang, "tour.rise"), legRafter: t(lang, "tour.legRafter"), rafterPurlin: t(lang, "tour.rafterPurlin"), clamp: t(lang, "tour.clamp"),
    la: (m: number, e: number) => t(lang, e > 0 ? "tour.laExt" : "tour.la", { m: mft(m, lang), e: mft(e, lang) }, { bengaliDigits: bd }),
  }), [lang, bd]);
  const space = useMemo(() => (design?.footprintWM && design?.footprintDM ? { ewM: design.footprintWM, nsM: design.footprintDM } : roofFootprint(layout)), [layout, design?.footprintWM, design?.footprintDM]);
  const spaceText = space ? t(lang, "space.value", { w: mft(space.ewM, lang), d: mft(space.nsM, lang) }, { bengaliDigits: bd }) : null;
  const spaceShort = space ? t(lang, "space.short", { w: mft(space.ewM, lang), d: mft(space.nsM, lang) }, { bengaliDigits: bd }) : null;
  const lengthLabel = useCallback((m: number) => t(lang, "scene.len", { m: mft(m, lang) }, { bengaliDigits: bd }), [lang, bd]);
  const heightLabel = useCallback((m: number) => {
    return t(lang, "scene.clear", { h: mft(m, lang) }, { bengaliDigits: bd });
  }, [lang, bd]);
  const tags: SceneTag[] = useMemo(() => cat.slots.filter((s) => layout.anchors[s.key] && slotShown(s.key)).map((s) => {
    const l = shown.lines.find((x) => x.slotKey === s.key);
    const amt = l?.amount ?? 0;
    return {
      slotKey: s.key, label: tx(lang, s.name),
      badge: l?.locked ? "🔒" : amt > 0 ? inrSigned(amt, { bengaliDigits: bd }) : amt < 0 ? inrSigned(amt, { bengaliDigits: bd }) : undefined,
      tone: l?.locked ? "locked" : amt > 0 ? "upgrade" : amt < 0 ? "save" : "included",
    };
  }), [cat.slots, layout.anchors, shown.lines, lang, bd, sheetRoof, batteryOffered]);
  const look = { copperEarthing: shown.choices.earthing === "copper", eseLa: shown.choices.la === "ese", brassLa: shown.choices.la === "brass", premiumBoxes: shown.choices.acdb_dcdb === "premium", armouredAc: shown.choices.ac_cable === "ac_armoured", battery: !!shown.battery };

  // ---- actions
  const quickKw = useMemo(() => [...new Set(cat.packages.filter((x) => x.type !== "FIXED_KIT").map((x) => x.kwTier))]
    .filter((k) => k >= cat.settings.minKw && k <= cat.settings.maxKw).sort((a, b) => a - b).slice(0, 6), [cat.packages, cat.settings.minKw, cat.settings.maxKw]);
  const submitCapacity = () => {
    const r = parseCapacity(capText, { minKw: cat.settings.minKw, maxKw: cat.settings.maxKw });
    if (!r.ok) { setCapErr(t(lang, `cap.err.${r.error}` as "cap.err.EMPTY", { min: r.min ?? "", max: r.max ?? "" })); return; }
    setCapErr(null);
    change({ ...selection, requestedKw: r.kw, panelCount: null });
    setStep("config");
  };
  const onRecommend = (a: Answers) => {
    const rec = recommend(cat, a, data.recommendRules);
    setReasons({ ...rec.reasons, _kw: rec.kwReason });
    change({ ...rec.selection, packageKey: selection.packageKey ?? null });
    setCapText(String(rec.selection.requestedKw));
    setToast(tx(lang, rec.kwReason));
    setStep("config");
  };
  /** The server's answer to a save: its price and its discount; a request now waits for an admin there. */
  const afterSave = (priced: ServerPriced) => {
    setServer(priced);
    setDiscount(priced.result.discount); setDiscountEdited(false); setAsked(undefined);
    if (asked !== undefined || p.discountPending) router.refresh();
  };
  const save = async () => {
    setSaving("saving");
    try {
      const r = await postJson<{ versionNo: number; priced: ServerPriced }>(p.api.save, { selection, ...(mode === "sales" ? discountOut : {}) });
      afterSave(r.priced);
      setSaving("saved");
    } catch (e) { setSaving("error"); setError((e as Error).message); }
  };
  // Staff never confirm for the customer: they save their changes and send the customer the link; the customer
  // (after the OTP on that link) can change it further and is the only one who confirms.
  const saveAndShare = async (send?: "WHATSAPP") => {
    if (!p.api.share) return;
    setSaving("saving"); setError(null);
    try {
      const r = await postJson<{ versionNo: number; priced: ServerPriced }>(p.api.save, { selection, ...discountOut });
      afterSave(r.priced);
      const sh = await postJson<{ link: string; whatsappUrl: string; qr?: string }>(p.api.share, send ? { send: [send] } : {});
      setShared({ ...sh, sent: send });
      setSaving("saved");
    } catch (e) { setSaving("error"); setError((e as Error).message); }
  };
  const finalize = async () => {
    setSaving("saving");
    try {
      const r = await postJson<{ versionNo: number; priced: ServerPriced }>(p.api.save, { selection, ...(mode === "sales" ? discountOut : {}) });
      afterSave(r.priced);
      await postJson(p.api.finalize, {});
      setStep("done");
      if (mode === "sales") router.refresh();
      setSaving("saved");
    } catch (e) { setSaving("error"); setError((e as Error).message); }
  };

  const changes = p.baseline ? diffResults(p.baseline, shown) : [];
  const upgrades = shown.lines.reduce((n, l) => n + l.amount, 0) + shown.extraPanels.amount;
  const showTotal = cat.settings.taxDisplay === "EXCLUSIVE" ? shown.tax.exclusive : shown.tax.inclusive;
  const fmt = (n: number) => inr(n, { bengaliDigits: bd });
  const N = (n: number | string) => (bd ? toBengaliDigits(String(n)) : String(n));

  // ---- did the last change make the price go up or down? (shown on the price bar for a few seconds)
  const lastTotal = useRef(showTotal);
  useEffect(() => {
    const d = showTotal - lastTotal.current;
    lastTotal.current = showTotal;
    if (d === 0) return;
    setPriceMove(d);
    const id = setTimeout(() => setPriceMove(null), 6000);
    return () => clearTimeout(id);
  }, [showTotal]);

  // ---- required questions
  const pending = pendingCount(data, selection, shown);
  const requiredSlots = new Set<string>(REQUIRED_STEPS.map((x) => x.slot));
  const flowActive = readOnly ? null : qOpen ? (STEP_SLOT[qOpen] ?? qOpen) : activeSlot(data, selection, shown);
  const select3d = (slot: string | null) => {
    if (slot && requiredSlots.has(slot) && !readOnly) { setFocus(null); setQOpen(slot); return; }
    setFocus(slot);
  };

  // copyright and confidentiality line under the questions
  const legal = <p className="px-4 pb-4 pt-2 text-center text-[10px] leading-snug text-muted">© {new Date().getFullYear()} Evergreen Solar · {t(lang, "legal.note")}</p>;

  // ---- voice guide on the review: the upgrades still open, then what to do
  const ups = useMemo(() => (step === "review" && !readOnly ? upsells(cat, selection, shown, (k) => data.brands.find((b) => b.key === k)?.name, pricer.run) : []),
    [step, readOnly, cat, selection, shown, data.brands, pricer]);
  useEffect(() => {
    if (step !== "review" || readOnly) return;
    voice.play(ups.length ? ["u.intro", ...ups.slice(0, 3).map((u) => `u.${u.slot}`), "review"] : ["review"]);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  const takeUpsell = (slot: string, to: string | null) => {
    if (!to) { setStep("config"); setQOpen("inverter"); return; }
    change({ ...selection, choices: { ...selection.choices, [slot]: to } });
    voice.play(`o.${slot === "dc_cable" ? "dc_cable.6" : `${slot}.${to}`}`);
  };

  // ------------------------------------------------------------------ render
  if (step === "capacity") {
    return (
      <Shell lang={lang} onLang={switchLang}>
        <div className="page-in mx-auto max-w-md px-5 pb-10 pt-5 lg:max-w-lg lg:pt-10">
          <HeroCard title={t(lang, "hero.title")} />
          <p className="eyebrow mt-6">{p.quote.customerName ? t(lang, "cap.hello", { name: p.quote.customerName.split(" ")[0] }) : p.quote.code}</p>
          <h1 className="mt-1 text-3xl font-bold leading-tight text-ink">{t(lang, "cap.title")}</h1>
          <p className="mt-2 text-sm text-muted">{t(lang, "cap.help")}</p>
          <p className="mt-1 text-xs text-muted">{t(lang, "self.kwHelp")}</p>
          {quickKw.length > 1 && (
            <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label={t(lang, "cap.quick")}>
              {quickKw.map((k, i) => (
                <button key={k} type="button" onClick={() => { setCapText(String(k)); setCapErr(null); }} aria-pressed={capText.trim() === String(k)} style={{ "--i": i } as React.CSSProperties}
                  className={`reveal btn h-11 px-4 text-sm font-bold transition-transform active:scale-95 ${capText.trim() === String(k) ? "bg-brand-600 text-white shadow-lg" : "bg-white text-ink ring-1 ring-slate-200 hover:ring-brand-500"}`}>{N(k)} kW</button>
              ))}
            </div>
          )}
          <form className="mt-4" onSubmit={(e) => { e.preventDefault(); submitCapacity(); }}>
            <input value={capText} onChange={(e) => setCapText(e.target.value)} placeholder={t(lang, "cap.placeholder")} inputMode="text" autoFocus
              aria-label={t(lang, "cap.title")} aria-invalid={!!capErr} className="h-16 w-full rounded-2xl bg-white px-5 text-3xl font-bold text-ink ring-1 ring-slate-200 focus:ring-2 focus:ring-energy-500" />
            {capErr && <p className="mt-2 text-sm font-semibold text-alert-600" role="alert">{capErr}</p>}
            <button type="submit" className="btn btn-primary mt-4 h-14 w-full text-base">{t(lang, "cap.go")}</button>
          </form>
          <button type="button" onClick={() => setStep("questions")} className="btn mt-3 h-14 w-full bg-white text-base text-ink ring-1 ring-slate-200">🧭 {t(lang, "cap.guided")}</button>
          <ul className="mt-6 grid grid-cols-3 gap-2 text-center text-[11px] font-semibold leading-tight text-ink">
            {([["🏠", "cap.t1"], ["⚡", "cap.t2"], ["🏛️", "cap.t3"]] as const).map(([icon, k], i) => (
              <li key={k} className="reveal rounded-2xl bg-white/80 px-2 py-3 ring-1 ring-slate-200" style={{ "--i": i + 2 } as React.CSSProperties}><span className="mb-1 block text-xl" aria-hidden>{icon}</span>{t(lang, k)}</li>
            ))}
          </ul>
        </div>
      </Shell>
    );
  }
  if (step === "questions") {
    return <Shell lang={lang} onLang={switchLang}><div className="mx-auto h-[calc(100dvh-56px)] max-w-md"><Questionnaire questions={data.questions} lang={lang} initial={selection.answers as Answers} onDone={onRecommend} onCancel={() => setStep("capacity")} /></div></Shell>;
  }
  if (step === "done") {
    return (
      <Shell lang={lang} onLang={switchLang}>
        <div className="page-in mx-auto max-w-md px-5 py-16 text-center">
          <div className="pop-in mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-money-50 ring-8 ring-money-50/60">
            <svg viewBox="0 0 48 48" className="h-14 w-14" aria-hidden><circle cx="24" cy="24" r="22" fill="#16a34a" /><path d="M14 25l7 7 13-15" fill="none" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" className="line-draw" style={{ "--len": 40 } as React.CSSProperties} /></svg>
          </div>
          <h1 className="mt-4 text-2xl font-bold text-ink">{t(lang, mode === "customer" ? "review.sent" : "review.approved")}</h1>
          <p className="num mt-2 text-3xl font-bold text-ink">{fmt(showTotal)}</p>
          {mode === "customer" && <p className="mt-3 text-sm text-muted">{t(lang, "review.sentSub")}</p>}
          <a href={p.api.pdf} {...pdfTarget} className="btn btn-primary mt-6">{t(lang, mode === "customer" ? "review.pdfPre" : "review.pdf")}</a>
        </div>
      </Shell>
    );
  }

  const header = (
    <div className="flex flex-wrap items-center gap-2 px-4 py-3">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold text-muted">{p.quote.code}{p.quote.validUntil && !p.quote.expired ? ` · ${t(lang, "price.validUntil", { date: new Date(p.quote.validUntil).toLocaleDateString(lang === "bn" ? "bn-IN" : "en-IN") })}` : ""}</div>
        <h1 className="text-lg font-bold leading-tight text-ink">{t(lang, "pkg.your", { kw: N(shownKw) })}</h1>
        <div className="text-xs text-muted">{t(lang, "pkg.dc", { panels: N(shown.panelCount), kwp: N(num(shown.dcKwp)) })}{selection.packageKey ? ` · ${tx(lang, cat.packages.find((x) => x.key === selection.packageKey)?.name)}` : ""}</div>
      </div>
      {!readOnly && (
        <form className="ml-auto flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); submitCapacity(); }}>
          <input value={capText} onChange={(e) => setCapText(e.target.value)} aria-label={t(lang, "cap.title")} className="h-9 w-20 rounded-full bg-white px-3 text-sm font-semibold ring-1 ring-slate-200" />
          <button type="submit" className="btn h-9 bg-slate-100 px-3 text-xs text-ink">kW</button>
          <button type="button" onClick={() => setStep("questions")} className="btn h-9 bg-slate-100 px-3 text-xs text-ink" title={t(lang, "cap.guided")}>🧭</button>
        </form>
      )}
      {capErr && <p className="w-full text-xs font-semibold text-alert-600" role="alert">{capErr}</p>}
    </div>
  );

  // Fixed kits (e.g. Reliance): the customer may switch between our standard package and each kit and see each
  // price; inside a kit its locked items (panels, inverter, ACDB/DCDB …) cannot be changed. Prices here are the
  // browser's preview from the same engine; the server re-prices every save.
  const kits = cat.packages.filter((x) => x.type === "FIXED_KIT").sort((a, b) => a.basePrice - b.basePrice);
  const kitTotal = (key: string | null) => pricer.run({ ...selection, packageKey: key, panelCount: key ? null : selection.panelCount }, { discount: shown.discount })?.tax[cat.settings.taxDisplay === "EXCLUSIVE" ? "exclusive" : "inclusive"] ?? null;
  const curKit = selection.packageKey && kits.some((k) => k.key === selection.packageKey) ? selection.packageKey : null;
  const kitPicker = kits.length > 0 && (!readOnly || curKit) && (
    <div className="px-4 pb-2" role="radiogroup" aria-label={t(lang, "kit.title")}>
      <div className="mb-1 text-[11px] font-semibold text-muted">{t(lang, "kit.title")}</div>
      <div className="-mx-1 flex gap-2 overflow-x-auto p-1 [scrollbar-width:none]">
        {[{ key: null as string | null, name: t(lang, "kit.standard"), sub: t(lang, "kit.standardSub") }, ...kits.map((k) => ({ key: k.key as string | null, name: tx(lang, k.name), sub: t(lang, "kit.sub", { panels: N(k.baselinePanelCount), kw: N(k.kwTier) }) }))].map((k) => {
          const on = curKit === k.key;
          const tot = on ? showTotal : kitTotal(k.key);
          return (
            <button key={k.key ?? "std"} type="button" role="radio" aria-checked={on} disabled={readOnly}
              onClick={() => change({ ...selection, packageKey: k.key, panelCount: k.key ? null : selection.panelCount })}
              className={`btn shrink-0 flex-col items-start gap-0 !rounded-2xl px-3.5 py-2 text-left text-xs transition-shadow ${on ? "bg-brand-50 text-ink ring-2 ring-brand-500" : "bg-white text-ink ring-1 ring-slate-200"}`}>
              <span className="font-bold">{on ? "✓ " : ""}{k.name}</span>
              <span className="text-[11px] text-muted">{k.sub}</span>
              {tot != null && <span className="num font-bold">{fmt(tot)}</span>}
            </button>
          );
        })}
      </div>
      {curKit && <p className="mt-1 text-[11px] text-muted">🔒 {t(lang, "kit.lockedNote")}</p>}
    </div>
  );

  const presets = !readOnly && cat.presets.length > 0 && !(selection.packageKey && cat.packages.find((x) => x.key === selection.packageKey)?.type === "FIXED_KIT") && (
    <div className="flex gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none]" aria-label={t(lang, "presets.title")}>
      {[...cat.presets].sort((a, b) => a.sort - b.sort).map((pr) => (
        <button key={pr.key} type="button" onClick={() => change(applyPreset({ ...selection, choices: {} }, pr))} className="btn shrink-0 bg-white px-3 py-1.5 text-xs text-ink ring-1 ring-slate-200">{tx(lang, pr.name)}</button>
      ))}
    </div>
  );

  const list = (
    <ul className="grid grid-cols-1 gap-2 px-4 pb-4 sm:grid-cols-2 lg:grid-cols-1" aria-label={t(lang, "comp.list")}>
      {cat.slots.filter((s) => (!requiredSlots.has(s.key) || readOnly) && slotShown(s.key)).map((s) => {
        const l = shown.lines.find((x) => x.slotKey === s.key);
        const o = findOption(cat, s.key, shown.choices[s.key]);
        if (!o) return null;
        const amt = l?.amount ?? 0;
        return (
          <li key={s.key}>
            <button type="button" onClick={() => select3d(s.key)} className={`flex w-full items-center gap-3 rounded-2xl bg-white p-3 text-left ring-1 transition ${focus === s.key ? "ring-2 ring-brand-500" : "ring-slate-200 hover:ring-slate-300"} ${blink.includes(s.key) ? "animate-pulse ring-2 ring-sun-500" : ""}`}>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-muted">{tx(lang, s.name)}</div>
                <div className="truncate text-sm font-semibold text-ink">{tx(lang, o.name)}</div>
              </div>
              <span className={`num shrink-0 text-xs font-bold ${l?.locked ? "text-slate-400" : amt > 0 ? "text-ink" : amt < 0 ? "text-money-600" : "text-muted"}`}>
                {l?.locked ? "🔒" : amt === 0 ? t(lang, "comp.included") : inrSigned(amt, { bengaliDigits: bd })}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );

  const warnings = shown.warnings.filter((w) => w.severity !== "info" || w.code === "OPTION_RESET").sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"));

  const priceBar = (
    <div className="relative border-t border-slate-200 bg-white/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_24px_rgba(15,30,69,0.07)] backdrop-blur">
      <VoiceDock />
      {p.quote.expired && <p className="mb-2 rounded-xl bg-sun-50 px-3 py-2 text-xs font-semibold text-sun-600">{t(lang, "price.expired")}</p>}
      <OfferStrip offers={offers} total={shown.total} lang={lang} bd={bd} onOpen={() => setOfferPop({ keys: offers.map((o) => o.key), celebrate: false })} />
      {warnings.length > 0 && (
        <details className="mb-2 text-xs text-sun-600">
          <summary className="cursor-pointer truncate font-semibold">⚠ {t(lang, `warn.${warnings[0].code}` as "warn.ROOF_AREA", warnings[0].vars, { bengaliDigits: bd })}{warnings.length > 1 ? ` (+${N(warnings.length - 1)})` : ""}</summary>
          <ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto">{warnings.slice(1).map((w, i) => <li key={i}>⚠ {t(lang, `warn.${w.code}` as "warn.ROOF_AREA", w.vars, { bengaliDigits: bd })}</li>)}</ul>
        </details>
      )}
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-muted">{t(lang, "price.base")} {fmt(shown.basePrice)} {upgrades !== 0 && <>· {t(lang, "price.upgrades")} <span className={upgrades < 0 ? "text-money-600" : ""}>{inrSigned(upgrades, { bengaliDigits: bd })}</span></>}{shown.discount ? <> · {t(lang, "price.discount")} −{fmt(shown.discount.amount)}</> : null}</div>
          <div className="flex items-baseline gap-2">
            <span data-testid="cq-total" className="num text-2xl font-bold text-ink" aria-live="polite" aria-label={fmt(showTotal)}><AnimatedNumber value={showTotal} format={fmt} /></span>
            <span className="text-[11px] text-muted">{t(lang, cat.settings.taxDisplay === "EXCLUSIVE" ? "price.exclGst" : "price.inclGst")}{checking ? ` · ${t(lang, "price.checking")}` : ""}</span>
          </div>
          {priceMove !== null && (
            <div role="status" className={`tip-in mt-0.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${priceMove > 0 ? "bg-alert-50 text-alert-600" : "bg-money-50 text-money-600"}`}>
              {priceMove > 0 ? "▲" : "▼"} {t(lang, priceMove > 0 ? "price.up" : "price.down", { amt: inrSigned(priceMove, { bengaliDigits: bd }) })}
            </div>
          )}
          {shownFinance.subsidy > 0 && <div className="text-xs text-money-600">{t(lang, "price.subsidy")} −{fmt(shownFinance.subsidy)} → <b>{t(lang, "price.net")} {fmt(shownFinance.net)}</b></div>}
        </div>
        {!readOnly && <button type="button" onClick={() => setStep("review")} disabled={pending > 0} title={pending > 0 ? t(lang, "rq.pending", { n: pending }) : undefined} className="btn btn-primary h-12 px-5 disabled:opacity-50">{t(lang, mode === "sales" ? "review.ctaSales" : "review.cta")} →</button>}
        {readOnly && <a href={p.api.pdf} {...pdfTarget} className="btn btn-primary h-12 px-5">{t(lang, "review.pdf")}</a>}
      </div>
      {p.quote.locked && <p className="mt-1 text-xs text-muted">🔒 {t(lang, "review.locked")}</p>}
      {!readOnly && pending > 0 && <p className="mt-1 text-xs font-semibold text-alert-600">{t(lang, "rq.pending", { n: pending }, { bengaliDigits: bd })}</p>}
    </div>
  );

  // Mobile only. The pinned bar keeps the total and the next step; the gift strip, warnings and hints sit above the
  // questions, so the 3D picture and the question stay on screen. Desktop keeps the full price bar (priceBar).
  const mobileBar = (
    <div className="relative flex items-center gap-3 border-t border-slate-200 bg-white/95 px-4 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2.5 shadow-[0_-8px_24px_rgba(15,30,69,0.07)] backdrop-blur">
      <VoiceDock />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span data-testid="cq-total" className="num text-xl font-bold text-ink" aria-live="polite" aria-label={fmt(showTotal)}><AnimatedNumber value={showTotal} format={fmt} /></span>
          <span className="text-[10px] text-muted">{t(lang, cat.settings.taxDisplay === "EXCLUSIVE" ? "price.exclGst" : "price.inclGst")}{checking ? ` · ${t(lang, "price.checking")}` : ""}</span>
        </div>
        {priceMove !== null && (
          <span role="status" className={`tip-in inline-flex items-center gap-1 rounded-full px-2 py-px text-[11px] font-bold ${priceMove > 0 ? "bg-alert-50 text-alert-600" : "bg-money-50 text-money-600"}`}>
            {priceMove > 0 ? "▲" : "▼"} {t(lang, priceMove > 0 ? "price.up" : "price.down", { amt: inrSigned(priceMove, { bengaliDigits: bd }) })}
          </span>
        )}
      </div>
      {!readOnly && <button type="button" onClick={() => setStep("review")} disabled={pending > 0} title={pending > 0 ? t(lang, "rq.pending", { n: pending }) : undefined} className="btn btn-primary h-11 shrink-0 whitespace-nowrap px-4 text-sm disabled:opacity-50">{t(lang, mode === "sales" ? "review.ctaSales" : "review.cta")} →</button>}
      {readOnly && <a href={p.api.pdf} {...pdfTarget} className="btn btn-primary h-11 shrink-0 px-4 text-sm">{t(lang, "review.pdf")}</a>}
    </div>
  );
  const mobileDetails = (
    <div className="mx-4 mb-3 space-y-2 lg:hidden">
      {p.quote.expired && <p className="rounded-xl bg-sun-50 px-3 py-2 text-xs font-semibold text-sun-600">{t(lang, "price.expired")}</p>}
      <OfferStrip offers={offers} total={shown.total} lang={lang} bd={bd} onOpen={() => setOfferPop({ keys: offers.map((o) => o.key), celebrate: false })} />
      {warnings.length > 0 && (
        <details className="text-xs text-sun-600">
          <summary className="cursor-pointer truncate font-semibold">⚠ {t(lang, `warn.${warnings[0].code}` as "warn.ROOF_AREA", warnings[0].vars, { bengaliDigits: bd })}{warnings.length > 1 ? ` (+${N(warnings.length - 1)})` : ""}</summary>
          <ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto">{warnings.slice(1).map((w, i) => <li key={i}>⚠ {t(lang, `warn.${w.code}` as "warn.ROOF_AREA", w.vars, { bengaliDigits: bd })}</li>)}</ul>
        </details>
      )}
      <div className="text-[11px] text-muted">{t(lang, "price.base")} {fmt(shown.basePrice)} {upgrades !== 0 && <>· {t(lang, "price.upgrades")} <span className={upgrades < 0 ? "text-money-600" : ""}>{inrSigned(upgrades, { bengaliDigits: bd })}</span></>}{shown.discount ? <> · {t(lang, "price.discount")} −{fmt(shown.discount.amount)}</> : null}</div>
      {shownFinance.subsidy > 0 && <div className="text-xs text-money-600">{t(lang, "price.subsidy")} −{fmt(shownFinance.subsidy)} → <b>{t(lang, "price.net")} {fmt(shownFinance.net)}</b></div>}
      {p.quote.locked && <p className="text-xs text-muted">🔒 {t(lang, "review.locked")}</p>}
      {!readOnly && pending > 0 && <p className="text-xs font-semibold text-alert-600">{t(lang, "rq.pending", { n: pending }, { bengaliDigits: bd })}</p>}
    </div>
  );

  const flow = (
    <QuestionFlow data={data} selection={selection} result={shown} lang={lang} bd={bd} readOnly={readOnly} staff={mode === "sales"} spaceText={spaceText} spaceShort={spaceShort}
      open={qOpen} onOpen={setQOpen} onChange={change} others={<>{presets}{list}</>} />
  );

  const cpCard = mode === "sales" && p.cp ? <CpCard cp={p.cp} cat={cat} result={shown} selection={selection} /> : null;

  const sheet = focus && (
    <SlotSheet slotKey={focus} data={data} selection={selection} result={shown} lang={lang} locked={readOnly || !!shown.lines.find((l) => l.slotKey === focus)?.locked} onChange={change} onClose={() => setFocus(null)} bd={bd} spaceText={spaceText} />
  );

  const popup = offerPop && (
    <OfferPopup key={`${offerPop.keys.join()}|${offerPop.celebrate}`} cat={cat} offers={offers.filter((o) => offerPop.keys.includes(o.key))} selection={selection} result={shown} discount={shown.discount}
      lang={lang} bd={bd} canChange={!readOnly} celebrate={offerPop.celebrate} onApply={(s) => { setOfferPop(null); change(s); }} onClose={closeOffers} />
  );

  if (step === "review") {
    return (
      <Shell lang={lang} onLang={switchLang}>
        <div className="page-in mx-auto max-w-2xl px-4 py-6">
          <h1 className="text-2xl font-bold text-ink">{t(lang, "review.title")}</h1>
          <div className="card mt-4 divide-y divide-slate-100">
            {cat.slots.filter((s) => slotShown(s.key)).map((s) => {
              const o = findOption(cat, s.key, shown.choices[s.key]);
              const l = shown.lines.find((x) => x.slotKey === s.key);
              return o && (
                <div key={s.key} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="w-40 shrink-0 text-muted">{tx(lang, s.name)}</span><span className="min-w-0 flex-1 font-medium text-ink">{tx(lang, o.name)}</span>
                  <span className="num font-semibold">{l && l.amount !== 0 ? inrSigned(l.amount, { bengaliDigits: bd }) : "—"}</span>
                </div>
              );
            })}
          </div>
          {ups.length > 0 && (
            <div className="cq-upsell mt-4 rounded-2xl bg-gradient-to-br from-sun-50 to-money-50 p-4 ring-1 ring-sun-500/30">
              <h2 className="text-sm font-bold text-ink">⭐ {t(lang, "ups.title")}</h2>
              <p className="text-xs text-muted">{t(lang, "ups.sub")}</p>
              <ul className="mt-2 space-y-2">
                {ups.map((u) => {
                  const s = cat.slots.find((x) => x.key === u.slot);
                  const to = u.to ? findOption(cat, u.slot, u.to) : null;
                  return (
                    <li key={u.slot} className="flex items-center gap-3 rounded-xl bg-white px-3 py-2.5 text-sm ring-1 ring-slate-200">
                      <span className="min-w-0 flex-1">
                        <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted">{tx(lang, s?.name)}</span>
                        <span className="block font-semibold text-ink">{to ? tx(lang, to.name) : t(lang, "ups.inverter")}</span>
                      </span>
                      {u.delta != null && <span className="num shrink-0 text-xs font-bold text-ink">{inrSigned(u.delta, { bengaliDigits: bd })}</span>}
                      <button type="button" onClick={() => takeUpsell(u.slot, u.to)} className="btn shrink-0 bg-money-600 px-3 py-1.5 text-xs text-white">{u.to ? `+ ${t(lang, "ups.add")}` : `${t(lang, "ups.see")} →`}</button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <h2 className="mt-6 text-sm font-bold text-ink">{t(lang, "review.changes")}</h2>
          {changes.length === 0 ? <p className="text-sm text-muted">{t(lang, "review.noChanges")}</p> : (
            <ul className="mt-2 space-y-1 text-sm">
              {changes.map((c, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span>{c.kind === "option" ? `${tx(lang, cat.slots.find((s) => s.key === c.slotKey)?.name)}: ${tx(lang, findOption(cat, c.slotKey!, String(c.from))?.name) || "—"} → ${tx(lang, findOption(cat, c.slotKey!, String(c.to))?.name)}`
                    : c.kind === "panels" ? `${t(lang, "comp.panels.count")}: ${N(c.from ?? "")} → ${N(c.to ?? "")}` : c.kind === "floors" ? `${t(lang, "comp.floors")}: ${N(c.from ?? "")} → ${N(c.to ?? "")}` : c.kind === "kw" ? `kWp: ${N(c.from ?? "")} → ${N(c.to ?? "")}` : t(lang, "price.discount")}</span>
                  {c.delta !== 0 && <span className={`num font-semibold ${c.delta < 0 ? "text-money-600" : ""}`}>{inrSigned(c.delta, { bengaliDigits: bd })}</span>}
                </li>
              ))}
            </ul>
          )}
          <Savings f={shownFinance} lang={lang} bd={bd} settings={cat.settings} />
          {mode === "sales" && !readOnly && cat.settings.subsidy.enabled && <SchemeBox value={shownFinance.scheme ?? "PM_SURYA_GHAR"} possible={shownFinance.subsidyPossible ?? 0} onChange={(v) => setSelection((s) => ({ ...s, subsidyScheme: v }))} bd={bd} />}
          {mode === "sales" && p.discountMaxPct !== undefined && <DiscountBox value={asked ?? discount} onChange={onDiscount} maxPct={p.discountMaxPct} total={shown.total + (shown.discount?.amount ?? 0)} needsApproval={!!p.discountNeedsApproval} pending={asked ? asked.amount : p.discountPending ?? null} />}
          {cpCard}
          <div className="sticky bottom-0 mt-6 -mx-4">{priceBar}</div>
          {mode === "customer" && (
            <label className="mt-4 flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" checked={confirmTick} onChange={(e) => setConfirmTick(e.target.checked)} className="mt-1 h-5 w-5" />{t(lang, "review.confirmText")}
            </label>
          )}
          {mode === "sales" && <p className="mt-4 rounded-xl bg-brand-50 px-3 py-2.5 text-sm text-ink ring-1 ring-brand-500/20">{t(lang, p.quote.submitted ? "review.staffSubmitted" : "review.staffNote")}</p>}
          {mode === "customer" && p.quote.submitted && <p className="mt-4 rounded-xl bg-brand-50 px-3 py-2.5 text-sm text-ink ring-1 ring-brand-500/20">{t(lang, "review.alreadySent")}</p>}
          {error && <p className="mt-2 text-sm font-semibold text-alert-600" role="alert">{error}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => setStep("config")} className="btn bg-slate-100 text-ink">← {t(lang, "review.back")}</button>
            <button type="button" onClick={save} disabled={saving === "saving"} className="btn bg-white text-ink ring-1 ring-slate-200">{saving === "saved" && !shared ? `✓ ${t(lang, "review.saved")}` : t(lang, "review.save")}</button>
            {mode === "customer"
              ? <button type="button" onClick={finalize} disabled={!confirmTick || !shown.valid || saving === "saving"} className="btn btn-primary ml-auto">{t(lang, "review.finalize")}</button>
              : <>
                  {p.api.share && <button type="button" onClick={() => saveAndShare("WHATSAPP")} disabled={saving === "saving"} className="btn ml-auto bg-money-500 text-white">{t(lang, "review.sendWa")}</button>}
                  {p.api.share && <button type="button" onClick={() => saveAndShare()} disabled={saving === "saving"} className="btn btn-primary">{t(lang, "review.saveShare")}</button>}
                  {p.quote.submitted && (
                    <button type="button" onClick={finalize} disabled={!shown.valid || saving === "saving" || !!p.discountPending || asked !== undefined}
                      title={p.discountPending || asked !== undefined ? t(lang, "review.discountWait") : undefined} className="btn w-full bg-money-600 text-white disabled:opacity-50">✓ {t(lang, "review.approve")}</button>
                  )}
                </>}
          </div>
          {shared && (
            <div className="mt-4 space-y-2 rounded-xl bg-white p-3 text-sm ring-1 ring-slate-200">
              <p className="font-semibold text-money-600">✓ {t(lang, shared.sent ? "review.sentWa" : "review.linkReady")}</p>
              <div className="flex gap-2">
                <input readOnly value={shared.link} onFocus={(e) => e.target.select()} aria-label={t(lang, "review.link")} className="h-9 min-w-0 flex-1 rounded-lg bg-slate-50 px-2 ring-1 ring-slate-200" />
                <button type="button" onClick={() => navigator.clipboard?.writeText(shared.link)} className="btn bg-white px-3 py-1 ring-1 ring-slate-200">{t(lang, "review.copy")}</button>
              </div>
              <a href={shared.whatsappUrl} target="_blank" rel="noopener noreferrer" className="btn bg-money-500 px-3 py-1.5 text-white">{t(lang, "review.openWa")}</a>
              <p className="text-xs text-muted">{t(lang, "review.linkHelp")}</p>
            </div>
          )}
        </div>
        {popup}
      </Shell>
    );
  }

  // The first questions (building height, roof) take the whole page; the 3D opens once they are answered.
  const intro = !readOnly && requiredSteps(data, shown).slice(0, 2).some((s) => !isAnswered(selection, s.slot));
  if (intro) {
    // the picture follows the answers: floors picked, roof kind and which way a tin roof slopes
    const face = (sheetRoof ? (selection.answers?.roofFacing as ArtFacing | undefined) : undefined) ?? null;
    const ewFace = face === "E" || face === "W" || face === "EW";
    const introArt = (cls: string) => (
      <IntroArt className={cls} floors={shown.floors} roof={sheetRoof ? "TIN" : selection.roofType ? "RCC" : null} facing={face}
        text={{
          floors: shown.floors === 0 ? "G" : `G+${N(shown.floors)}`,
          dir: { N: t(lang, "dir.N"), S: t(lang, "dir.S"), E: t(lang, "dir.E"), W: t(lang, "dir.W") },
          sun: face ? t(lang, ewFace ? "art.sunPath" : "art.sunSouth") : undefined,
          verdict: face ? t(lang, `art.v.${face}` as "art.v.S") : undefined,
        }} />
    );
    return (
      <Shell lang={lang} onLang={switchLang}>
        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(520px,46%)]">
          <div className="relative hidden overflow-hidden lg:block lg:h-[calc(100dvh-56px)] lg:sticky lg:top-0" style={{ background: HERO_SKY }}>
            {introArt("absolute inset-0 h-full w-full")}
            <div className="absolute inset-x-0 top-0 px-10 pt-12 text-white">
              <p className="text-5xl font-bold leading-tight drop-shadow-md">{t(lang, "hero.title")}</p>
              <p className="mt-3 max-w-md text-lg text-white/90 drop-shadow">{t(lang, "hero.sub")}</p>
            </div>
          </div>
          <div className="page-in mx-auto flex min-h-[calc(100dvh-56px)] w-full max-w-2xl flex-col">
            {header}
            {/* mobile: the picture stays pinned at the top while the questions scroll under it (it follows the answers) */}
            <div className="sticky top-2 z-10 mx-4 mb-2 h-[30dvh] min-h-[180px] overflow-hidden rounded-3xl shadow-lg ring-1 ring-black/5 lg:hidden" style={{ background: HERO_SKY }}>{introArt("block h-full w-full")}</div>
            {kitPicker}
            <div className="flex-1">{mobileDetails}{flow}{cpCard && <div className="px-4 pb-4">{cpCard}</div>}</div>
            <div className="sticky bottom-0 z-20 lg:hidden">{mobileBar}</div>
            <div className="sticky bottom-0 z-20 hidden lg:block">{priceBar}</div>
          </div>
        </div>
        {popup}
      </Shell>
    );
  }

  return (
    <Shell lang={lang} onLang={switchLang} right={<button type="button" onClick={toggleLite} className="btn bg-white px-3 py-1.5 text-xs text-ink ring-1 ring-slate-200">{t(lang, lite ? "lite.off" : "lite.on")}</button>}>
      <div className="lg:grid lg:h-[calc(100dvh-56px)] lg:grid-cols-[minmax(0,1fr)_minmax(440px,42%)] 2xl:grid-cols-[minmax(0,1fr)_minmax(520px,38%)]">
        <div className="relative flex flex-col lg:h-full">
          {header}
          {kitPicker}
          {!lite && (
            <div className="relative h-[52dvh] min-h-[300px] max-lg:sticky max-lg:top-0 max-lg:z-10 max-lg:h-[40dvh] max-lg:min-h-[240px] max-lg:bg-canvas lg:h-auto lg:flex-1">
              <HouseScene layout={layout} tags={tags} look={look} focus={focus ?? flowActive} blink={blink} onSelect={select3d} models={data.models}
                pitLabels={[t(lang, "pit.dc"), t(lang, "pit.ac"), t(lang, "pit.la")]}
                structureUrl={(cat.structureDesigns ?? []).find((d) => d.key === shown.structure?.designKey)?.modelUrl}
                structureSpare={(() => { const d = (cat.structureDesigns ?? []).find((x) => x.key === shown.structure?.designKey); return d?.libraryId ? Math.max(0, d.maxPanels - shown.panelCount) : undefined; })()}
                cableLabel={t(lang, "comp.cableM", { m: mft(shown.cableM, lang) }, { bengaliDigits: bd })} lengthLabel={lengthLabel} personLabel={t(lang, sheetRoof && layout.walkways.length ? "scene.cleaner" : "scene.person")} heightLabel={heightLabel} tour={tour}
                laLabel={shown.la?.metres ? t(lang, "scene.laExt", { m: mft(shown.la.metres, lang) }, { bengaliDigits: bd }) : undefined} onContextLost={() => { setLite(true); setToast(t(lang, "err.webgl")); }} />
              {focus && <button type="button" onClick={() => setFocus(null)} className="btn absolute left-3 top-3 bg-white/90 px-3 py-1.5 text-xs text-ink shadow">← {t(lang, "comp.back")}</button>}
              {/* faint mark: whose design this is and which quotation (stays on any screenshot) */}
              <div aria-hidden className="pointer-events-none absolute bottom-1.5 right-2 select-none text-[10px] font-semibold tracking-wide text-ink/25">© Evergreen Solar · {p.quote.code}</div>
            </div>
          )}
          {toast && <div role="status" className="tip-in pointer-events-none absolute left-1/2 top-24 z-30 max-w-[90%] -translate-x-1/2 rounded-2xl bg-ink px-4 py-2.5 text-center text-sm font-semibold text-white shadow-lg">{toast}</div>}
          <div className="pt-3 lg:hidden">{mobileDetails}{flow}{cpCard && <div className="px-4 pb-4">{cpCard}</div>}{legal}</div>
          <div className="sticky bottom-0 z-20 lg:hidden">{mobileBar}</div>
        </div>
        <aside className="hidden min-h-0 flex-col border-l border-slate-200 bg-canvas lg:flex lg:h-full lg:overflow-hidden">
          {/* one scroll area: the sheet scrolls inside itself, the flow scrolls here; the price stays pinned below */}
          {sheet ? (
            <div className="flex min-h-0 flex-1 flex-col bg-white">
              <div className="min-h-0 flex-1">{sheet}</div>
              {mode === "sales" && <div className="max-h-[30%] shrink-0 overflow-y-auto border-t border-slate-100 p-3"><Coach data={data} result={shown} focus={focus} lang={lang} reasons={reasons} /></div>}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="pt-3">{flow}</div>
              {mode === "sales" && <div className="p-4"><Coach data={data} result={shown} focus={focus} lang={lang} reasons={reasons} />{cpCard}</div>}
              {legal}
            </div>
          )}
          <div className="shrink-0">{priceBar}</div>
        </aside>
      </div>
      {/* mobile bottom sheet */}
      {focus && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true">
          <button type="button" aria-label={t(lang, "comp.back")} className="absolute inset-0 bg-ink/20" onClick={() => setFocus(null)} />
          <div className="tip-in absolute inset-x-0 bottom-0 max-h-[78dvh] overflow-hidden rounded-t-3xl bg-white shadow-2xl">
            <div className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-slate-200" />
            <div className="max-h-[calc(78dvh-14px)] overflow-y-auto">{sheet}</div>
            {mode === "sales" && <div className="border-t border-slate-100 p-3"><Coach data={data} result={shown} focus={focus} lang={lang} reasons={reasons} /></div>}
          </div>
        </div>
      )}
      {popup}
    </Shell>
  );
}

function Shell({ lang, onLang, right, children }: { lang: Lang; onLang: () => void; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-h-[100dvh]">
      <div className="flex h-14 items-center gap-2 border-b border-slate-200/70 bg-white/85 px-4 backdrop-blur-md">
        <Brand compact={!!right} />
        <div className="ml-auto flex items-center gap-2">{right}<VoiceToggle lang={lang} /><button type="button" onClick={onLang} className="btn bg-white px-3 py-1.5 text-xs text-ink ring-1 ring-slate-200">{t(lang, "lang.toggle")}</button></div>
      </div>
      {children}
    </div>
  );
}

function Savings({ f, lang, bd, settings }: { f: FinanceView; lang: Lang; bd: boolean; settings: ClientCatalog["catalog"]["settings"] }) {
  if (!settings.savings.enabled && !f.emi) return null;
  const fmt = (n: number) => inr(n, { bengaliDigits: bd });
  const N = (n: number) => (bd ? toBengaliDigits(String(n)) : String(n));
  return (
    <div className="card mt-6 grid gap-1 p-4 text-sm">
      <div className="font-bold text-ink">{t(lang, "sav.title")}</div>
      {settings.savings.enabled && <>
        <div>☀ {t(lang, "sav.units", { u: N(f.monthlyUnits) })}</div>
        <div className="text-xs text-muted">🌧 {t(lang, "sav.p90", { u: N(f.yearlyUnitsP90 ?? Math.round(f.yearlyUnits * p90Factor())) })}</div>
        <div>💰 {t(lang, "sav.monthly", { amt: fmt(f.monthlySaving) })}</div>
        {f.paybackYears && <div>⏱ {t(lang, "sav.payback", { y: N(f.paybackYears) })}</div>}
        {f.lifetimeProfit !== undefined && f.lifetimeProfit > 0 && f.years && <div>📈 {t(lang, "sav.profit", { amt: fmt(f.lifetimeProfit), y: N(f.years) })}</div>}
        {f.yearlyReturnPct ? <div className="text-xs text-muted">🏦 {t(lang, "sav.return", { p: N(f.yearlyReturnPct) })}</div> : null}
      </>}
      {f.emi && <div>🏦 {t(lang, "sav.emi", { amt: fmt(f.emi.monthly), months: N(f.emi.months) })}</div>}
      {f.scheme === "NONE" && (f.subsidyPossible ?? 0) > 0 && <p className="mt-1 text-xs text-muted">{t(lang, "sav.noScheme", { amt: fmt(f.subsidyPossible ?? 0) })}</p>}
      {f.subsidyBlocked === "DCR" && <p className="mt-1 text-xs font-semibold text-alert-600">{t(lang, "sav.needsDcr")}</p>}
      {settings.subsidy.enabled && f.subsidy > 0 && <p className="mt-1 text-xs text-muted">{tx(lang, settings.subsidy.note)}</p>}
      {settings.savings.enabled && <p className="mt-1 text-[11px] text-muted">{t(lang, "sav.basis")}</p>}
    </div>
  );
}

/** Staff only: PM Surya Ghar (subsidy) or not for this quote; the price after subsidy, payback and profit follow. */
function SchemeBox({ value, possible, onChange, bd }: { value: "PM_SURYA_GHAR" | "NONE"; possible: number; onChange: (v: "PM_SURYA_GHAR" | "NONE") => void; bd: boolean }) {
  const fmt = (n: number) => inr(n, { bengaliDigits: bd });
  return (
    <div className="card mt-4 grid gap-2 p-4 text-sm" role="radiogroup" aria-label="PM Surya Ghar subsidy">
      <div className="font-bold text-ink">PM Surya Ghar subsidy <span className="font-normal text-muted">(staff only)</span></div>
      <div className="grid gap-2 sm:grid-cols-2">
        {([["PM_SURYA_GHAR", `With subsidy${possible > 0 ? ` (−${fmt(possible)})` : ""}`], ["NONE", "Without subsidy"]] as const).map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
            className={`rounded-xl px-3 py-2 text-left ring-1 ${value === v ? "bg-white ring-2 ring-brand-500" : "bg-white/60 ring-slate-200"}`}>{value === v ? "● " : "○ "}{label}</button>
        ))}
      </div>
    </div>
  );
}

function DiscountBox({ value, onChange, maxPct, total, needsApproval, pending }: { value: { amount: number; reason: string } | null; onChange: (v: { amount: number; reason: string } | null) => void; maxPct: number; total: number; needsApproval: boolean; pending: number | null }) {
  const [amount, setAmount] = useState(String(value?.amount ?? ""));
  const [reason, setReason] = useState(value?.reason ?? "");
  const max = Math.floor((total * maxPct) / 100);
  const apply = () => { const a = Math.max(0, Math.round(Number(amount) || 0)); onChange(a > 0 ? { amount: a, reason } : null); };
  if (maxPct <= 0) return null;
  return (
    <div className="card mt-4 grid gap-2 p-4 text-sm">
      <div className="font-bold text-ink">Discount <span className="font-normal text-muted">(staff only · up to {maxPct}% ≈ {inr(max)} · reason is logged)</span></div>
      {needsApproval && <p className="text-xs text-sun-600">A discount needs an admin&apos;s approval. It is not in the price — or the customer&apos;s quotation — until an admin approves it.</p>}
      {pending ? <p className="rounded-lg bg-sun-50 px-2 py-1 text-xs font-semibold text-sun-600">⏳ {inr(pending)} waiting for admin approval{needsApproval ? " (saved with the quote)" : ""}</p> : null}
      <div className="flex gap-2">
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="₹" className="h-10 w-28 rounded-xl px-3 ring-1 ring-slate-200" aria-label="Discount amount" />
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" className="h-10 flex-1 rounded-xl px-3 ring-1 ring-slate-200" aria-label="Discount reason" />
        <button type="button" onClick={apply} disabled={Number(amount) > 0 && reason.trim().length < 3} className="btn bg-slate-100 text-ink">{needsApproval ? "Ask approval" : "Apply"}</button>
      </div>
    </div>
  );
}
