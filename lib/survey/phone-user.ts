// Who is using the survey phone app: a site engineer (field sign-in) or a team member trying it out.
import "server-only";
import { getFieldUser } from "@/lib/auth/field";
import { getTeamUser } from "@/lib/auth/session";
import { clientMeta } from "@/lib/request";

export async function phoneUser() {
  return (await getFieldUser()) ?? (await getTeamUser());
}

/** A write from another site (the browser always sends Origin on POST / PUT) is refused. */
export function sameSite(req: Request) {
  const o = req.headers.get("origin");
  if (!o) return true;
  try { return new URL(o).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host")); } catch { return false; }
}

export const ipOf = (req: Request) => clientMeta(req).ip;
