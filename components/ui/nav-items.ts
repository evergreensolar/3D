// The team menu's data, shared by the desktop bar (TopNav.tsx) and the phone shell (AppShell.tsx).
export interface NavItem {
  href: string; label: string; icon: string;
  /** Phone shell only: heading in the drawer, icon colour, a shorter tab name, a count (hot: it is waiting on you). */
  group?: string; tone?: string; short?: string; count?: number; hot?: boolean;
}
export interface BellItem { id: string; text: string; sub: string; href: string; at: string }

export const ROLE_LABEL: Record<string, string> = { ADMIN: "Admin", DESIGN_HEAD: "Design head", DESIGNER: "Designer", SALES: "Sales" };

/** The menu item the current page belongs to (the longest address that fits). */
export function activeIndex(items: NavItem[], path: string) {
  let best = -1, len = -1;
  items.forEach((it, i) => {
    const hit = it.href === "/team" ? path === "/team" : path === it.href || path.startsWith(it.href + "/");
    if (hit && it.href.length > len) { best = i; len = it.href.length; }
  });
  return best;
}
