// Idempotency-Key on the ERP's POST calls (create a design request, reopen, cancel). Optional: without the header a
// call works as before. With it, the first answer is kept for 24 hours, per ERP connection and key:
//  • same key, same call (method, path and body) → that first answer again (same status and body), nothing is done twice;
//  • same key, another call                      → 422 "Idempotency-Key reused with a different body";
//  • same key while the first call is still running → 409, try again in a moment.
// An answer of 5xx (or a crash) is not kept, so the call can simply be retried with the same key.
import { createHash } from "node:crypto";
import type { ErpClient } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { canonical } from "./schema";

export const IDEMPOTENCY_HOURS = 24;
/** A call still marked running after this long was cut off (server restart): the key can be used again. */
export const RUNNING_MS = 2 * 60_000;
const KEY = /^[\x21-\x7e]{1,200}$/;

/** What a key stands for: the method, the path and the body (JSON in a fixed key order, so spacing does not matter). */
export function callHash(method: string, path: string, raw: Buffer): string {
  const text = raw.toString("utf8");
  let body = text;
  try { body = text.trim() ? canonical(JSON.parse(text)) : ""; } catch { /* not JSON: the bytes as sent */ }
  return createHash("sha256").update(`${method.toUpperCase()} ${path}\n${body}`).digest("hex");
}

const replay = (status: number, body: string | null) =>
  new NextResponse(body ?? "", { status, headers: { "content-type": "application/json", "idempotent-replayed": "true" } });

/** Runs `run` once per Idempotency-Key (when the call has one); see the top of this file. */
export async function withIdempotency(req: Request, client: Pick<ErpClient, "id">, raw: Buffer, run: () => Promise<Response>): Promise<Response> {
  const key = req.headers.get("idempotency-key")?.trim();
  if (!key) return run();
  if (!KEY.test(key)) return NextResponse.json({ error: "Idempotency-Key must be 1–200 visible ASCII characters (a UUID is best)" }, { status: 400 });
  const path = new URL(req.url).pathname.slice(0, 300);
  const hash = callHash(req.method, path, raw);
  const since = new Date(Date.now() - IDEMPOTENCY_HOURS * 3600_000);
  let row: { id: string } | null = null;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    const seen = await db.erpIdempotency.findUnique({ where: { erpClientId_key: { erpClientId: client.id, key } } });
    if (seen && seen.createdAt < since) { await db.erpIdempotency.deleteMany({ where: { id: seen.id } }); continue; } // expired: a new call
    // still "running" long after it started: the server stopped mid-call (restart, crash), so the key is free again
    if (seen && seen.status == null && seen.createdAt < new Date(Date.now() - RUNNING_MS)) { await db.erpIdempotency.deleteMany({ where: { id: seen.id, status: null } }); continue; }
    if (seen) {
      if (seen.requestHash !== hash) return NextResponse.json({ error: "Idempotency-Key reused with a different body", firstPath: seen.path }, { status: 422 });
      if (seen.status == null) return NextResponse.json({ error: "A call with this Idempotency-Key is still being worked on; send it again in a few seconds" }, { status: 409, headers: { "Retry-After": "2" } });
      return replay(seen.status, seen.body);
    }
    try {
      row = await db.erpIdempotency.create({ data: { erpClientId: client.id, key, requestHash: hash, path }, select: { id: true } });
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e; // the same key at the same moment: read it again
    }
  }
  if (!row) return NextResponse.json({ error: "A call with this Idempotency-Key is still being worked on; send it again in a few seconds" }, { status: 409, headers: { "Retry-After": "2" } });
  let res: Response;
  try {
    res = await run();
  } catch (e) {
    await db.erpIdempotency.deleteMany({ where: { id: row.id } }).catch(() => {});
    throw e;
  }
  if (res.status >= 500) await db.erpIdempotency.deleteMany({ where: { id: row.id } }).catch(() => {}); // not kept: retry it
  else {
    const body = await res.clone().text();
    await db.erpIdempotency.update({ where: { id: row.id }, data: { status: res.status, body } })
      .catch(async (e) => { console.error("[erp] idempotency", e); await db.erpIdempotency.deleteMany({ where: { id: row.id } }).catch(() => {}); });
  }
  return res;
}

/** Deletes keys older than 24 hours (run by the scheduler with the log clean-up). */
export async function pruneIdempotency(now = Date.now()) {
  await db.erpIdempotency.deleteMany({ where: { createdAt: { lt: new Date(now - IDEMPOTENCY_HOURS * 3600_000) } } });
}
