import { cueFrame, resolveTimeline } from '../../engines/motion/timeline.js';
import type { ProductionSpec } from '../../validation/schemas.js';

export const placedCues = (spec: ProductionSpec) => resolveTimeline(spec).scenes.flatMap((s) =>
  s.scene.audio.map((c, i) => ({ ...c, id: `${s.scene.id}-${i + 1}-${c.sound}`, scene: s.scene.id, at: s.from + cueFrame(s.scene, c, spec.fps) }))).sort((a, b) => a.at - b.at);

/** Catches the two habits that make sound design feel automatic: a sound on every cut, and the same sound again. */
export const reviewCues = (spec: ProductionSpec): string[] => {
  const cues = placedCues(spec);
  const out: string[] = [];
  cues.forEach((c, i) => {
    const p = cues[i - 1];
    if (p && c.sound === p.sound && c.at - p.at < spec.fps * 2 && c.scene !== p.scene) out.push(`"${c.sound}" repeats across a cut at frame ${c.at}`);
  });
  const cuts = resolveTimeline(spec).scenes.slice(1).map((s) => s.from);
  if (cuts.length > 2 && cuts.every((f) => cues.some((c) => c.sound === 'whoosh' && Math.abs(c.at - f) < 15))) out.push('There is a whoosh on every cut');
  const perSecond = cues.length / (resolveTimeline(spec).durationInFrames / spec.fps);
  if (perSecond > 1.2) out.push(`${perSecond.toFixed(1)} effects per second: too many to notice any of them`);
  return out;
};
