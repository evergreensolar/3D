import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { isConfigured } from "@/lib/config";
import { signJwt, verifyJwt, TEAM_COOKIE, customerCookieName } from "./jwt";
import { passwordState } from "./password-age";
import { channelsReady, codeCanReach } from "@/lib/notify/otp";

const TEAM_MAX_AGE = 60 * 60 * 24 * 7; // 7 days
const CUSTOMER_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

/** via: how the session started. "pw" = the password form (password age rules apply), "sso" = from PVERP (exempt). */
type TeamClaims = { sub: string; role: Role; typ: "team"; via?: "pw" | "sso" };
type CustomerClaims = { pid: string; mob: string; typ: "customer" };

const cookieOpts = (maxAge: number) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  // Secure when the site is served over https (cookie would be dropped on plain http otherwise).
  secure: env.appUrl.startsWith("https://"),
  path: "/",
  maxAge,
});

export async function startTeamSession(user: { id: string; role: Role }, via: "pw" | "sso" = "pw") {
  const token = await signJwt({ sub: user.id, role: user.role, typ: "team", via }, TEAM_MAX_AGE);
  (await cookies()).set(TEAM_COOKIE, token, cookieOpts(TEAM_MAX_AGE));
}

export async function endTeamSession() {
  (await cookies()).delete(TEAM_COOKIE);
}

/** Current team member, re-loaded from the DB so deactivation takes effect immediately. */
/** Channel partners (outside the company) reach only the quotation pages and APIs, which pass `channelPartnerOk`. */
type TeamOpts = { channelPartnerOk?: boolean };

/**
 * The signed-in team member and how they signed in. A password session whose password is over 10 days old ends
 * (the password no longer works; "Forgot password" sets a new one) — unless no WhatsApp/email can reach the
 * person, in which case they are sent to change it instead, so nobody is locked out for good.
 */
/** The signed-in team member, looked up once per request (the layout, the page and its parts all ask). */
export const teamSession = cache(teamSessionNow);
async function teamSessionNow() {
  if (!isConfigured()) return null;
  const claims = await verifyJwt<TeamClaims>((await cookies()).get(TEAM_COOKIE)?.value);
  if (!claims || claims.typ !== "team") return null;
  const user = await db.user.findUnique({ where: { id: claims.sub } });
  // site engineers have their own session (/field) and never reach team pages or APIs
  if (!user || !user.active || user.role === "SITE_ENGINEER") return null;
  const via: "pw" | "sso" = claims.via === "sso" ? "sso" : "pw"; // sessions from before this rule count as password sessions
  let pw = via === "sso" ? "OK" : passwordState(user);
  if (pw === "EXPIRED") {
    await channelsReady();
    if (codeCanReach({ mobile: user.phone, email: user.email })) return null;
    pw = "CHANGE";
  }
  return { user, via, password: pw as "OK" | "CHANGE" };
}

export async function getTeamUser(o: TeamOpts = {}) {
  const s = await teamSession();
  if (!s) return null;
  if (s.user.channelPartner && !o.channelPartnerOk) return null;
  return s.user;
}

export async function requireTeamUser(roles?: Role[], o: TeamOpts = {}) {
  await cookies(); // marks the page dynamic before any redirect decision
  if (!isConfigured()) redirect("/setup");
  const s = await teamSession();
  if (!s) redirect("/login");
  // password sign-in: the password is 7+ days old, or an admin set it — change it before going on
  if (s.password === "CHANGE") redirect("/login/change-password");
  const user = s.user;
  if (user.channelPartner && !o.channelPartnerOk) redirect("/team/quotes");
  if (roles && !roles.includes(user.role)) redirect("/team?error=forbidden");
  return user;
}

export async function startCustomerSession(projectId: string, mobile: string) {
  const token = await signJwt({ pid: projectId, mob: mobile, typ: "customer" }, CUSTOMER_MAX_AGE);
  (await cookies()).set(customerCookieName(projectId), token, cookieOpts(CUSTOMER_MAX_AGE));
}

/** True when the browser holds a verified customer session for this project + mobile. */
export async function hasCustomerSession(project: { id: string; customerMobile: string }) {
  const claims = await verifyJwt<CustomerClaims>((await cookies()).get(customerCookieName(project.id))?.value);
  // Tied to the mobile number: changing the customer's number invalidates old sessions.
  return !!claims && claims.typ === "customer" && claims.pid === project.id && claims.mob === project.customerMobile;
}
