import { encodeWav } from '../../mixing/wav.js';
import { SAMPLE_RATE } from '../../../engines/audio/synth.js';
import type { Provenance, Word } from '../../schemas/schemas.js';
import type { AudioProvider } from '../provider-interface.js';

const provenance = (): Provenance => ({
  provider: 'mock', model: 'tone', voiceId: null, method: 'mock', generatedAt: new Date().toISOString(),
  license: 'Test signal', commercialUse: 'prohibited', restrictions: 'Tests only. Quality control rejects it in a master.', attribution: null, syntheticVoice: false,
});
const tone = (seconds: number, on: (t: number) => number) => {
  const n = Math.round(seconds * SAMPLE_RATE);
  const l = new Float32Array(n);
  for (let i = 0; i < n; i++) { const f = on(i / SAMPLE_RATE); l[i] = f ? Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * f) * 0.25 : 0; }
  return encodeWav({ l, r: l });
};

/** Words become beeps of known length, so timing can be tested without a service. */
export const mockProvider: AudioProvider = {
  id: 'mock',
  capabilities: ['voice', 'music', 'sfx'],
  status: async () => ({ ready: true, detail: 'Test signals only' }),
  voice: async (r) => {
    let t = 0.1;
    const words: Word[] = r.text.split(/\s+/).map((text) => { const w = { text, start: t, end: t + 0.06 * text.length + 0.08 }; t = w.end + 0.07; return w; });
    return { data: tone(t + 0.1, (s) => (words.some((w) => s >= w.start && s < w.end) ? 220 : 0)), extension: 'wav', provenance: provenance(), words };
  },
  music: async (r) => ({ data: tone(r.seconds, () => 110), extension: 'wav', provenance: provenance() }),
  sfx: async (r) => ({ data: tone(r.seconds ?? 0.5, (s) => (s < 0.1 ? 880 : 0)), extension: 'wav', provenance: provenance() }),
};
