import type { ProductionSpec } from '../../validation/schemas.js';
import type { VoiceProfile } from '../schemas/schemas.js';

/** Unhurried Spanish and English narration both sit near this rate. Used only to check a script before generating. */
const WORDS_PER_SECOND = 2.5;

export interface Direction { scene: string; text: string; direction: string; estimate: number }

export const directNarration = (spec: ProductionSpec, p: VoiceProfile): Direction[] =>
  spec.scenes.filter((s) => s.voiceOver).map((s) => ({
    scene: s.id, text: s.voiceOver!.text, direction: s.voiceOver!.direction,
    estimate: s.voiceOver!.text.split(/\s+/).length / (WORDS_PER_SECOND * p.voice.speed),
  }));

/** The brief a human voice would receive. Written next to the narration, for review. */
export const directionBrief = (spec: ProductionSpec, p: VoiceProfile, lines: Direction[]) => `# Voice direction: ${spec.title}

- Objective: ${spec.objective}
- Audience: ${spec.audience}
- Language and accent: ${p.voice.language}, ${p.voice.accent}
- Voice: ${p.voice.characteristics.join(', ')}
- Personality: ${p.voice.personality.join(', ')}
- Pace ${p.voice.speed}, expressiveness ${p.voice.expressiveness}
- Never: ${p.forbiddenStyles.join('; ')}
- Profile status: ${p.status}${p.status === 'proposed' ? '. **Temporary: needs the client\'s approval before it becomes the brand voice**' : ` by ${p.approvedBy}`}

| Scene | Line | Delivery | Estimate |
|---|---|---|---|
${lines.map((l) => `| ${l.scene} | ${l.text} | ${l.direction} | ${l.estimate.toFixed(1)} s |`).join('\n')}
`;
export const scriptDocument = (spec: ProductionSpec, lines: Direction[]) =>
  `# Narration: ${spec.title}\n\nSource of the wording: ${spec.copySource}\n\n${lines.map((l) => `**${l.scene}**\n\n${l.text}\n`).join('\n')}`;
