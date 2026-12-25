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
  const empty = { name: "", email: "", phone: "", role: "DESIGNER", password: "", headId: "", autoPassword: true };
  const [f, setF] = useState(empty);
  const [msg, setMsg] = useState<string | null>(null);
  // a generated password, shown once (it is not stored in clear anywhere)
  const [made, setMade] = useState<{ name: string; email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const showOnce = (name: string, email: string, password: string) => { setMade({ name, email, password }); setCopied(false); };
  async function add() {
    const body = { ...f, phone: f.phone || undefined, headId: f.headId || null, password: f.autoPassword ? undefined : f.password };
    const r = await fetch("/api/team/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? (f.role === ENG ? `Added ${f.name}. They sign in at /field with their mobile number.` : `Added ${f.name}. They must choose their own password at the first sign-in.`) : j.error ?? "Failed");
    if (r.ok && j.password) showOnce(f.name, f.email, j.password); else if (r.ok) setMade(null);
    if (r.ok) { setF(empty); router.refresh(); }
  }
  async function patch(id: string, body: object) {
    const r = await fetch(`/api/team/users/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? "Saved." : j.error ?? "Failed");
    router.refresh();
    return r.ok ? j : null;
  }
  async function resetPw(u: U) {
    if (!confirm(`Make a new password for ${u.name}? Their old password stops working at once.`)) return;
    const j = await patch(u.id, { resetPassword: true });
    if (j?.password) { showOnce(u.name, u.email, j.password); setMsg(`New password made for ${u.name}. They must change it at the next sign-in.`); }
  }
  async function setPhone(u: U) {
    const v = prompt(`WhatsApp number of ${u.name}. The code for "Forgot password" goes there. Leave empty to remove it.`, u.phone ?? "");
    if (v === null || v.trim() === (u.phone ?? "")) return;
    await patch(u.id, { phone: v.trim() });
  }
  const copy = async () => {
    if (!made) return;
    try { await navigator.clipboard.writeText(`Evergreen Solar Design Portal\nSign in: ${location.origin}/login\nEmail: ${made.email}\nPassword: ${made.password}\n(You will be asked to choose your own password.)`); setCopied(true); } catch { setCopied(false); }
  };
  const headName = (id: string | null) => heads.find((h) => h.id === id)?.name ?? "—";
  return (
    <div className="space-y-6">
      <section className="card evg-list-box overflow-x-auto p-0">
        <table className="evg-list w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Name</th><th className="p-3">Email</th><th className="p-3">Role</th><th className="p-3">Team (design head)</th><th className="p-3">Status</th>{isAdmin && <th className="p-3" />}</tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-slate-100">
                <td data-head className="p-3 font-medium">{u.name}</td>
                <td data-l="Email" data-wide className="p-3">{u.role === ENG ? <span title="Signs in with mobile + OTP at /field">{u.phone ?? "—"}</span> : (
                  <div>
                    {u.email}
                    <div className="text-xs text-muted">
                      {u.phone ?? (isAdmin ? "No mobile: no WhatsApp code" : "")}
                      {isAdmin && <button className="ml-2 text-brand-700" onClick={() => setPhone(u)}>{u.phone ? "Change mobile" : "Add mobile"}</button>}
                    </div>
                  </div>
                )}</td>
                <td data-l="Role" className="p-3">
                  {u.role === ENG ? "Site engineer" : isAdmin ? (
                    <select className="input w-auto py-1 text-xs" defaultValue={roleOf(u)} disabled={u.id === meId} onChange={(e) => patch(u.id, { role: e.target.value })}>
                      {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  ) : ROLE_LABEL[roleOf(u)]}
                </td>
                <td data-l="Team" className="p-3">
                  {u.role !== "DESIGNER" ? <span className="text-xs text-slate-400">{u.role === "DESIGN_HEAD" ? "Leads a team" : u.role === ENG ? "Own surveys, on mobile" : roleOf(u) === "CP" ? "Own quotations only" : "Sees all projects"}</span>
                    : isAdmin ? (
                      <select className="input w-auto py-1 text-xs" defaultValue={u.headId ?? ""} onChange={(e) => patch(u.id, { headId: e.target.value || null })}>
                        <option value="">No team</option>
                        {heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                      </select>
                    ) : headName(u.headId)}
                </td>
                <td data-l="Status" data-top className="p-3">{u.active ? "Active" : "Deactivated"}</td>
                {isAdmin && (
                  <td className="user-acts p-3 text-right whitespace-nowrap">
                    {u.id !== meId && <button className="text-xs text-brand-700" onClick={() => patch(u.id, { active: !u.active })}>{u.active ? "Deactivate" : "Reactivate"}</button>}
                    {u.role !== ENG && <button className="ml-3 text-xs text-slate-600" onClick={() => resetPw(u)}>Reset password</button>}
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
            {f.role !== ENG && (
              <div className="sm:col-span-2 space-y-2">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={f.autoPassword} onChange={(e) => setF({ ...f, autoPassword: e.target.checked })} />
                  Auto-generate a strong password (recommended) — shown to you once
                </label>
                {!f.autoPassword && <input className="input" placeholder="Password (min 8 characters, letters + a number)" type="text" autoComplete="off" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}
              </div>
            )}
          </div>
          <button className="btn-primary mt-3" disabled={!f.name || (f.role === ENG ? f.phone.length < 10 : !f.email || (!f.autoPassword && f.password.length < 8))} onClick={add}>Add member</button>
          <p className="mt-2 text-xs text-slate-500">
            Admin: everything. Design head: their team&apos;s projects, designing, the equipment library (.PAN / .OND). Designer: only their own projects. Sales: sees all projects, cannot design. Site engineer: signs in on the phone with mobile + OTP and only sees their own surveys (engineers named in ERP surveys are added automatically).
            New designers start with Mon–Sat 11:00–19:00 working hours.
          </p>
        </section>
      )}
      {msg && <p className="text-sm text-slate-700">{msg}</p>}
      {made && (
        <section className="card border-2 border-sun-300 p-4" role="status">
          <h2 className="font-semibold">Password for {made.name}</h2>
          <p className="mt-1 text-xs text-slate-500">Shown only now — copy it and give it to them privately. They choose their own at the first sign-in; passwords then change every 7 days.</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <code className="rounded-lg bg-slate-100 px-3 py-2 font-mono text-lg tracking-wider select-all">{made.password}</code>
            <button type="button" className="btn-primary" onClick={copy}>{copied ? "Copied ✓" : "Copy sign-in details"}</button>
            <button type="button" className="text-sm text-slate-600 underline" onClick={() => setMade(null)}>Done — hide it</button>
          </div>
        </section>
      )}
    </div>
  );
}
