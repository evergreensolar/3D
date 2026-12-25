// Sign-in style pages: a glowing navy hero beside a white form card (stacks on phones).
import { Logo } from "@/components/Logo";

export function AuthShell({ eyebrow, title, sentence, points, children }: {
  eyebrow: string; title: string; sentence: string; points?: { value: string; label: string }[]; children: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4 sm:p-6">
      <div className="grid grid-cols-1 w-full max-w-5xl gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <section className="hero-navy reveal relative hidden overflow-hidden rounded-[28px] p-10 text-white lg:block" style={{ ["--i" as string]: 0 }}>
          <div aria-hidden className="breathe absolute -top-24 -right-24 h-72 w-72 rounded-full bg-[radial-gradient(circle,#ffd35c_0%,rgba(255,211,92,0)_65%)]" />
          <p className="eyebrow text-white/60">{eyebrow}</p>
          <h2 className="mt-3 max-w-sm text-4xl leading-[1.1] font-bold tracking-tight">{title}</h2>
          <p className="mt-3 max-w-sm text-[15px] text-white/70">{sentence}</p>
          {points && (
            <div className="mt-12 grid grid-cols-3 gap-4">
              {points.map((p) => <div key={p.label}><div className="num text-3xl font-bold text-sun-300">{p.value}</div><div className="mt-1 text-xs text-white/60">{p.label}</div></div>)}
            </div>
          )}
        </section>
        <section className="card reveal p-6 sm:p-8" style={{ ["--i" as string]: 1 }}>
          <Logo subtitle="Design Portal" />
          {children}
        </section>
      </div>
    </main>
  );
}
