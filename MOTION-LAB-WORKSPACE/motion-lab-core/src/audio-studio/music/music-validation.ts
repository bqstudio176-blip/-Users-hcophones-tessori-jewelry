import type { ProductionSpec } from '../../validation/schemas.js';
import type { MusicBrief } from '../schemas/schemas.js';

export const validateBrief = (spec: ProductionSpec, b: MusicBrief): string[] => {
  const ids = new Set(spec.scenes.map((s) => s.id));
  const out = b.arc.filter((a) => !ids.has(a.scene)).map((a) => `The music arc names an unknown scene "${a.scene}"`);
  for (const id of ids) if (!b.arc.some((a) => a.scene === id)) out.push(`The music arc does not cover scene "${id}"`);
  if (!b.instrumental && spec.scenes.some((s) => s.voiceOver)) out.push('Vocals would compete with the narration');
  if (new Set(b.arc.map((a) => a.intensity)).size === 1 && b.arc.length > 2) out.push('The music has the same intensity in every scene');
  return out;
};
