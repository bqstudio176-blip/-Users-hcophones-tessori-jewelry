import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { db, type Bus } from './wav.js';

export interface Compressor { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number; kneeDb?: number; makeupDb?: number }

/** Feed-forward, stereo-linked, soft knee. In place; returns the deepest reduction in dB. */
export const compress = (b: Bus, c: Compressor) => {
  const knee = c.kneeDb ?? 6;
  const [at, re] = [c.attackMs, c.releaseMs].map((ms) => Math.exp(-1 / ((ms / 1000) * SAMPLE_RATE))) as [number, number];
  const make = db(c.makeupDb ?? 0);
  let g = 0;
  let deepest = 0;
  for (let i = 0; i < b.l.length; i++) {
    const x = 20 * Math.log10(Math.max(Math.abs(b.l[i]!), Math.abs(b.r[i]!), 1e-7));
    const o = x - c.thresholdDb;
    const over = o <= -knee / 2 ? 0 : o >= knee / 2 ? o : (o + knee / 2) ** 2 / (2 * knee);
    const want = -over * (1 - 1 / c.ratio);
    g = want + (g - want) * (want < g ? at : re);
    deepest = Math.min(deepest, g);
    const m = db(g) * make;
    b.l[i]! *= m; b.r[i]! *= m;
  }
  return deepest;
};
