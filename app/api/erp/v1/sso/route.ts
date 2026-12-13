// ERP server → portal: a one-time sign-in link for one of the ERP's users (docs/erp-api.md §8).
import { authenticateErp, erpError, rawBody } from "@/lib/erp/service";
import { issueTicket, SsoError, ssoRequest } from "@/lib/erp/sso";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";

async function handlePOST(req: Request) {
  const raw = await rawBody(req, 16 * 1024);
  if (!raw) return erpError(413, "Body too large (max 16 KB)");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  let body: unknown;
  try { body = JSON.parse(raw.toString("utf8")); } catch { return erpError(400, "Body is not valid JSON"); }
  const p = ssoRequest.safeParse(body);
  if (!p.success) return erpError(422, "Validation failed", { errors: p.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) });
  try {
    const t = await issueTicket(auth.client, p.data);
    return Response.json({ url: t.url, expiresInSec: t.expiresInSec }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof SsoError) return erpError(e.status, e.message);
    console.error("[erp sso]", e);
    return erpError(500, "Internal error");
  }
}

export const POST = withApiLog(handlePOST);
