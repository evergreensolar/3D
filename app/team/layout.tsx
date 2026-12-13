import { headers } from "next/headers";
import { requireTeamUser } from "@/lib/auth/session";
import { projectScope } from "@/lib/scope";
import { logout } from "@/app/login/actions";
import { db } from "@/lib/db";
import { TopNav, type NavItem } from "@/components/ui/TopNav";
import { eventText } from "@/lib/projects";
import { formatIST } from "@/lib/time";
import { getSettings as getQuoteSettings, isModuleEnabledFor } from "@/modules/configurator-quote/server/settings";

// Never pre-render team pages at build time (the database is configured at runtime via /setup).
export const dynamic = "force-dynamic";

export default async function TeamLayout({ children }: { children: React.ReactNode }) {
  const user = await requireTeamUser(undefined, { channelPartnerOk: true });
  // shown inside the Design Studio (site survey beside the drawing): the page alone, no menu
  if ((await headers()).get("x-evg-embed") === "1") return <div className="min-h-full">{children}</div>;
  const scope = await projectScope(user);
  const [byStatus, events, quoteSettings] = await Promise.all([
    db.project.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
    db.projectEvent.findMany({ where: { project: scope }, orderBy: { createdAt: "desc" }, take: 8, include: { project: { select: { id: true, code: true, customerName: true } } } }),
    getQuoteSettings().catch(() => null),
  ]);
  const items: NavItem[] = user.channelPartner ? [{ href: "/team/quotes", label: "Quotes", icon: "rupee" }] : [
    { href: "/team", label: "Home", icon: "home" },
    { href: "/team/projects", label: "Projects", icon: "folder" },
    { href: "/team/surveys", label: "Design requests", icon: "clipboard" },
    { href: "/team/calendar", label: "Calendar", icon: "calendar" },
    { href: "/team/availability", label: "Hours", icon: "clock" },
    ...(quoteSettings && isModuleEnabledFor(quoteSettings, user.role) ? [{ href: "/team/quotes", label: "Quotes", icon: "rupee" }] : []),
    ...(user.role === "ADMIN" || user.role === "DESIGN_HEAD" ? [{ href: "/team/ai", label: "AI", icon: "spark" }] : []),
    ...(user.role === "ADMIN" || user.role === "DESIGN_HEAD" ? [{ href: "/team/library", label: "Library", icon: "layers" }] : []),
    ...(user.role === "ADMIN" || user.role === "DESIGN_HEAD" ? [{ href: "/team/users", label: "Team", icon: "users" }] : []),
    ...(user.role === "ADMIN" ? [{ href: "/team/logs", label: "Logs", icon: "shield" }] : []),
  ];
  return (
    <div className="min-h-full">
      <TopNav
        items={items}
        user={{ name: user.name, role: user.role }}
        logout={logout}
        canCreate={user.role !== "SALES"}
        review={{
          inReview: byStatus.filter((b) => ["SENT_TO_CUSTOMER", "COMMENTS_PENDING", "MEETING_BOOKED"].includes(b.status)).reduce((n, b) => n + b._count._all, 0),
          approved: byStatus.find((b) => b.status === "APPROVED")?._count._all ?? 0,
        }}
        bell={events.map((e) => ({
          id: e.id, at: e.createdAt.toISOString(), href: `/team/projects/${e.project.id}`,
          text: eventText(e.type).text, sub: `${e.project.customerName} · ${formatIST(e.createdAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
        }))}
      />
      {children}
    </div>
  );
}
