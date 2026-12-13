"use server";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";
import { startTeamSession, endTeamSession, getTeamUser } from "@/lib/auth/session";
import { passwordAdminsOnly } from "@/lib/erp/sso";
import { logLogin, maskMobile } from "@/lib/loginlog";

export async function login(_: unknown, form: FormData) {
  const email = String(form.get("email") || "").trim().toLowerCase();
  const password = String(form.get("password") || "");
  const user = await db.user.findUnique({ where: { email } });
  const who = user ? `${user.name} <${user.email}>` : email.slice(0, 120) || "(no e-mail)";
  if (user?.role === "SITE_ENGINEER") { await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user.id, who, detail: "Site engineer tried the team sign-in" }); return { error: "Site engineers sign in with their mobile number at /field" }; }
  if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
    await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user?.id, who, detail: !user ? "No account with this e-mail" : !user.active ? "Account switched off" : "Wrong password" });
    return { error: "Wrong email or password" };
  }
  // With PVERP sign-in switched on, only admins use a password here; everybody else opens the portal from PVERP.
  if (user.role !== "ADMIN" && (await passwordAdminsOnly())) { await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user.id, who, detail: "Password sign-in is for admins only (use PVERP)" }); return { error: "Please open the Design Portal from PVERP (no password needed)." }; }
  await startTeamSession(user);
  await logLogin({ kind: "STAFF_PASSWORD", ok: true, userId: user.id, who, detail: user.role });
  const next = String(form.get("next") || "/team");
  redirect(next.startsWith("/team") ? next : "/team");
}

export async function logout() {
  const u = await getTeamUser().catch(() => null);
  if (u) await logLogin({ kind: "SIGN_OUT", ok: true, userId: u.id, who: `${u.name} <${u.email}>`, detail: "Team" });
  await endTeamSession();
  redirect("/login");
}
