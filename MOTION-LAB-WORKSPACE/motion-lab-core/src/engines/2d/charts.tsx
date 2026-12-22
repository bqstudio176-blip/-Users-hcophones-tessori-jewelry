import type { ReactNode } from 'react';
import { DrawPath } from './vector.js';

/**
 * Chart primitives. They take data and progress; they never invent values. Scenes
 * must cite where the data comes from in the storyboard.
 */
export const BarChart = ({ data, width, height, progress, color, highlight, gap = 0.35, label }: {
  data: { value: number; id: string }[]; width: number; height: number;
  /** Per-bar progress. */
  progress: (i: number) => number;
  color: string; highlight?: { id: string; color: string }; gap?: number;
  label?: (d: { value: number; id: string }, p: number) => ReactNode;
}) => {
  const max = Math.max(...data.map((d) => d.value));
  const step = width / data.length;
  return (
    <svg width={width} height={height} overflow="visible">
      {data.map((d, i) => {
        const p = progress(i);
        const h = (d.value / max) * height * p;
        return (
          <g key={d.id} transform={`translate(${i * step + (step * gap) / 2} ${height - h})`}>
            <rect width={step * (1 - gap)} height={h} fill={highlight?.id === d.id ? highlight.color : color} />
            {label?.(d, p)}
          </g>
        );
      })}
    </svg>
  );
};

export const LineChart = ({ data, width, height, progress, color, strokeWidth = 6 }: {
  data: number[]; width: number; height: number; progress: number; color: string; strokeWidth?: number;
}) => {
  const max = Math.max(...data);
  const min = Math.min(...data);
  const pts = data.map((v, i) => [(i / (data.length - 1)) * width, height - ((v - min) / (max - min || 1)) * height] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  return <svg width={width} height={height} overflow="visible"><DrawPath d={d} progress={progress} stroke={color} strokeWidth={strokeWidth} /></svg>;
};

/** Ring from 12 o'clock. `value` and `progress` are 0 to 1. */
export const Ring = ({ value, progress, radius, strokeWidth, color, track }: {
  value: number; progress: number; radius: number; strokeWidth: number; color: string; track: string;
}) => {
  const size = radius * 2 + strokeWidth;
  const c = 2 * Math.PI * radius;
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} fill="none" strokeWidth={strokeWidth}>
      <circle cx={size / 2} cy={size / 2} r={radius} stroke={track} />
      <circle cx={size / 2} cy={size / 2} r={radius} stroke={color} strokeDasharray={`${c * value * progress} ${c}`} />
    </svg>
  );
};
