import { composer } from '../music/music-generator.js';
import { designer } from '../sound-effects/sfx-generator.js';
import { elevenLabs } from './elevenlabs/index.js';
import { localSpeech } from './fallback-providers/local-speech.js';
import { mockProvider } from './fallback-providers/mock.js';
import type { AudioProvider, Capability } from './provider-interface.js';

export const providers: Record<string, AudioProvider> = Object.fromEntries(
  [elevenLabs(), localSpeech, composer, designer, mockProvider].map((p) => [p.id, p]),
);

/** Returns exactly the provider asked for. It never swaps one for another on its own. */
export const requireProvider = async (id: string, need: Capability): Promise<AudioProvider> => {
  const p = providers[id];
  if (!p) throw new Error(`Unknown audio provider "${id}" (${Object.keys(providers).join(', ')})`);
  if (!p.capabilities.includes(need)) throw new Error(`"${id}" does not offer ${need}`);
  const s = await p.status();
  if (!s.ready) throw new Error(`"${id}" cannot provide ${need}: ${s.detail}`);
  return p;
};
