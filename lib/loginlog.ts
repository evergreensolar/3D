// The sign-in log: every staff sign-in (password, PVERP), every site-engineer and customer OTP sign-in, failed ones
// too, and sign-outs. Customers' mobiles are kept masked. A failed write never stops a sign-in.
import { headers } from "next/headers";
import { db } from "@/lib/db";
import { callerIp } from "@/lib/erp/guard";
import { strike } from "@/lib/security/shield";

export type LoginKind = "STAFF_PASSWORD" | "PVERP_SSO" | "FIELD_OTP" | "CUSTOMER_OTP" | "QUOTE_OTP" | "QUOTE_CODE" | "QUOTE_MOBILE" | "SIGN_OUT" | "PASSWORD_CHANGE" | "PASSWORD_RESET";

export const maskMobile = (m: string | null | undefined) => (m ? `******${m.replace(/\D/g, "").slice(-4)}` : null);

export async function logLogin(e: { kind: LoginKind; ok: boolean; userId?: string | null; who?: string | null; detail?: string | null; req?: { headers: Headers } | null; ip?: string | null; userAgent?: string | null; /** false: refused, but nobody was guessing (an old code, a right password that ran out) */ guess?: boolean }) {
  try {
    let h: Headers | null = e.req?.headers ?? null;
    if (!h && e.ip === undefined) h = await headers().catch(() => null);
    const ip = e.ip !== undefined ? e.ip : h ? callerIp({ headers: h }).ip : null;
    // a wrong password or code counts towards blocking the address (10 within 10 minutes)
    if (!e.ok && e.guess !== false && e.kind !== "SIGN_OUT" && ip) await strike(ip, "LOGIN_FAIL", { detail: `${e.kind}${e.detail ? ` · ${e.detail}` : ""}`.slice(0, 300), ua: h?.get("user-agent") ?? e.userAgent ?? null });
    await db.loginLog.create({
      data: {
        kind: e.kind, ok: e.ok, userId: e.userId ?? null, who: e.who?.slice(0, 180) ?? null, detail: e.detail?.slice(0, 1000) ?? null,
        ip: ip?.slice(0, 64) ?? null, userAgent: (e.userAgent ?? h?.get("user-agent") ?? null)?.slice(0, 500) ?? null,
      },
    });
  } catch (err) {
    console.error("[login log]", err);
  }
}
