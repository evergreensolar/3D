"use client";
// Shade-free area: how many m² of the roof get at least 100 / 95 / 90 / 85 / 80 / 75 % of a year's direct sun, for the RCC
// roof and the tin shed each. The card opens by itself with the design (it is not a dialog: the 3D and the buttons stay
// usable, the focus stays where it is); the same figures stand at the top of the "Shading" tab.
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/ui/Icon";
import {
  ROOF_LABEL, areaByType, ft2Text, m2Text, shownTypes, type RoofArea, type RoofFix, type RoofKind, type ShadeArea, type ShadeSurface,
} from "@/lib/scene/shade-area-result";
import type { ShadeAreaState } from "./useShadeArea";

type Types = { type: RoofKind; fixed: boolean }[];

const captionOf = (ground: boolean) => `${ground ? "Ground around the panels" : "Roof area"} with at least this much of a year's sun`;
/** What the figures are, exactly; and why there can be nothing at 100 %. */
const helpOf = (roofs: RoofArea[]) =>
  `Direct sun only, at the height of the panels. 100% = less than half a percent lost.${roofs.some((g) => g.classes[0].m2 === 0 && g.classes[1].m2 > 0) ? " 0 at 100%: every spot there has a little shade at some time of the year." : ""}`;
const totalOf = (g: RoofArea) => (g.type === "ground" ? "Ground measured around the panels" : "Total free roof area");

function Tiles({ g }: { g: RoofArea }) {
  return (
    <dl className="grid grid-cols-3 gap-1.5">
      {g.classes.map((c) => (
        <div key={c.pct} className="flex flex-col rounded-xl bg-canvas px-2 py-1.5 text-center ring-1 ring-black/5" data-shade-class={c.pct}>
          <dt className="num text-[11px] font-semibold text-brand-600">{c.pct}%</dt>
          <dd className="num text-[17px] font-bold leading-5 text-ink">{m2Text(c.m2)} <span className="text-[11px] font-semibold">m²</span></dd>
          <dd className="num text-[10px] leading-3.5 text-slate-500">{ft2Text(c.m2)} ft²</dd>
        </div>
      ))}
    </dl>
  );
}

/** Two or more kinds of roof: one column for each, and both together. */
function Table({ roofs, all }: { roofs: RoofArea[]; all: RoofArea }) {
  const cols = [...roofs, { ...all, label: roofs.length === 2 ? "Both" : "All" }], small = roofs.length === 2; // three or more: narrow columns, the unit once
  const cell = (g: RoofArea, m2: number, i: number) => (
    <td key={i} className={`py-0.5 pl-1 pr-2 text-right leading-[15px] ${i === roofs.length ? "bg-canvas" : ""}`}>
      <span className="num text-[14px] font-bold text-ink">{m2Text(m2)}</span>{small && <span className="text-[10px] font-semibold text-ink"> m²</span>}
      {(small || i === roofs.length) && <span className="num block text-[10px] leading-[11px] text-slate-500">{ft2Text(m2)} ft²</span>}
    </td>
  );
  return (
    <table className="w-full table-fixed border-collapse text-xs">
      <thead>
        <tr>
          <th scope="col" className="w-12 text-left text-[10px] font-medium text-slate-500">{small ? "At least" : "m²"}</th>
          {cols.map((g, i) => <th key={i} scope="col" className={`py-1 pl-1 pr-2 text-right text-[11px] font-semibold leading-3.5 text-slate-700 ${i === roofs.length ? "rounded-t-xl bg-canvas" : ""}`}>{g.label}</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-black/5">
        {all.classes.map((c, k) => (
          <tr key={c.pct} data-shade-class={c.pct}>
            <th scope="row" className="num text-left text-[12px] font-semibold text-brand-600">{c.pct}%</th>
            {cols.map((g, i) => cell(g, g.classes[k].m2, i))}
          </tr>
        ))}
        <tr data-shade-total>
          <th scope="row" className="text-left text-[11px] font-semibold leading-3.5 text-slate-700">Total free area</th>
          {cols.map((g, i) => cell(g, g.totalM2, i))}
        </tr>
      </tbody>
    </table>
  );
}

/** Where there is little room: one line for each kind of roof, in m²; a single one also in ft². */
function Lines({ roofs, all }: { roofs: RoofArea[]; all: RoofArea }) {
  const one = roofs.length === 1, long = all.totalM2 >= 10_000;
  const size = long ? "text-[12px] leading-4" : one ? "text-[16px] leading-5" : "text-[13px] leading-4";
  return (
    <table className="w-full table-fixed border-collapse text-ink">
      <thead>
        <tr className="text-right">
          <th scope="col" className="w-16 text-left text-[10px] font-medium text-slate-500">m²</th>
          {all.classes.map((c) => <th key={c.pct} scope="col" className="num pb-0.5 text-[11px] font-semibold text-brand-600">{c.pct}%</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-black/5">
        {[...roofs, ...(one ? [] : [{ ...all, label: roofs.length === 2 ? "Both" : "All" }])].map((g, i) => (
          <tr key={i} className="text-right">
            <th scope="row" className="py-[3px] text-left text-[11px] font-semibold leading-3.5 text-slate-700">{g.label}</th>
            {g.classes.map((c) => <td key={c.pct} className={`num py-[3px] font-bold ${size}`} data-shade-class={c.pct}>{m2Text(c.m2)}</td>)}
          </tr>
        ))}
        {one && (
          <tr className="text-right text-slate-500">
            <th scope="row" className="py-[3px] text-left text-[10px] font-medium">ft²</th>
            {all.classes.map((c) => <td key={c.pct} className="num py-[3px] text-[10px]">{ft2Text(c.m2)}</td>)}
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** `brief`: the six figures only, for the sheet on a phone. */
function Figures({ area, types, brief }: { area: ShadeArea; types: Types; brief?: boolean }) {
  const { roofs, all } = areaByType(area, types);
  const one = roofs.length === 1 ? roofs[0] : null;
  const caption = <p className="mb-1.5 text-[11px] leading-[14px] text-slate-600">{captionOf(roofs.every((g) => g.type === "ground"))}</p>;
  if (brief) return <div data-shade-figures><Lines roofs={roofs} all={all} /></div>;
  return (
    <div data-shade-figures>
      {caption}
      {one ? (
        <>
          <Tiles g={one} />
          <p className="mt-2 flex items-baseline justify-between gap-2 text-xs text-slate-600" data-shade-total>
            <span>{totalOf(one)}</span>
            <span className="num whitespace-nowrap"><b className="text-ink">{m2Text(one.totalM2)} m²</b> · {ft2Text(one.totalM2)} ft²</span>
          </p>
        </>
      ) : <Table roofs={roofs} all={all} />}
      <p className="mt-1.5 text-[11px] leading-[14px] text-slate-500">{helpOf(roofs)}</p>
    </div>
  );
}

/** "RCC roof", "Tin shed" … beside the title; with two kinds the columns say it. */
function KindTag({ area, types }: { area: ShadeArea; types: Types }) {
  const kinds = [...new Set(types.map((t) => t.type))];
  if (!area.surfaces.length || kinds.length !== 1) return null;
  return <span className="truncate rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-600" data-shade-kind={kinds[0]}>{ROOF_LABEL[kinds[0]]}</span>;
}

function Working() {
  return (
    <div role="status" data-shade-working>
      <div className="grid grid-cols-3 gap-1.5" aria-hidden>
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-[54px] animate-pulse rounded-xl bg-canvas ring-1 ring-black/5" />)}
      </div>
      <p className="mt-2 text-xs text-slate-600">Working out the roof&apos;s sun over a whole year…</p>
    </div>
  );
}

/** Escape is meant for something else: a text being typed, a list, a dialog, sheet or menu of the page that is open. */
const escapeTaken = (at: EventTarget | null) =>
  (at instanceof Element && !!at.closest("textarea, select, [contenteditable=true], input:not([type=range], [type=checkbox], [type=radio])"))
  || !!document.querySelector('dialog[open], [role="dialog"], header [aria-expanded="true"]');

/**
 * The card itself; `className` says where it stands (the viewer decides by the room there is). `brief` (phone): the six
 * figures, the rest on a tap. `focus`: opened with the keyboard, which goes on from here; opening by itself takes no focus.
 */
export function ShadeAreaCard({ s, types, brief, focus, onClose, className }: {
  s: ShadeAreaState; types: Types; brief?: boolean; focus?: boolean; onClose: (byKeys: boolean) => void; className: string;
}) {
  const id = useId(), box = useRef<HTMLElement>(null), close = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(false), small = brief && !more && s.state === "ready";
  useEffect(() => {
    // before the page's own listeners, which may have closed their menu by the time ours would look for it
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !escapeTaken(e.target)) onClose(!!box.current?.contains(document.activeElement)); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  useEffect(() => {
    if (!focus) return;
    const f = requestAnimationFrame(() => close.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(f);
  }, [focus]);
  if (s.state === "none") return null;
  return (
    <section ref={box} aria-labelledby={id} className={className} data-shade-card>
      <div className={`flex items-center gap-2 ${small ? "" : "mb-1"}`}>
        {!small && <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sun-50 text-sun-600"><Icon name="sun" className="h-4 w-4" /></span>}
        <div className="min-w-0">
          <h2 id={id} className="whitespace-nowrap text-sm font-bold leading-[18px] text-ink">Shade-free area</h2>
          {small && <p className="text-[10px] leading-3 text-slate-600">At least this share of a year&apos;s sun</p>}
        </div>
        {s.state === "ready" && !small && <KindTag area={s.area} types={types} />}
        {brief && s.state === "ready" && (
          <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="ml-auto h-9 shrink-0 rounded-full px-2 text-xs font-semibold text-brand-600 hover:bg-brand-50" data-shade-more>{more ? "Less" : "More"}</button>
        )}
        <button ref={close} type="button" onClick={(e) => onClose(e.detail === 0)} aria-label="Close shade-free area" title="Close"
          className={`-mr-1.5 flex ${brief && s.state === "ready" ? "-ml-1" : "ml-auto"} h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-ink`}><Icon name="close" className="h-5 w-5" /></button>
      </div>
      {s.state === "ready" ? <Figures area={s.area} types={types} brief={small} /> : <Working />}
    </section>
  );
}

/**
 * On a phone: a place over the controls below the 3D, exactly as large as them: never over the 3D, never over what comes
 * further down the page. It takes no room in the page and scrolls with it; inside it the card keeps to the bottom of the
 * screen, above the team portal's tab bar; on a tablet it takes the right half only. `onHeight`: how much of the controls the card covers.
 */
export function BelowView({ view, controls, onHeight, children }: { view: RefObject<HTMLElement | null>; controls: RefObject<HTMLElement | null>; onHeight: (px: number) => void; children: ReactNode }) {
  const own = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const placed = !!at; // the card comes once its place is known: it can take the focus then
  const [host, setHost] = useState<Element | null>(null);
  useEffect(() => setHost(document.querySelector("[data-evg]") ?? document.body), []); // in the page's light or dark look
  useLayoutEffect(() => {
    const v = view.current, c = controls.current, base = own.current?.offsetParent ?? document.documentElement;
    if (!v || !c || !host) return;
    const look = () => {
      const r = v.getBoundingClientRect(), b = base.getBoundingClientRect();
      // a box that cuts the viewer off (team page, approved design) ends the card's place too
      let end = c.getBoundingClientRect().bottom;
      for (let e = c.parentElement; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).overflowY !== "visible") end = Math.min(end, e.getBoundingClientRect().bottom);
      const to = { top: Math.round(r.bottom - b.top), left: Math.round(r.left - b.left), width: Math.round(r.width), height: Math.max(0, Math.floor(end - r.bottom)) };
      setAt((o) => (o && o.top === to.top && o.left === to.left && o.width === to.width && o.height === to.height ? o : to));
      onHeight(card.current?.offsetHeight ?? 0);
    };
    look();
    const ro = new ResizeObserver(look);
    for (const e of [v, c, card.current, document.body]) if (e) ro.observe(e);
    return () => { ro.disconnect(); onHeight(0); };
  }, [view, controls, onHeight, host, placed]);
  if (!host) return null;
  return createPortal(
    <div ref={own} className="pointer-events-none absolute z-20 flex flex-col justify-end" style={at ?? { top: 0, left: 0 }}>
      {at && <div ref={card} className="pointer-events-auto sticky flex max-h-full flex-col sm:ml-auto sm:w-[420px]" style={{ bottom: "var(--shade-sheet-bottom, 0px)" }}>{children}</div>}
    </div>, host);
}

/** Opens the card again after it was closed. */
export function ShadeAreaChip({ focus, onOpen, className }: { focus?: boolean; onOpen: (byKeys: boolean) => void; className: string }) {
  return (
    <button type="button" autoFocus={focus} onClick={(e) => onOpen(e.detail === 0)} aria-label="Show the shade-free area" className={`glass flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-ink ${className}`} data-shade-chip>
      <Icon name="sun" className="h-3.5 w-3.5 text-sun-600" /><span>Shade-free<span className="max-sm:hidden"> area</span></span>
    </button>
  );
}

/** The top of the "Shading" tab: the same figures, the panels' own, and (team) the kind of each roof. */
export function ShadeAreaSection({ s, survey, fixes, onFixes, url }: {
  s: ShadeAreaState; survey: string | null; fixes: RoofFix[]; onFixes: (f: RoofFix[]) => void; url: string | null;
}) {
  if (s.state === "none") return null;
  const types: Types = s.state === "ready" ? shownTypes(s.area.surfaces, { fixes, survey }) : [];
  const panels = s.state === "ready" ? s.area.panels : null;
  return (
    <section className="mb-5 border-b border-slate-100 pb-4" data-shade-section>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Shade-free area</h3>
        {s.state === "ready" && <KindTag area={s.area} types={types} />}
      </div>
      {s.state === "ready" ? <Figures area={s.area} types={types} /> : <Working />}
      {panels && (
        <p className="mt-2 text-[11px] leading-4 text-slate-500" data-shade-panels>
          Solar panels&apos; own surface ({m2Text(panels.totalM2)} m²), also with the shade of the rows in front:{" "}
          {panels.classes.map((c, i) => <Fragment key={c.pct}>{i ? " · " : ""}<span className="whitespace-nowrap">{c.pct}% <b className="num text-slate-700">{m2Text(c.m2)} m²</b></span></Fragment>)}
        </p>
      )}
      {url && s.state === "ready" && s.area.surfaces.some((x) => x.type !== "ground") && <RoofKinds surfaces={s.area.surfaces} survey={survey} fixes={fixes} onFixes={onFixes} url={url} />}
    </section>
  );
}

/** Team: says what a roof is when the design was read wrongly. Kept beside the design, which itself stays unchanged. */
function RoofKinds({ surfaces, survey, fixes, onFixes, url }: { surfaces: ShadeSurface[]; survey: string | null; fixes: RoofFix[]; onFixes: (f: RoofFix[]) => void; url: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const auto = shownTypes(surfaces, { survey }), now = shownTypes(surfaces, { survey, fixes });
  async function set(i: number, to: string) {
    const next: RoofFix[] = surfaces.flatMap((s, k) => {
      const type = k === i ? to : now[k].fixed ? now[k].type : "";
      return type === "rcc" || type === "tin" ? [{ at: s.at, type }] : [];
    });
    setBusy(true); setMsg(null);
    const r = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ roofs: next }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) { onFixes(next); setMsg({ ok: true, text: "Saved. The customer sees it too." }); }
    else setMsg({ ok: false, text: ((await r?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not save. Please try again." });
  }
  return (
    <div className="mt-3 rounded-xl bg-canvas p-3 ring-1 ring-black/5" data-roof-kinds>
      <p className="text-xs font-semibold text-slate-700">Kind of roof <span className="font-normal text-slate-500">(team only)</span></p>
      <ul className="mt-1.5 space-y-1.5">
        {surfaces.map((s, i) => s.type === "ground" ? null : (
          <li key={i} className="flex items-center gap-2 text-xs text-slate-600">
            <label htmlFor={`roof-kind-${i}`} className="min-w-0 flex-1 leading-4">
              <b className="num text-ink">{m2Text(s.totalM2)} m²</b> · {s.waves ? "corrugated" : s.slopeDeg < 1 ? "level" : `${Math.round(s.slopeDeg)}° slope`} · {s.panels ? `${s.panels} ${s.panels === 1 ? "panel" : "panels"}` : "no panels"}
            </label>
            <select id={`roof-kind-${i}`} className="input w-[168px] shrink-0 px-2 py-1 text-xs" disabled={busy} value={now[i].fixed ? now[i].type : ""} onChange={(e) => void set(i, e.target.value)}>
              <option value="">Auto: {ROOF_LABEL[auto[i].type]}</option>
              <option value="rcc">{ROOF_LABEL.rcc}</option>
              <option value="tin">{ROOF_LABEL.tin}</option>
            </select>
          </li>
        ))}
      </ul>
      {msg && <p role="status" className={`mt-1.5 text-[11px] ${msg.ok ? "text-money-600" : "text-red-600"}`}>{msg.text}</p>}
    </div>
  );
}
