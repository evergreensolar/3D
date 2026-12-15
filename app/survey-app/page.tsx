// Site-survey phone app (prototype). Open to signed-in site engineers (/field) and team members; nothing is saved
// on the server: the form, photos and videos stay on the phone until the real app sends them.
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getFieldUser } from "@/lib/auth/field";
import { getTeamUser } from "@/lib/auth/session";
import { isConfigured } from "@/lib/config";
import SurveyApp, { type Assigned } from "@/components/survey/SurveyApp";
import { getSurveyFormConfig } from "@/lib/survey/slot-config-server";
import { activeSlots } from "@/lib/survey/slot-config";

export const dynamic = "force-dynamic";
export const metadata = { title: "Site survey (prototype)", robots: { index: false, follow: false } };

export default async function SurveyAppPage() {
  await cookies();
  if (!isConfigured()) redirect("/setup");
  const field = await getFieldUser();
  const team = field ? null : await getTeamUser();
  const user = field ?? team;
  if (!user) redirect("/field/login?next=%2Fsurvey-app");
  let assigned: Assigned[] = [];
  if (field) {
    const rows = await db.surveyRequest.findMany({
      where: { engineerId: field.id, status: { notIn: ["CANCELLED", "APPROVED", "FINAL_READY"] } }, orderBy: { updatedAt: "desc" }, take: 30,
      select: { id: true, code: true, erpSurveyId: true, customerName: true, customerMobile: true, address: true, latitude: true, longitude: true, roofType: true, capacityKw: true },
    });
    assigned = rows.map((r) => ({ id: r.id, code: r.code, erpSurveyId: r.erpSurveyId, customerName: r.customerName, customerMobile: r.customerMobile, address: r.address, lat: r.latitude, lng: r.longitude, roofType: r.roofType, capacityKw: r.capacityKw }));
  }
  const form = await getSurveyFormConfig();
  return <SurveyApp slots={activeSlots(form)} obstaclePhoto={form.obstaclePhoto} engineer={{ id: user.erpUserId ?? user.id, name: user.name, mobile: user.phone ?? "", email: user.email?.endsWith(".invalid") ? "" : user.email ?? "" }} assigned={assigned} />;
}
