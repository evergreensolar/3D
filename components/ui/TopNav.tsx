"use client";
// Premium top bar: logo left, centred segmented pill nav with a sliding navy pill,
// "With customers" pill, notification bell and avatar menu on the right.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Logo } from "@/components/Logo";
import { Icon } from "./Icon";
import { CountUp } from "./CountUp";

export interface NavItem { href: string; label: string; icon: string }
export interface BellItem { id: string; text: string; sub: string; href: string; at: string }

function activeIndex(items: NavItem[], path: string) {
  let best = -1, len = -1;
  items.forEach((it, i) => {
    const hit = it.href === "/team" ? path === "/team" : path === it.href || path.startsWith(it.href + "/");
    if (hit && it.href.length > len) { best = i; len = it.href.length; }
  });
  return best;
}

function PillNav({ items, className = "" }: { items: NavItem[]; className?: string }) {
  const path = usePathname();
  const idx = activeIndex(items, path);
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const [over, setOver] = useState(false); // more sections than fit: the row scrolls, with soft faded edges
  useLayoutEffect(() => {
    const measure = () => {
      const el = refs.current[idx];
      setPill(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
      const o = !!wrap.current && wrap.current.scrollWidth > wrap.current.clientWidth + 1;
      setOver(o);
      if (el && o) el.scrollIntoView({ inline: "center", block: "nearest" });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [idx, items.length]);
  return (
    <div ref={wrap} className={`overflow-x-auto [scrollbar-width:none] ${over ? "[mask-image:linear-gradient(90deg,transparent,#000_28px,#000_calc(100%-28px),transparent)]" : ""} ${className}`}>
      <nav aria-label="Main" className="relative inline-flex items-center gap-1 rounded-full bg-white/80 p-1 ring-1 ring-black/5 shadow-[0_6px_20px_rgba(20,30,60,0.06)] backdrop-blur">
        {pill && <span aria-hidden className="absolute top-1 bottom-1 left-0 rounded-full bg-brand-600 shadow-[0_6px_16px_rgba(15,30,69,0.25)] transition-[transform,width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]" style={{ width: pill.w, transform: `translateX(${pill.x}px)` }} />}
        {items.map((it, i) => (
          <Link key={it.href} href={it.href} ref={(el) => { refs.current[i] = el; }} aria-current={i === idx ? "page" : undefined}
            className={`relative z-10 inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-semibold transition-colors duration-300 ${i === idx ? "text-white" : "text-slate-500 hover:text-ink"}`}>
            <Icon name={it.icon} className="h-4 w-4" />{it.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function ReviewPill({ inReview, approved }: { inReview: number; approved: number }) {
  return (
    <Link href="/team/projects?status=SENT_TO_CUSTOMER" className="hidden shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-white px-3 py-2 text-[13px] font-semibold text-ink ring-1 ring-black/5 shadow-[0_4px_14px_rgba(20,30,60,0.05)] hover:bg-slate-50 xl:inline-flex"
      title={`${inReview} designs are with customers · ${approved} approved`}>
      <span className="relative flex h-2 w-2"><span className={`absolute inset-0 rounded-full ${inReview ? "bg-energy-500 breathe" : "bg-slate-300"}`} /></span>
      With customers · <span className="num"><CountUp value={inReview} /></span>
    </Link>
  );
}

function Menu({ button, children, label }: { button: React.ReactNode; children: React.ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen((o) => !o)} className="btn h-10 w-10 bg-white p-0 ring-1 ring-black/5 shadow-[0_4px_14px_rgba(20,30,60,0.05)] hover:bg-slate-50">{button}</button>
      {open && <div className="tip-in absolute right-0 z-50 mt-2 w-80 origin-top-right rounded-3xl bg-white p-2 ring-1 ring-black/5 shadow-[0_20px_50px_rgba(20,30,60,0.16)]" onClick={(e) => {
        // a click on a link closes the menu; a click inside a form (Sign out) must not: closing removes the form before the
        // browser submits it ("Form submission canceled because the form is not connected") and nothing happens
        if (!(e.target as HTMLElement).closest("form")) setOpen(false);
      }}>{children}</div>}
    </div>
  );
}

export function TopNav({ items, review, bell, user, logout, canCreate }: {
  items: NavItem[]; review?: { inReview: number; approved: number } | null; bell: BellItem[]; canCreate?: boolean;
  user: { name: string; role: string }; logout: () => Promise<void>;
}) {
  const initials = user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => { try { setSeen(localStorage.getItem("evg-bell-seen")); } catch {} }, []);
  const unread = bell.filter((b) => !seen || b.at > seen).length;
  const markSeen = () => { const at = bell[0]?.at ?? new Date().toISOString(); setSeen(at); try { localStorage.setItem("evg-bell-seen", at); } catch {} };
  return (
    <header className="sticky top-0 z-30 border-b border-white/60 bg-canvas/75 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 sm:px-6">
        <Link href="/team" className="shrink-0 rounded-2xl"><Logo subtitle="Design Portal" /></Link>
        <PillNav items={items} className="mx-auto hidden lg:block" />
        <div className="ml-auto flex items-center gap-2 lg:ml-0">
          {canCreate && (
            <Link href="/team/projects/new" className="btn-primary inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px]">
              <span className="text-base leading-none">+</span><span className="hidden sm:inline">New project</span>
            </Link>
          )}
          {review && <ReviewPill {...review} />}
          <div onClick={markSeen}>
            <Menu label="Notifications" button={<span className="relative"><Icon name="bell" className="h-[18px] w-[18px] text-ink" />{unread > 0 && <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-sun-500 px-1 text-[10px] font-bold text-white">{unread}</span>}</span>}>
              <p className="eyebrow px-3 pt-2 pb-1">Recent activity</p>
              {bell.length === 0 && <p className="px-3 py-4 text-sm text-muted">Nothing new yet.</p>}
              <ul className="max-h-96 overflow-y-auto">
                {bell.map((b) => (
                  <li key={b.id}><Link href={b.href} className="block rounded-2xl px-3 py-2.5 hover:bg-slate-50">
                    <div className="text-sm font-semibold text-ink">{b.text}</div>
                    <div className="text-xs text-muted">{b.sub}</div>
                  </Link></li>
                ))}
              </ul>
            </Menu>
          </div>
          <Menu label="Account" button={<span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-sun-300 to-sun-500 text-xs font-bold text-ink">{initials}</span>}>
            <div className="px-3 pt-2 pb-3">
              <div className="text-sm font-semibold text-ink">{user.name}</div>
              <div className="text-xs text-muted">{({ ADMIN: "Admin", DESIGN_HEAD: "Design head", DESIGNER: "Designer", SALES: "Sales" } as Record<string, string>)[user.role] ?? user.role}</div>
            </div>
            <Link href="/login/change-password" className="block rounded-2xl px-3 py-2.5 text-sm font-semibold text-ink hover:bg-slate-50">Change password</Link>
            <form action={logout}><button className="flex w-full items-center gap-2 rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-alert-600 hover:bg-alert-50"><Icon name="out" className="h-4 w-4" />Sign out</button></form>
          </Menu>
        </div>
      </div>
      <PillNav items={items} className="px-4 pb-3 lg:hidden" />
    </header>
  );
}
