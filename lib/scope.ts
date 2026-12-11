// Who sees which projects:
//  • Admin and Sales: every project (a channel partner: only their own).
//  • Design head: projects designed or created by themselves or by a designer in their team.
//  • Designer: projects assigned to them or created by them.
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";

type Who = Pick<User, "id" | "role">;

/** User ids whose projects this person may see (null = everyone's). */
export async function teamIds(u: Who): Promise<string[] | null> {
  if (u.role === "ADMIN") return null;
  if (u.role === "SALES") {
    // A channel partner (outside the company) sees only their own projects.
    const me = await db.user.findUnique({ where: { id: u.id }, select: { channelPartner: true } });
    return me?.channelPartner ? [u.id] : null;
  }
  if (u.role === "DESIGNER") return [u.id];
  const members = await db.user.findMany({ where: { headId: u.id }, select: { id: true } });
  return [u.id, ...members.map((m) => m.id)];
}

export async function projectScope(u: Who): Promise<Prisma.ProjectWhereInput> {
  const ids = await teamIds(u);
  return ids ? { OR: [{ designerId: { in: ids } }, { createdById: { in: ids } }] } : {};
}

export async function canAccessProject(u: Who, projectId: string) {
  const ids = await teamIds(u);
  if (!ids) return true;
  return (await db.project.count({ where: { id: projectId, OR: [{ designerId: { in: ids } }, { createdById: { in: ids } }] } })) > 0;
}

export async function canAccessVersion(u: Who, versionId: string) {
  const v = await db.designVersion.findUnique({ where: { id: versionId }, select: { projectId: true } });
  return !!v && canAccessProject(u, v.projectId);
}

/** People a project can be assigned to by this person. */
export async function assignableDesigners(u: Who) {
  const ids = await teamIds(u);
  return db.user.findMany({
    where: { active: true, role: { in: ["DESIGNER", "DESIGN_HEAD", "ADMIN"] }, ...(ids ? { id: { in: ids } } : {}) },
    select: { id: true, name: true }, orderBy: { name: "asc" },
  });
}
