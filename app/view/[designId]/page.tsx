// The design link sent to PVERP with an approved design: /view/DR-2026-000002 opens that design request for a
// signed-in team member (PVERP's one-time sign-in link works too); anyone else gets the sign-in page first.
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getTeamUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design", robots: { index: false, follow: false } };

export default async function ViewDesign({ params }: { params: Promise<{ designId: string }> }) {
  const code = decodeURIComponent((await params).designId).trim().toUpperCase();
  if (!/^[A-Z]{2,4}-\d{4}-\d{3,8}$/.test(code)) notFound();
  const user = await getTeamUser({ channelPartnerOk: true });
  const s = user ? await db.surveyRequest.findUnique({ where: { code }, select: { id: true, projectId: true } }) : null;
  if (!user) redirect(`/login?next=${encodeURIComponent(`/team/view/${code}`)}`);
  if (!s) notFound();
  redirect(s.projectId ? `/team/projects/${s.projectId}` : `/team/surveys/${s.id}`);
}
