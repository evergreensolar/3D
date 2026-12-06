import Link from "next/link";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { assignableDesigners, teamIds } from "@/lib/scope";
import { formatIST, IST_OFFSET_MIN } from "@/lib/time";
import { joinableNow } from "@/lib/meetings";
import { videoProvider } from "@/lib/video";
import { PageHeader, StatStrip, CardHead, Chip, rv } from "@/components/ui/kit";
import { Icon } from "@/components/ui/Icon";

export const metadata = { title: "Calendar" };

/** Day / week view of design meetings. Designers see their own; admins see everyone (filter by designer). */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ week?: string; designer?: string; view?: string }> }) {
  const user = await requireTeamUser();
  const q = await searchParams;
  const offset = Number(q.week ?? 0) || 0;
  const dayView = q.view === "day";
  const nowIst = new Date(Date.now() + IST_OFFSET_MIN * 60_000);
  const startDay = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate() + offset * (dayView ? 1 : 7)) - IST_OFFSET_MIN * 60_000);
  const days = dayView ? 1 : 7;
  const end = new Date(startDay.getTime() + days * 86_400_000);
  const seeAll = user.role !== "DESIGNER";
  const team = await teamIds(user); // null = everyone
  const designers = seeAll ? await assignableDesigners(user) : [];
  const designerId = seeAll ? q.designer || undefined : user.id;
  const teamFilter = !designerId && team ? { designerId: { in: team } } : {};
  const meetings = await db.meeting.findMany({
    where: { startsAt: { gte: startDay, lt: end }, status: { not: "CANCELLED" }, ...(designerId && (!team || team.includes(designerId)) ? { designerId } : designerId ? { designerId: "-" } : teamFilter) },
    orderBy: { startsAt: "asc" },
    include: { project: { select: { id: true, code: true, customerName: true, address: true } }, designer: { select: { name: true } } },
  });
  const video = videoProvider();
  const link = (o: Record<string, string | number | undefined>) =>
    "/team/calendar?" + new URLSearchParams(Object.entries({ week: offset, designer: q.designer, view: q.view, ...o }).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();

  const booked = meetings.filter((m) => m.status === "BOOKED");
  const nowMs = Date.now();
  const todayStart = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate()) - IST_OFFSET_MIN * 60_000).getTime();
  const todayCount = booked.filter((m) => m.startsAt.getTime() >= todayStart && m.startsAt.getTime() < todayStart + 86_400_000).length;
  const hours = booked.reduce((h, m) => h + (m.endsAt.getTime() - m.startsAt.getTime()) / 3_600_000, 0);
  const next = booked.find((m) => m.endsAt.getTime() > nowMs);
  // Time band 9 AM – 9 PM IST
  const B0 = 9, B1 = 21;
  const bandPct = (d: Date, dayStart: number) => Math.max(0, Math.min(100, (((d.getTime() - dayStart) / 3_600_000 - B0) / (B1 - B0)) * 100));
  const rangeLabel = dayView ? formatIST(new Date(startDay.getTime() + 3_600_000), { weekday: "long", day: "numeric", month: "long" })
    : `${formatIST(new Date(startDay.getTime() + 3_600_000), { day: "numeric", month: "short" })} – ${formatIST(new Date(end.getTime() - 3_600_000), { day: "numeric", month: "short" })}`;

  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader
        eyebrow={["Calendar", dayView ? "Day" : "Week", rangeLabel]}
        title="Meetings with customers"
        sentence={next ? <>Next up: <b className="font-semibold text-ink">{next.project.customerName}</b> at {formatIST(next.startsAt, { weekday: "short", hour: "numeric", minute: "2-digit" })}.</> : "No more meetings in this period. Customers book from their design link."}
        right={<StatStrip stats={[
          { label: "Booked", value: booked.length, context: dayView ? "this day" : "this week" },
          { label: "Today", value: todayCount, context: todayCount ? "video calls" : "free day" },
          { label: "Time", value: hours, decimals: 1, unit: "h", context: "in calls" },
        ]} />}
      />

      <div {...rv(4)} className="reveal mt-8 flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center rounded-full bg-white p-1 ring-1 ring-black/5 shadow-[0_4px_14px_rgba(20,30,60,0.05)]">
          <Link aria-label="Previous" className="btn h-9 w-9 p-0 text-slate-600 hover:bg-slate-100" href={link({ week: offset - 1 })}><Icon name="arrow" className="h-4 w-4 rotate-180" /></Link>
          <Link className={`btn px-4 py-1.5 text-[13px] ${offset === 0 ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"}`} href={link({ week: 0 })}>{dayView ? "Today" : "This week"}</Link>
          <Link aria-label="Next" className="btn h-9 w-9 p-0 text-slate-600 hover:bg-slate-100" href={link({ week: offset + 1 })}><Icon name="arrow" className="h-4 w-4" /></Link>
        </div>
        <div className="inline-flex rounded-full bg-white p-1 ring-1 ring-black/5 shadow-[0_4px_14px_rgba(20,30,60,0.05)]">
          <Link className={`btn px-4 py-1.5 text-[13px] ${!dayView ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"}`} href={link({ view: undefined, week: 0 })}>Week</Link>
          <Link className={`btn px-4 py-1.5 text-[13px] ${dayView ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"}`} href={link({ view: "day", week: 0 })}>Day</Link>
        </div>
        {seeAll && (
          <form className="ml-auto flex gap-1.5">
            <input type="hidden" name="week" value={offset} />
            {q.view && <input type="hidden" name="view" value={q.view} />}
            <select name="designer" defaultValue={q.designer ?? ""} className="input w-auto py-2 text-sm" aria-label="Designer">
              <option value="">All designers</option>
              {designers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <button className="btn-primary">Show</button>
          </form>
        )}
      </div>

      <div className={`mt-5 grid gap-4 ${dayView ? "" : "sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7"}`}>
        {Array.from({ length: days }, (_, i) => {
          const d0 = new Date(startDay.getTime() + i * 86_400_000), d1 = new Date(d0.getTime() + 86_400_000);
          const list = meetings.filter((m) => m.startsAt >= d0 && m.startsAt < d1);
          const isToday = d0.getTime() === todayStart;
          const nowPct = isToday ? bandPct(new Date(nowMs), d0.getTime()) : null;
          return (
            <section key={i} {...rv(5 + i)} className={`reveal card flex min-h-44 flex-col p-4 ${isToday ? "ring-2 ring-sun-400/60" : ""}`}>
              <div className="flex items-baseline justify-between">
                <div>
                  <div className="text-[11px] font-semibold tracking-wider text-muted uppercase">{formatIST(new Date(d0.getTime() + 3_600_000), { weekday: "short" })}</div>
                  <div className="num text-2xl font-bold text-ink">{formatIST(new Date(d0.getTime() + 3_600_000), { day: "numeric" })}<span className="ml-1 text-xs font-semibold text-muted">{formatIST(new Date(d0.getTime() + 3_600_000), { month: "short" })}</span></div>
                </div>
                {isToday ? <Chip tone="sun" dot className="px-2 py-0.5">Today</Chip> : list.length ? <Chip tone="meet" className="px-2 py-0.5">{list.length}</Chip> : null}
              </div>
              {/* time band 9 AM – 9 PM with meeting blocks and NOW marker */}
              <div className="relative mt-3 h-2.5 rounded-full bg-slate-100" title="9 AM – 9 PM">
                {list.map((m) => <span key={m.id} className="bar-grow-x absolute top-0 h-full rounded-full bg-meet-500" style={{ left: `${bandPct(m.startsAt, d0.getTime())}%`, width: `${Math.max(2, bandPct(m.endsAt, d0.getTime()) - bandPct(m.startsAt, d0.getTime()))}%` }} />)}
                {nowPct !== null && nowPct > 0 && nowPct < 100 && <span className="absolute -top-1 h-[18px] w-0.5 rounded-full bg-ink" style={{ left: `${nowPct}%` }} />}
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-slate-400"><span>9 AM</span><span>3 PM</span><span>9 PM</span></div>
              {list.length === 0 && <p className="mt-3 text-xs text-slate-400">No meetings</p>}
              <ul className="mt-3 space-y-2">
                {list.map((m) => {
                  const live = m.status === "BOOKED" && joinableNow(m);
                  return (
                    <li key={m.id} className={`rounded-2xl p-2.5 text-xs ${live ? "bg-brand-600 text-white" : m.status === "BOOKED" ? "bg-meet-50" : "bg-slate-50 text-slate-500"}`}>
                      <div className="num font-bold">{formatIST(m.startsAt, { hour: "numeric", minute: "2-digit" })} – {formatIST(m.endsAt, { hour: "numeric", minute: "2-digit" })}</div>
                      <Link className={`block truncate font-semibold hover:underline ${live ? "text-white" : "text-ink"}`} href={`/team/projects/${m.project.id}`}>{m.project.customerName}</Link>
                      <div className={live ? "text-white/70" : "text-muted"}>{m.project.code}{seeAll ? ` · ${m.designer.name}` : ""}</div>
                      {live && <Link className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-sun-400 px-2.5 py-1 font-semibold text-ink" href={`/team/projects/${m.project.id}`}><Icon name="video" className="h-3.5 w-3.5" />Join now</Link>}
                      {m.status !== "BOOKED" && <div className="capitalize">{m.status.toLowerCase()}</div>}
                      {!live && m.status === "BOOKED" && <a className="mt-1 block truncate text-meet-600 hover:underline" href={video.joinUrl(m.roomName)} target="_blank" rel="noreferrer">Room link</a>}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {meetings.length === 0 && (
        <section {...rv(12)} className="reveal card mt-5 p-6">
          <CardHead icon="calendar" tone="meet" title="Nothing booked" subtitle="Set your weekly hours so customers can book you" chip={<Link href="/team/availability" className="chip bg-meet-50 text-meet-600 ring-meet-500/20">Set hours</Link>} />
        </section>
      )}
    </main>
  );
}
