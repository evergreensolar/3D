import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { UsersAdmin } from "./UsersAdmin";
import { PageHeader, StatStrip, rv } from "@/components/ui/kit";

export const metadata = { title: "Team" };

export default async function UsersPage() {
  const me = await requireTeamUser(["ADMIN"]);
  const users = await db.user.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }], select: { id: true, name: true, email: true, role: true, active: true } });
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Team", "Admin", `${users.filter((u) => u.active).length} active`]} title="The people behind the designs"
        sentence="Add designers and sales staff. New designers start with Mon–Sat 11 AM – 7 PM meeting hours."
        right={<StatStrip stats={[
          { label: "Designers", value: users.filter((u) => u.active && u.role === "DESIGNER").length },
          { label: "Sales", value: users.filter((u) => u.active && u.role === "SALES").length },
          { label: "Admins", value: users.filter((u) => u.active && u.role === "ADMIN").length },
        ]} />} />
      <div {...rv(4)} className="reveal mt-8"><UsersAdmin users={users} meId={me.id} /></div>
    </main>
  );
}
