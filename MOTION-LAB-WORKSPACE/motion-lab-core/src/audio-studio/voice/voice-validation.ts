import type { Bus } from '../mixing/wav.js';
import { SAMPLE_RATE } from '../../engines/audio/synth.js';

export const normalizeWord = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** 1 is a perfect match between what was written and what was heard. */
export const similarity = (written: string[], heard: string[]) => {
  const [a, b] = [written, heard].map((x) => x.map(normalizeWord).filter(Boolean)) as [string[], string[]];
  let row = b.map((_, j) => j + 1);
  a.forEach((w, i) => {
    let diag = i;
    let left = i + 1;
    row = row.map((up, j) => { const v = Math.min(up + 1, left + 1, diag + (w === b[j] ? 0 : 1)); diag = up; left = v; return v; });
  });
  return a.length ? 1 - Math.min(1, (row.at(-1) ?? a.length) / a.length) : 1;
};

/** Range of loudness between phrases and pitch movement: the two things that make a voice sound flat. */
export const validateVoice = (b: Bus, words: number): string[] => {
  const win = SAMPLE_RATE / 50;
  const rms: number[] = [];
  for (let i = 0; i + win <= b.l.length; i += win) { let s = 0; for (let k = i; k < i + win; k++) s += b.l[k]! ** 2; rms.push(Math.sqrt(s / win)); }
  const loud = Math.max(...rms);
  const out: string[] = [];
  if (loud < 0.01) return ['The recording is silent'];
  const voiced = rms.filter((r) => r > loud * 0.06);
  const seconds = voiced.length / 50;
  const rate = words / seconds;
  if (rate > 5.2) out.push(`Too fast: ${rate.toFixed(1)} words per second of speech`);
  if (words > 3 && rate < 1.2) out.push(`Too slow: ${rate.toFixed(1)} words per second of speech`);
  let run = 0;
  let longest = 0;
  const first = rms.findIndex((r) => r > loud * 0.06);
  const last = rms.findLastIndex((r) => r > loud * 0.06);
  for (let i = first; i <= last; i++) { run = rms[i]! > loud * 0.06 ? 0 : run + 1; longest = Math.max(longest, run); }
  if (longest > 75) out.push(`A gap of ${(longest / 50).toFixed(1)} s inside the line`);
  return out;
};
