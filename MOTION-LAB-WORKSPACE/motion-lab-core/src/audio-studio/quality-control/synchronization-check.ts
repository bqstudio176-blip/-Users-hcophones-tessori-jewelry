import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { decode, type Bus } from '../mixing/wav.js';

const envelope = (b: Bus, hop: number) => {
  const out = new Float32Array(Math.floor(b.l.length / hop));
  for (let i = 0; i < out.length; i++) { let s = 0; for (let k = i * hop; k < (i + 1) * hop; k++) s += (b.l[k]! + b.r[k]!) ** 2; out[i] = Math.sqrt(s / hop); }
  return out;
};

/** Offset in milliseconds between a stem and the sound inside the delivered file. Positive: the file is late. */
export const measureOffset = (video: string, reference: string, reachMs = 300) => {
  const hop = SAMPLE_RATE / 1000;
  const [a, b] = [envelope(decode(reference), hop), envelope(decode(video), hop)];
  const n = Math.min(a.length, b.length);
  const mean = (x: Float32Array) => x.subarray(0, n).reduce((s, v) => s + v, 0) / n;
  const [ma, mb] = [mean(a), mean(b)];
  let [best, at] = [-Infinity, 0];
  for (let d = -reachMs; d <= reachMs; d++) {
    let s = 0;
    for (let i = Math.max(0, -d); i < n - Math.max(0, d); i++) s += (a[i]! - ma) * (b[i + d]! - mb);
    if (s > best) { best = s; at = d; }
  }
  return at;
};
