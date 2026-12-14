import { redirect } from "next/navigation";
import Link from "next/link";
import { AuthShell } from "@/components/ui/AuthShell";
import { isConfigured } from "@/lib/config";
import { teamSession } from "@/lib/auth/session";
import { daysUntilExpiry, passwordAgeDays, PASSWORD_CHANGE_DAYS, PASSWORD_EXPIRE_DAYS } from "@/lib/auth/password-age";
import { ChangePasswordForm } from "./ChangePasswordForm";
import { logout } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Change password" };

export default async function ChangePasswordPage() {
  if (!isConfigured()) redirect("/setup");
  const s = await teamSession();
  if (!s) redirect("/login");
  const u = s.user;
  const due = s.password === "CHANGE";
  const age = Math.floor(passwordAgeDays(u));
  const left = daysUntilExpiry(u);
  return (
    <AuthShell eyebrow="Evergreen Solar · Design Portal" title="A fresh password every week"
      sentence={`Passwords used on this sign-in page change every ${PASSWORD_CHANGE_DAYS} days. After ${PASSWORD_EXPIRE_DAYS} days an old password stops working. Opening the portal from PVERP needs no password.`}
      points={[{ value: `${PASSWORD_CHANGE_DAYS} d`, label: "change" }, { value: `${PASSWORD_EXPIRE_DAYS} d`, label: "stops working" }, { value: "PVERP", label: "no password" }]}>
      <h1 className="mt-8 text-2xl font-bold tracking-tight text-ink">Change your password</h1>
      {due ? (
        <p className="mt-2 mb-6 rounded-xl bg-sun-50 px-3 py-2 text-sm text-sun-700" role="status">
          {u.mustChangePassword
            ? "An admin set this password for you. Please choose your own before you go on."
            : left > 0
              ? `Your password is ${age} days old. Please change it now — it stops working in ${left} day${left === 1 ? "" : "s"}.`
              : "Your password is more than 10 days old. Please change it now."}
        </p>
      ) : (
        <p className="mt-1 mb-6 text-sm text-muted">Hi {u.name}. Your password is {age} day{age === 1 ? "" : "s"} old.</p>
      )}
      <ChangePasswordForm email={u.email} />
      <div className="mt-6 flex items-center justify-between text-sm">
        {!due ? <Link href="/team" className="text-brand-700">← Back to the portal</Link> : <span />}
        <form action={logout}><button className="text-muted underline">Sign out</button></form>
      </div>
    </AuthShell>
  );
}
