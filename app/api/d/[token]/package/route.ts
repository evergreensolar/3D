// The approved design's package PDF, by the approved-design page's token (no sign-in: the token is the key).
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import type { Deliverables } from "@/lib/erp/service";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const token = (await params).token;
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return new Response("Not found", { status: 404 });
  const s = await db.surveyRequest.findUnique({ where: { publicToken: token }, select: { deliverables: true, status: true } });
  const d = s?.deliverables as unknown as Deliverables | null;
  const f = d?.files.find((x) => x.kind === "FINAL_PACKAGE_PDF") ?? d?.files.find((x) => x.kind === "CUSTOMER_REPORT_PDF");
  if (!s || s.status === "CANCELLED" || !f) return new Response("Not found", { status: 404 });
  const buf = await storage().get(f.key);
  return new Response(new Uint8Array(buf), {
    headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${f.fileName}"`, "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" },
  });
}
