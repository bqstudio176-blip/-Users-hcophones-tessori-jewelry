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
      if (cue.frame >= scene.durationInFrames) throw new Error(`Scene "${scene.id}": ${cue.sound} cue at ${cue.frame}f is outside the scene`);
    }
    const from = cursor - overlapIn;
    const placed = { scene, from, end: from + scene.durationInFrames, overlapIn, overlapOut };
    cursor = placed.end;
    overlapIn = overlapOut;
    return placed;
  });
  return { scenes, durationInFrames: cursor };
};
