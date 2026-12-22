import type { ReactNode } from 'react';
import { AbsoluteFill } from 'remotion';
import { DirectionalBlur } from '../engines/compositing/layers.js';
import { curves } from '../engines/motion/easing.js';
import { lerp } from '../engines/motion/animate.js';

export interface TransitionProps {
  /** 0 to 1 across the overlap. */
  p: number;
  role: 'in' | 'out';
  width: number;
  height: number;
  params: Record<string, string | number>;
  children: ReactNode;
}
export type Transition = (props: TransitionProps) => ReactNode;

const num = (v: string | number | undefined, d: number) => (v === undefined ? d : Number(v));
const Fill = AbsoluteFill;
/** Hard clip while running, no clip at rest, so nothing is cropped outside the transition. */
const clip = (value: string) => ({ clipPath: value });

/** Camera whip. params: angle (0 = left, 90 = up). */
const whip: Transition = ({ p, role, width, height, params, children }) => {
  const e = curves.glide(p);
  const a = (num(params.angle, 0) * Math.PI) / 180;
  const k = role === 'out' ? -e : 1 - e;
  const speed = Math.sin(Math.PI * p);
  return (
    <DirectionalBlur x={Math.abs(Math.cos(a)) * speed * 60} y={Math.abs(Math.sin(a)) * speed * 60}
      style={{ transform: `translate(${k * Math.cos(a) * width}px, ${k * Math.sin(a) * height}px)` }}>{children}</DirectionalBlur>
  );
};

/** Straight edge crossing the frame at an angle; the outgoing plate drifts behind it. params: angle, drift. */
const wipe: Transition = ({ p, role, width, height, params, children }) => {
  const e = curves.glide(p);
  const a = (num(params.angle, 90) * Math.PI) / 180;
  const [dx, dy] = [Math.cos(a), Math.sin(a)];
  if (role === 'out') {
    const d = num(params.drift, 0.08) * e;
    return <Fill style={{ transform: `translate(${-dx * d * width}px, ${-dy * d * height}px)` }}>{children}</Fill>;
  }
  const reach = (Math.abs(dx) * width + Math.abs(dy) * height) / 2;
  const big = width + height;
  const edge = lerp(reach, -reach, e);
  const pt = (n: number, s: number) => `${width / 2 + dx * n - dy * s}px ${height / 2 + dy * n + dx * s}px`;
  return <Fill style={clip(`polygon(${pt(edge, -big)}, ${pt(edge, big)}, ${pt(edge + big * 2, big)}, ${pt(edge + big * 2, -big)})`)}>{children}</Fill>;
};

/** Circle opening from a point of interest. params: x, y (0 to 1). */
const iris: Transition = ({ p, role, width, height, params, children }) => {
  const cx = num(params.x, 0.5) * width;
  const cy = num(params.y, 0.5) * height;
  if (role === 'out') return <Fill style={{ transform: `scale(${1 + curves.glide(p) * 0.12})`, transformOrigin: `${cx}px ${cy}px` }}>{children}</Fill>;
  const max = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));
  return <Fill style={clip(`circle(${curves.glide(p) * max}px at ${cx}px ${cy}px)`)}>{children}</Fill>;
};

/** Slats opening in sequence. params: count, axis ("x" | "y"). */
const slats: Transition = ({ p, role, width, height, params, children }) => {
  if (role === 'out') return <Fill>{children}</Fill>;
  const n = num(params.count, 7);
  const vertical = params.axis !== 'y';
  const size = (vertical ? width : height) / n;
  let d = '';
  for (let i = 0; i < n; i++) {
    const local = Math.min(1, Math.max(0, (p * (1 + 0.6) - (i / n) * 0.6)));
    const w = curves.glide(local) * (size + 1);
    d += vertical ? `M${i * size} 0h${w}v${height}h${-w}Z` : `M0 ${i * size}h${width}v${w}h${-width}Z`;
  }
  return <Fill style={clip(`path("${d}")`)}>{children}</Fill>;
};

/** Move through the outgoing plate into the next one. params: x, y (0 to 1) focus. */
const push: Transition = ({ p, role, width, height, params, children }) => {
  const e = curves.glide(p);
  const origin = `${num(params.x, 0.5) * width}px ${num(params.y, 0.5) * height}px`;
  return role === 'out'
    ? <Fill style={{ transformOrigin: origin, transform: `scale(${1 + e * 1.6})`, filter: `blur(${e * 14}px)`, opacity: 1 - curves.glide(Math.max(0, p * 1.6 - 0.6)) }}>{children}</Fill>
    : <Fill style={{ transformOrigin: origin, transform: `scale(${lerp(0.82, 1, e)})`, filter: `blur(${(1 - e) * 10}px)` }}>{children}</Fill>;
};

const dissolve: Transition = ({ p, role, children }) => <Fill style={role === 'in' ? { opacity: p } : undefined}>{children}</Fill>;

/** `under`: the outgoing scene must sit on top (it reveals what is behind it). */
export const coreTransitions: Record<string, { render: Transition; under?: boolean }> = {
  whip: { render: whip }, wipe: { render: wipe }, iris: { render: iris },
  slats: { render: slats }, push: { render: push, under: true }, dissolve: { render: dissolve },
};
