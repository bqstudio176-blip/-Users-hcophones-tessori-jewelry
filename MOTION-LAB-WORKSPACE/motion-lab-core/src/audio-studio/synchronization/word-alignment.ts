import type { Word } from '../schemas/schemas.js';
import { normalizeWord } from '../voice/voice-validation.js';

const distance = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]! / Math.max(1, a.length, b.length);
};

/**
 * Gives every written word the time at which it was heard. Words the recogniser missed or
 * split are interpolated between their neighbours, so the script stays the source of the text.
 */
export const alignScript = (script: string[], heard: Word[]): Word[] => {
  const [n, m] = [script.length, heard.length];
  const a = script.map(normalizeWord);
  const b = heard.map((w) => normalizeWord(w.text));
  const cost = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  const sub = (i: number, j: number) => distance(a[i - 1]!, b[j - 1]!) * 1.8;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) cost[i]![j] = Math.min(cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1, cost[i - 1]![j - 1]! + sub(i, j));
  const out: (Word | null)[] = script.map(() => null);
  for (let i = n, j = m; i && j;) {
    if (Math.abs(cost[i]![j]! - cost[i - 1]![j - 1]! - sub(i, j)) < 1e-9) { out[i - 1] = { text: script[i - 1]!, start: heard[j - 1]!.start, end: heard[j - 1]!.end }; i--; j--; }
    else if (Math.abs(cost[i]![j]! - cost[i - 1]![j]! - 1) < 1e-9) i--; else j--;
  }
  for (let i = 0; i < n; i++) {
    if (out[i]) continue;
    let k = i;
    while (k < n && !out[k]) k++;
    const from = out[i - 1]?.end ?? heard[0]?.start ?? 0;
    const to = out[k]?.start ?? heard.at(-1)?.end ?? from;
    const step = Math.max(0, to - from) / (k - i);
    for (let q = i; q < k; q++) out[q] = { text: script[q]!, start: from + step * (q - i), end: from + step * (q - i + 1) };
  }
  return out as Word[];
};
