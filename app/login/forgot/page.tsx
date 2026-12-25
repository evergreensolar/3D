import { redirect } from "next/navigation";
import Link from "next/link";
import { AuthShell } from "@/components/ui/AuthShell";
import { isConfigured } from "@/lib/config";
import { channelsReady, emailConnected, whatsappConnected } from "@/lib/notify/otp";
import { ForgotForm } from "./ForgotForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Forgot password" };

export default async function ForgotPage() {
  if (!isConfigured()) redirect("/setup");
  await channelsReady();
  const can = whatsappConnected() || emailConnected();
  return (
    <AuthShell eyebrow="Evergreen Solar · Design Portal" title="Set a new password"
      sentence="We send a 6-digit code on WhatsApp (to the phone on your account) and by email. Codes never go by SMS."
      points={[{ value: "6", label: "digit code" }, { value: "10 min", label: "to use it" }, { value: "WhatsApp", label: "and email" }]}>
      <h1 className="mt-8 text-2xl font-bold tracking-tight text-ink">Forgot password</h1>
      <p className="mt-1 mb-6 text-sm text-muted">Enter the email of your team account.</p>
      {!can && (
        <p className="mb-6 rounded-xl bg-sun-50 px-3 py-2 text-sm text-sun-700" role="status">
          No WhatsApp or email service is connected yet, so a code can&apos;t be sent. Please ask an admin to reset your password (Team → Users).
        </p>
      )}
      <p className="mb-6 text-xs text-muted">Only the code sent to you works here. The master test code (111222) is never accepted for forgot password or sign-in.</p>
      <ForgotForm />
      <p className="mt-6 text-sm"><Link href="/login" className="text-brand-700">← Back to sign in</Link></p>
    </AuthShell>
  );
}
