// Connection diagram (pictorial wiring of the plant) as React SVG — same shapes as the PDF page.
import type { Diagram } from "@/lib/engineering/connection";

export function ConnectionView({ dia, className = "" }: { dia: Diagram; className?: string }) {
  return (
    <svg viewBox={`0 0 ${dia.w} ${dia.h}`} className={`drawing-paper ${className}`} fontFamily="Inter, Helvetica, Arial, sans-serif" role="img" aria-label="Connection diagram">
      {dia.shapes.map((s, i) => {
        switch (s.t) {
          case "rect": return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.r} fill={s.fill ?? "none"} stroke={s.stroke} strokeWidth={s.stroke ? s.sw : 0} />;
          case "circle": return <circle key={i} cx={s.cx} cy={s.cy} r={s.r} fill={s.fill ?? "none"} stroke={s.stroke} strokeWidth={s.stroke ? s.sw : 0} />;
          case "path": return <path key={i} d={s.d} fill={s.fill ?? "none"} stroke={s.stroke} strokeWidth={s.stroke ? s.sw : 0} strokeLinejoin="round" strokeLinecap="round" />;
          case "text": return <text key={i} x={s.x} y={s.y} fontSize={s.size} fontWeight={s.bold ? 700 : 400} fill={s.fill} textAnchor={s.anchor ?? "start"}>{s.text}</text>;
        }
      })}
    </svg>
  );
}
