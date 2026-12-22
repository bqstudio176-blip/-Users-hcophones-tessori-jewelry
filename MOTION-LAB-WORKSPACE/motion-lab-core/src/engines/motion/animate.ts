import { useCurrentFrame, useVideoConfig } from 'remotion';
import { curves, type Ease } from './easing.js';

export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export interface Tween {
  /** Start, in seconds from the beginning of the scene. */
  at?: number;
  /** Duration in seconds. */
  dur: number;
  from?: number;
  to?: number;
  ease?: Ease;
}

export const tween = (seconds: number, { at = 0, dur, from = 0, to = 1, ease = curves.settle }: Tween) =>
  lerp(from, to, ease(clamp(dur <= 0 ? (seconds >= at ? 1 : 0) : (seconds - at) / dur)));

export type Key = readonly [time: number, value: number, ease?: Ease];

/** Keyframe track. Each key's ease shapes the segment that arrives at it. */
export const track = (seconds: number, keys: readonly Key[]): number => {
  const first = keys[0];
  if (!first) throw new Error('track() needs at least one key');
  if (seconds <= first[0]) return first[1];
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    if (b[0] <= a[0]) throw new Error(`track() keys must be in increasing time order (key ${i})`);
    if (seconds <= b[0]) return lerp(a[1], b[1], (b[2] ?? curves.glide)((seconds - a[0]) / (b[0] - a[0])));
  }
  return keys[keys.length - 1]![1];
};

/** Scene-local clock with helpers bound to the current frame. */
export const useClock = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const t = frame / fps;
  return {
    frame, fps, t, width, height,
    duration: durationInFrames / fps,
    tween: (spec: Tween) => tween(t, spec),
    track: (keys: readonly Key[]) => track(t, keys),
  };
};
