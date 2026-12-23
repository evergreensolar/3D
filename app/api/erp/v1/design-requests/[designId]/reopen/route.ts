// More design work on the same design id. Body: { "reason": "…" (required), "note": "…" (optional) }.
// Cancelled → open again; with the customer or approved → REVISION (a new design version is made; the approved one
// stays locked with its approval record). Open already → answered unchanged. Idempotency-Key works.
import { NextResponse } from "next/server";
import { authenticateErp, erpError, kick, rawBody, reopenDesign, reopenSchema } from "@/lib/erp/service";
import { zodErrors } from "@/lib/erp/schema";
import { withApiLog } from "@/lib/erp/apilog";
import { withIdempotency } from "@/lib/erp/idempotency";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: Request, { params }: { params: Promise<{ designId: string }> }) {
  const raw = await rawBody(req, 16 * 1024);
  if (!raw) return erpError(413, "Body too large");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  const id = decodeURIComponent((await params).designId);
  return withIdempotency(req, auth.client, raw, async () => {
    let json: unknown;
    try { json = raw.length ? JSON.parse(raw.toString("utf8")) : {}; } catch { return erpError(400, "Body is not valid JSON", { errors: [{ field: "(body)", message: "Invalid JSON" }] }); }
    const p = reopenSchema.safeParse(json);
    if (!p.success) return NextResponse.json({ error: "Validation failed", errors: zodErrors(p.error) }, { status: 400 });
    try {
      const r = await reopenDesign(auth.client.id, id, auth.client.name, p.data);
      if (r.body.reopened === true) kick(); // its step goes to PVERP now
      return NextResponse.json(r.body, { status: r.status });
    } catch (e) {
      console.error("[erp] reopen failed", e);
      return erpError(500, "Could not reopen the design request — send it again");
    }
  });
}

export const POST = withApiLog(handlePOST);
