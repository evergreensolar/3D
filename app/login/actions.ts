"use server";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { startTeamSession, endTeamSession, getTeamUser, teamSession } from "@/lib/auth/session";
import { newPasswordProblem, passwordState } from "@/lib/auth/password-age";
import { requestPasswordReset, resetPassword } from "@/lib/auth/reset";
import { channelsReady, codeCanReach } from "@/lib/notify/otp";
import { passwordAdminsOnly } from "@/lib/erp/sso";
import { logLogin } from "@/lib/loginlog";
import { overLimit } from "@/lib/ratelimit";
import { headers } from "next/headers";
import { callerIp, netOf } from "@/lib/erp/guard";

const safeNext = (v: unknown) => { const n = String(v || "/team"); return n.startsWith("/team") && !n.startsWith("//") ? n : "/team"; };
const myIp = async () => { const h = await headers().catch(() => null); return (h ? callerIp({ headers: h }).ip : null) ?? "?"; };
const ipKey = async (what: string) => `${what}:${netOf(await myIp())}`;

export async function login(_: unknown, form: FormData) {
  const email = String(form.get("email") || "").trim().toLowerCase().slice(0, 200);
  const password = String(form.get("password") || "").slice(0, 200);
  if (overLimit(await ipKey("login"), 20, 15 * 60_000)) return { error: "Too many sign-in attempts. Please wait 15 minutes." };
  const user = await db.user.findUnique({ where: { email } });
  const who = user ? `${user.name} <${user.email}>` : email.slice(0, 120) || "(no e-mail)";
  if (user?.role === "SITE_ENGINEER") { await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user.id, who, detail: "Site engineer tried the team sign-in" }); return { error: "Site engineers sign in with their mobile number at /field" }; }
  if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
    await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user?.id, who, detail: !user ? "No account with this e-mail" : !user.active ? "Account switched off" : "Wrong password" });
    return { error: "Wrong email or password" };
  }
  // With PVERP sign-in switched on, only admins use a password here; everybody else opens the portal from PVERP.
  if (user.role !== "ADMIN" && (await passwordAdminsOnly())) { await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user.id, who, detail: "Password sign-in is for admins only (use PVERP)", guess: false }); return { error: "Please open the Design Portal from PVERP (no password needed)." }; }
  // Password age: 7 days → change it now; 10 days → it no longer works ("Forgot password" sets a new one).
  // When no WhatsApp/email can reach this person a reset code could never arrive, so they change it here instead.
  const state = passwordState(user);
  if (state === "EXPIRED") await channelsReady();
  if (state === "EXPIRED" && codeCanReach({ mobile: user.phone, email: user.email })) {
    await logLogin({ kind: "STAFF_PASSWORD", ok: false, userId: user.id, who, detail: "Password older than 10 days (expired)", guess: false });
    return { error: "Your password is more than 10 days old and no longer works. Use “Forgot password?” below to set a new one.", expired: true };
  }
  await startTeamSession(user, "pw");
  await logLogin({ kind: "STAFF_PASSWORD", ok: true, userId: user.id, who, detail: state === "OK" ? user.role : `${user.role} · must change password` });
  redirect(state === "OK" ? safeNext(form.get("next")) : "/login/change-password");
}

/** Change the password of the signed-in (password) session: the current one is required. */
export async function changePassword(_: unknown, form: FormData) {
  const s = await teamSession();
  if (!s) redirect("/login");
  if (overLimit(`pwchange:${s.user.id}`, 10, 15 * 60_000)) return { error: "Too many tries. Please wait 15 minutes." };
  const current = String(form.get("current") || "").slice(0, 200);
  const next = String(form.get("password") || "");
  const again = String(form.get("again") || "");
  const who = `${s.user.name} <${s.user.email}>`;
  if (!(await verifyPassword(current, s.user.passwordHash))) {
    await logLogin({ kind: "PASSWORD_CHANGE", ok: false, userId: s.user.id, who, detail: "Wrong current password" });
    return { error: "The current password is not correct." };
  }
  if (next !== again) return { error: "The two new passwords are not the same." };
  const bad = newPasswordProblem(next, { email: s.user.email, name: s.user.name });
  if (bad) return { error: bad };
  if (next === current) return { error: "The new password must be different from the current one." };
  await db.user.update({ where: { id: s.user.id }, data: { passwordHash: await hashPassword(next), passwordChangedAt: new Date(), mustChangePassword: false } });
  await logLogin({ kind: "PASSWORD_CHANGE", ok: true, userId: s.user.id, who, detail: s.via === "sso" ? "From PVERP session" : "Password session" });
  await startTeamSession(s.user, s.via);
  redirect("/team");
}

/** Forgot password, step 1: a code by WhatsApp and email. */
export async function forgotSend(_: unknown, form: FormData) {
  const email = String(form.get("email") || "").trim().toLowerCase().slice(0, 200);
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: "Enter your email." };
  if (overLimit(await ipKey("forgot"), 10, 60 * 60_000)) return { error: "Too many requests. Please try again in an hour." };
  const r = await requestPasswordReset(email, await myIp());
  await logLogin({ kind: "PASSWORD_RESET", ok: r.ok, who: email.slice(0, 120), detail: r.ok ? "Code asked for" : r.error });
  return r.ok ? { sent: true, email, message: r.message, devCode: r.devCode } : { error: r.error, email };
}

/** Forgot password, step 2: the code + a new password. */
export async function forgotReset(_: unknown, form: FormData) {
  const email = String(form.get("email") || "").trim().toLowerCase().slice(0, 200);
  const code = String(form.get("code") || "").slice(0, 10);
  const password = String(form.get("password") || "");
  if (password !== String(form.get("again") || "")) return { sent: true, email, error: "The two new passwords are not the same." };
  if (overLimit(await ipKey("forgot-code"), 20, 60 * 60_000)) return { sent: true, email, error: "Too many tries. Please try again in an hour." };
  const r = await resetPassword(email, code, password);
  await logLogin({ kind: "PASSWORD_RESET", ok: r.ok, userId: r.ok ? r.userId : undefined, who: r.ok ? r.who : email.slice(0, 120), detail: r.ok ? "New password set with a code" : r.error });
  if (!r.ok) return { sent: true, email, error: r.error };
  redirect("/login?reset=1");
}

export async function logout() {
  const u = await getTeamUser().catch(() => null);
  if (u) await logLogin({ kind: "SIGN_OUT", ok: true, userId: u.id, who: `${u.name} <${u.email}>`, detail: "Team" });
  await endTeamSession();
  redirect("/login");
}
