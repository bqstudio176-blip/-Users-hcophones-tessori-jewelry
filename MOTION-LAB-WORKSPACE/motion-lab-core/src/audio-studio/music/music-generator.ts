import { SAMPLE_RATE, room } from '../../engines/audio/synth.js';
import { rng } from '../../utilities/random.js';
import { equalize } from '../mixing/equalization.js';
import { encodeWav, newBus, type Bus } from '../mixing/wav.js';
import type { AudioProvider, MusicRequest } from '../providers/provider-interface.js';
import { ARRANGEMENTS, PROGRESSIONS } from './music-profiles.js';

const TAU = Math.PI * 2;
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);

type Voice = (b: Bus, at: number, midi: number, seconds: number, level: number, pan: number, r: () => number) => void;
const write = (b: Bus, at: number, n: number, pan: number, f: (t: number, i: number) => number) => {
  const s = Math.round(at * SAMPLE_RATE);
  const a = ((pan + 1) * Math.PI) / 4;
  const [gl, gr] = [Math.cos(a), Math.sin(a)];
  for (let i = Math.max(0, -s); i < n && s + i < b.l.length; i++) { const v = f(i / SAMPLE_RATE, i); b.l[s + i]! += v * gl; b.r[s + i]! += v * gr; }
};

/** Felt piano: inharmonic partials that decay faster the higher they are, soft hammer, slight per-note variation. */
const keys: Voice = (b, at, midi, seconds, level, pan, r) => {
  const f = hz(midi) * (1 + (r() - 0.5) * 0.0012);
  const len = Math.min(5, seconds + 2.2);
  const B = 0.00035;
  const parts = Array.from({ length: 9 }, (_, k) => { const n = k + 1; return { w: TAU * f * n * Math.sqrt(1 + B * n * n), a: (1 / n ** 1.7) * (0.75 + r() * 0.5) * Math.exp(-n * level * -0.05), d: (0.55 + n * 0.42) * (f / 262) ** 0.45, p: r() * TAU }; });
  const release = seconds + 0.3;
  let lp = 0;
  write(b, at, len * SAMPLE_RATE, pan, (t) => {
    let v = 0;
    for (const p of parts) v += Math.sin(p.w * t + p.p) * p.a * Math.exp(-p.d * t);
    lp += ((r() * 2 - 1) - lp) * 0.08;
    const damp = t > release ? Math.exp(-(t - release) * 5) : 1;
    return (v * Math.min(1, t * 220) + lp * 0.35 * Math.exp(-t * 60)) * level * 0.32 * damp;
  });
};
/** Bowed ensemble: five slow, drifting, detuned voices per note. */
const pad: Voice = (b, at, midi, seconds, level, pan, r) => {
  const len = seconds + 1.6;
  for (let k = 0; k < 5; k++) {
    const f = hz(midi) * 2 ** (((k - 2) * 5 + r() * 3) / 1200);
    const [p, vib, vp] = [r() * TAU, 4.6 + r() * 0.8, r() * TAU];
    let ph = p;
    write(b, at, len * SAMPLE_RATE, Math.max(-1, Math.min(1, pan + (k - 2) * 0.35)), (t) => {
      ph += (TAU * f * (1 + 0.0022 * Math.sin(TAU * vib * t + vp) * Math.min(1, t))) / SAMPLE_RATE;
      const env = Math.min(1, t / 1.1) ** 1.5 * Math.min(1, Math.max(0, len - t) / 1.6) ** 1.5;
      return (Math.sin(ph) + 0.36 * Math.sin(2 * ph) + 0.18 * Math.sin(3 * ph) + 0.08 * Math.sin(4 * ph)) * env * level * 0.05;
    });
  }
};
/** Nylon string (Karplus-Strong with fractional tuning). */
const pluck: Voice = (b, at, midi, seconds, level, pan, r) => {
  const period = SAMPLE_RATE / hz(midi) - 0.5;
  const N = Math.floor(period);
  const frac = period - N;
  const buf = new Float32Array(N + 1);
  let s = 0;
  for (let i = 0; i <= N; i++) { s += ((r() * 2 - 1) - s) * 0.42; buf[i] = s; }
  let k = 0;
  let prev = 0;
  const loss = 0.9965 - Math.min(0.01, hz(midi) / 90000);
  write(b, at, Math.min(3, seconds + 1.5) * SAMPLE_RATE, pan, (t) => {
    const o = buf[k]!;
    const nx = buf[(k + 1) % (N + 1)]!;
    const v = o + (nx - o) * (1 - frac);
    buf[k] = (v + prev) * 0.5 * loss;
    prev = v;
    k = (k + 1) % (N + 1);
    return v * level * 1.1 * Math.min(1, t * 800);
  });
};
const bass: Voice = (b, at, midi, seconds, level) => {
  const w = TAU * hz(midi);
  write(b, at, (seconds + 0.3) * SAMPLE_RATE, 0, (t) => {
    const env = Math.min(1, t * 60) * Math.exp(-t * 0.9) * Math.min(1, Math.max(0, seconds + 0.3 - t) * 6);
    return Math.tanh((Math.sin(w * t) + 0.35 * Math.sin(2 * w * t) * Math.exp(-t * 3) + 0.12 * Math.sin(3 * w * t) * Math.exp(-t * 6)) * 1.2) * env * level * 0.24;
  });
};
/** Brushed pulse: a soft shaker and a felt kick. Never a drum kit. */
const pulse = (b: Bus, at: number, level: number, strong: boolean, r: () => number) => {
  let hp = 0;
  write(b, at, 0.12 * SAMPLE_RATE, strong ? 0.1 : -0.25, (t) => { const n = r() * 2 - 1; const v = n - hp; hp = n; return v * Math.exp(-t * 48) * Math.min(1, t * 160) * level * (strong ? 0.035 : 0.055); });
  if (strong) write(b, at, 0.4 * SAMPLE_RATE, 0, (t) => Math.sin(TAU * (46 * t + 1.6 * (1 - Math.exp(-t * 34)))) * Math.exp(-t * 11) * Math.min(1, t * 400) * level * 0.3);
};

/**
 * Writes an original piece to the film's own timeline: density and register follow the
 * intensity of each scene, chords change on the grid, and the tempo is fitted so the strongest
 * hit falls on a downbeat.
 */
export const compose = ({ brief, seconds, scenes, hits, seed }: MusicRequest): Bus => {
  const r = rng(seed);
  const a = ARRANGEMENTS[brief.style];
  const chords = PROGRESSIONS[brief.key.mode];
  let beat = 60 / brief.tempo;
  const main = hits[0];
  if (main !== undefined && main > beat * 8) { const bars = Math.max(1, Math.round(main / (beat * 4))); beat = main / (bars * 4); }
  const bar = beat * 4;
  const dry = newBus(Math.round(seconds * SAMPLE_RATE));
  const wet = newBus(dry.l.length);
  const level = (t: number) => {
    const i = Math.max(0, scenes.findLastIndex((s) => t >= s.start - 0.02));
    return brief.arc.find((x) => x.scene === scenes[i]?.id)?.intensity ?? 0.5;
  };
  const human = () => (r() - 0.5) * 0.014;
  const bars = Math.ceil(seconds / bar);
  // One four-note motif, varied by the harmony underneath, gives the piece an identity.
  const motif = [0, 1, 2, 3].map(() => Math.floor(r() * 4) + 1);
  for (let n = 0; n < bars; n++) {
    const t0 = n * bar;
    const x = level(t0);
    const last = n === bars - 1;
    const [root, tones] = chords[last ? 0 : n % 4]!;
    const base = brief.key.root + root - (root > 6 ? 12 : 0);
    const chord = tones.map((c) => base + c + 12);
    if (x > 0.12) for (const [k, m] of chord.slice(0, 4).entries()) pad(wet, t0, m, bar, a.pad * (0.35 + x * 0.75), (k - 1.5) * 0.3, r);
    keys(dry, t0 + human(), base, bar, a.keys * (0.5 + x * 0.4), -0.1, r);
    chord.slice(1, x > 0.4 ? 4 : 3).forEach((m, k) => keys(dry, t0 + 0.02 * k + human(), m, bar * 0.9, a.keys * (0.3 + x * 0.35), 0.08 * k, r));
    // Melody leaves space: it answers on the second half of the bar.
    if (x > 0.3 && !last) [2, 2.5, 3, 3.5].forEach((q, k) => {
      if ((k === 1 && x < 0.55) || (k === 3 && x < 0.7) || (n % 4 === 3 && k > 1)) return;
      keys(dry, t0 + (q + (k % 2 ? a.swing : 0)) * beat + human(), chord[motif[k]! % chord.length]! + 12, beat, a.keys * (0.22 + x * 0.36), 0.25, r);
    });
    if (x > 0.45 && a.pluck) for (let q = 0; q < 8; q++) if (q % 2 || x > 0.7) pluck(dry, t0 + (q / 2 + (q % 2 ? a.swing : 0)) * beat + human(), chord[(q * 2 + n) % chord.length]!, beat * 0.5, a.pluck * (0.12 + x * 0.2), q % 2 ? 0.45 : -0.45, r);
    if (x > 0.35 && !last) { bass(dry, t0, base - 12, beat * (x > 0.65 ? 1.4 : 3.5), a.bass * (0.5 + x * 0.5), 0, r); if (x > 0.65) bass(dry, t0 + beat * 2.5, base - 12, beat * 1.2, a.bass * 0.7 * x, 0, r); }
    if (x > 0.55 && a.pulse && !last) for (let q = 0; q < 8; q++) pulse(dry, t0 + (q / 2 + (q % 2 ? a.swing : 0)) * beat + human() * 0.5, a.pulse * x, q % 4 === 0, r);
  }
  for (const c of ['l', 'r'] as const) for (let i = 0; i < dry.l.length; i++) wet[c][i]! += dry[c][i]! * 0.55;
  const hall = room({ ...wet, hit: 0 }, 0.5, 0.86);
  for (let i = 0; i < dry.l.length; i++) { dry.l[i] = dry.l[i]! * 0.7 + hall.l[i]! * 0.55; dry.r[i] = dry.r[i]! * 0.7 + hall.r[i]! * 0.55; }
  equalize(dry, [{ type: 'highpass', hz: 38 }, { type: 'lowpass', hz: 3500 + a.brightness * 11000 }, { type: 'peak', hz: 300, q: 0.9, gainDb: -2 }]);
  const n = dry.l.length;
  const fade = Math.min(n, 2.2 * SAMPLE_RATE);
  let peak = 0;
  for (let i = 0; i < n; i++) { const g = Math.min(1, i / (0.02 * SAMPLE_RATE), (n - i) / fade); dry.l[i]! *= g; dry.r[i]! *= g; peak = Math.max(peak, Math.abs(dry.l[i]!), Math.abs(dry.r[i]!)); }
  for (let i = 0; i < n; i++) { dry.l[i]! *= 0.7 / peak; dry.r[i]! *= 0.7 / peak; }
  return dry;
};

export const composer: AudioProvider = {
  id: 'composer',
  capabilities: ['music'],
  status: async () => ({ ready: true, detail: 'Built in: original compositions rendered with synthesised piano, strings, guitar and soft percussion' }),
  music: async (r) => ({
    data: encodeWav(compose(r)), extension: 'wav',
    provenance: {
      provider: 'motion-lab', model: 'composer-1', voiceId: null, method: 'composition', generatedAt: new Date().toISOString(),
      license: 'Original composition generated by MOTION LAB from the brief. No samples and no third-party recordings', commercialUse: 'allowed', restrictions: '', attribution: null, syntheticVoice: false,
    },
  }),
};
