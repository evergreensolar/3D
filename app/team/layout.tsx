import { designRequestScopeFor } from "@/lib/erp/assign";
import { headers } from "next/headers";
import { requireTeamUser } from "@/lib/auth/session";
import { projectScope } from "@/lib/scope";
import { logout } from "@/app/login/actions";
import { db } from "@/lib/db";
import { TopNav, type NavItem } from "@/components/ui/TopNav";
import { AppFrame } from "@/components/ui/AppFrame";
import { designWaiting, salesWaiting } from "@/lib/home-waiting";
import { TEAM_APP_METADATA, teamViewport } from "@/lib/ui-theme-server";
import { eventText } from "@/lib/projects";
import { formatIST } from "@/lib/time";
import { fileState } from "@/lib/storage/state";
import { getSettings as getQuoteSettings, isModuleEnabledFor } from "@/modules/configurator-quote/server/settings";

// Never pre-render team pages at build time (the database is configured at runtime via /setup).
export const dynamic = "force-dynamic";

export const metadata = TEAM_APP_METADATA;
export const generateViewport = teamViewport;

export default async function TeamLayout({ children }: { children: React.ReactNode }) {
  const user = await requireTeamUser(undefined, { channelPartnerOk: true });
  // shown inside the Design Studio (site survey beside the drawing): the page alone, no menu
  if ((await headers()).get("x-evg-embed") === "1") return <div className="min-h-full">{children}</div>;
  const scope = await projectScope(user);
  const noDesign = user.role === "SALES"; // salespeople and channel partners: quotations only
  const [byStatus, events, quoteSettings, waits, quotesWaiting] = await Promise.all([
    db.project.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
    // Admin and sales see everything (scope {}): no project filter, so the newest events come straight from the createdAt index.
    db.projectEvent.findMany({ where: Object.keys(scope).length ? { project: scope } : {}, orderBy: { createdAt: "desc" }, take: 8, include: { project: { select: { id: true, code: true, customerName: true } } } }),
    getQuoteSettings().catch(() => null),
    noDesign ? null : designWaiting(user),
    noDesign ? salesWaiting(user.id) : 0,
  ]);
  // Salespeople see only what they need: their leads (home) and their quotations. Other pages stay reachable by link
  // (e.g. a converted quotation's design project), just not in the menu.
  const sales = user.role === "SALES" && !user.channelPartner;
  const design = user.role === "DESIGNER" || user.role === "DESIGN_HEAD";
  const admin = user.role === "ADMIN", lead = admin || user.role === "DESIGN_HEAD";
  const projects = byStatus.reduce((n, b) => n + b._count._all, 0);
  // group, tone, short and count are for the phone menu (components/ui/AppShell.tsx); the desktop bar shows label + icon
  const quotes: NavItem = { href: "/team/quotes", label: "Quotes", icon: "rupee", tone: "sun", count: quotesWaiting, hot: true };
  const items: NavItem[] = user.channelPartner ? [quotes] : sales ? [
    { href: "/team", label: "My leads", icon: "home", tone: "energy" },
    quotes,
  ] : [
    { href: "/team", label: "Home", icon: "home", tone: "money" },
    { href: "/team/surveys", label: "Design requests", short: "Requests", icon: "clipboard", tone: "energy", count: waits?.requests, hot: true },
    { href: "/team/projects", label: "Projects", icon: "folder", tone: "money", count: projects },
    { href: "/team/calendar", label: "Calendar", icon: "calendar", tone: "meet" },
    { href: "/team/availability", label: "Hours", icon: "clock", tone: "meet" },
    // The design team (designers and the design head / CTO) see only design work: no quotations in their menu.
    ...(!design && quoteSettings && isModuleEnabledFor(quoteSettings, user.role) ? [quotes] : []),
    ...(lead ? [
      { href: "/team/ai", label: "AI", icon: "spark", group: "Set-up", tone: "sun" },
      { href: "/team/library", label: "Library", icon: "layers", group: "Set-up", tone: "energy" },
      { href: "/team/users", label: "Team", icon: "users", group: "Set-up", tone: "meet" },
      { href: "/team/survey-form", label: "Survey form", icon: "clipboard", group: "Set-up", tone: "money" },
    ] : []),
    ...(admin ? [
      { href: "/team/sales-team", label: "Sales team", icon: "users", group: "Admin", tone: "sun" },
      { href: "/team/logs", label: "Logs", icon: "shield", group: "Admin", tone: "alert" },
      { href: "/team/storage", label: "File storage", icon: "layers", group: "Admin", tone: "energy" },
    ] : []),
  ];
  // the phone's bottom bar: the places this role opens most ("Menu" is added there)
  const newQuote: NavItem = { href: "/team/quotes/new", label: "New quote", icon: "plus" };
  const tabs: NavItem[] = noDesign ? [...items, newQuote]
    : ["/team", "/team/surveys", "/team/projects", items.includes(quotes) ? "/team/quotes" : "/team/calendar"].map((h) => items.find((x) => x.href === h)!);
  // A salesperson's bell: what happened on their own quotations (new lead, customer opened / changed / sent it).
  const SALES_EVENT: Record<string, string> = { ASSIGNED: "New lead for you", SELF_CREATED: "Customer started a quotation", OPENED: "Customer opened the quotation", SAVED: "Customer changed the quotation", SUBMITTED: "Customer sent it to you", FINALIZED: "Quotation approved", REASSIGNED: "Lead moved" };
  const salesBell = sales ? await db.quote3DEvent.findMany({
    where: { type: { in: Object.keys(SALES_EVENT) }, quote: { createdById: user.id } }, orderBy: { createdAt: "desc" }, take: 8,
    include: { quote: { select: { id: true, customerName: true } } },
  }) : [];
  // The design team's bell also rings for new design requests from PVERP (a designer: only those assigned to them).
  const newRequests = design ? await db.surveyRequest.findMany({ where: { createdAt: { gt: new Date(Date.now() - 14 * 86400000) }, status: { not: "CANCELLED" }, ...designRequestScopeFor(user) }, orderBy: { createdAt: "desc" }, take: 6, select: { id: true, code: true, customerName: true, capacityKw: true, createdAt: true } }) : [];
  // Admins and the design head: an approved design PVERP did not fully take (files not stored, 422, retries used up)
  const pushWarned = user.role === "ADMIN" || user.role === "DESIGN_HEAD" ? await db.erpDelivery.findMany({
    where: { event: "design.push", warning: { not: null }, status: { in: ["DELIVERED", "FAILED"] }, updatedAt: { gt: new Date(Date.now() - 14 * 86400000) } },
    orderBy: { updatedAt: "desc" }, take: 20, select: { id: true, surveyId: true, status: true, updatedAt: true, warning: true, survey: { select: { id: true, code: true, customerName: true } } },
  }) : [];
  // only while it is the request's newest design push: a later delivery (a "Send now" or a correction) settles it
  const newestPush = pushWarned.length ? await db.erpDelivery.findMany({ where: { event: "design.push", surveyId: { in: [...new Set(pushWarned.map((d) => d.surveyId))] } }, orderBy: { createdAt: "desc" }, select: { id: true, surveyId: true } }) : [];
  const pushIssues = pushWarned.filter((d) => newestPush.find((n) => n.surveyId === d.surveyId)?.id === d.id).slice(0, 5);
  // Admins: the files moved to Cloudflare R2, or that needs a look (lib/storage/job.ts)
  const fileNotices = user.role === "ADMIN" ? ((await fileState()).data.notices ?? []).filter((n) => Date.parse(n.at) > Date.now() - 14 * 86400000).slice(0, 3) : [];
  return (
    <AppFrame>
      <TopNav
        items={items}
        tabs={tabs}
        waiting={waits?.total ?? quotesWaiting}
        user={{ name: user.name, role: user.role, phoneRole: user.channelPartner ? "Channel partner" : undefined }}
        logout={logout}
        canCreate={user.role !== "SALES"}
        review={sales ? null : {
          inReview: byStatus.filter((b) => ["SENT_TO_CUSTOMER", "COMMENTS_PENDING", "MEETING_BOOKED"].includes(b.status)).reduce((n, b) => n + b._count._all, 0),
          approved: byStatus.find((b) => b.status === "APPROVED")?._count._all ?? 0,
        }}
        bell={sales ? salesBell.map((e) => ({
          id: e.id, at: e.createdAt.toISOString(), href: `/team/quotes/${e.quote.id}`,
          text: SALES_EVENT[e.type] ?? e.type, sub: `${e.quote.customerName} · ${formatIST(e.createdAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
        })) : [...fileNotices.map((n) => ({
          id: n.id, at: n.at, href: "/team/storage", text: n.text, sub: `${n.sub.slice(0, 110)} · ${formatIST(new Date(n.at), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
        })), ...pushIssues.map((d) => ({
          id: `push-${d.id}-${d.updatedAt.getTime()}`, at: d.updatedAt.toISOString(), href: `/team/surveys/${d.survey.id}`,
          text: d.status === "DELIVERED" ? `PVERP did not store all files of ${d.survey.code}` : `Approved design not delivered to PVERP: ${d.survey.code}`,
          sub: `${(d.warning ?? "").slice(0, 90)} · ${formatIST(d.updatedAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
        })), ...newRequests.map((r) => ({
          id: `sv-${r.id}`, at: r.createdAt.toISOString(), href: `/team/surveys/${r.id}`,
          text: user.role === "DESIGNER" ? "New design request for you" : "New design request", sub: `${r.customerName} · ${r.capacityKw} kW · ${formatIST(r.createdAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
        })), ...events.map((e) => ({
          id: e.id, at: e.createdAt.toISOString(), href: `/team/projects/${e.project.id}`,
          text: eventText(e.type).text, sub: `${e.project.customerName} · ${formatIST(e.createdAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
        }))].sort((x, y) => y.at.localeCompare(x.at)).slice(0, 10)}
      />
      {children}
    </AppFrame>
  );
}
