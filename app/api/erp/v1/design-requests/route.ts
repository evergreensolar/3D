// POST: the ERP asks for a design against one of its site surveys and gets a design id back. The survey's details
// stay in the ERP: the portal reads them from the ERP's site-survey URL whenever a designer opens the request.
// With "replaces": "<designId>" a new design request for the same survey, in place of that one. Idempotency-Key works.
// GET ?updatedSince=&status=: many requests at once (same as GET /surveys). See docs/pverp/DESIGN-REQUEST-API.md.
import { NextResponse } from "next/server";
import { acceptDesign, authenticateErp, erpError, rawBody } from "@/lib/erp/service";
import { designRequestSchema } from "@/lib/erp/live";
import { zodErrors } from "@/lib/erp/schema";
import { withApiLog } from "@/lib/erp/apilog";
import { withIdempotency } from "@/lib/erp/idempotency";
import type { ErpClient } from "@prisma/client";
export { GET } from "../surveys/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: Request) {
  const raw = await rawBody(req, 64 * 1024);
  if (!raw) return erpError(413, "Body larger than 64 KB — the survey details stay in your system");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  // Idempotency-Key (optional): the same key and body within 24 h gets the first answer again
  return withIdempotency(req, auth.client, raw, () => create(auth.client, raw));
}

async function create(client: ErpClient, raw: Buffer) {
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Body is not valid JSON", errors: [{ field: "(body)", message: "Invalid JSON" }] }, { status: 400 });
  }
  const parsed = designRequestSchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "Validation failed", errors: zodErrors(parsed.error) }, { status: 400 });
  try {
    const r = await acceptDesign(client, parsed.data);
    return NextResponse.json(r.body, { status: r.status });
  } catch (e) {
    console.error("[erp] design request failed", e);
    return erpError(500, "Could not store the design request — send it again with the same erpSurveyId");
  }
}

export const POST = withApiLog(handlePOST);
