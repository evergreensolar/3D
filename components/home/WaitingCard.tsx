"use client";
// "4 · Waiting on you · Tap to see and finish them": the count, and a sheet with each thing as a link.
import { useState } from "react";
import { AppSheet, SheetHead, SheetLink } from "@/components/ui/AppSheet";
import { Icon } from "@/components/ui/Icon";

export interface WaitingItem { id: string; href: string; title: string; sub: string; icon: string; tone: string }

export function WaitingCard({ count, items, more }: { count: number; items: WaitingItem[]; more?: { href: string; label: string } }) {
  const [open, setOpen] = useState(false);
  if (!count) return (
    <div className="evg-card evg-line mt-3.5" data-waiting="0">
      <span className="evg-solid" data-tone="money"><Icon name="check" className="h-6 w-6" /></span>
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-bold text-ink">Nothing is waiting on you</span><span className="block text-[13px] text-muted">Everything is answered</span></span>
    </div>
  );
  return (
    <>
      <button type="button" className="evg-waiting mt-3.5" data-waiting={count} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span className="evg-waiting-n num">{count}</span>
        <span className="min-w-0 flex-1 text-left"><span className="block text-[17px] font-bold text-ink">Waiting on you</span><span className="block text-[13.5px] text-muted">Tap to see and finish them</span></span>
        <Icon name="next" className="h-6 w-6 text-[#f0920e]" />
      </button>
      <AppSheet open={open} onClose={() => setOpen(false)} label="Waiting on you">
        <SheetHead title="Waiting on you" sub={`${count} to finish`} onClose={() => setOpen(false)} />
        <ul data-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {items.map((x) => (
            <li key={x.id}><SheetLink href={x.href} className="evg-row py-2">
              <span className="evg-round" data-tone={x.tone}><Icon name={x.icon} className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold text-ink">{x.title}</span><span className="block truncate text-[13px] font-normal text-muted">{x.sub}</span></span>
              <Icon name="next" className="h-5 w-5 text-slate-400" />
            </SheetLink></li>
          ))}
          {more && <li className="px-2 pt-2"><SheetLink href={more.href} className="btn-secondary w-full">{more.label}</SheetLink></li>}
        </ul>
      </AppSheet>
    </>
  );
}
