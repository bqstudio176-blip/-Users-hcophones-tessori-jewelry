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
  /** A hard, light body falling flat on a studio floor: contact, body resonance, one bounce. */
  topple: (seed: number) => {
    const c = make(0.5);
    const r = rng(seed);
    const [f, g] = [svf(), svf()];
    const [m1, m2, p] = [310 + r() * 90, 820 + r() * 260, (r() - 0.5) * 0.3];
    const bounce = 0.07 + r() * 0.03;
    each(c, (t, i) => {
      const b = t > bounce ? Math.exp(-(t - bounce) * 90) * 0.35 : 0;
      const e = Math.exp(-t * 75) + b;
      const n = r() * 2 - 1;
      pan(c, i, (f(n, 1900, 1.1).band * e * 0.8 + g(n, 170, 0.9).low * Math.exp(-t * 26) * 1.3
        + Math.sin(TAU * m1 * t) * Math.exp(-t * 34) * 0.3 + Math.sin(TAU * m2 * t) * Math.exp(-t * 60) * 0.18) * clamp01(t * 3000) * 0.8, p);
    });
    return c;
  },
  /** Loose hardware shaking against its stand. */
  rattle: (seed: number) => {
    const c = make(1.6, 1.5);
    const r = rng(seed);
    const f = svf();
    let next = 0;
    let e = 0;
    let tone = 2400;
    each(c, (t, i) => {
      const u = t / 1.6;
      if (t >= next) { e = 0.35 + r() * 0.65; tone = 1900 + r() * 1800; next = t + 0.035 + r() * 0.045; }
      e *= 0.9988;
      pan(c, i, f(r() * 2 - 1, tone, 4).band * e * u ** 1.4 * clamp01((1.6 - t) * 14) * 0.7, Math.sin(t * 9) * 0.15);
    });
    return c;
  },
  /** Struck metal: inharmonic partials that ring and beat. */
  ring: (seed: number) => {
    const c = make(3.2);
    const r = rng(seed);
    const parts = [1, 2.004, 2.76, 4.07, 5.4, 6.93].map((k, n) => ({ w: TAU * 392 * k * (1 + (r() - 0.5) * 0.002), a: 0.5 / (1 + n * 0.8), d: 1.1 + n * 0.9, s: (r() - 0.5) * 0.9 }));
    each(c, (t, i) => { for (const q of parts) pan(c, i, Math.sin(q.w * t) * q.a * Math.exp(-q.d * t) * clamp01(t * 260) * clamp01((3.2 - t) * 3) * 0.4, q.s); });
    return c;
  },
  /** Focus motor: a small geared hum that starts, travels and stops. */
  servo: (seed: number) => {
    const c = make(0.8, 0.06);
    const r = rng(seed);
    const f = svf();
    let ph = 0;
    each(c, (t, i) => {
      const e = clamp01(t * 24) * clamp01((0.8 - t) * 16);
      ph += (TAU * (165 + 60 * Math.sin(Math.PI * clamp01(t / 0.8)))) / SAMPLE_RATE;
      pan(c, i, (Math.sin(ph) * 0.12 + Math.sin(ph * 7.02) * 0.07 + f(r() * 2 - 1, 2600, 2).band * 0.12) * e, 0);
    });
    return c;
  },
  /** Thin metal blades sliding shut, then a stop. */
  blades: (seed: number) => {
    const len = 0.62;
    const c = make(len, 0.5);
    const r = rng(seed);
    const [f, g] = [svf(), svf()];
    each(c, (t, i) => {
      const n = r() * 2 - 1;
      const slide = clamp01(t * 8) * clamp01((0.5 - t) * 30) * (0.35 + 0.65 * (t / 0.5));
      const stop = t > 0.5 ? Math.exp(-(t - 0.5) * 110) : 0;
      pan(c, i, f(n, 3400 + 2600 * t, 2.4).band * slide * 0.4 * (0.8 + 0.2 * Math.sin(TAU * 58 * t)) + g(n, 1500, 1.4).band * stop * 1.4, 0);
    });
    return c;
  },
  /** A studio lamp: the switch, the capacitor and the filament settling. */
  lamp: (seed: number) => {
    const c = make(1.8);
    const r = rng(seed);
    const f = svf();
    each(c, (t, i) => {
      const click = f(r() * 2 - 1, 1500, 1.6).band * (Math.exp(-t * 140) + (t > 0.03 ? 0.6 * Math.exp(-(t - 0.03) * 160) : 0));
      const thump = Math.sin(TAU * 62 * t) * Math.exp(-t * 14) * 0.7;
      const hum = (Math.sin(TAU * 120 * t) + 0.4 * Math.sin(TAU * 240 * t)) * 0.07 * clamp01(t * 20) * Math.exp(-t * 2.2);
      pan(c, i, (click * 0.9 + thump + hum) * clamp01((1.8 - t) * 4), 0);
    });
    return c;
  },
  /** Fingertip meeting glass. */
  touch: (seed: number) => {
    const c = make(0.3);
    const r = rng(seed);
    const f = svf();
    each(c, (t, i) => pan(c, i, (f(r() * 2 - 1, 420, 1.2).low * Math.exp(-t * 60) * 1.4 + Math.sin(TAU * 1380 * t) * Math.exp(-t * 42) * 0.06) * clamp01(t * 900), 0));
    return c;
  },
  /** One heartbeat, felt more than heard. */
  heart: (_seed: number) => {
    const c = make(0.7);
    const beat = (t: number, a: number) => (t < 0 ? 0 : Math.sin(TAU * (52 * t + 1.1 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 15) * clamp01(t * 180) * a);
    each(c, (t, i) => pan(c, i, beat(t, 1) + beat(t - 0.24, 0.7), 0));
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
