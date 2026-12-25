import Link from "next/link";
import type { Prisma, ProjectStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { assignableDesigners, projectScope } from "@/lib/scope";
import { STATUS_LABEL, STATUS_STYLE, STATUS_TONE, VERSION_STATUS_LABEL } from "@/lib/projects";
import { PageHeader, StatStrip, CardHead, Chip, rv } from "@/components/ui/kit";
import { Icon } from "@/components/ui/Icon";
import { ProjectHeatmap } from "@/components/home/ProjectHeatmap";
import { formatIST, istDate } from "@/lib/time";
import { kwLabel } from "@/lib/details";

export const dynamic = "force-dynamic";
export const metadata = { title: "Projects" };

const ORDER: ProjectStatus[] = ["UPLOADED", "SENT_TO_CUSTOMER", "COMMENTS_PENDING", "MEETING_BOOKED", "REVISED", "APPROVED"];

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; designer?: string; from?: string; to?: string }> }) {
  const user = await requireTeamUser();
  const { q, status, designer, from, to } = await searchParams;
  const scope = await projectScope(user);
  const base: Prisma.ProjectWhereInput = { AND: [scope] };
  if (designer) base.designerId = designer === "none" ? null : designer;
  const ymd = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split("-").map(Number) : null);
  const f = ymd(from), t = ymd(to);
  if (f || t) base.createdAt = { ...(f ? { gte: istDate(f[0], f[1], f[2], 0) } : {}), ...(t ? { lt: istDate(t[0], t[1], t[2], 24) } : {}) };
  if (q) {
    // MySQL collation (utf8mb4_unicode_ci) is already case-insensitive.
    base.OR = [
      { customerName: { contains: q } }, { code: { contains: q } },
      { customerMobile: { contains: q.replace(/\D/g, "") || q } }, { address: { contains: q } },
    ];
  }
  const where: Prisma.ProjectWhereInput = { ...base, ...(status && status in STATUS_LABEL ? { status: status as ProjectStatus } : {}) };
  const [projects, counts, designers, upcoming] = await Promise.all([
    db.project.findMany({
      where, orderBy: { updatedAt: "desc" }, take: 300,
      // only what the cards show — not each project's design draft and model data (hundreds of kB apiece)
      select: {
        id: true, code: true, customerName: true, status: true, systemSizeKw: true, panelCount: true, address: true, updatedAt: true,
        designer: { select: { name: true } }, versions: { orderBy: { number: "desc" }, take: 1, select: { number: true, status: true } },
        _count: { select: { comments: { where: { parentId: null, resolvedAt: null, authorType: "CUSTOMER" } } } },
      },
    }),
    db.project.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
    assignableDesigners(user),
    db.meeting.findMany({
      where: { status: "BOOKED", endsAt: { gt: new Date() }, project: scope },
      orderBy: { startsAt: "asc" }, take: 8, include: { project: { select: { id: true, code: true, customerName: true } }, designer: { select: { name: true } } },
    }),
  ]);
  const count = (s: ProjectStatus) => counts.find((c) => c.status === s)?._count._all ?? 0;
  const total = counts.reduce((n, c) => n + c._count._all, 0);
  const qs = (o: Record<string, string | undefined>) => "?" + new URLSearchParams(Object.entries({ q, status, designer, from, to, ...o }).filter(([, v]) => v) as [string, string][]).toString();

  const kwpTotal = projects.reduce((n, p) => n + (p.systemSizeKw ?? 0), 0);
  const filtered = Boolean(q || status || designer || from || to);
  const href = (o: Record<string, string | undefined>) => "/team/projects" + qs(o);
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader
        eyebrow={["Projects", "Pipeline", `${total} rooftops`]}
        title="Every rooftop, every stage"
        sentence={<>Find a customer, see where each design stands and open it in one click. {count("COMMENTS_PENDING") ? <b className="font-semibold text-alert-600">{count("COMMENTS_PENDING")} waiting on a reply.</b> : null}</>}
        right={<div className="flex flex-col items-stretch gap-3 sm:items-end">
          {user.role !== "SALES" && <Link href="/team/projects/new" className="btn-primary self-start sm:self-end">+ New project / design</Link>}
          <StatStrip stats={[
          { label: "Projects", value: total, context: filtered ? `${projects.length} shown` : "all stages" },
          { label: "Capacity", value: kwpTotal, decimals: 1, unit: "kWp", context: "in this view" },
          { label: "Approved", value: count("APPROVED"), context: total ? `${Math.round((count("APPROVED") / total) * 100)}% of projects` : "—" },
        ]} /></div>}
      />

      {/* filters */}
      <form {...rv(4)} className="reveal card mt-8 flex flex-wrap items-center gap-2 p-3">
        <label className="relative min-w-0 flex-1 basis-60">
          <span className="sr-only">Search</span>
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input name="q" defaultValue={q} placeholder="Search name, code, mobile, address" className="input pl-10" />
        </label>
        <select name="designer" defaultValue={designer ?? ""} className="input w-auto max-sm:w-full" aria-label="Designer">
          <option value="">All designers</option>
          <option value="none">Unassigned</option>
          {designers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <input type="date" name="from" defaultValue={from} className="input w-auto max-sm:min-w-0 max-sm:flex-1 max-sm:px-3" aria-label="Created from" />
        <input type="date" name="to" defaultValue={to} className="input w-auto max-sm:min-w-0 max-sm:flex-1 max-sm:px-3" aria-label="Created to" />
        {status && <input type="hidden" name="status" value={status} />}
        <button className="btn-primary">Filter</button>
        {filtered && <Link href="/team/projects" className="btn-ghost">Clear</Link>}
      </form>

      {/* stage segmented control */}
      <div {...rv(5)} className="reveal mt-4 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
        <Link href={href({ status: undefined })} className={`chip shrink-0 ${!status ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-600 ring-black/5 hover:text-ink"}`}>All <span className="num opacity-70">{total}</span></Link>
        {ORDER.map((s) => (
          <Link key={s} href={href({ status: s })} className={`chip shrink-0 ${status === s ? "bg-brand-600 text-white ring-brand-600" : `${STATUS_STYLE[s]} hover:brightness-95`}`}>{STATUS_LABEL[s]} <span className="num opacity-70">{count(s)}</span></Link>
        ))}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section {...rv(6)} className="reveal card p-6 lg:col-span-8">
          <CardHead icon="grid" tone="navy" title="Pipeline map" subtitle="One tile per project · tap a tile to see it" chip={<Chip tone="navy">{projects.length} tiles</Chip>} />
          <div className="mt-5">
            {projects.length === 0 ? <p className="text-sm text-muted">No projects match.</p> : (
              <ProjectHeatmap
                tiles={projects.map((p) => ({ id: p.id, code: p.code, name: p.customerName, kwp: p.systemSizeKw, stage: p.status, stageLabel: STATUS_LABEL[p.status], tone: STATUS_TONE[p.status], designer: p.designer?.name ?? "Unassigned", updated: formatIST(p.updatedAt, { day: "numeric", month: "short" }), address: p.address, comments: p._count.comments }))}
                legend={ORDER.map((s) => ({ label: STATUS_LABEL[s], tone: STATUS_TONE[s], n: projects.filter((p) => p.status === s).length }))}
              />
            )}
          </div>
        </section>
        <aside {...rv(7)} className="reveal card p-6 lg:col-span-4 lg:self-start">
          <CardHead icon="video" tone="meet" title="Upcoming meetings" subtitle="Booked by customers" chip={<Link href="/team/calendar" className="chip bg-white text-slate-600 ring-black/5 hover:text-ink">Calendar</Link>} />
          {upcoming.length === 0 && <p className="mt-5 text-sm text-muted">None booked.</p>}
          <ul className="mt-4 space-y-2">
            {upcoming.map((m, i) => (
              <li key={m.id}>
                <Link href={`/team/projects/${m.project.id}`} className={`block rounded-2xl px-3 py-2.5 transition-colors ${i === 0 ? "bg-meet-50 ring-1 ring-meet-500/20" : "hover:bg-slate-50"}`}>
                  <div className="text-xs font-semibold text-meet-600">{formatIST(m.startsAt, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</div>
                  <div className="truncate text-sm font-semibold text-ink">{m.project.customerName}</div>
                  <div className="text-xs text-muted">{m.project.code} · {m.designer.name}</div>
                </Link>
              </li>
            ))}
          </ul>
        </aside>
      </div>

      {projects.length === 0 ? (
        <div className="card mt-5 p-10 text-center text-muted">No projects match. <Link className="font-semibold text-brand-600" href="/team/projects/new">Create a project</Link>.</div>
      ) : (
        <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p, i) => {
            const v = p.versions[0];
            return (
              <li key={p.id} {...rv(Math.min(8 + i, 20))} className="reveal">
                <Link href={`/team/projects/${p.id}`} className="card card-hover block h-full p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[15px] font-semibold text-ink">{p.customerName}</div>
                      <div className="text-xs text-muted">{p.code}</div>
                    </div>
                    <span className={`chip px-2.5 py-1 text-[11px] ${STATUS_STYLE[p.status]}`}>{STATUS_LABEL[p.status]}</span>
                  </div>
                  <div className="mt-4 flex items-end justify-between gap-3">
                    <div className="num text-3xl font-bold text-ink">{p.systemSizeKw ?? <span className="text-base font-semibold text-muted">Size pending</span>}{p.systemSizeKw ? <span className="ml-1 text-xs font-semibold text-muted">kWp</span> : null}</div>
                    <div className="text-right text-xs text-muted">{p.panelCount ? `${p.panelCount} panels` : kwLabel(p)}{p._count.comments ? <div className="font-semibold text-alert-600">{p._count.comments} open comment{p._count.comments > 1 ? "s" : ""}</div> : null}</div>
                  </div>
                  <div className="mt-2 line-clamp-1 text-sm text-muted">{p.address}</div>
                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-muted">
                    <span>{v ? `v${v.number} · ${VERSION_STATUS_LABEL[v.status]}` : "No design yet"}</span>
                    <span>{p.designer?.name ?? "Unassigned"} · {formatIST(p.updatedAt, { day: "numeric", month: "short" })}</span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
