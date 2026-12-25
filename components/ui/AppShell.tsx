"use client";
// The team pages on phones and small tablets (below lg), arranged like the company's mobile app: a slim top bar
// (menu, page title, "+", bell, account), a menu drawer, a bottom tab bar. Desktop keeps the bar in TopNav.tsx.
// Styles: app/styles/app-shell.css; dark colours: app/styles/app-dark.css.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState } from "react";
import { ClockText } from "@/components/home/live";
import { AppSheet, SheetHead, SheetLink } from "./AppSheet";
import { ThemeSwitch } from "./AppTheme";
import { Icon } from "./Icon";
import { activeIndex, ROLE_LABEL, type BellItem, type NavItem } from "./nav-items";

/** What each page is called in the top bar when it is not a menu item itself, and where its "back" goes. */
const PAGES: [RegExp, string, ((m: RegExpMatchArray) => string)?][] = [
  [/^\/team\/projects\/new$/, "New project"],
  [/^\/team\/projects\/([^/]+)\/design$/, "Design Studio", (m) => `/team/projects/${m[1]}`],
  [/^\/team\/projects\/([^/]+)\/engineering$/, "Electrical design", (m) => `/team/projects/${m[1]}`],
  [/^\/team\/projects\/([^/]+)\/edit$/, "Edit project", (m) => `/team/projects/${m[1]}`],
  [/^\/team\/projects\/([^/]+)\/panels$/, "Panels", (m) => `/team/projects/${m[1]}`],
  [/^\/team\/projects\/[^/]+$/, "Project"],
  [/^\/team\/surveys\/erp$/, "ERP connection"],
  [/^\/team\/surveys\/[^/]+$/, "Design request"],
  [/^\/team\/quotes\/admin$/, "Prices & rules"],
  [/^\/team\/quotes\/new$/, "New 3D quote"],
  [/^\/team\/quotes\/[^/]+$/, "Quotation"],
  [/^\/team\/network/, "Network test"],
  [/^\/team\/view\//, "3D view"],
];

/** Pages with their own bottom bar, or that need the whole screen: no tab bar there. */
const OWN_BOTTOM = /^\/team\/(projects\/[^/]+\/(design|panels)|view\/|quotes\/(?!admin$)[^/]+$|survey-form)/;


function pageOf(items: NavItem[], path: string) {
  const at = items[activeIndex(items, path)];
  if (at && at.href === path) return { title: at.label, back: null };
  for (const [re, title, back] of PAGES) {
    const m = path.match(re);
    if (m) return { title, back: back?.(m) ?? path.replace(/\/[^/]+$/, "").replace(/^\/team\/(network|view)?$/, "/team") };
  }
  return { title: at?.label ?? "Evergreen", back: null };
}

export function AppShell({ items, tabs, waiting = 0, bell, unread, onBellSeen, user, logout, create }: {
  items: NavItem[]; tabs: NavItem[]; waiting?: number; bell: BellItem[]; unread: number; onBellSeen: () => void;
  user: { name: string; role: string }; logout: () => Promise<void>; create?: { href: string; label: string } | null;
}) {
  const path = usePathname();
  const [sheet, setSheet] = useState<"menu" | "bell" | "me" | null>(null);
  const close = () => setSheet(null);
  const { title, back } = pageOf(items, path);
  const active = items[activeIndex(items, path)]?.href;
  const role = ROLE_LABEL[user.role] ?? user.role;
  const groups = useMemo(() => {
    const out: { name: string; items: NavItem[] }[] = [];
    for (const it of items) {
      const name = it.group ?? "Work";
      const g = out.find((x) => x.name === name);
      if (g) g.items.push(it); else out.push({ name, items: [it] });
    }
    return out;
  }, [items]);

  return (
    <div className="lg:hidden" data-app-shell>
      <header className="evg-bar">
        <button type="button" className="evg-bar-btn" aria-label={waiting ? `Menu, ${waiting} waiting on you` : "Menu"} aria-haspopup="dialog" aria-expanded={sheet === "menu"} onClick={() => setSheet("menu")}>
          <Icon name="menu" className="h-[26px] w-[26px]" />
          {waiting > 0 && <span className="evg-badge" aria-hidden>{waiting > 99 ? "99+" : waiting}</span>}
        </button>
        {back && <Link href={back} className="evg-bar-back" aria-label="Back"><Icon name="back" className="h-5 w-5" /></Link>}
        <p className="evg-bar-title">{title}</p>
        {create && create.href !== path && <Link href={create.href} className="evg-bar-btn" aria-label={create.label} title={create.label}><Icon name="plus" className="h-[26px] w-[26px]" /></Link>}
        <button type="button" className="evg-bar-btn" aria-label={unread ? `Notifications, ${unread} new` : "Notifications"} aria-haspopup="dialog" aria-expanded={sheet === "bell"} onClick={() => { setSheet("bell"); onBellSeen(); }}>
          <Icon name="bell" className="h-[26px] w-[26px]" />
          {unread > 0 && <span className="evg-badge" aria-hidden>{unread}</span>}
        </button>
        <button type="button" className="evg-bar-btn" aria-label="Account" aria-haspopup="dialog" aria-expanded={sheet === "me"} onClick={() => setSheet("me")}><Icon name="user" className="h-[27px] w-[27px]" /></button>
      </header>

      <AppSheet open={sheet === "menu"} onClose={close} side="left" label="Menu">
        <div className="flex items-center gap-3 px-4 pt-4 pb-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/evergreen-mark-64.png" alt="" width={44} height={44} className="h-11 w-11 rounded-2xl bg-[#fff] object-contain p-1" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-bold text-ink">{user.name}</div>
            <div className="truncate text-xs text-muted">{role} · <ClockText /></div>
          </div>
          <button type="button" className="evg-bar-btn" aria-label="Close menu" onClick={close}><Icon name="close" className="h-6 w-6" /></button>
        </div>
        <nav aria-label="All sections" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {groups.map((g) => (
            <div key={g.name} className="mt-3">
              <p className="evg-section px-2 pb-1">{g.name}</p>
              <ul>
                {g.items.map((it) => (
                  <li key={it.href}><SheetLink href={it.href} className="evg-row" aria-current={it.href === active ? "page" : undefined}>
                    <span className="evg-round" data-tone={it.tone}><Icon name={it.icon} className="h-5 w-5" /></span>
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {!!it.count && <span className="evg-count" data-hot={it.hot || undefined}>{it.count}</span>}
                  </SheetLink></li>
                ))}
              </ul>
            </div>
          ))}
          <div className="mt-3">
            <p className="evg-section px-2 pb-1">Account</p>
            <SheetLink href="/login/change-password" className="evg-row"><span className="evg-round"><Icon name="key" className="h-5 w-5" /></span>Change password</SheetLink>
            <form action={logout}><button className="evg-row w-full text-left text-alert-600"><span className="evg-round" data-tone="alert"><Icon name="out" className="h-5 w-5" /></span>Sign out</button></form>
          </div>
        </nav>
      </AppSheet>

      <AppSheet open={sheet === "bell"} onClose={close} label="Notifications">
        <SheetHead title="Recent activity" onClose={close} />
        <ul data-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {bell.length === 0 && <li className="px-3 py-6 text-sm text-muted">Nothing new yet.</li>}
          {bell.map((b) => (
            <li key={b.id}><SheetLink href={b.href} className="block rounded-2xl px-3 py-3 active:bg-slate-100">
              <span className="block text-[15px] font-semibold text-ink">{b.text}</span>
              <span className="mt-0.5 block text-[13px] text-muted">{b.sub}</span>
            </SheetLink></li>
          ))}
        </ul>
      </AppSheet>

      <AppSheet open={sheet === "me"} onClose={close} label="Account">
        <SheetHead title={user.name} sub={role} onClose={close} />
        <div className="px-4 pb-4">
          <p className="mb-2 text-[13px] font-semibold text-muted">Colours on this phone</p>
          <ThemeSwitch />
          <div className="mt-4">
            <SheetLink href="/login/change-password" className="evg-row"><span className="evg-round"><Icon name="key" className="h-5 w-5" /></span>Change password</SheetLink>
            <form action={logout}><button className="evg-row w-full text-left text-alert-600"><span className="evg-round" data-tone="alert"><Icon name="out" className="h-5 w-5" /></span>Sign out</button></form>
          </div>
        </div>
      </AppSheet>

      {!OWN_BOTTOM.test(path) && (
        <nav aria-label="Main" className="evg-tabs">
          {tabs.map((t) => (
            <Link key={t.href} href={t.href} className="evg-tab" aria-current={(t.href === active && !(back && tabs.some((x) => x.href === path))) || t.href === path ? "page" : undefined}>
              <span className="relative"><Icon name={t.icon} className="h-6 w-6" />{!!t.count && t.hot && <span className="evg-badge" aria-hidden>{t.count > 99 ? "99+" : t.count}</span>}</span>
              <span className="max-w-full truncate">{t.short ?? t.label}</span>
            </Link>
          ))}
          <button type="button" className="evg-tab" aria-haspopup="dialog" onClick={() => setSheet("menu")}><Icon name="menu" className="h-6 w-6" /><span>Menu</span></button>
        </nav>
      )}
    </div>
  );
}

