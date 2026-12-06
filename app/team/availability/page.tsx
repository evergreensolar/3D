import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { formatIST } from "@/lib/time";
import { AvailabilityForm } from "./AvailabilityForm";
import { PageHeader, StatStrip, rv } from "@/components/ui/kit";

export const metadata = { title: "Availability" };

export default async function AvailabilityPage({ searchParams }: { searchParams: Promise<{ user?: string }> }) {
  const me = await requireTeamUser();
  const q = await searchParams;
  const userId = me.role === "ADMIN" && q.user ? q.user : me.id;
  const [u, people] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId }, include: { availability: true, timeOff: { where: { endsAt: { gt: new Date() } }, orderBy: { startsAt: "asc" } } } }),
    me.role === "ADMIN" ? db.user.findMany({ where: { active: true, role: { in: ["DESIGNER", "DESIGN_HEAD", "ADMIN"] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  return (
    <main className="mx-auto max-w-4xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader
        eyebrow={["Hours", u.name, `${u.slotMinutes}-minute meetings`]}
        title="When customers can book you"
        sentence="Customers pick a slot inside these hours for the next 14 days. Booked meetings and leave are never double-booked."
        right={<StatStrip stats={[
          { label: "Days a week", value: new Set(u.availability.map((a) => a.weekday)).size, context: "with hours" },
          { label: "Hours", value: u.availability.reduce((h, a) => h + (a.endMinute - a.startMinute) / 60, 0), decimals: 1, unit: "h", context: "per week" },
          { label: "Leave", value: u.timeOff.length, context: "upcoming" },
        ]} />}
      />
      {people.length > 1 && (
        <form {...rv(4)} className="reveal mt-6 flex gap-1.5">
          <select name="user" defaultValue={userId} className="input w-auto py-2 text-sm" aria-label="Designer">{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <button className="btn-primary">Show</button>
        </form>
      )}
      <div {...rv(5)} className="reveal mt-6">
      <AvailabilityForm key={u.id} userId={u.id} slotMinutes={u.slotMinutes}
        weekly={u.availability.map((a) => ({ weekday: a.weekday, startMinute: a.startMinute, endMinute: a.endMinute }))}
        leave={u.timeOff.map((t) => ({ id: t.id, label: `${formatIST(t.startsAt)} → ${formatIST(t.endsAt)}${t.reason ? ` · ${t.reason}` : ""}` }))} />
      </div>
    </main>
  );
}
