import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";

/** Admin: change role, (de)activate, reset password. Anyone: change own password. */
export async function PATCH(req: Request, { params }: { params: Promise<{ uid: string }> }) {
  const user = await getTeamUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { uid } = await params;
  if (user.role !== "ADMIN" && uid !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const p = z.object({ role: z.enum(["ADMIN", "DESIGN_HEAD", "DESIGNER", "SALES", "CP"]).optional(), active: z.boolean().optional(), password: z.string().min(8).max(100).optional(), headId: z.string().max(40).nullable().optional() })
    .safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message ?? "Invalid" }, { status: 400 });
  if (uid === user.id && (p.data.active === false || (p.data.role && p.data.role !== "ADMIN" && user.role === "ADMIN"))) {
    return NextResponse.json({ error: "You cannot deactivate or demote yourself" }, { status: 400 });
  }
  if (p.data.role || p.data.password) {
    const target = await db.user.findUnique({ where: { id: uid }, select: { role: true } });
    if (target?.role === "SITE_ENGINEER") return NextResponse.json({ error: "Site engineers sign in with mobile + OTP; their role and password cannot be changed" }, { status: 400 });
  }
  if (user.role === "ADMIN" && p.data.headId && !(await db.user.count({ where: { id: p.data.headId, role: "DESIGN_HEAD" } }))) {
    return NextResponse.json({ error: "Not a design head" }, { status: 400 });
  }
  await db.user.update({
    where: { id: uid },
    data: {
      // "CP" = a sales user flagged as channel partner; any other role clears the flag
      ...(user.role === "ADMIN" && p.data.role ? { role: p.data.role === "CP" ? "SALES" : p.data.role, channelPartner: p.data.role === "CP", ...(p.data.role === "CP" ? { inRotation: false } : {}) } : {}),
      ...(user.role === "ADMIN" && p.data.active !== undefined ? { active: p.data.active } : {}),
      ...(user.role === "ADMIN" && p.data.headId !== undefined ? { headId: p.data.headId } : {}),
      // only designers sit in a design head's team
      ...(user.role === "ADMIN" && p.data.role && p.data.role !== "DESIGNER" ? { headId: null } : {}),
      ...(p.data.password ? { passwordHash: await hashPassword(p.data.password) } : {}),
    },
  });
  return NextResponse.json({ ok: true });
}
