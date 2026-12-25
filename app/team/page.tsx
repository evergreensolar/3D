import { designRequestScopeFor } from "@/lib/erp/assign";
import Link from "next/link";
import { Prisma, type ProjectStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { projectScope } from "@/lib/scope";
import { STATUS_LABEL, STATUS_STYLE, STATUS_TONE, eventText } from "@/lib/projects";
import { formatIST, MONTHS, IST_OFFSET_MIN } from "@/lib/time";
import { HeroScene } from "@/components/home/HeroScene";
import { ClockChip, AutoRefresh } from "@/components/home/live";
import { greetingFor } from "@/lib/greeting";
import { PageHeader, StatStrip, CardHead, Chip, Progress, rv } from "@/components/ui/kit";
import { IconTile, Icon } from "@/components/ui/Icon";
import { Bars, Ring, AreaNow } from "@/components/ui/charts";
import { AppHome } from "@/components/home/AppHome";
import { ROLE_LABEL } from "@/components/ui/nav-items";
import { designWaiting, REQUEST_QUEUE, UNSENT_MS } from "@/lib/home-waiting";
import { getSettings as getQuoteSettings, isModuleEnabledFor } from "@/modules/configurator-quote/server/settings";
import { SalesHome } from "./SalesHome";
import { memo } from "@/lib/memo";
import { finalEstimate } from "@/lib/engineering/yield";

export const dynamic = "force-dynamic";
export const metadata = { title: "Home" };

const ORDER: ProjectStatus[] = ["UPLOADED", "SENT_TO_CUSTOMER", "COMMENTS_PENDING", "MEETING_BOOKED", "REVISED", "APPROVED"];

function ago(d: Date, now: number) {
  const m = Math.round((now - d.getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** Expected generation by month (kWh) over every project in scope: each project's latest READY version, the same
 *  final figure (P50) as its project page — with the saved electrical design (kWp in strings) when there is one, else
 *  the processing estimate × the project's size. Reading every estimate's JSON is slow, and the page refreshes every
 *  45 s, so the sum is kept for 5 minutes. */
function expectedMonthly(scope: Prisma.ProjectWhereInput) {
  return memo(`home:gen:${JSON.stringify(scope)}`, 5 * 60000, async () => {
    const rows = await db.project.findMany({
      where: { ...scope, versions: { some: { status: "READY" } } },
      select: { latitude: true, longitude: true, northOffsetDeg: true, systemSizeKw: true, finance: true,
        versions: { where: { status: "READY" }, orderBy: { number: "desc" }, take: 1,
          select: { energyEstimate: true, engineering: true, shadingSummary: true, detectedPanelCount: true, layout: true } } },
    });
    const monthly = Array(12).fill(0) as number[];
    for (const p of rows) {
      const v = p.versions[0];
      if (!v) continue;
      try {
        const f = finalEstimate(p, v);
        if (f.estimate && f.kwp) f.estimate.months.forEach((m, i) => { monthly[i] += m.clean * f.kwp!; });
      } catch {
        // a damaged stored estimate leaves this project out of the sum, not the whole home page
      }
    }
    return monthly;
  });
}

const istYm = (d: Date) => { const s = new Date(d.getTime() + IST_OFFSET_MIN * 60000); return { y: s.getUTCFullYear(), m: s.getUTCMonth() }; };

export default async function HomePage() {
  const user = await requireTeamUser();
  // Salespeople get their own simple home: their link and their leads (no design dashboard).
  if (user.role === "SALES") return <SalesHome user={user} />;
  const now = new Date();
  const nowMs = now.getTime();
  const weekEnd = new Date(nowMs + 7 * 86400000);
  const scope = await projectScope(user);
  const mine = { project: scope };
  // Admin and sales see everything (scope {}): no project filter, so the newest events come straight from the createdAt index.
  const allProjects = Object.keys(scope).length === 0;
  const cur = istYm(now);
  // This IST month as a UTC range, so the database counts the approvals instead of sending every row.
  const monthFrom = new Date(Date.UTC(cur.y, cur.m, 1) - IST_OFFSET_MIN * 60000);
  const monthTo = new Date(Date.UTC(cur.y, cur.m + 1, 1) - IST_OFFSET_MIN * 60000);
  const [projects, upcoming, meetingsWeek, events, { openComments, failed, requests: queueCount, total: waitingCount }, monthly, approvedThisMonth, quoteSettings] = await Promise.all([
    // Only the small columns the page shows; the big estimate JSON is read by expectedMonthly (cached).
    db.project.findMany({ where: scope, select: { id: true, code: true, customerName: true, status: true, systemSizeKw: true, createdAt: true, updatedAt: true,
      versions: { where: { status: "READY" }, orderBy: { number: "desc" }, take: 1, select: { number: true } } } }),
    db.meeting.findMany({
      where: { status: "BOOKED", endsAt: { gt: now }, ...mine }, orderBy: { startsAt: "asc" }, take: 4,
      include: { project: { select: { id: true, code: true, customerName: true } }, designer: { select: { name: true } } },
    }),
    db.meeting.count({ where: { status: "BOOKED", startsAt: { gte: now, lt: weekEnd }, project: scope } }),
    db.projectEvent.findMany({ where: allProjects ? {} : { project: scope }, orderBy: { createdAt: "desc" }, take: 6, include: { project: { select: { id: true, customerName: true, code: true } } } }),
    designWaiting(user),
    expectedMonthly(scope),
    // Company-wide, as before.
    db.approval.count({ where: { approvedAt: { gte: monthFrom, lt: monthTo } } }),
    getQuoteSettings().catch(() => null),
  ]);
  // Design requests from PVERP waiting for a designer (oldest first) — the first thing the design team sees.
  const queue = await db.surveyRequest.findMany({ where: { status: { in: [...REQUEST_QUEUE] }, ...designRequestScopeFor(user) }, orderBy: { createdAt: "asc" }, take: 6, select: { id: true, code: true, customerName: true, capacityKw: true, roofType: true, status: true, createdAt: true } });
  const withEng = new Set((await db.designVersion.findMany({ where: { status: "READY", project: scope, engineering: { not: Prisma.DbNull } }, select: { projectId: true, number: true } })).map((v) => `${v.projectId}|${v.number}`));

  const byId = new Map(projects.map((p) => [p.id, p]));
  const count = (s: ProjectStatus) => projects.filter((p) => p.status === s).length;
  const total = projects.length;
  const kwp = projects.reduce((s, p) => s + (p.systemSizeKw ?? 0), 0);
  // Expected generation: each project's final P50 (the project page's figure: design kWp in strings when designed).
  const unitsYear = monthly.reduce((a, b) => a + b, 0);
  const bestM = monthly.indexOf(Math.max(...monthly)), worstM = monthly.indexOf(Math.min(...monthly));
  const approved = count("APPROVED");
  const sent = projects.filter((p) => p.status !== "UPLOADED").length;
  const awaiting = count("SENT_TO_CUSTOMER") + count("COMMENTS_PENDING") + count("MEETING_BOOKED");

  // kWp designed per month, last 6 months (current month is still in progress → striped).
  const months = Array.from({ length: 6 }, (_, i) => { const k = cur.y * 12 + cur.m - 5 + i; return { y: Math.floor(k / 12), m: k % 12 }; });
  const perMonth = months.map(({ y, m }) => projects.filter((p) => { const t = istYm(p.createdAt); return t.y === y && t.m === m; }).reduce((s, p) => s + (p.systemSizeKw ?? 0), 0));
  const last = perMonth[4], thisM = perMonth[5];
  const avg5 = perMonth.slice(0, 5).reduce((a, b) => a + b, 0) / 5;

  const attentionAll = [
    ...openComments.map((c) => ({ id: "c" + c.projectId, p: byId.get(c.projectId), text: `${c._count._all} open comment${c._count._all > 1 ? "s" : ""} to answer`, tone: "alert" as const, icon: "chat" })),
    ...failed.map((f) => ({ id: "f" + f.projectId + f.number, p: byId.get(f.projectId), text: `Version ${f.number} failed to process`, tone: "alert" as const, icon: "layers" })),
    ...projects.filter((p) => p.status === "UPLOADED" && nowMs - p.createdAt.getTime() > UNSENT_MS).map((p) => ({ id: "u" + p.id, p, text: "Ready, but not sent to the customer", tone: "sun" as const, icon: "arrow" })),
  ].filter((a) => a.p);
  const attention = attentionAll.slice(0, 4);

  // work pipeline: every project sits at one step
  const WITH_CUSTOMER: ProjectStatus[] = ["SENT_TO_CUSTOMER", "COMMENTS_PENDING", "MEETING_BOOKED", "REVISED"];
  const stageOf = (p: (typeof projects)[number]) => {
    if (p.status === "APPROVED") return "approved";
    if (WITH_CUSTOMER.includes(p.status)) return "approval";
    const v = p.versions[0];
    if (!v) return "todo";
    return "ongoing";
  };
  const oldest = (list: typeof projects) => { const p = [...list].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())[0]; return p ? { id: p.id, name: p.customerName } : null; };
  const inStage = (k: string) => projects.filter((p) => stageOf(p) === k);
  const ongoing = inStage("ongoing");
  const elecDue = ongoing.filter((p) => !withEng.has(`${p.id}|${p.versions[0]!.number}`));
  const withComments = inStage("approval").filter((p) => p.status === "COMMENTS_PENDING").length;
  const stages = [
    { key: "todo", label: "To design", count: inStage("todo").length, sub: "no design yet", next: oldest(inStage("todo")), href: "/team/projects?status=UPLOADED" },
    { key: "ongoing", label: "In progress", count: ongoing.length, sub: elecDue.length ? `${elecDue.length} need electrical` : "ready to send", next: oldest(elecDue.length ? elecDue : ongoing), href: "/team/projects?status=UPLOADED" },
    { key: "approval", label: "Approval pending", count: inStage("approval").length, sub: withComments ? `${withComments} with comments` : "with customers", next: oldest(inStage("approval")), href: "/team/projects?status=SENT_TO_CUSTOMER" },
    { key: "approved", label: "Approved", count: approved, sub: `${approvedThisMonth} this month`, next: null, href: "/team/projects?status=APPROVED" },
  ].map((x) => ({ ...x, href: x.next ? `/team/projects/${x.next.id}` : x.href }));

  const firstName = user.name.split(/\s+/)[0];
  const lead = user.role === "ADMIN" || user.role === "DESIGN_HEAD";
  const withQuotes = user.role === "ADMIN" && !!quoteSettings && isModuleEnabledFor(quoteSettings, user.role); // as in the menu

  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <AutoRefresh />
      <AppHome now={now} name={user.name} role={ROLE_LABEL[user.role]}
        waiting={{
          count: waitingCount,
          items: [
            ...attentionAll.slice(0, 12).map((a) => ({ id: a.id, href: `/team/projects/${a.p!.id}`, title: a.p!.customerName, sub: a.text, icon: a.icon, tone: a.tone })),
            ...queue.map((r) => ({ id: r.id, href: `/team/surveys/${r.id}`, title: r.customerName, sub: `Design request · ${r.capacityKw} kW · ${ago(r.createdAt, nowMs)}`, icon: "clipboard", tone: "energy" })),
          ],
          more: queueCount > queue.length ? { href: "/team/surveys", label: `All ${queueCount} design requests` } : undefined,
        }}
        tiles={[
          { href: "/team/surveys", label: "Design requests", icon: "file", tone: "energy" },
          { href: "/team/projects", label: "Projects", icon: "case", tone: "money" },
          withQuotes ? { href: "/team/quotes", label: "Quotes", icon: "rupee", tone: "sun" } : { href: "/team/calendar", label: "Calendar", icon: "calendar", tone: "sun" },
          lead ? { href: "/team/users", label: "Team", icon: "users", tone: "meet" } : { href: "/team/availability", label: "My hours", icon: "clock", tone: "meet" },
        ]}
        pills={[
          { href: "/team/surveys", label: "Requests", icon: "clipboard", count: queueCount },
          { href: "/team/projects", label: "All projects", icon: "folder", count: total },
          { href: "/team/projects?status=SENT_TO_CUSTOMER", label: "With customers", icon: "arrow", count: awaiting },
          { href: "/team/projects?status=COMMENTS_PENDING", label: "Comments", icon: "chat", count: count("COMMENTS_PENDING") },
          { href: "/team/calendar", label: "Meetings", icon: "video", count: meetingsWeek },
          { href: "/team/projects?status=APPROVED", label: "Approved", icon: "check", count: approved },
          { href: "/team/availability", label: "Hours", icon: "clock" },
          ...(lead ? [{ href: "/team/library", label: "Library", icon: "layers" }] : []),
        ]}
        reports={[
          { href: "#approval-rate", label: "Approval rate", sub: `${approved} of ${sent} sent designs`, icon: "shield", tone: "money" },
          { href: "#generation", label: "Generation", sub: `${Math.round(unitsYear / 1000).toLocaleString("en-IN")} MWh a year expected`, icon: "sun", tone: "sun" },
          { href: "#capacity", label: "Capacity", sub: `kWp a month · avg ${avg5.toFixed(1)}`, icon: "chart", tone: "energy" },
          { href: "#pipeline", label: "Pipeline", sub: `${total} projects by stage`, icon: "grid", tone: "meet" },
        ]}
        month={[
          { label: "Capacity designed", value: thisM.toFixed(1), unit: "kWp", sub: last ? `${thisM >= last ? "▲" : "▼"} ${Math.abs(Math.round(((thisM - last) / last) * 100))}% vs ${MONTHS[months[4].m]}` : "first designs this period", icon: "bolt", tone: "sun", href: "#capacity" },
          { label: "Approved", value: String(approvedThisMonth), sub: `${approved} all time`, icon: "check", tone: "money", href: "/team/projects?status=APPROVED" },
          { label: "Active projects", value: String(total - approved), sub: `${total} in total`, icon: "folder", tone: "meet", href: "/team/projects" },
          { label: "With customers", value: String(awaiting), sub: "sent, not approved", icon: "users", tone: "energy", href: "/team/projects?status=SENT_TO_CUSTOMER" },
        ]}
      />
      <div className="max-lg:hidden"><PageHeader
        eyebrow={["Home", formatIST(now, { weekday: "long" }), `${total} projects`]}
        title={<>{greetingFor(now)}, {firstName}</>}
        sentence={awaiting ? <>{awaiting} customer{awaiting > 1 ? "s are" : " is"} looking at a design right now, and {attention.length ? `${attention.length} thing${attention.length > 1 ? "s need" : " needs"} your attention.` : "nothing needs your attention."}</> : <>All designs are with the team. A good day to send a few to customers.</>}
        right={<div className="flex flex-col items-stretch gap-2 sm:items-end"><div className="flex justify-end"><ClockChip /></div><StatStrip stats={[
          { label: "Active projects", value: total - approved, context: `${total} in total` },
          { label: "With customers", value: awaiting, context: "sent, not approved", tone: "energy" },
          { label: "Approved", value: approvedThisMonth, context: `this month · ${approved} all time`, tone: "money" },
        ]} /></div>}
      /></div>

      <div className="mt-8 grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
        <section {...rv(3)} className="reveal card p-6 lg:col-span-12">
          <CardHead icon="clipboard" tone="sun" title="New design requests" subtitle="From PVERP, waiting for a designer — oldest first" chip={<Chip tone={queueCount ? "sun" : "money"} dot={queueCount > 0}>{queueCount ? `${queueCount} waiting` : "Queue empty"}</Chip>} />
          {queue.length === 0 ? <p className="mt-4 text-sm text-muted">No design request is waiting. New ones from PVERP appear here (and in the bell) as soon as they arrive.</p> : (
            <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {queue.map((r) => (
                <li key={r.id}><Link href={`/team/surveys/${r.id}`} className="flex items-center gap-3 rounded-2xl px-3 py-2 ring-1 ring-slate-100 transition-colors hover:bg-slate-50">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 truncate text-sm font-semibold text-ink">{r.customerName}{nowMs - r.createdAt.getTime() < 86400000 && <Chip tone="sun" dot>New</Chip>}</span>
                    <span className="block truncate text-xs text-muted">{r.code} · {r.capacityKw} kW · {r.roofType.replace(/_/g, " ").toLowerCase()} · {ago(r.createdAt, nowMs)}</span>
                  </span>
                  <Icon name="arrow" className="h-4 w-4 text-slate-300" />
                </Link></li>
              ))}
            </ul>
          )}
          {queueCount > queue.length && <Link href="/team/surveys" className="mt-3 inline-block text-xs font-semibold text-brand-600">All {queueCount} waiting →</Link>}
        </section>

        {/* hero */}
        <section {...rv(4)} className="reveal lg:col-span-8 lg:row-span-2">
          <HeroScene stages={stages} total={total} />
        </section>

        {/* approval ring */}
        <section {...rv(5)} id="approval-rate" className="reveal card card-hover p-6 lg:col-span-4">
          <CardHead icon="shield" tone="money" title="Approval rate" subtitle="Designs sent → approved on video" chip={<Chip tone="money">{approved} approved</Chip>} />
          <div className="mt-5 flex items-center gap-5">
            <Ring value={sent ? (approved / sent) * 100 : 0} tone="money" size={112} />
            <div className="min-w-0 text-sm text-muted">
              <p><b className="text-ink">{approved} of {sent}</b> designs sent to customers have been approved.</p>
              <p className="mt-2 text-xs">{awaiting ? `${awaiting} more are with customers now.` : "No designs waiting on customers."}</p>
            </div>
          </div>
        </section>

        {/* needs attention */}
        <section {...rv(6)} className="reveal card card-hover p-6 lg:col-span-4">
          <CardHead icon="bell" tone="alert" title="Needs attention" subtitle="Customers waiting on the team" chip={<Chip tone={attention.length ? "alert" : "money"} dot={attention.length > 0}>{attention.length ? `${attention.length} open` : "All clear"}</Chip>} />
          {attention.length === 0 ? (
            <p className="mt-6 text-sm text-muted">Nothing is waiting. Every comment is answered and every design is processed.</p>
          ) : (
            <ul className="mt-4 space-y-1.5">
              {attention.map((a) => (
                <li key={a.id}><Link href={`/team/projects/${a.p!.id}`} className="flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-slate-50">
                  <IconTile name={a.icon} tone={a.tone} className="h-8 w-8" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-ink">{a.p!.customerName}</span><span className="block truncate text-xs text-muted">{a.text}</span></span>
                  <Icon name="arrow" className="h-4 w-4 text-slate-300" />
                </Link></li>
              ))}
            </ul>
          )}
        </section>

        {/* today's output */}
        <section {...rv(7)} id="generation" className="reveal card card-hover p-6 lg:col-span-7">
          <CardHead icon="sun" tone="sun" title="Expected generation" subtitle={`All ${kwp.toFixed(1)} kWp designed · by month, each project's expected generation (P50, average year)`} chip={<Chip tone="sun">Per year</Chip>} />
          <div className="mt-5 grid grid-cols-3 gap-3 sm:gap-4">
            <div><div className="text-[11px] text-muted">A year</div><div className="num text-xl font-bold sm:text-3xl text-ink">{Math.round(unitsYear / 1000).toLocaleString("en-IN")}<span className="ml-1 text-xs font-semibold text-muted">MWh</span></div><div className="text-[11px] text-muted">≈ ₹{(unitsYear * 7.5 / 100000).toFixed(1)} lakh of power at ₹7.5/unit</div></div>
            <div><div className="text-[11px] text-muted">Best month</div><div className="num text-xl font-bold sm:text-3xl text-ink">{Math.round(monthly[bestM]).toLocaleString("en-IN")}<span className="ml-1 text-xs font-semibold text-muted">kWh</span></div><div className="text-[11px] text-muted">{unitsYear ? MONTHS[bestM] : "—"}</div></div>
            <div><div className="text-[11px] text-muted">Lowest month</div><div className="num text-xl font-bold sm:text-3xl text-ink">{Math.round(monthly[worstM]).toLocaleString("en-IN")}<span className="ml-1 text-xs font-semibold text-muted">kWh</span></div><div className="text-[11px] text-muted">{unitsYear ? `${MONTHS[worstM]} · monsoon clouds` : "—"}</div></div>
          </div>
          <div className="mt-4">
            {unitsYear ? (
              <AreaNow hours={monthly.map((_, i) => i + 1)} actual={monthly} forecast={monthly} nowHour={cur.m + 1} tone="sun" unit="kWh" label="Expected generation by month, with this month marked"
                ticks={[1, 3, 5, 7, 9, 11].map((m) => ({ x: m, label: MONTHS[m - 1] }))} />
            ) : <p className="py-10 text-center text-sm text-muted">Generation appears here once designs are processed.</p>}
          </div>
          <div className="mt-2 flex gap-4 text-[11px] text-muted max-lg:flex-wrap max-lg:gap-y-1">
            <span className="inline-flex items-center gap-1.5 max-lg:whitespace-nowrap"><i className="h-0.5 w-4 rounded bg-sun-500" />Up to this month</span>
            <span className="inline-flex items-center gap-1.5 max-lg:whitespace-nowrap"><i className="h-0.5 w-4 border-t-2 border-dashed border-sun-500/60" />Rest of the year</span>
            <span>· panels cleaned regularly · estimate before each electrical design</span>
          </div>
        </section>

        {/* kWp per month */}
        <section {...rv(8)} id="capacity" className="reveal card card-hover p-6 lg:col-span-5">
          <CardHead icon="chart" tone="navy" title="Capacity designed" subtitle="kWp per month, last 6 months" chip={<Chip tone="navy">{MONTHS[cur.m]} so far</Chip>} />
          <div className="mt-5 flex items-end justify-between gap-4">
            <div>
              <div className="num text-4xl font-bold text-ink">{thisM.toFixed(1)}<span className="ml-1 text-sm font-semibold text-muted">kWp</span></div>
              <div className="mt-1 text-xs text-muted">{last ? <>{thisM >= last ? "▲" : "▼"} {Math.abs(Math.round(((thisM - last) / last) * 100))}% vs {MONTHS[months[4].m]}</> : "First designs this period"} · avg {avg5.toFixed(1)} kWp</div>
            </div>
          </div>
          <div className="mt-4"><Bars data={perMonth.map((v) => Math.round(v * 10) / 10)} labels={months.map((x) => MONTHS[x.m])} current={5} striped={5} tone="navy" /></div>
        </section>

        {/* meetings */}
        <section {...rv(9)} className="reveal card card-hover flex flex-col p-6 lg:col-span-5">
          <CardHead icon="video" tone="meet" title="Upcoming meetings" subtitle={user.role === "DESIGNER" ? "Your video calls with customers" : "Video calls with customers"} chip={<Chip tone="meet">{meetingsWeek} this week</Chip>} />
          {upcoming.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
              <span className="relative flex h-16 w-16 items-center justify-center rounded-3xl bg-meet-50 text-meet-600"><Icon name="calendar" className="h-7 w-7" /><i className="breathe absolute -top-1 -right-1 h-3 w-3 rounded-full bg-sun-400" /></span>
              <p className="max-w-xs text-sm text-muted">No meetings booked yet. Customers pick a slot from their design link, inside your weekly hours.</p>
              <Link href="/team/availability" className="btn-secondary">Check my hours</Link>
            </div>
          ) : (
            <ul className="mt-4 space-y-2">
              {upcoming.map((m, i) => (
                <li key={m.id}>
                  <Link href={`/team/projects/${m.project.id}`} className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors ${i === 0 ? "bg-brand-600 text-white shadow-[0_10px_24px_rgba(15,30,69,0.22)]" : "hover:bg-slate-50"}`}>
                    <span className={`flex w-12 shrink-0 flex-col items-center rounded-xl py-1 ${i === 0 ? "bg-white/10" : "bg-meet-50 text-meet-600"}`}>
                      <span className="text-[10px] font-semibold uppercase">{formatIST(m.startsAt, { month: "short" })}</span>
                      <span className="num text-lg leading-none font-bold">{formatIST(m.startsAt, { day: "numeric" })}</span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{m.project.customerName}</span>
                      <span className={`block truncate text-xs ${i === 0 ? "text-white/70" : "text-muted"}`}>{formatIST(m.startsAt, { weekday: "short", hour: "numeric", minute: "2-digit" })} · {m.designer.name}</span>
                    </span>
                    {i === 0 && <span className="chip bg-sun-400 text-ink ring-0">Next</span>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href="/team/calendar" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline">Open calendar <Icon name="arrow" className="h-3.5 w-3.5" /></Link>
        </section>

        {/* pipeline */}
        <section {...rv(10)} id="pipeline" className="reveal card card-hover p-6 lg:col-span-3">
          <CardHead icon="grid" tone="energy" title="Pipeline" subtitle="Projects by stage" />
          <ul className="mt-4 space-y-3">
            {ORDER.map((s) => {
              const n = count(s);
              return (
                <li key={s}>
                  <Link href={`/team/projects?status=${s}`} className="group block">
                    <div className="mb-1 flex items-center justify-between text-xs"><span className="font-medium text-slate-600 group-hover:text-ink">{STATUS_LABEL[s]}</span><span className="num font-bold text-ink">{n}</span></div>
                    <Progress value={total ? (n / total) * 100 : 0} tone={STATUS_TONE[s]} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>

        {/* activity */}
        <section {...rv(11)} className="reveal card card-hover p-6 lg:col-span-4">
          <CardHead icon="bolt" tone="sun" title="Activity" subtitle="What just happened" chip={<Chip tone="money" dot>Latest</Chip>} />
          {events.length === 0 ? <p className="mt-6 text-sm text-muted">No activity yet.</p> : (
            <ol className="relative mt-4 space-y-3 before:absolute before:top-2 before:bottom-2 before:left-4 before:w-px before:bg-slate-100">
              {events.map((e) => {
                const t = eventText(e.type);
                return (
                  <li key={e.id} className="tip-in relative flex gap-3">
                    <IconTile name={t.icon} tone={t.tone} className="relative h-8 w-8 ring-4 ring-white" />
                    <Link href={`/team/projects/${e.project.id}`} className="min-w-0 flex-1 hover:underline">
                      <span className="block truncate text-sm font-semibold text-ink">{t.text}</span>
                      <span className="block truncate text-xs text-muted">{e.project.customerName} · {ago(e.createdAt, nowMs)}</span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>

      {/* recent projects strip */}
      <section {...rv(12)} className="reveal mt-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-ink">Recently updated</h2>
          <Link href="/team/projects" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline">All projects <Icon name="arrow" className="h-3.5 w-3.5" /></Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[...projects].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 4).map((p) => (
            <Link key={p.id} href={`/team/projects/${p.id}`} className="card card-hover block p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0"><div className="truncate text-sm font-semibold text-ink">{p.customerName}</div><div className="text-xs text-muted">{p.code}</div></div>
                <span className={`chip px-2 py-1 text-[10px] ${STATUS_STYLE[p.status]}`}>{STATUS_LABEL[p.status]}</span>
              </div>
              <div className="num mt-3 text-2xl font-bold text-ink">{p.systemSizeKw ?? <span className="text-base font-semibold text-muted">Size pending</span>}{p.systemSizeKw ? <span className="ml-1 text-xs font-semibold text-muted">kWp</span> : null}</div>
              <div className="text-[11px] text-muted">Updated {ago(p.updatedAt, nowMs)}</div>
            </Link>
          ))}
        </div>
      </section>
    </main>
  );
}
