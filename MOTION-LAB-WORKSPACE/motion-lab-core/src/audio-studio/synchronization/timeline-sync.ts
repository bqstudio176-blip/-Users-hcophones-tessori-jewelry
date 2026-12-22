import { resolveTimeline } from '../../engines/motion/timeline.js';
import type { ProductionSpec } from '../../validation/schemas.js';

/** Where each scene's piece of the recording sits in the film, in seconds. */
export const placedNarration = (spec: ProductionSpec) => resolveTimeline(spec).scenes.flatMap((p) => {
  const t = p.scene.voiceOver?.timing;
  if (!t) return [];
  const start = p.from / spec.fps;
  return [{
    scene: p.scene.id, clipStart: t.clipStart, clipEnd: t.clipEnd, at: start + t.clipStart + t.offset,
    words: t.words.map((w) => ({ ...w, start: w.start + start, end: w.end + start })),
  }];
});
