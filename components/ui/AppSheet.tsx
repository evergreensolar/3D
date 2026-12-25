"use client";
// A panel over the page on phones: the menu drawer (from the left) or a sheet (from the bottom). A native modal
// <dialog>: focus stays inside, the rest of the page is inert, a screen reader hears its name. It closes with a swipe,
// a tap outside, Escape, its own button and the phone's back button (one history entry while it is open).
import Link from "next/link";
import { createContext, useContext, useEffect, useRef } from "react";
import { Icon } from "./Icon";

const Leave = createContext<{ leave: () => void; close: () => void }>({ leave: () => {}, close: () => {} });
let backPending = false; // our own history.back() has not arrived yet

export function AppSheet({ open, onClose, side = "bottom", label, className = "", children }: {
  open: boolean; onClose: () => void; side?: "left" | "bottom"; label: string; className?: string; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const entry = useRef(false); // our history entry is on top
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const d = ref.current;
    if (!d || !open) return;
    d.style.transform = "";
    delete d.dataset.closing;
    if (!d.open) d.showModal();
    const push = () => { history.pushState({ evgSheet: true }, ""); entry.current = true; };
    let waiting = backPending; // opened again before the last sheet's "back" had arrived: our entry goes on after it
    const onPop = () => {
      if (waiting) { waiting = false; push(); return; }
      entry.current = false; close.current();
    };
    if (!waiting) push();
    window.addEventListener("popstate", onPop);
    // a tablet turned to the desktop width: the shell is hidden there, an open modal would leave the page inert
    const wide = matchMedia("(min-width: 1024px)");
    const onWide = () => { if (wide.matches) close.current(); };
    wide.addEventListener("change", onWide);
    return () => {
      window.removeEventListener("popstate", onPop);
      wide.removeEventListener("change", onWide);
      if (entry.current) {
        entry.current = false; backPending = true;
        window.addEventListener("popstate", () => { backPending = false; }, { once: true });
        history.back();
      }
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      d.dataset.closing = "";
      setTimeout(() => { if (d.dataset.closing === undefined) return; delete d.dataset.closing; d.style.transform = ""; d.close(); }, still ? 0 : 200);
    };
  }, [open]);

  // swipe: the drawer to the left; a sheet down, only from its own top (so its list still scrolls)
  const drag = useRef<{ x: number; y: number; d: number; on: boolean } | null>(null);
  const move = (e: React.TouchEvent) => {
    const g = drag.current, d = ref.current;
    if (!g || !d) return;
    const dx = e.touches[0].clientX - g.x, dy = e.touches[0].clientY - g.y;
    const along = side === "left" ? -dx : dy, across = side === "left" ? Math.abs(dy) : Math.abs(dx);
    if (!g.on) {
      if (across > 10 && across > along) { drag.current = null; return; }
      if (along < 10) return;
      g.on = true; d.style.transition = "none";
    }
    g.d = Math.max(0, along);
    d.style.transform = side === "left" ? `translateX(${-g.d}px)` : `translateY(${g.d}px)`;
  };
  const end = () => {
    const g = drag.current, d = ref.current;
    drag.current = null;
    if (!g?.on || !d) return;
    d.style.transition = "";
    if (g.d > 70) onClose(); else d.style.transform = "";
  };

  return (
    <dialog ref={ref} aria-label={label} className={`evg-sheet ${className}`} data-side={side}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClose={() => { if (open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      onTouchStart={(e) => {
        const scroller = (e.target as HTMLElement).closest<HTMLElement>("[data-scroll]");
        const ok = side === "left" || !scroller || scroller.scrollTop <= 0;
        drag.current = ok && e.touches.length === 1 && !(e.target as HTMLElement).closest(".seg") ? { x: e.touches[0].clientX, y: e.touches[0].clientY, d: 0, on: false } : null;
      }}
      onTouchMove={move} onTouchEnd={end} onTouchCancel={end}>
      {/* the padding-free inner box: a click on the <dialog> itself is a tap outside */}
      <div className="evg-sheet-in">
        {side === "bottom" && <span aria-hidden className="evg-sheet-grab" />}
        <Leave.Provider value={{ leave: () => { entry.current = false; onClose(); }, close: onClose }}>{children}</Leave.Provider>
      </div>
    </dialog>
  );
}

/** A link inside a sheet: closes it, and takes the place of the sheet's history entry (so "back" goes to the page).
 *  A link to the page already open only closes the sheet. */
export function SheetLink({ onClick, ...p }: React.ComponentProps<typeof Link>) {
  const { leave, close } = useContext(Leave);
  return <Link {...p} replace onClick={(e) => {
    onClick?.(e);
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (p.href === location.pathname + location.search) { e.preventDefault(); close(); } else leave();
  }} />;
}

export function SheetHead({ title, sub, onClose }: { title: string; sub?: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-3 px-5 pb-2">
      <div className="min-w-0 flex-1"><div className="truncate text-lg font-bold text-ink">{title}</div>{sub && <div className="text-[13px] text-muted">{sub}</div>}</div>
      <button type="button" className="evg-bar-btn -mr-2" aria-label="Close" onClick={onClose}><Icon name="close" className="h-6 w-6" /></button>
    </div>
  );
}
