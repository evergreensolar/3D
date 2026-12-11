// Landing page of a PVERP sign-in link. The ticket is posted (not used on GET) so link previews and scanners
// cannot use it up; the form submits itself. No referrer leaves this page.
import { AuthShell } from "@/components/ui/AuthShell";
import { AutoSubmit } from "./AutoSubmit";

export const dynamic = "force-dynamic";
export const metadata = { title: "Signing in…", referrer: "no-referrer" as const, robots: { index: false, follow: false } };

export default async function SsoPage({ params }: { params: Promise<{ ticket: string }> }) {
  const { ticket } = await params;
  const expired = ticket === "expired" || !/^[A-Za-z0-9_-]{30,60}$/.test(ticket);
  return (
    <AuthShell eyebrow="Evergreen Solar · Design Portal" title="Opening from PVERP" sentence="You are signed in with your PVERP account — no password needed." points={[]}>
      {expired ? (
        <div className="mt-8 space-y-3">
          <h1 className="text-2xl font-bold tracking-tight text-ink">This sign-in link has expired</h1>
          <p className="text-sm text-muted">Links from PVERP work once, for one minute. Go back to PVERP and click the quotation again.</p>
          <p className="text-xs text-muted">লিঙ্কটির মেয়াদ শেষ। PVERP-এ ফিরে গিয়ে আবার কোটেশনে ক্লিক করুন।</p>
        </div>
      ) : (
        <div className="mt-8">
          <h1 className="text-2xl font-bold tracking-tight text-ink">Signing you in…</h1>
          <AutoSubmit ticket={ticket} />
        </div>
      )}
    </AuthShell>
  );
}
