import type { ProductionSpec } from '../../validation/schemas.js';
import type { MusicBrief, VoiceProfile } from '../schemas/schemas.js';

export const musicBriefDocument = (spec: ProductionSpec, brief: MusicBrief, seconds: number, profile: VoiceProfile | null) => `# Music brief: ${brief.title}

- Film: ${spec.title}, ${seconds.toFixed(1)} s
- Intent: ${brief.intent}
- Style: ${brief.style}, ${brief.tempo} BPM, ${brief.key.mode}
- ${brief.instrumental ? 'Instrumental' : 'With vocals'}; ${spec.scenes.some((s) => s.voiceOver) ? 'written to sit under a voice' : 'no voice in this film'}
${profile?.music ? `- Brand character: ${profile.music.character.join(', ')}\n- Avoid: ${profile.music.avoid.join(', ')}\n- Level: ${-profile.music.underVoiceDb[0]} to ${-profile.music.underVoiceDb[1]} dB under the voice\n` : ''}
| Scene | Intensity | Mood |
|---|---|---|
${brief.arc.map((a) => `| ${a.scene} | ${a.intensity} | ${a.mood} |`).join('\n')}

Prompt for external services:

> ${brief.prompt}
`;
