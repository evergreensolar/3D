import { AuthShell } from "@/components/ui/AuthShell";
import { redirect } from "next/navigation";
import { isConfigured } from "@/lib/config";
import { LoginForm } from "./LoginForm";
import { passwordAdminsOnly } from "@/lib/erp/sso";

export const dynamic = "force-dynamic";

export const metadata = { title: "Team sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  if (!isConfigured()) redirect("/setup");
  const { next, reset } = await searchParams;
  return (
    <AuthShell eyebrow="Evergreen Solar · Design Portal" title="Design rooftops customers say yes to"
      sentence="3D designs with real sun and shadows, a PDF report, and approval on video — all from one link."
      points={[{ value: "3D", label: "with real sun" }, { value: "1 link", label: "for the customer" }, { value: "OTP", label: "video approval" }]}>
      <h1 className="mt-8 text-2xl font-bold tracking-tight text-ink">Team sign in</h1>
      <p className="mt-1 mb-6 text-sm text-muted">For Evergreen Solar staff. Customers open the link sent to them.</p>
      {(await passwordAdminsOnly()) && (
        <p className="-mt-3 mb-6 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-700">
          Sales and design team: open the portal from <b>PVERP</b> (click a quotation there) — no password needed. This form is for admins.
        </p>
      )}
      {reset === "1" && <p className="-mt-3 mb-6 rounded-xl bg-green-50 px-3 py-2 text-sm text-green-800" role="status">Your new password is set. Sign in with it now.</p>}
      <LoginForm next={next} />
    </AuthShell>
  );
}
