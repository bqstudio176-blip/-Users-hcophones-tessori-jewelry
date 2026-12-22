import type { MusicBrief } from '../schemas/schemas.js';

/** How each style is orchestrated by the built-in composer. Colour, not genre imitation. */
export interface Arrangement { pad: number; keys: number; pluck: number; bass: number; pulse: number; swing: number; brightness: number }
export const ARRANGEMENTS: Record<MusicBrief['style'], Arrangement> = {
  editorial: { pad: 0.55, keys: 1, pluck: 0.4, bass: 0.7, pulse: 0.35, swing: 0.08, brightness: 0.45 },
  minimalist: { pad: 0.4, keys: 0.9, pluck: 0.2, bass: 0.4, pulse: 0, swing: 0, brightness: 0.35 },
  ambient: { pad: 1, keys: 0.35, pluck: 0.15, bass: 0.3, pulse: 0, swing: 0, brightness: 0.3 },
  emotional: { pad: 0.8, keys: 1, pluck: 0.25, bass: 0.6, pulse: 0.1, swing: 0, brightness: 0.4 },
  cinematic: { pad: 1, keys: 0.6, pluck: 0.4, bass: 1, pulse: 0.5, swing: 0, brightness: 0.5 },
  dramatic: { pad: 1, keys: 0.5, pluck: 0.3, bass: 1, pulse: 0.6, swing: 0, brightness: 0.35 },
  corporate: { pad: 0.5, keys: 0.8, pluck: 0.9, bass: 0.7, pulse: 0.6, swing: 0, brightness: 0.6 },
  promotional: { pad: 0.4, keys: 0.7, pluck: 1, bass: 0.9, pulse: 0.9, swing: 0.05, brightness: 0.7 },
  energetic: { pad: 0.3, keys: 0.6, pluck: 1, bass: 1, pulse: 1, swing: 0, brightness: 0.8 },
};
/** Four-chord cycles as [root offset, chord tones above the root]. */
export const PROGRESSIONS: Record<MusicBrief['key']['mode'], [number, number[]][]> = {
  major: [[0, [0, 4, 7, 11, 14]], [9, [0, 3, 7, 10, 14]], [5, [0, 4, 7, 11, 14]], [7, [0, 5, 7, 10, 14]]],
  minor: [[0, [0, 3, 7, 10, 14]], [8, [0, 4, 7, 11, 14]], [3, [0, 4, 7, 11, 14]], [10, [0, 4, 7, 9, 14]]],
  dorian: [[0, [0, 3, 7, 10, 14]], [5, [0, 4, 7, 10, 14]], [3, [0, 4, 7, 11, 14]], [10, [0, 4, 7, 11, 14]]],
  lydian: [[0, [0, 4, 7, 11, 14]], [2, [0, 4, 7, 9, 14]], [9, [0, 3, 7, 10, 14]], [7, [0, 4, 7, 11, 14]]],
};
