import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { db, type Bus } from './wav.js';

/**
 * Lowers `target` while `key` speaks. The gain starts to move `lookahead` before the word, so
 * the first syllable is clear, and holds between words instead of pumping.
 */
export const duck = (target: Bus, key: Bus, amountDb: number, o: { threshold?: number; attack?: number; release?: number; hold?: number; lookahead?: number } = {}) => {
  const { threshold = 0.02, attack = 0.06, release = 0.45, hold = 0.35, lookahead = 0.12 } = o;
  const floor = db(amountDb);
  const [a, r] = [attack, release].map((s) => 1 / (s * SAMPLE_RATE)) as [number, number];
  const ahead = Math.round(lookahead * SAMPLE_RATE);
  let held = 0;
  let gain = 1;
  for (let i = 0; i < target.l.length; i++) {
    const k = i + ahead;
    if (k < key.l.length && Math.max(Math.abs(key.l[k]!), Math.abs(key.r[k]!)) > threshold) held = (hold + lookahead) * SAMPLE_RATE;
    else held--;
    const want = held > 0 ? floor : 1;
    gain += (want - gain) * (want < gain ? a : r);
    target.l[i]! *= gain; target.r[i]! *= gain;
  }
};
