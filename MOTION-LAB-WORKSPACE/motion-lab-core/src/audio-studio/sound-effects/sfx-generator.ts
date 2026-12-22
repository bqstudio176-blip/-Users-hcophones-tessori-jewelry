import { room, synth, type Clip } from '../../engines/audio/synth.js';
import { decode, encodeWav } from '../mixing/wav.js';
import type { AudioProvider } from '../providers/provider-interface.js';

/** How much of the scene's room each object excites. */
const SPACE: Partial<Record<keyof typeof synth, number>> = { impact: 0.16, topple: 0.2, ring: 0.3, heart: 0.02, lamp: 0.16, touch: 0.05 };

export const designSound = (sound: keyof typeof synth, seed: number): Clip => room(synth[sound](seed), SPACE[sound] ?? 0.1);

/** Recordings carry no hit point: use the first moment that reaches 70% of the loudest one. */
export const recordedSound = (file: string): Clip => {
  const b = decode(file);
  const peak = b.l.reduce((m, v, i) => Math.max(m, Math.abs(v), Math.abs(b.r[i]!)), 0);
  return { ...b, hit: Math.max(0, b.l.findIndex((v, i) => Math.max(Math.abs(v), Math.abs(b.r[i]!)) > peak * 0.7)) };
};

export const designer: AudioProvider = {
  id: 'designer',
  capabilities: ['sfx'],
  status: async () => ({ ready: true, detail: `Built in: ${Object.keys(synth).join(', ')}` }),
  sfx: async (r) => ({
    data: encodeWav(designSound(r.sound as keyof typeof synth, r.seed)), extension: 'wav',
    provenance: {
      provider: 'motion-lab', model: 'designer-1', voiceId: null, method: 'synthesis', generatedAt: new Date().toISOString(),
      license: 'Synthesised by MOTION LAB', commercialUse: 'allowed', restrictions: '', attribution: null, syntheticVoice: false,
    },
  }),
};
