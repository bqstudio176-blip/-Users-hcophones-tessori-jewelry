import type { CSSProperties, ReactNode, SVGProps } from 'react';
import { evolvePath } from '@remotion/paths';
import * as flubber from 'flubber';
import { noise2 } from '../../utilities/random.js';

/** Stroke that draws itself. progress 0 to 1; `from` trims the start for travelling strokes. */
export const DrawPath = ({ d, progress, from = 0, ...rest }: { d: string; progress: number; from?: number } & Omit<SVGProps<SVGPathElement>, 'd' | 'from'>) => {
  const span = Math.max(0, progress - from);
  if (span <= 0) return null;
  const { strokeDasharray, strokeDashoffset } = evolvePath(span, d);
  const len = parseFloat(String(strokeDasharray).split(' ')[0]!);
  return <path d={d} fill="none" strokeLinecap="round" strokeLinejoin="round" {...rest}
    strokeDasharray={strokeDasharray} strokeDashoffset={strokeDashoffset - from * len} />;
};

const morphs = new Map<string, (t: number) => string>();
/** Shape-to-shape morph between two closed paths. */
export const morphPath = (a: string, b: string, t: number) => {
  const key = `${a}|${b}`;
  let f = morphs.get(key);
  if (!f) morphs.set(key, (f = flubber.interpolate(a, b, { maxSegmentLength: 4 })));
  return t <= 0 ? a : t >= 1 ? b : f(t);
};

/**
 * Closed contour on a superellipse: `power` 2 is an ellipse, 8 or more reads as a rounded
 * rectangle. `warp` displaces it with noise that is continuous between nested
 * contours, which gives fingerprint, wood-grain or topographic lines.
 */
export const contourPath = (o: { rx: number; ry: number; power?: number; warp?: number; frequency?: number; seed?: number; steps?: number }) => {
  const { rx, ry, power = 2, warp = 0, frequency = 0.006, seed = 1, steps = 160 } = o;
  let d = '';
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    let x = Math.sign(c) * Math.abs(c) ** (2 / power) * rx;
    let y = Math.sign(s) * Math.abs(s) ** (2 / power) * ry;
    if (warp) {
      const nx = noise2(x * frequency + 7, y * frequency, seed) * warp;
      const ny = noise2(x * frequency, y * frequency + 13, seed + 1) * warp;
      x += nx;
      y += ny;
    }
    d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${d}Z`;
};

/** Regular dot field. `reveal` maps normalised position to 0..1 dot scale. */
export const DotField = ({ width, height, gap, radius, color, reveal = () => 1 }: {
  width: number; height: number; gap: number; radius: number; color: string; reveal?: (x: number, y: number) => number;
}) => {
  const dots: ReactNode[] = [];
  for (let y = gap / 2; y < height; y += gap) for (let x = gap / 2; x < width; x += gap) {
    const r = radius * reveal(x / width, y / height);
    if (r > 0.05) dots.push(<circle key={`${x}-${y}`} cx={x} cy={y} r={r} />);
  }
  return <svg width={width} height={height} style={{ position: 'absolute', inset: 0 }} fill={color}>{dots}</svg>;
};

/** Rotating joint for articulated 2D characters and mechanisms. Nest joints to build a rig. */
export const Joint = ({ x, y, rotate = 0, scale = 1, children }: { x: number; y: number; rotate?: number; scale?: number; children: ReactNode }) => (
  <g transform={`translate(${x} ${y}) rotate(${rotate}) scale(${scale})`}>{children}</g>
);

/** Clip children to an SVG path in pixel space. */
export const PathMask = ({ d, children, style }: { d: string; children: ReactNode; style?: CSSProperties }) => (
  <div style={{ position: 'absolute', inset: 0, clipPath: `path("${d}")`, ...style }}>{children}</div>
);
