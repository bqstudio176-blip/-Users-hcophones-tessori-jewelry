"use client";

import { useRef, useState } from "react";

export interface ChartPoint {
  label: string; // x label shown in tooltip / axis
  value: number | null;
}

interface Series {
  name: string;
  points: ChartPoint[];
  tone: "accent" | "reference";
}

const W = 640;
const H = 200;
const PAD = { l: 48, r: 12, t: 12, b: 28 };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / p) * p;
}

/**
 * Single-axis line chart (one or two series sharing the same unit), with a
 * crosshair tooltip and a data table. Gaps where Meta returned no value.
 */
export function LineChart({ series, format = (v) => v.toLocaleString(), caption }: { series: Series[]; format?: (v: number) => string; caption: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const n = Math.max(...series.map((s) => s.points.length), 0);
  const all = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v !== null);
  if (n === 0 || all.length === 0) return <p className="text-sm text-fg-muted">No data yet for this period.</p>;
  const max = niceMax(Math.max(...all));
  const x = (i: number) => PAD.l + (n === 1 ? (W - PAD.l - PAD.r) / 2 : (i * (W - PAD.l - PAD.r)) / (n - 1));
  const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
  const path = (pts: ChartPoint[]) => {
    let d = "";
    pts.forEach((p, i) => {
      if (p.value === null) return;
      d += `${d && pts[i - 1]?.value !== null && i > 0 ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
    });
    return d;
  };
  const labels = series[0]!.points.map((p) => p.label);
  const ticks = [0, 0.5, 1].map((f) => max * f);
  const onMove = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <figure className="relative">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full touch-none" role="img" aria-label={caption} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth={1} />
            <text x={PAD.l - 6} y={y(t) + 4} textAnchor="end" className="fill-fg-subtle text-[10px]">{format(t)}</text>
          </g>
        ))}
        {[0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i).map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="fill-fg-subtle text-[10px]">{labels[i]}</text>
        ))}
        {series.map((s) => (
          <path key={s.name} d={path(s.points)} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.tone === "reference" ? "5 4" : undefined} className={s.tone === "accent" ? "stroke-accent" : "stroke-fg-subtle"} />
        ))}
        {series.map((s) => s.points.map((p, i) => (p.value !== null && (n <= 12 || hover === i) ? <circle key={`${s.name}${i}`} cx={x(i)} cy={y(p.value)} r={hover === i ? 4 : 2.5} className={s.tone === "accent" ? "fill-accent stroke-surface" : "fill-fg-subtle stroke-surface"} strokeWidth={2} /> : null)))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} className="stroke-fg-subtle" strokeWidth={1} />}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute top-0 rounded-md border border-line bg-surface px-2 py-1 text-xs shadow-sm" style={{ left: `${Math.min(80, (x(hover) / W) * 100)}%` }}>
          <p className="font-medium text-fg">{labels[hover]}</p>
          {series.map((s) => <p key={s.name} className="text-fg-muted">{s.name}: <span className="tabular-nums text-fg">{s.points[hover]?.value === null || s.points[hover] === undefined ? "not available" : format(s.points[hover]!.value!)}</span></p>)}
        </div>
      )}
      {series.length > 1 && (
        <figcaption className="mt-1 flex gap-4 text-xs text-fg-muted">
          {series.map((s) => <span key={s.name} className="flex items-center gap-1"><svg width="18" height="6" aria-hidden><line x1="0" x2="18" y1="3" y2="3" strokeWidth="2" strokeDasharray={s.tone === "reference" ? "5 4" : undefined} className={s.tone === "accent" ? "stroke-accent" : "stroke-fg-subtle"} /></svg>{s.name}</span>)}
        </figcaption>
      )}
      <details className="mt-1 text-xs text-fg-muted">
        <summary className="cursor-pointer">Show data table</summary>
        <table className="mt-1 w-full text-left">
          <thead><tr><th className="py-1 pr-2">Point</th>{series.map((s) => <th key={s.name} className="pr-2 text-right">{s.name}</th>)}</tr></thead>
          <tbody>{labels.map((l, i) => <tr key={i} className="border-t border-line"><td className="py-1 pr-2">{l}</td>{series.map((s) => <td key={s.name} className="pr-2 text-right tabular-nums">{s.points[i]?.value === null || s.points[i] === undefined ? "—" : format(s.points[i]!.value!)}</td>)}</tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}
