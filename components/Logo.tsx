// The company logo (Evergreen Solar: the sun and the bulb above "everGreen", "Lets shine your dream with solar").
// Files in public/brand: the full logo (evergreen-logo*.png) and the sun-and-bulb mark (evergreen-mark*.png).
/* eslint-disable @next/next/no-img-element */

export function LogoMark({ className = "h-9 w-9" }: { className?: string }) {
  return <img src="/brand/evergreen-mark-64.png" alt="" aria-hidden className={`${className} object-contain`} width={64} height={64} />;
}

/** The full logo; `subtitle` names the part of the software (Design Portal, Site surveys …). */
export function Logo({ className = "", subtitle, size = "md" }: { className?: string; subtitle?: string; size?: "sm" | "md" | "lg" }) {
  const h = size === "lg" ? "h-16" : size === "sm" ? "h-9" : "h-11";
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <img src="/brand/evergreen-logo-sm.png" alt="Evergreen Solar" className={`brand-logo ${h} w-auto`} width={280} height={214} />
      {subtitle && <span className="border-l border-slate-200 pl-2.5 text-[11px] leading-tight font-semibold text-muted">{subtitle}</span>}
    </span>
  );
}
