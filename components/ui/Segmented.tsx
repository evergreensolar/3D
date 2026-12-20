"use client";
// Segmented switch (Week | Month style): a pill track with a "thumb" that slides to the picked option, so a press
// is seen at once. Used for two/three-way view or mode switches across the app.
//   <Segmented ariaLabel="Units" value={units} onChange={setUnits} options={[{ value: "m", label: "m" }, { value: "ft", label: "ft" }]} />
// - kind "radio" (default): role=radiogroup/radio + aria-checked; kind "tabs": role=tablist/tab + aria-selected
//   (for a switch that changes the panel under it). Arrow keys / Home / End move and pick; one Tab stop (roving).
// - Options with `href` render as links (a nav with aria-current): the thumb moves on the press itself and the
//   track is aria-busy (thumb gently pulses) until the page arrives with the new value; the pressed option is the
//   pending link meanwhile (NavFeedback.ts: small spinner). If the page fails or is given up, the thumb goes back.
// - busy: the page is loading what was picked (same pulse).
// - Thumb position: measured from the active option (ResizeObserver on the track and every option, again once the
//   web font has loaded); pure maths in ./segmented-geometry. Before it is measured (server render, no JS) the
//   active option paints its own background, so nothing flashes.
// - Motion: 280 ms slide; with prefers-reduced-motion the thumb jumps (no slide, no pulse) but still changes.
// Styles: app/styles/micro-segmented.css (in @layer components, so Tailwind classes passed here still win).
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { nextSegment, sameBox, tabStop, thumbBox, type Box } from "./segmented-geometry";
import { subscribeNav } from "./NavFeedback";

export { thumbBox, nextSegment, tabStop, sameBox } from "./segmented-geometry";

export type SegmentedValue = string | number;
export type SegmentedOption<T extends SegmentedValue> = {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** Render as a link (navigation switch). */
  href?: string;
  title?: string;
  /** Accessible name when the label is short or a symbol (e.g. "%"). */
  ariaLabel?: string;
  lang?: string;
  disabled?: boolean;
  /** Extra classes for this option only (e.g. "max-lg:hidden": use a variant, plain `hidden` loses to inline-flex). */
  className?: string;
};

type Size = "xs" | "sm" | "md" | "custom";
type Tone = "white" | "brand" | "sun" | "ink";

const SIZE: Record<Size, string> = {
  xs: "px-2 py-1 text-[11px]",
  sm: "px-3 py-1.5 text-xs",
  md: "px-4 py-1.5 text-sm",
  custom: "", // padding and text size come from itemClassName
};

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const PENDING_GIVE_UP_MS = 12_000; // a navigation that never lands: stop pulsing, show the real value again

export function Segmented<T extends SegmentedValue>({
  options, value, onChange, ariaLabel, size = "sm", tone = "white", kind = "radio", wrap = false, stretch = false,
  className = "", trackClassName = "rounded-full bg-slate-100 p-1", itemClassName = "rounded-full", busy = false, disabled = false, id,
}: {
  options: readonly SegmentedOption<T>[];
  /** The picked value; null/undefined (or a value not in the list) shows no thumb. */
  value: T | null | undefined;
  onChange?: (v: T) => void;
  ariaLabel: string;
  size?: Size;
  /** Thumb colour: white on a grey track (default), navy, amber or ink. */
  tone?: Tone;
  kind?: "radio" | "tabs";
  /** Options may wrap onto a second row (the thumb follows them there). */
  wrap?: boolean;
  /** Full width (a block-level track): the options share the width. */
  stretch?: boolean;
  /** Extra classes on the track (margins, width). */
  className?: string;
  /** Replaces the track's look (default: grey pill with 4px padding). */
  trackClassName?: string;
  /** Replaces the options' shape classes (default rounded-full); the thumb copies the option's corner radius. */
  itemClassName?: string;
  busy?: boolean;
  disabled?: boolean;
  id?: string;
}) {
  const linkMode = options.some((o) => o.href);
  const [pending, setPending] = useState<T | null>(null);
  const shown = pending ?? value;
  const activeIdx = shown == null ? -1 : options.findIndex((o) => o.value === shown);
  const isBusy = busy || (pending != null && pending !== value);

  const trackRef = useRef<HTMLElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const activeRef = useRef(activeIdx);
  activeRef.current = activeIdx;
  const lastBox = useRef<Box | null>(null);

  // The page arrived with a new value (or the old one stayed): the optimistic pick is done.
  useEffect(() => { setPending(null); }, [value]);
  useEffect(() => {
    if (pending == null) return;
    const t = window.setTimeout(() => setPending(null), PENDING_GIVE_UP_MS);
    // the page could not be loaded, was given up, or the back button was used: show the real value again
    const off = subscribeNav((active, end) => { if (!active && end && end !== "arrived") setPending(null); });
    return () => { window.clearTimeout(t); off(); };
  }, [pending]);

  /** Put the thumb on the active option. animate=false: jump (first paint, resize, font swap). */
  const place = useCallback((animate: boolean) => {
    const track = trackRef.current, thumb = thumbRef.current;
    if (!track || !thumb) return;
    const item = activeRef.current >= 0 ? itemRefs.current[activeRef.current] : null;
    const tr = track.getBoundingClientRect();
    const box = thumbBox({
      track: tr, item: item?.getBoundingClientRect(),
      borderLeft: track.clientLeft, borderTop: track.clientTop, scrollLeft: track.scrollLeft, scrollTop: track.scrollTop,
      scale: track.offsetWidth ? tr.width / track.offsetWidth : 1,
    });
    if (!box || !item) {
      thumb.style.opacity = "0";
      lastBox.current = null;
      return;
    }
    if (sameBox(box, lastBox.current)) return;
    const jump = !animate || !lastBox.current; // first placement or coming back from hidden: no slide from a stale spot
    if (jump) thumb.style.transition = "none";
    thumb.style.transform = `translate(${box.left}px, ${box.top}px)`;
    thumb.style.width = `${box.width}px`;
    thumb.style.height = `${box.height}px`;
    // copy the option's corners (from one without the focus ring: :focus-visible changes the radius)
    const shape = [item, ...itemRefs.current].find((el) => el && !el.matches(":focus-visible")) ?? item;
    thumb.style.borderRadius = getComputedStyle(shape).borderRadius;
    thumb.style.opacity = "1";
    if (jump) { void thumb.offsetWidth; thumb.style.transition = ""; }
    lastBox.current = box;
    track.setAttribute("data-ready", "");
  }, []);

  // A new pick (or new options): slide.
  const optionKey = options.map((o) => String(o.value)).join("\u0001");
  useIsoLayoutEffect(() => { place(true); }, [activeIdx, optionKey, place]);

  // Sizes change (window, wrapping, label text, web font): follow without sliding.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => place(false)); };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(later) : null;
    if (ro) { ro.observe(track); for (const el of itemRefs.current) if (el) ro.observe(el); }
    window.addEventListener("resize", later);
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.ready.then(later).catch(() => {});
    fonts?.addEventListener?.("loadingdone", later);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", later);
      fonts?.removeEventListener?.("loadingdone", later);
    };
  }, [optionKey, place]);

  const disabledList = options.map((o) => !!(disabled || o.disabled));
  const stop = tabStop(activeIdx, disabledList);

  const pick = (i: number) => {
    const o = options[i];
    if (!o || disabledList[i]) return;
    onChange?.(o.value); // also for the picked one again, as the plain buttons this replaces did
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (linkMode || e.altKey || e.ctrlKey || e.metaKey) return;
    const from = itemRefs.current.findIndex((el) => el != null && el === e.target);
    if (from < 0) return;
    const to = nextSegment(from, e.key, disabledList);
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation(); // the arrows belong to the switch here, not to page shortcuts (e.g. nudging in the studio)
    itemRefs.current[to]?.focus();
    pick(to);
  };

  const trackCls = `seg ${stretch ? "flex" : "inline-flex"} ${wrap ? "flex-wrap" : ""} max-w-full items-stretch ${trackClassName} ${className}`;
  const itemCls = (o: SegmentedOption<T>) =>
    `seg-item inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-semibold ${stretch ? "flex-auto" : ""} ${SIZE[size]} ${itemClassName} ${o.className ?? ""}`;
  const thumb = <span ref={thumbRef} className="seg-thumb" aria-hidden="true" />;
  const content = (o: SegmentedOption<T>) => <>{o.icon && <span className="seg-icon" aria-hidden="true">{o.icon}</span>}{o.label}</>;

  if (linkMode) {
    return (
      <nav ref={trackRef} id={id} aria-label={ariaLabel} aria-busy={isBusy || undefined}
        data-tone={tone} className={trackCls}>
        {thumb}
        {options.map((o, i) => {
          const on = i === activeIdx;
          return (
            <Link key={String(o.value)} href={o.href ?? "#"} ref={(el) => { itemRefs.current[i] = el; }} data-active={on ? "" : undefined}
              aria-current={o.value === value ? "page" : undefined} title={o.title} aria-label={o.ariaLabel} lang={o.lang} className={itemCls(o)}
              onClick={(e) => {
                if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                setPending(o.value !== value ? o.value : null);
              }}>
              {content(o)}
            </Link>
          );
        })}
      </nav>
    );
  }

  const tabs = kind === "tabs";
  return (
    <div ref={trackRef as React.Ref<HTMLDivElement>} id={id} role={tabs ? "tablist" : "radiogroup"} aria-label={ariaLabel} aria-busy={isBusy || undefined}
      aria-disabled={disabled || undefined} data-tone={tone} className={trackCls} onKeyDown={onKeyDown}>
      {thumb}
      {options.map((o, i) => {
        const on = i === activeIdx;
        return (
          <button key={String(o.value)} type="button" ref={(el) => { itemRefs.current[i] = el; }}
            role={tabs ? "tab" : "radio"} aria-checked={tabs ? undefined : on} aria-selected={tabs ? on : undefined}
            tabIndex={i === stop ? 0 : -1} disabled={disabledList[i]} data-active={on ? "" : undefined}
            title={o.title} aria-label={o.ariaLabel} lang={o.lang} className={itemCls(o)} onClick={() => pick(i)}>
            {content(o)}
          </button>
        );
      })}
    </div>
  );
}
