import { useLayoutEffect, useMemo, useRef } from 'react';
import { useClock } from '../motion/animate.js';
import { noise2, rng } from '../../utilities/random.js';

export interface ParticleFieldProps {
  count: number;
  seed: number;
  color: string;
  /** Emission window in scene seconds. Use a zero-length window for a burst. */
  emit: [from: number, to: number];
  life: [min: number, max: number];
  size: [min: number, max: number];
  /** Origin sampler in px, from two uniform randoms. */
  origin: (a: number, b: number) => [x: number, y: number];
  /** Direction in degrees (0 = right, -90 = up), spread and speed in px/s. */
  direction: number;
  spread: number;
  speed: [min: number, max: number];
  gravity?: number;
  /** Air resistance per second. */
  drag?: number;
  turbulence?: number;
  /** Draw as streaks aligned to velocity. */
  streak?: number;
}

/**
 * Closed-form particles: the position is a function of time, not of the previous
 * frame, so any frame can be rendered alone and in any order.
 */
export const ParticleField = (p: ParticleFieldProps) => {
  const { t, width, height } = useClock();
  const ref = useRef<HTMLCanvasElement>(null);
  const particles = useMemo(() => {
    const r = rng(p.seed);
    const between = ([a, b]: [number, number]) => a + (b - a) * r();
    return Array.from({ length: p.count }, () => {
      const angle = ((p.direction + (r() - 0.5) * p.spread) * Math.PI) / 180;
      const speed = between(p.speed);
      return {
        born: between(p.emit), life: between(p.life), size: between(p.size),
        o: p.origin(r(), r()), vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, n: r() * 1000,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.seed, p.count]);
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = ctx.strokeStyle = p.color;
    ctx.lineCap = 'round';
    const drag = p.drag ?? 0;
    for (const q of particles) {
      const age = t - q.born;
      if (age < 0 || age > q.life) continue;
      const travel = drag ? (1 - Math.exp(-drag * age)) / drag : age;
      const turb = p.turbulence ?? 0;
      const x = q.o[0] + q.vx * travel + noise2(age * 0.8, q.n, p.seed) * turb * Math.min(1, age);
      const y = q.o[1] + q.vy * travel + 0.5 * (p.gravity ?? 0) * age * age + noise2(q.n, age * 0.8, p.seed) * turb * Math.min(1, age);
      const k = age / q.life;
      ctx.globalAlpha = Math.min(1, k * 8) * (1 - k) ** 1.5;
      if (p.streak) {
        const decay = Math.exp(-drag * age);
        ctx.lineWidth = q.size;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - q.vx * decay * p.streak, y - (q.vy * decay + (p.gravity ?? 0) * age) * p.streak);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, q.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
  return <canvas ref={ref} width={width} height={height} style={{ position: 'absolute', inset: 0 }} />;
};
