import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import type { ProductionSpec } from '../../validation/schemas.js';
import type { Bus } from '../mixing/wav.js';
import type { Word } from '../schemas/schemas.js';

/** Quietest 20 ms between two moments: where a cut cannot be heard. */
const quietest = (b: Bus, from: number, to: number) => {
  const w = Math.round(SAMPLE_RATE * 0.02);
  let best = Infinity;
  let at = (from + to) / 2;
  for (let s = Math.max(0, Math.round(from * SAMPLE_RATE)); s + w <= Math.min(b.l.length, Math.round(to * SAMPLE_RATE)); s += w / 4) {
    let e = 0;
    for (let i = s; i < s + w; i++) e += b.l[i]! ** 2 + b.r[i]! ** 2;
    if (e < best) { best = e; at = (s + w / 2) / SAMPLE_RATE; }
  }
  return at;
};

/**
 * Splits one continuous reading into scenes and makes each scene exactly as long as its line:
 * lead + speech + tail. Picture adapts to the voice, never the other way round.
 */
export const syncScenes = (spec: ProductionSpec, audio: Bus, words: Word[]): ProductionSpec => {
  const total = audio.l.length / SAMPLE_RATE;
  const spoken = spec.scenes.filter((s) => s.voiceOver);
  let k = 0;
  const groups = spoken.map((s) => { const n = s.voiceOver!.text.split(/\s+/).length; const g = words.slice(k, k + n); k += n; return g; });
  if (k !== words.length) throw new Error(`The script has ${k} words but ${words.length} were aligned`);
  const cuts = [0, ...groups.slice(1).map((g, i) => quietest(audio, groups[i]!.at(-1)!.end - 0.05, g[0]!.start + 0.05)), total];
  let n = -1;
  return {
    ...spec,
    scenes: spec.scenes.map((s) => {
      if (!s.voiceOver) return s;
      n++;
      const g = groups[n]!;
      const { lead, tail } = s.voiceOver;
      const clipStart = Math.max(cuts[n]!, g[0]!.start - 0.12);
      const clipEnd = Math.min(cuts[n + 1]!, g.at(-1)!.end + 0.3);
      const shift = lead / spec.fps - g[0]!.start;
      const r = (v: number) => Math.round(v * 1000) / 1000;
      return {
        ...s,
        durationInFrames: lead + Math.ceil((g.at(-1)!.end - g[0]!.start) * spec.fps) + tail,
        voiceOver: { ...s.voiceOver, timing: { offset: r(shift), clipStart: r(clipStart), clipEnd: r(clipEnd), words: g.map((w) => ({ text: w.text, start: r(w.start + shift), end: r(w.end + shift) })) } },
      };
    }),
  };
};
