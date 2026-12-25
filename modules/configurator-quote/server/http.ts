// Small helpers shared by the module's route handlers.
import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import type { User } from "@prisma/client";
import { getTeamUser } from "@/lib/auth/session";
import { getSettings, isModuleEnabledFor } from "./settings";
import { QuoteError } from "./quotes";
import { isStorageUnavailable } from "@/lib/storage/errors";

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
export const fail = (status: number, error: string, code?: string) => json({ error, ...(code ? { code } : {}) }, status);

/** Reads a JSON body with a size cap (default 64 KB). */
export async function readJson(req: Request, max = 64 * 1024): Promise<unknown> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > max) throw new QuoteError(413, "Request too large");
  const text = await req.text();
  if (text.length > max) throw new QuoteError(413, "Request too large");
  try { return text ? JSON.parse(text) : {}; } catch { throw new QuoteError(400, "Invalid JSON"); }
}

/**
 * CSRF guard for cookie-authenticated POSTs: the browser must send a same-origin Origin header (or none
 * for same-origin navigations in old browsers, where Sec-Fetch-Site is checked instead). SameSite=Lax cookies
 * already stop most cross-site posts; this closes the rest.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (origin) {
    try { return new URL(origin).host === host; } catch { return false; }
  }
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

/** Team user with the feature flag enabled for their role. */
export async function requireModuleUser(req?: Request): Promise<User | NextResponse> {
  if (req && req.method !== "GET" && !sameOrigin(req)) return fail(403, "Cross-site request blocked");
  const user = await getTeamUser({ channelPartnerOk: true });
  if (!user) return fail(401, "Not signed in");
  if (!isModuleEnabledFor(await getSettings(), user.role)) return fail(403, "3D quotations are not enabled for your role");
  return user;
}

export function handleError(e: unknown) {
  if (e instanceof QuoteError) return fail(e.status, e.message, e.code);
  if (e instanceof ZodError) return fail(400, `${e.issues[0]?.path.join(".") || "input"}: ${e.issues[0]?.message ?? "invalid"}`, "VALIDATION");
  if (isStorageUnavailable(e)) return fail(503, (e as Error).message, "STORAGE_UNAVAILABLE");
  console.error("[cq]", e);
  return fail(500, "Something went wrong. Please try again.");
}
