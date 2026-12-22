import { existsSync, readFileSync } from 'node:fs';
import type { Generated } from '../provider-interface.js';

/** A person's own recording. Delivery is theirs; the engine only cleans, aligns and mixes it. */
export const recordedVoice = (file: string, speaker: string, authorization: string): Generated => {
  if (!existsSync(file)) throw new Error(`Recording not found: ${file}`);
  const extension = file.split('.').pop()!.toLowerCase();
  if (extension !== 'wav' && extension !== 'mp3' && extension !== 'flac') throw new Error('Recordings must be WAV, FLAC or MP3');
  return {
    data: new Uint8Array(readFileSync(file)), extension,
    provenance: {
      provider: 'recording', model: 'human', voiceId: speaker, method: 'recording', generatedAt: new Date().toISOString(),
      license: authorization, commercialUse: 'allowed', restrictions: '', attribution: null, syntheticVoice: false,
    },
  };
};
