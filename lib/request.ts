import { visitorIp } from "@/lib/erp/guard";

export function clientMeta(req: Request) {
  return { ip: visitorIp(req) ?? undefined, userAgent: req.headers.get("user-agent") ?? undefined };
}
