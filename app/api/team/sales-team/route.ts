// Admin: the sales team as a CSV (opens in Excel / Google Sheets).
import { NextResponse } from "next/server";
import { getTeamUser } from "@/lib/auth/session";
import { salesTeamCsv, salesTeamReport } from "@/lib/erp/sales-team";

export const runtime = "nodejs";

export async function GET() {
  const user = await getTeamUser();
  if (user?.role !== "ADMIN") return NextResponse.json({ error: "Only admins" }, { status: 403 });
  const { rows } = await salesTeamReport();
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(salesTeamCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="sales-team-${day}.csv"`, "cache-control": "no-store" } });
}
