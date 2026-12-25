import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { randomInt } from "node:crypto";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { generatePassword, newPasswordProblem } from "@/lib/auth/password-age";
import { normaliseMobile } from "@/lib/validation";

/**
 * Admin: change role, set the mobile (WhatsApp codes go there), (de)activate, reset a password (resetPassword: a
 * random one, shown once; the member must
 * change it at the next sign-in). Anyone: change their own password (the current one is required).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ uid: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { uid } = await params;
  if (user.role !== "ADMIN" && uid !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const p = z.object({ role: z.enum(["ADMIN", "DESIGN_HEAD", "DESIGNER", "SALES", "CP"]).optional(), active: z.boolean().optional(), password: z.string().min(8).max(100).optional(), currentPassword: z.string().max(200).optional(), resetPassword: z.boolean().optional(), headId: z.string().max(40).nullable().optional(), phone: z.string().trim().max(20).optional() })
    .safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid" }, { status: 400 });
  if (uid === user.id && (p.data.active === false || (p.data.role && p.data.role !== "ADMIN" && user.role === "ADMIN"))) {
    return NextResponse.json({ error: "You cannot deactivate or demote yourself" }, { status: 400 });
  }
  const self = uid === user.id;
  if (p.data.resetPassword && user.role !== "ADMIN") return NextResponse.json({ error: "Only admins can reset a password" }, { status: 403 });
  let newPassword: string | null = null;
  if (p.data.resetPassword) newPassword = generatePassword(randomInt);
  else if (p.data.password) {
    if (self && !(p.data.currentPassword && (await verifyPassword(p.data.currentPassword, user.passwordHash)))) {
      return NextResponse.json({ error: "Enter your current password correctly" }, { status: 400 });
    }
    const weak = newPasswordProblem(p.data.password, { email: user.email });
    if (weak) return NextResponse.json({ error: weak }, { status: 400 });
    newPassword = p.data.password;
  }
  // the mobile gets the forgot-password code on WhatsApp, so only an admin sets it ("" takes it off)
  let phone: string | null | undefined;
  if (p.data.phone !== undefined) {
    if (user.role !== "ADMIN") return NextResponse.json({ error: "Only admins can change a mobile number" }, { status: 403 });
    phone = p.data.phone ? normaliseMobile(p.data.phone) : null;
    if (p.data.phone && !phone) return NextResponse.json({ error: "Enter a valid 10-digit mobile number" }, { status: 400 });
  }
  if (p.data.role || newPassword || phone !== undefined) {
    const target = await db.user.findUnique({ where: { id: uid }, select: { role: true } });
    if (target?.role === "SITE_ENGINEER") return NextResponse.json({ error: "Site engineers sign in with mobile + OTP; their role, password and mobile cannot be changed here" }, { status: 400 });
  }
  if (user.role === "ADMIN" && p.data.headId && !(await db.user.count({ where: { id: p.data.headId, role: "DESIGN_HEAD" } }))) {
    return NextResponse.json({ error: "Not a design head" }, { status: 400 });
  }
  await db.user.update({
    where: { id: uid },
    data: {
      // "CP" = a sales user flagged as channel partner; any other role clears the flag
      ...(user.role === "ADMIN" && p.data.role ? { role: p.data.role === "CP" ? "SALES" : p.data.role, channelPartner: p.data.role === "CP", ...(p.data.role === "CP" ? { inRotation: false } : {}) } : {}),
      ...(phone !== undefined ? { phone } : {}),
      ...(user.role === "ADMIN" && p.data.active !== undefined ? { active: p.data.active } : {}),
      ...(user.role === "ADMIN" && p.data.headId !== undefined ? { headId: p.data.headId } : {}),
      // only designers sit in a design head's team
      ...(user.role === "ADMIN" && p.data.role && p.data.role !== "DESIGNER" ? { headId: null } : {}),
      // a password set by an admin for someone else must be changed by them at the next sign-in
      ...(newPassword ? { passwordHash: await hashPassword(newPassword), passwordChangedAt: new Date(), mustChangePassword: !self } : {}),
    },
  });
  // a designer who left or changed role: their requests not started yet go to the next designer in turn
  if (p.data.active === false || p.data.role) await (await import("@/lib/erp/assign")).assignWaitingQuietly();
  return NextResponse.json({ ok: true, ...(p.data.resetPassword ? { password: newPassword } : {}) }, { headers: { "cache-control": "no-store" } });
}
