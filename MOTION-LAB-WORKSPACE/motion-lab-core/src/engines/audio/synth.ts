import { rng } from '../../utilities/random.js';

export const SAMPLE_RATE = 48000;
/** Planar stereo. `hit` is the sample where the sound's impact sits, used for sync. */
export interface Clip { l: Float32Array; r: Float32Array; hit: number }

const TAU = Math.PI * 2;
const make = (seconds: number, hit = 0): Clip => {
  const n = Math.ceil(seconds * SAMPLE_RATE);
  return { l: new Float32Array(n), r: new Float32Array(n), hit: Math.round(hit * SAMPLE_RATE) };
};
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** State-variable filter. Stable under fast cutoff modulation. */
const svf = () => {
  let ic1 = 0;
  let ic2 = 0;
  return (x: number, freq: number, q: number) => {
    const g = Math.tan(Math.PI * Math.min(freq, SAMPLE_RATE * 0.45) / SAMPLE_RATE);
    const k = 1 / q;
    const a1 = 1 / (1 + g * (g + k));
    const v1 = a1 * (ic1 + g * (x - ic2));
    const v2 = ic2 + g * v1;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    return { low: v2, band: v1 * k, high: x - k * v1 - v2 };
  };
};
const pan = (c: Clip, i: number, v: number, p: number) => {
  const a = ((p + 1) * Math.PI) / 4;
  c.l[i]! += v * Math.cos(a);
  c.r[i]! += v * Math.sin(a);
};
const each = (c: Clip, f: (t: number, i: number) => void) => { for (let i = 0; i < c.l.length; i++) f(i / SAMPLE_RATE, i); };

/** Air moving past the listener: noise through a sweeping band, panned across. */
const air = (seed: number, len: number, lo: number, hi: number, q: number, peak: number): Clip => {
  const c = make(len, len * peak);
  const r = rng(seed);
  const f1 = svf();
  const f2 = svf();
  each(c, (t, i) => {
    const u = t / len;
    const env = u < peak ? (u / peak) ** 2.4 : (1 - (u - peak) / (1 - peak)) ** 2.8;
    const cut = lo * (hi / lo) ** env;
    const n = r() * 2 - 1;
    const v = f1(n, cut, q).band * 0.9 + f2(n, cut * 0.35, 0.8).low * 0.35;
    pan(c, i, v * env, (u - peak) * 0.9);
  });
  return c;
};

export const synth = {
  whoosh: (seed: number) => air(seed, 0.9, 180, 2600, 0.9, 0.55),
  swipe: (seed: number) => air(seed, 0.38, 700, 6200, 1.3, 0.5),
  pop: (seed: number) => {
    const c = make(0.16);
    const detune = 1 + (rng(seed)() - 0.5) * 0.12;
    let ph = 0;
    each(c, (t, i) => {
      ph += (TAU * detune * (240 + 520 * Math.exp(-t * 60))) / SAMPLE_RATE;
      pan(c, i, Math.sin(ph) * Math.exp(-t * 34) * clamp01(t * 1500) * 0.8, 0);
    });
    return c;
  },
  click: (seed: number) => {
    const c = make(0.07);
    const r = rng(seed);
    const f = svf();
    each(c, (t, i) => pan(c, i, (f(r() * 2 - 1, 2900, 3).band * Math.exp(-t * 170) + Math.sin(TAU * 1150 * t) * Math.exp(-t * 120) * 0.25) * 0.9, 0));
    return c;
  },
  tick: (seed: number) => {
    const c = make(0.05);
    const p = 3000 + rng(seed)() * 700;
    each(c, (t, i) => pan(c, i, Math.sin(TAU * p * t) * Math.exp(-t * 190) * clamp01(t * 4000) * 0.5, 0));
    return c;
  },
  impact: (seed: number) => {
    const c = make(1.5);
    const r = rng(seed);
    const f = svf();
    let ph = 0;
    each(c, (t, i) => {
      ph += (TAU * (41 + 78 * Math.exp(-t * 24))) / SAMPLE_RATE;
      const body = Math.sin(ph) * Math.exp(-t * 4.2);
      const thud = f(r() * 2 - 1, 180 + 1500 * Math.exp(-t * 55), 0.8).low * Math.exp(-t * 22);
      pan(c, i, Math.tanh((body * 1.1 + thud * 0.9) * 1.5) * 0.75 * clamp01(t * 900) * clamp01((1.5 - t) * 8), 0);
    });
    return c;
  },
  riser: (seed: number) => {
    const len = 1.5;
    const c = make(len, len);
    const r = rng(seed);
    const fl = svf();
    const fr = svf();
    let ph = 0;
    each(c, (t, i) => {
      const u = t / len;
      const env = u ** 2.6 * clamp01((1 - u) * 40);
      const cut = 260 * 16 ** u;
      ph += (TAU * 110 * 2 ** (u * 1.2)) / SAMPLE_RATE;
      const tone = (Math.sin(ph) + Math.sin(ph * 1.503) * 0.4) * 0.16;
      c.l[i] = (fl(r() * 2 - 1, cut, 1.6).band * 0.8 + tone) * env;
      c.r[i] = (fr(r() * 2 - 1, cut, 1.6).band * 0.8 + tone) * env;
    });
    return c;
  },
  type: (seed: number) => {
    const c = make(0.05);
    const r = rng(seed);
    const f = svf();
    const tone = 1700 + r() * 900;
    each(c, (t, i) => pan(c, i, f(r() * 2 - 1, tone, 2.2).band * Math.exp(-t * 210), (r() - 0.5) * 0.02));
    return c;
  },
  shutter: (seed: number) => {
    const c = make(0.24);
    const r = rng(seed);
    const f = svf();
    each(c, (t, i) => {
      const a = Math.exp(-t * 130);
      const b = t > 0.085 ? Math.exp(-(t - 0.085) * 95) : 0;
      pan(c, i, f(r() * 2 - 1, 1500 + a * 2400, 1.8).band * (a + b * 0.75), 0);
    });
    return c;
  },
} satisfies Record<string, (seed: number) => Clip>;

/** Room tone: low, wide, slowly breathing air. Not music: it has no pitch or pulse. */
export const ambience = (seconds: number, seed = 11): Clip => {
  const c = make(seconds);
  for (const ch of [c.l, c.r]) {
    const r = rng(seed + (ch === c.r ? 77 : 0));
    const lp = svf();
    const bp = svf();
    let brown = 0;
    for (let i = 0; i < ch.length; i++) {
      const t = i / SAMPLE_RATE;
      const w = r() * 2 - 1;
      brown = (brown + w * 0.02) / 1.02;
      const breath = 0.75 + 0.25 * Math.sin(TAU * t * 0.071 + (ch === c.r ? 1.1 : 0));
      ch[i] = lp(brown, 240, 0.7).low * 2.4 * breath + bp(w, 1300 + 500 * Math.sin(TAU * t * 0.043), 0.6).band * 0.018 * breath;
    }
  }
  return c;
};

/** Short algorithmic room that places dry synthesis in a space. */
export const room = (c: Clip, mix: number, decay = 0.72): Clip => {
  const tail = Math.round(SAMPLE_RATE * 0.9);
  const run = (x: Float32Array, spread: number) => {
    const y = new Float32Array(x.length + tail);
    for (const d of [1557, 1617, 1491, 1422]) {
      const buf = new Float32Array(d + spread);
      let k = 0;
      let lp = 0;
      for (let i = 0; i < y.length; i++) {
        const o = buf[k]!;
        lp = o * 0.62 + lp * 0.38;
        buf[k] = (x[i] ?? 0) + lp * decay;
        y[i]! += o * 0.25;
        k = (k + 1) % buf.length;
      }
    }
    for (const d of [225, 556]) {
      const buf = new Float32Array(d + spread);
      let k = 0;
      for (let i = 0; i < y.length; i++) {
        const b = buf[k]!;
        const v = y[i]!;
        buf[k] = v + b * 0.5;
        y[i] = b - v * 0.5;
        k = (k + 1) % buf.length;
      }
    }
    for (let i = 0; i < y.length; i++) y[i] = y[i]! * mix + (x[i] ?? 0);
    return y;
  };
  return { l: run(c.l, 0), r: run(c.r, 23), hit: c.hit };
};
