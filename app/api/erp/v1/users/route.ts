// ERP → portal: the sales team (docs/erp-api.md §9). complete=true means "this is everybody": salespeople missing
// from the list are deactivated and their open leads go round robin to the others.
import { authenticateErp, erpError, rawBody } from "@/lib/erp/service";
import { applyErpUsers, usersPush } from "@/lib/erp/sales";
import { db } from "@/lib/db";
import { withApiLog } from "@/lib/erp/apilog";

export const runtime = "nodejs";

async function handlePOST(req: Request) {
  const raw = await rawBody(req, 2 * 1024 * 1024);
  if (!raw) return erpError(413, "Body too large (max 2 MB)");
  const auth = await authenticateErp(req, raw);
  if ("res" in auth) return auth.res;
  let body: unknown;
  try { body = JSON.parse(raw.toString("utf8")); } catch { return erpError(400, "Body is not valid JSON"); }
  const p = usersPush.safeParse(body);
  if (!p.success) return erpError(422, "Validation failed", { errors: p.error.issues.slice(0, 20).map((i) => ({ field: i.path.join("."), message: i.message })) });
  if (p.data.complete && !p.data.users.some((u) => u.active && u.role === "SALES")) return erpError(422, "A complete list must have at least one active salesperson");
  const r = await applyErpUsers(p.data.users, p.data.complete);
  await db.erpClient.update({ where: { id: auth.client.id }, data: { usersSyncedAt: new Date(), usersSyncNote: `Pushed: ${r.created} new, ${r.updated} updated, ${r.deactivated} inactive, ${r.reassigned} leads moved` } });
  return Response.json(r);
}

export const POST = withApiLog(handlePOST);
