import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { UsersAdmin } from "./UsersAdmin";
import { MasterOtp } from "./MasterOtp";
import { masterSwitch } from "@/lib/auth/master-otp";
import { envCode, testCode } from "@/lib/auth/test-code";
import { PageHeader, StatStrip, rv } from "@/components/ui/kit";

export const metadata = { title: "Team" };

export default async function UsersPage() {
  const me = await requireTeamUser(["ADMIN", "DESIGN_HEAD"]);
  const isAdmin = me.role === "ADMIN";
  const users = await db.user.findMany({
    where: isAdmin ? {} : { OR: [{ id: me.id }, { headId: me.id }] },
    orderBy: [{ active: "desc" }, { name: "asc" }], select: { id: true, name: true, email: true, phone: true, role: true, active: true, headId: true, channelPartner: true },
  });
  const set = (v?: string) => (v?.trim() === "off" ? "off" : envCode(v));
  const master = isAdmin ? { on: await masterSwitch(), code: await testCode(), masterEnv: set(process.env.OTP_MASTER_CODE), fixedEnv: set(process.env.OTP_FIXED_CODE) } : null;
  const heads = users.filter((u) => u.role === "DESIGN_HEAD" && u.active).map((u) => ({ id: u.id, name: u.name }));
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Team", isAdmin ? "Admin" : "Design head", `${users.filter((u) => u.active).length} active`]} title={isAdmin ? "The people behind the designs" : "Your design team"}
        sentence={isAdmin
          ? "Add design heads, designers and sales staff. Put each designer in a design head's team: the head sees that team's projects, a designer sees only their own. Admins and sales see everything."
          : "Designers in your team. You see their projects and can design, review and manage the equipment library. Ask an admin to add or move people."}
        right={<StatStrip stats={[
          { label: "Design heads", value: users.filter((u) => u.active && u.role === "DESIGN_HEAD").length },
          { label: "Designers", value: users.filter((u) => u.active && u.role === "DESIGNER").length },
          ...(isAdmin ? [{ label: "Sales", value: users.filter((u) => u.active && u.role === "SALES").length }, { label: "Admins", value: users.filter((u) => u.active && u.role === "ADMIN").length }] : []),
        ]} />} />
      <div {...rv(4)} className="reveal mt-8">{master && <MasterOtp {...master} />}<UsersAdmin users={users} heads={heads} meId={me.id} isAdmin={isAdmin} /></div>
    </main>
  );
}
