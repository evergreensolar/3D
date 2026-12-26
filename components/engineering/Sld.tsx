// Single line diagram as React SVG (same primitives as the PDF drawing).
import { SLD_COLORS, wireStyle, type Sld, type SldItem } from "@/lib/engineering/sld";

export function SldView({ sld, className = "" }: { sld: Sld; className?: string }) {
  return (
    <svg viewBox={`0 0 ${sld.w} ${sld.h}`} className={`drawing-paper ${className}`} fontFamily="Inter, Helvetica, Arial, sans-serif" role="img" aria-label="Single line diagram">
      {sld.items.map((it, i) => <Item key={i} it={it} />)}
    </svg>
  );
}

function Item({ it }: { it: SldItem }) {
  switch (it.type) {
    case "text":
      return <text x={it.x} y={it.y} fontSize={it.size ?? 11} fontWeight={it.bold ? 700 : 400} textAnchor={it.anchor ?? "start"} fill={it.color ?? "#0f1e45"}>{it.text}</text>;
    case "box": {
      const c = SLD_COLORS[it.tone];
      return (
        <g>
          <rect x={it.x} y={it.y} width={it.w} height={it.h} rx={10} fill={it.dashed ? `${c}08` : "#fff"} stroke={c} strokeWidth={1.5} strokeDasharray={it.dashed ? "6 5" : undefined} />
          <text x={it.x + 10} y={it.y + 19} fontSize={12} fontWeight={700} fill={c}>{it.title}</text>
          {it.lines.map((l, i) => <text key={i} x={it.x + 10} y={it.y + 36 + i * 14} fontSize={10.5} fill="#334155">{l}</text>)}
        </g>
      );
    }
    case "wire": {
      const st = wireStyle(it.kind), c = st.color;
      return (
        <g>
          <polyline points={it.pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={c} strokeWidth={st.width} strokeDasharray={st.dash ? st.dash.join(" ") : undefined} />
          {it.label && it.labelAt && <text x={it.labelAt[0]} y={it.labelAt[1]} fontSize={9.5} fill={c}>{it.label}</text>}
        </g>
      );
    }
    case "earth": {
      const c = SLD_COLORS.earth;
      return (
        <g>
          <g stroke={c} strokeWidth={2}>
            <line x1={it.x - 14} y1={it.y} x2={it.x + 14} y2={it.y} />
            <line x1={it.x - 9} y1={it.y + 5} x2={it.x + 9} y2={it.y + 5} />
            <line x1={it.x - 4} y1={it.y + 10} x2={it.x + 4} y2={it.y + 10} />
          </g>
          <text x={it.x} y={it.y + 26} fontSize={11} fontWeight={700} textAnchor="middle" fill={c}>{it.label}</text>
          <text x={it.x} y={it.y + 39} fontSize={9.5} textAnchor="middle" fill="#66728a">{it.sub}</text>
        </g>
      );
    }
    case "sym":
      return <Sym it={it} />;
  }
}

function Sym({ it }: { it: Extract<SldItem, { type: "sym" }> }) {
  const { x, y } = it;
  const label = it.label && it.kind !== "meter" && it.kind !== "rccb"
    ? <text x={it.vertical ? x + 14 : x} y={it.vertical ? y + 4 : y - 14} fontSize={9.5} textAnchor={it.vertical ? "start" : "middle"} fill="#334155">{it.label}</text>
    : null;
  let body: React.ReactNode = null;
  switch (it.kind) {
    case "fuse": body = <><rect x={x - 12} y={y - 5} width={24} height={10} fill="#fff" stroke={SLD_COLORS.dc} strokeWidth={1.5} /><line x1={x - 12} y1={y} x2={x + 12} y2={y} stroke={SLD_COLORS.dc} /></>; break;
    case "switch": body = <><circle cx={x - 15} cy={y} r={2.5} fill="#0f1e45" /><line x1={x - 15} y1={y} x2={x + 12} y2={y - 10} stroke="#0f1e45" strokeWidth={2} /><circle cx={x + 15} cy={y} r={2.5} fill="#0f1e45" /></>; break;
    case "mcb": case "rccb":
      body = <><rect x={x - 15} y={y - 9} width={30} height={18} rx={3} fill="#fff" stroke="#0f1e45" strokeWidth={1.5} /><text x={x} y={y + 4} fontSize={it.kind === "mcb" ? 9 : 8} textAnchor="middle" fontWeight={700} fill="#0f1e45">{it.dev ?? (it.kind === "mcb" ? "MCB" : "RCCB")}</text></>; break;
    case "spd": body = <><rect x={x - 8} y={y - 12} width={16} height={24} fill="#fff" stroke="#e11d48" strokeWidth={1.5} /><path d={`M${x + 3} ${y - 8} L${x - 3} ${y + 1} L${x + 3} ${y + 1} L${x - 3} ${y + 9}`} fill="none" stroke="#e11d48" strokeWidth={1.5} /></>; break;
    case "dcbreaker": body = <><rect x={x - 15} y={y - 9} width={30} height={18} rx={3} fill="#fff" stroke={SLD_COLORS.dc} strokeWidth={1.5} /><text x={x} y={y + 4} fontSize={8.5} textAnchor="middle" fontWeight={700} fill={SLD_COLORS.dc}>DC</text></>; break;
    case "changeover": body = <><circle cx={x - 15} cy={y} r={2.5} fill="#0f1e45" /><circle cx={x - 15} cy={y - 16} r={2.5} fill="#0f1e45" /><circle cx={x + 15} cy={y} r={2.5} fill="#0f1e45" /><line x1={x + 15} y1={y} x2={x - 12} y2={y - 3} stroke="#0f1e45" strokeWidth={2} /></>; break;
    case "meter": body = <><circle cx={x} cy={y} r={20} fill="#fff" stroke="#16a34a" strokeWidth={1.5} /><text x={x} y={y + 4} fontSize={10} textAnchor="middle" fontWeight={700} fill="#16a34a">kWh</text><text x={x} y={y + 36} fontSize={9.5} textAnchor="middle" fill="#334155">{it.label}</text></>; break;
  }
  return <g>{body}{label}</g>;
}
