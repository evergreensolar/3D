import { redirect } from "next/navigation";
import { isConfigured } from "@/lib/config";
import { getFieldUser } from "@/lib/auth/field";
import { Logo } from "@/components/Logo";
import { FieldLogin } from "./FieldLogin";
import { channelsReady, whatsappConnected } from "@/lib/notify/otp";

export const dynamic = "force-dynamic";
export const metadata = { title: "Site engineer sign in" };

export default async function FieldLoginPage() {
  if (!isConfigured()) redirect("/setup");
  if (await getFieldUser()) redirect("/field");
  await channelsReady();
  const wa = whatsappConnected();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-8">
      <div className="card p-6">
        <Logo subtitle="Site surveys" />
        <h1 className="mt-6 text-2xl font-bold tracking-tight text-ink">Site engineer sign in</h1>
        <p className="mt-1 mb-6 text-sm text-muted">Enter the mobile number you use with the ERP. We send a 6-digit code on WhatsApp (and to your email, if we have it).</p>
        <FieldLogin />
        <p className="mt-4 text-xs text-muted">Sign in only with the code sent to you. The master test code does not sign anyone in: it only confirms a survey on the phone app.{!wa && " WhatsApp is not connected yet, so an engineer without an email address gets the fixed test code; ask your admin."}</p>
      </div>
      <p className="mt-4 text-center text-xs text-muted">Office staff? <a className="font-semibold text-brand-600" href="/login">Team sign in</a></p>
    </main>
  );
}
