import { NextResponse } from "next/server";
import { endFieldSession, getFieldUser } from "@/lib/auth/field";
import { publicUrl } from "@/lib/public-url";
import { logLogin, maskMobile } from "@/lib/loginlog";

export async function POST(req: Request) {
  const u = await getFieldUser().catch(() => null);
  if (u) await logLogin({ kind: "SIGN_OUT", ok: true, userId: u.id, who: `${u.name} (${maskMobile(u.phone)})`, detail: "Site engineer", req });
  await endFieldSession();
  return NextResponse.redirect(publicUrl(req, "/field/login"), 303);
}
