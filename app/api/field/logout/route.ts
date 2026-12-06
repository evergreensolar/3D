import { NextResponse } from "next/server";
import { endFieldSession } from "@/lib/auth/field";
import { publicUrl } from "@/lib/public-url";

export async function POST(req: Request) {
  await endFieldSession();
  return NextResponse.redirect(publicUrl(req, "/field/login"), 303);
}
