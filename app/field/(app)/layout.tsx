import { requireFieldUser } from "@/lib/auth/field";
import { Logo } from "@/components/Logo";

export const dynamic = "force-dynamic";

export default async function FieldLayout({ children }: { children: React.ReactNode }) {
  const user = await requireFieldUser();
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200/70 bg-white/90 px-4 py-2.5 backdrop-blur">
        <a href="/field"><Logo subtitle="Site surveys" /></a>
        <form action="/api/field/logout" method="post" className="flex items-center gap-2">
          <span className="hidden text-xs text-muted sm:inline">{user.name}</span>
          <button className="btn-ghost px-2 py-1 text-xs">Sign out</button>
        </form>
      </header>
      <main className="mx-auto max-w-2xl px-4 pt-4 pb-16">{children}</main>
    </div>
  );
}
