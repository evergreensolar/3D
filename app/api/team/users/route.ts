import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { normaliseMobile } from "@/lib/validation";
import { randomInt, randomUUID } from "node:crypto";
import { generatePassword, newPasswordProblem } from "@/lib/auth/password-age";

/** Admin: add a team member (designers get the default Mon–Sat 11:00–19:00 hours). */
export async function POST(req: Request) {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN") return NextResponse.json({ error: "Only admins can add team members" }, { status: 403 });
  const raw = await req.json().catch(() => ({}));
  if (raw?.role === "SITE_ENGINEER") {
    // site engineers sign in with mobile + OTP: no email or password
    const e = z.object({ name: z.string().trim().min(2).max(100), phone: z.string().max(20) }).safeParse(raw);
    const mobile = e.success ? normaliseMobile(e.data.phone) : null;
    if (!e.success || !mobile) return NextResponse.json({ error: "Enter the name and a valid 10-digit mobile number" }, { status: 400 });
    if (await db.user.count({ where: { phone: mobile, role: "SITE_ENGINEER" } })) return NextResponse.json({ error: "A site engineer with this mobile already exists" }, { status: 409 });
    const u = await db.user.create({ data: { name: e.data.name, phone: mobile, role: "SITE_ENGINEER", email: `engineer.${mobile.replace(/\D/g, "")}.${randomUUID().slice(0, 6)}@field.invalid`, passwordHash: "!otp-only" } });
    return NextResponse.json({ ok: true, id: u.id });
  }
  const p = z.object({
    name: z.string().trim().min(2).max(100), email: z.string().trim().toLowerCase().email(), phone: z.string().max(20).optional(),
        role: z.enum(["ADMIN", "DESIGN_HEAD", "DESIGNER", "SALES", "CP"]), headId: z.string().max(40).nullish(),
    // no password (or autoPassword) = the server makes a random one and shows it to the admin once
    password: z.string().max(100).optional(), autoPassword: z.boolean().optional(),
  }).safeParse(raw);
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid details" }, { status: 400 });
  const auto = p.data.autoPassword !== false || !p.data.password;
  const password = auto ? generatePassword(randomInt) : p.data.password!;
  const weak = auto ? null : newPasswordProblem(password, { email: p.data.email });
  if (weak) return NextResponse.json({ error: weak }, { status: 400 });
  if (await db.user.findUnique({ where: { email: p.data.email } })) return NextResponse.json({ error: "A user with this email already exists" }, { status: 409 });
  const headId = p.data.role === "DESIGNER" && p.data.headId ? p.data.headId : null;
  if (headId && !(await db.user.count({ where: { id: headId, role: "DESIGN_HEAD" } }))) return NextResponse.json({ error: "Pick a design head for this designer" }, { status: 400 });
  // "CP" = a sales user flagged as channel partner (own quotations only, never in the round robin)
  const cp = p.data.role === "CP";
  const role = p.data.role === "CP" ? "SALES" : p.data.role;
  const u = await db.user.create({ data: { name: p.data.name, email: p.data.email, phone: p.data.phone, role, headId, channelPartner: cp, ...(cp ? { inRotation: false } : {}), passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: true } });
  if (u.role !== "SALES") {
    await db.weeklyAvailability.createMany({ data: [1, 2, 3, 4, 5, 6].map((weekday) => ({ userId: u.id, weekday, startMinute: 660, endMinute: 1140 })) });
  }
  // The generated password is returned this once (never stored in clear); they must change it at first sign-in.
  return NextResponse.json({ ok: true, id: u.id, ...(auto ? { password } : {}) }, { headers: { "cache-control": "no-store" } });
}
