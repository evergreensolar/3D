"use client";
// Free gifts that push the sale up: a strip in the price bar (progress to each gift) and a "magic" pop-up when the
// customer opens the quote or crosses a threshold, with one-tap upgrades that unlock the gift. Whether a gift is
// unlocked is decided by the engine (server-authoritative like every price); the suggestions here are only previews
// worked out with the same engine and are re-priced on the server when applied.
import { useEffect, useMemo, useState } from "react";
import { findOption, inr, inrSigned, price, type Catalog, type OfferStatus, type PriceResult, type Selection } from "../engine";
import { t, tx, type Lang } from "../i18n";
import { usePricer, type Pricer } from "./pricer";

export interface Upgrade { changes: { slotKey: string; optionKey: string }[]; morePanels: number; selection: Selection; delta: number }

/** Slots a gift should never be pushed through (they change the building work, not the system). */
const NO_PUSH = new Set(["structure", "building", "walkway"]);

/** The cheapest one-step upgrades (on top of the gift's required options) that unlock the offer. */
export function upgradesFor(cat: Catalog, sel: Selection, cur: PriceResult, offer: OfferStatus, discount: { amount: number; reason: string } | null, max = 2, run?: Pricer["run"]): Upgrade[] {
  if (offer.unlocked) return [];
  // prices from the pricer (the server, on the customer's page); none shown until every one has arrived
  let waiting = false;
  const priceOf = (s: Selection) => {
    if (!run) { try { return price(cat, s, { discount }); } catch { return null; } }
    const r = run(s, { discount });
    if (r === undefined) waiting = true;
    return r ?? null;
  };
  const req = offer.missing;
  const base: Selection = req.length ? { ...sel, choices: { ...sel.choices, ...Object.fromEntries(req.map((r) => [r.slotKey, r.optionKey])) } } : sel;
  const got = (r: PriceResult | null) => !!r && !!r.offers.find((o) => o.key === offer.key)?.unlocked;
  const r0 = req.length ? priceOf(base) : null;
  if (waiting) return [];
  if (r0 && got(r0)) return [{ changes: req, morePanels: 0, selection: base, delta: r0.total - cur.total }];

  const out: Upgrade[] = [];
  for (const slot of cat.slots) {
    if (NO_PUSH.has(slot.key) || req.some((r) => r.slotKey === slot.key)) continue;
    if (cur.lines.find((l) => l.slotKey === slot.key)?.locked) continue;
    const st = cur.optionStatus[slot.key] ?? {};
    const seenFamily = new Set<string>();
    for (const o of cat.options.filter((x) => x.slotKey === slot.key && x.key !== cur.choices[slot.key])) {
      if (st[o.key] === "HIDDEN" || st[o.key] === "INCOMPATIBLE" || st[o.key] === "NOT_NEEDED") continue;
      if (slot.kind === "INVERTER") { // one try per brand: the engine sizes inside the brand
        const fam = String(o.spec.family ?? o.brandKey ?? o.key);
        const curO = findOption(cat, slot.key, cur.choices[slot.key]);
        if (seenFamily.has(fam) || fam === String(curO?.spec.family ?? curO?.brandKey ?? "")) continue;
        seenFamily.add(fam);
      }
      const s: Selection = { ...base, choices: { ...base.choices, [slot.key]: o.key }, ...(slot.kind === "INVERTER" ? { inverterMode: "AUTO" as const } : {}) };
      const r = priceOf(s);
      if (got(r)) out.push({ changes: [...req, { slotKey: slot.key, optionKey: o.key }], morePanels: 0, selection: s, delta: r!.total - cur.total });
    }
  }
  if (!cur.lines.find((l) => l.slotKey === "panels")?.locked) {
    for (let n = 1; n <= 3; n++) {
      const s: Selection = { ...base, panelCount: cur.panelCount + n };
      const r = priceOf(s);
      if (got(r)) { out.push({ changes: req, morePanels: n, selection: s, delta: r!.total - cur.total }); break; }
    }
  }
  if (waiting) return [];
  return out.filter((u) => u.delta > 0).sort((a, b) => a.delta - b.delta).slice(0, max);
}

/** The gift's picture turning round in 3D (a turntable), or its emoji when it has no picture. */
export function GiftArt({ o, size }: { o: Pick<OfferStatus, "emoji" | "image">; size: "sm" | "lg" }) {
  if (!o.image) return <span aria-hidden>{o.emoji}</span>;
  const box = size === "lg" ? "h-28 w-40" : "h-9 w-12 -my-1.5";
  return (
    <span aria-hidden className={`relative inline-block shrink-0 ${box}`} style={{ perspective: size === "lg" ? 600 : 120 }}>
      <style>{`
        @keyframes cq-turn { 0% { transform: rotateY(0deg) } 100% { transform: rotateY(360deg) } }
        @keyframes cq-shadow { 0%,50%,100% { transform: scaleX(1) } 25%,75% { transform: scaleX(.25) } }
        @media (prefers-reduced-motion: reduce) { .cq-turn, .cq-turn-shadow { animation: none !important } }
      `}</style>
      {size === "lg" && <span className="cq-turn-shadow absolute inset-x-6 bottom-0 h-2 rounded-full bg-ink/15 blur-[3px]" style={{ animation: "cq-shadow 5s linear infinite" }} />}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={o.image} alt="" draggable={false} className="cq-turn absolute inset-0 h-full w-full object-contain drop-shadow-[0_6px_8px_rgba(15,23,42,.25)]"
        style={{ animation: `cq-turn ${size === "lg" ? 5 : 8}s linear infinite`, transformStyle: "preserve-3d" }} />
    </span>
  );
}

function upgradeLabel(cat: Catalog, u: Upgrade, lang: Lang) {
  const parts = u.changes.map((c) => tx(lang, findOption(cat, c.slotKey, c.optionKey)?.name));
  if (u.morePanels) parts.push(t(lang, "offer.morePanels", { n: u.morePanels }));
  return parts.join(" + ");
}

/** Progress to every gift, under the total. */
export function OfferStrip({ offers, total, lang, bd, onOpen }: { offers: OfferStatus[]; total: number; lang: Lang; bd: boolean; onOpen: () => void }) {
  if (!offers.length) return null;
  const firstLocked = offers.findIndex((o) => !o.unlocked);
  const near = firstLocked < 0 ? 0 : firstLocked;
  return (
    <button type="button" onClick={onOpen} className="mb-2 block w-full rounded-xl bg-gradient-to-r from-violet-50 via-fuchsia-50 to-amber-50 p-2 text-left ring-1 ring-fuchsia-100">
      <div className="mb-1 hidden text-[11px] font-bold uppercase tracking-wide text-fuchsia-700 lg:block">🎁 {t(lang, "offer.strip")}</div>
      {/* phones: only the nearest gift (the bar must not eat the screen); the rest open on tap */}
      <ul className="space-y-1.5">
        {offers.map((o, i) => (
          <li key={o.key} className={`text-xs text-ink ${i === near ? "" : "hidden lg:list-item"}`}>
            <div className="flex items-center gap-2">
              <GiftArt o={o} size="sm" />
              <span className="min-w-0 flex-1 truncate font-semibold">{tx(lang, o.gift)}{i === near && offers.length > 1 && <span className="ml-1 rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-fuchsia-700 lg:hidden">+{offers.length - 1}</span>}</span>
              {o.unlocked
                ? <span className="shrink-0 rounded-full bg-money-500 px-2 py-0.5 text-[10px] font-bold text-white">✓ {t(lang, "offer.ok")}</span>
                : <span className="shrink-0 text-[11px] font-semibold text-fuchsia-700">{o.shortBy > 0 ? t(lang, "offer.away", { amt: inr(o.shortBy, { bengaliDigits: bd }) }) : t(lang, "offer.needsShort")}</span>}
            </div>
            {!o.unlocked && (
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white">
                <div className="h-full rounded-full bg-gradient-to-r from-fuchsia-500 to-amber-400 transition-all duration-700" style={{ width: `${Math.min(100, Math.round((total / o.minTotal) * 100))}%` }} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </button>
  );
}

/** The magic pop-up: one card per offer (unlocked ones celebrate, the others show how to get them). */
export function OfferPopup({ cat, offers, selection, result, discount, lang, bd, canChange, celebrate, onApply, onClose }: {
  cat: Catalog; offers: OfferStatus[]; selection: Selection; result: PriceResult; discount: { amount: number; reason: string } | null;
  lang: Lang; bd: boolean; canChange: boolean; celebrate: boolean;
  onApply: (s: Selection) => void; onClose: () => void;
}) {
  const [i, setI] = useState(0);
  useEffect(() => { if (i >= offers.length) onClose(); }, [i, offers.length, onClose]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const o = offers[i];
  const pricer = usePricer(cat);
  const ups = useMemo(() => (o && canChange ? upgradesFor(cat, selection, result, o, discount, 2, pricer.run) : []), [cat, selection, result, o, discount, canChange, pricer]);
  if (!o) return null;
  const last = i === offers.length - 1;
  const missingNames = o.missing.map((m) => tx(lang, findOption(cat, m.slotKey, m.optionKey)?.name)).join(", ");
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 p-3 backdrop-blur-sm sm:items-center" role="dialog" aria-modal="true" aria-labelledby="offer-title" onClick={onClose}>
      <style>{`
        @keyframes cq-pop { 0% { transform: scale(.7) translateY(30px); opacity: 0 } 60% { transform: scale(1.04) } 100% { transform: scale(1) translateY(0); opacity: 1 } }
        @keyframes cq-float { 0%,100% { transform: translateY(0) rotate(-6deg) } 50% { transform: translateY(-10px) rotate(6deg) } }
        @keyframes cq-spark { 0% { transform: translateY(0) scale(.4); opacity: 0 } 20% { opacity: 1 } 100% { transform: translateY(-120px) scale(1); opacity: 0 } }
        @keyframes cq-shine { 0% { background-position: -200% 0 } 100% { background-position: 200% 0 } }
        @media (prefers-reduced-motion: reduce) { .cq-anim { animation: none !important } }
      `}</style>
      <div key={o.key} onClick={(e) => e.stopPropagation()} className="cq-anim relative w-full max-w-sm overflow-hidden rounded-3xl bg-gradient-to-br from-violet-700 via-fuchsia-600 to-amber-500 p-[2px] shadow-2xl" style={{ animation: "cq-pop .55s cubic-bezier(.2,.9,.3,1.2) both" }}>
        <div className="relative overflow-hidden rounded-[22px] bg-white px-5 pb-5 pt-6 text-center">
          {/* sparkles */}
          {Array.from({ length: 14 }).map((_, k) => (
            <span key={k} aria-hidden className="cq-anim pointer-events-none absolute text-lg" style={{ left: `${(k * 37) % 100}%`, bottom: `${(k * 13) % 40}%`, animation: `cq-spark ${1.6 + (k % 5) * 0.35}s ${(k % 7) * 0.25}s ease-out infinite` }}>{["✨", "⭐", "🎉", "💫"][k % 4]}</span>
          ))}
          <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-fuchsia-600">{offers.length > 1 ? `${t(lang, "offer.title")} · ${i + 1}/${offers.length}` : t(lang, "offer.title")}</div>
          {o.image
            ? <div className="mx-auto mt-3 flex h-32 w-48 items-end justify-center rounded-3xl bg-gradient-to-br from-amber-50 to-fuchsia-50 pb-1 shadow-inner"><GiftArt o={o} size="lg" /></div>
            : <div aria-hidden className="cq-anim mx-auto mt-3 flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-amber-100 to-fuchsia-100 text-5xl shadow-inner" style={{ animation: "cq-float 2.4s ease-in-out infinite" }}>{o.emoji}</div>}
          <h2 id="offer-title" className="mt-3 bg-gradient-to-r from-violet-700 via-fuchsia-600 to-amber-500 bg-[length:200%_100%] bg-clip-text text-xl font-extrabold text-transparent" style={{ animation: "cq-shine 3s linear infinite" }}>
            {tx(lang, o.gift)}
          </h2>
          {o.note && <p className="mt-1 text-xs text-muted">{tx(lang, o.note)}</p>}

          {o.unlocked ? (
            <p className="mt-4 rounded-2xl bg-money-50 px-3 py-2.5 text-sm font-bold text-money-600">{t(lang, celebrate ? "offer.justUnlocked" : "offer.youGot")}</p>
          ) : (
            <div className="mt-4 rounded-2xl bg-fuchsia-50 px-3 py-2.5 text-sm text-ink">
              {o.shortBy > 0 && <div className="font-bold text-fuchsia-700">{t(lang, "offer.awayLong", { amt: inr(o.shortBy, { bengaliDigits: bd }) })}</div>}
              {missingNames && <div className="mt-0.5 text-xs">{t(lang, "offer.needs", { what: missingNames })}</div>}
            </div>
          )}

          {!o.unlocked && ups.length > 0 && (
            <div className="mt-3 space-y-2 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{t(lang, "offer.try")}</div>
              {ups.map((u, k) => (
                <button key={k} type="button" onClick={() => onApply(u.selection)}
                  className="flex w-full items-center gap-2 rounded-2xl bg-white px-3 py-2.5 text-left text-sm ring-1 ring-fuchsia-200 transition hover:ring-2 hover:ring-fuchsia-500">
                  <span className="min-w-0 flex-1 font-semibold text-ink">{upgradeLabel(cat, u, lang)}</span>
                  <span className="num shrink-0 text-xs font-bold text-fuchsia-700">{inrSigned(u.delta, { bengaliDigits: bd })}</span>
                  <span className="shrink-0 rounded-full bg-fuchsia-600 px-2 py-1 text-[11px] font-bold text-white">{t(lang, "offer.apply")}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mt-4 flex gap-2">
            {!o.unlocked && <button type="button" onClick={() => setI((x) => x + 1)} className="btn flex-1 bg-slate-100 text-sm text-ink">{t(lang, "offer.later")}</button>}
            <button type="button" onClick={() => (last ? onClose() : setI((x) => x + 1))} className="btn btn-primary flex-1 text-sm">
              {last ? t(lang, o.unlocked ? "offer.done" : "offer.close") : t(lang, "offer.next")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
