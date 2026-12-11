"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

type U = { id: string; name: string; email: string; phone: string | null; role: string; active: boolean; headId: string | null; channelPartner?: boolean };
const ROLE_LABEL: Record<string, string> = { ADMIN: "Admin", DESIGN_HEAD: "Design head / CTO", DESIGNER: "Designer", SALES: "Sales", CP: "Channel partner (CP)" };
/** A channel partner is a sales user with the CP flag; the list shows it as its own role. */
const roleOf = (u: U) => (u.role === "SALES" && u.channelPartner ? "CP" : u.role);
const ENG = "SITE_ENGINEER";

export function UsersAdmin({ users, heads, meId, isAdmin }: { users: U[]; heads: { id: string; name: string }[]; meId: string; isAdmin: boolean }) {
  const router = useRouter();
  const empty = { name: "", email: "", phone: "", role: "DESIGNER", password: "", headId: "" };
  const [f, setF] = useState(empty);
  const [msg, setMsg] = useState<string | null>(null);
  async function add() {
    const r = await fetch("/api/team/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...f, phone: f.phone || undefined, headId: f.headId || null }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? (f.role === ENG ? `Added ${f.name}. They sign in at /field with their mobile number.` : `Added ${f.name}. Share the email and password with them.`) : j.error ?? "Failed");
    if (r.ok) { setF(empty); router.refresh(); }
  }
  async function patch(id: string, body: object) {
    const r = await fetch(`/api/team/users/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? "Saved." : j.error ?? "Failed");
    router.refresh();
  }
  const headName = (id: string | null) => heads.find((h) => h.id === id)?.name ?? "—";
  return (
    <div className="space-y-6">
      <section className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Name</th><th className="p-3">Email</th><th className="p-3">Role</th><th className="p-3">Team (design head)</th><th className="p-3">Status</th>{isAdmin && <th className="p-3" />}</tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-slate-100">
                <td className="p-3 font-medium">{u.name}</td>
                <td className="p-3">{u.role === ENG ? <span title="Signs in with mobile + OTP at /field">{u.phone ?? "—"}</span> : u.email}</td>
                <td className="p-3">
                  {u.role === ENG ? "Site engineer" : isAdmin ? (
                    <select className="input w-auto py-1 text-xs" defaultValue={roleOf(u)} disabled={u.id === meId} onChange={(e) => patch(u.id, { role: e.target.value })}>
                      {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  ) : ROLE_LABEL[roleOf(u)]}
                </td>
                <td className="p-3">
                  {u.role !== "DESIGNER" ? <span className="text-xs text-slate-400">{u.role === "DESIGN_HEAD" ? "Leads a team" : u.role === ENG ? "Own surveys, on mobile" : roleOf(u) === "CP" ? "Own quotations only" : "Sees all projects"}</span>
                    : isAdmin ? (
                      <select className="input w-auto py-1 text-xs" defaultValue={u.headId ?? ""} onChange={(e) => patch(u.id, { headId: e.target.value || null })}>
                        <option value="">No team</option>
                        {heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                      </select>
                    ) : headName(u.headId)}
                </td>
                <td className="p-3">{u.active ? "Active" : "Deactivated"}</td>
                {isAdmin && (
                  <td className="p-3 text-right whitespace-nowrap">
                    {u.id !== meId && <button className="text-xs text-brand-700" onClick={() => patch(u.id, { active: !u.active })}>{u.active ? "Deactivate" : "Reactivate"}</button>}
                    {u.role !== ENG && <button className="ml-3 text-xs text-slate-600" onClick={() => { const pw = prompt(`New password for ${u.name} (min 8 characters)`); if (pw) patch(u.id, { password: pw }); }}>Reset password</button>}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {isAdmin && (
        <section className="card p-4">
          <h2 className="font-semibold">Add team member</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <input className="input" placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            {f.role !== ENG && <input className="input" placeholder="Email (login)" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}
            <input className="input" placeholder={f.role === ENG ? "Mobile (used to sign in)" : "Mobile (optional)"} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
            <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              <option value="DESIGNER">Designer</option><option value="DESIGN_HEAD">Design head / CTO</option><option value="SALES">Sales</option><option value="CP">Channel partner (CP)</option><option value="ADMIN">Admin</option><option value={ENG}>Site engineer (mobile sign-in)</option>
            </select>
            {f.role === "DESIGNER" && (
              <select className="input" value={f.headId} onChange={(e) => setF({ ...f, headId: e.target.value })}>
                <option value="">Team: none (only their own projects)</option>
                {heads.map((h) => <option key={h.id} value={h.id}>Team of {h.name}</option>)}
              </select>
            )}
            {f.role !== ENG && <input className="input" placeholder="Password (min 8 characters)" type="text" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}
          </div>
          <button className="btn-primary mt-3" disabled={!f.name || (f.role === ENG ? f.phone.length < 10 : !f.email || f.password.length < 8)} onClick={add}>Add member</button>
          <p className="mt-2 text-xs text-slate-500">
            Admin: everything. Design head: their team&apos;s projects, designing, the equipment library (.PAN / .OND). Designer: only their own projects. Sales: sees all projects, cannot design. Site engineer: signs in on the phone with mobile + OTP and only sees their own surveys (engineers named in ERP surveys are added automatically).
            New designers start with Mon–Sat 11:00–19:00 working hours.
          </p>
        </section>
      )}
      {msg && <p className="text-sm text-slate-700">{msg}</p>}
    </div>
  );
}
