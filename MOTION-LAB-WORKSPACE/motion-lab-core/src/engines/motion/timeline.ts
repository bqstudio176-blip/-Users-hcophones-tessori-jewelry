import type { ProductionSpec, SceneSpec } from '../../validation/schemas.js';

export interface PlacedScene {
  scene: SceneSpec;
  from: number;
  /** First frame after the scene. */
  end: number;
  /** Frames shared with the previous / next scene. */
  overlapIn: number;
  overlapOut: number;
}

export interface Timeline {
  scenes: PlacedScene[];
  durationInFrames: number;
}

/**
 * Single source of timing for picture and sound. Everything is integer frames:
 * total = sum(scene durations) - sum(transition overlaps).
 */
export const resolveTimeline = (spec: ProductionSpec): Timeline => {
  let cursor = 0;
  let overlapIn = 0;
  const ids = new Set<string>();
  const scenes = spec.scenes.map((scene, i): PlacedScene => {
    if (ids.has(scene.id)) throw new Error(`Duplicate scene id "${scene.id}"`);
    ids.add(scene.id);
    const last = i === spec.scenes.length - 1;
    const overlapOut = scene.transitionOut?.durationInFrames ?? 0;
    if (last && scene.transitionOut) throw new Error(`Last scene "${scene.id}" cannot have transitionOut`);
    if (overlapIn + overlapOut >= scene.durationInFrames) {
      throw new Error(`Scene "${scene.id}" is ${scene.durationInFrames}f but its transitions need ${overlapIn + overlapOut}f`);
    }
    for (const cue of scene.audio) {
      const frame = cueFrame(scene, cue, spec.fps);
      if (frame < 0 || frame >= scene.durationInFrames) throw new Error(`Scene "${scene.id}": ${cue.sound} cue at ${frame}f is outside the scene`);
    }
    const from = cursor - overlapIn;
    const placed = { scene, from, end: from + scene.durationInFrames, overlapIn, overlapOut };
    cursor = placed.end;
    overlapIn = overlapOut;
    return placed;
  });
  return { scenes, durationInFrames: cursor };
};

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Second at which a word is spoken, from the start of the scene. `nth` picks a repeated word;
 * "hazlo#2" does the same inside project.json. Throws rather than guess when it is not there.
 */
export const wordTime = (scene: SceneSpec, word: string, nth = 1): { start: number; end: number } => {
  const [w, n] = word.split('#') as [string, string?];
  const words = scene.voiceOver?.timing?.words;
  if (!words) throw new Error(`Scene "${scene.id}" has no measured narration. Run: motion-lab narrate`);
  const hit = words.filter((x) => plain(x.text) === plain(w))[(n ? Number(n) : nth) - 1];
  if (!hit) throw new Error(`Scene "${scene.id}": the narration does not say "${word}"`);
  return hit;
};
export const cueFrame = (scene: SceneSpec, cue: SceneSpec['audio'][number], fps: number) =>
  cue.word ? Math.round(wordTime(scene, cue.word).start * fps) + cue.frame : cue.frame;
