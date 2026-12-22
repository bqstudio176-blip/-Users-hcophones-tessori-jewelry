import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import type { Bus } from './wav.js';

export type Band = { type: 'highpass' | 'lowpass' | 'peak' | 'lowshelf' | 'highshelf'; hz: number; q?: number; gainDb?: number };

/** RBJ biquads, applied in place. */
export const equalize = (b: Bus, bands: Band[]) => {
  for (const { type, hz, q = 0.707, gainDb = 0 } of bands) {
    const w = (2 * Math.PI * hz) / SAMPLE_RATE;
    const [c, al, A] = [Math.cos(w), Math.sin(w) / (2 * q), 10 ** (gainDb / 40)];
    const sq = 2 * Math.sqrt(A) * al;
    const k = {
      highpass: [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al],
      lowpass: [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al],
      peak: [1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A],
      lowshelf: [A * (A + 1 - (A - 1) * c + sq), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - sq), A + 1 + (A - 1) * c + sq, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - sq],
      highshelf: [A * (A + 1 + (A - 1) * c + sq), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - sq), A + 1 - (A - 1) * c + sq, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - sq],
    }[type] as [number, number, number, number, number, number];
    const [b0, b1, b2, a0, a1, a2] = k;
    for (const x of [b.l, b.r]) {
      let [x1, x2, y1, y2] = [0, 0, 0, 0];
      for (let i = 0; i < x.length; i++) {
        const v = x[i]!;
        const y = (b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
      }
    }
  }
  return b;
};
