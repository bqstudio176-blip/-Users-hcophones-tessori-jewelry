import { createReadStream } from 'node:fs';
import type { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import type { Provenance, Word } from '../../schemas/schemas.js';
import { type AudioProvider, ProviderError } from '../provider-interface.js';

/** Checked against the documentation and SDK 2.85.0 in December 2026. music_v1 and sound v2 are deprecated. */
export const ELEVENLABS_MODELS = { voice: 'eleven_v4', music: 'music_v2_5', sfx: 'eleven_text_to_sound_v3', voiceDesign: 'eleven_ttv_v4' } as const;

const collect = async (stream: ReadableStream<Uint8Array>) => {
  const parts: Uint8Array[] = [];
  for await (const p of stream as unknown as AsyncIterable<Uint8Array>) parts.push(p);
  return new Uint8Array(Buffer.concat(parts));
};

/** Character times to word times. */
export const wordsFromCharacters = (a: { characters: string[]; characterStartTimesSeconds: number[]; characterEndTimesSeconds: number[] }): Word[] => {
  const out: Word[] = [];
  let w: Word | null = null;
  a.characters.forEach((c, i) => {
    if (/\s/.test(c)) { w = null; return; }
    if (!w) out.push((w = { text: '', start: a.characterStartTimesSeconds[i]!, end: 0 }));
    w.text += c;
    w.end = a.characterEndTimesSeconds[i]!;
  });
  // Delivery tags such as [softly] come back in the alignment but are not spoken.
  return out.filter((x) => !/^\[.*\]?$|\]$/.test(x.text));
};

export const elevenLabs = (connect?: () => Promise<ElevenLabsClient>): AudioProvider => {
  const client = connect ?? (async () => {
    const { ElevenLabsClient: C } = await import('@elevenlabs/elevenlabs-js').catch(() => {
      throw new Error('The SDK is not installed in this project. Run: npm install @elevenlabs/elevenlabs-js@2.85.0');
    });
    return new C({ apiKey: process.env.ELEVENLABS_API_KEY! });
  });
  const provenance = (model: string, method: Provenance['method'], voiceId: string | null = null): Provenance => ({
    provider: 'elevenlabs', model, voiceId, method, generatedAt: new Date().toISOString(),
    license: 'ElevenLabs terms of service, according to the subscription of the account used',
    commercialUse: 'unverified', restrictions: 'Commercial rights depend on the plan, and music has its own terms. Confirm before publishing.',
    attribution: null, syntheticVoice: method === 'text-to-speech',
  });
  const run = async <T>(action: string, f: (c: ElevenLabsClient) => Promise<T>) => {
    try { return await f(await client()); } catch (e) { throw new ProviderError('elevenlabs', action, e); }
  };
  return {
    id: 'elevenlabs',
    capabilities: ['voice', 'music', 'sfx', 'alignment'],
    status: async () => (process.env.ELEVENLABS_API_KEY || connect
      ? { ready: true, detail: 'Key present in the environment (not verified until the first call)' }
      : { ready: false, detail: 'Set ELEVENLABS_API_KEY in the environment, install @elevenlabs/elevenlabs-js, and allow the host api.elevenlabs.io' }),
    voice: (r) => run('voice generation', async (c) => {
      const v = r.profile.voice;
      if (!v.voiceId) throw new Error('audio-profile.json has no voiceId. Create one with Voice Design or choose one from the library');
      const res = await c.textToSpeech.convertWithTimestamps(v.voiceId, {
        text: r.direction ? `[${r.direction}] ${r.text}` : r.text,
        modelId: v.model, languageCode: v.language, outputFormat: 'mp3_44100_192', seed: r.seed,
        previousText: r.previousText, nextText: r.nextText,
        voiceSettings: { stability: 1 - v.expressiveness, speed: v.speed },
      });
      return {
        data: new Uint8Array(Buffer.from(res.audioBase64, 'base64')), extension: 'mp3', provenance: provenance(v.model, 'text-to-speech', v.voiceId),
        ...(res.alignment ? { words: wordsFromCharacters(res.alignment) } : {}),
      };
    }),
    music: (r) => run('music generation', async (c) => ({
      data: await collect(await c.music.compose({
        prompt: r.brief.prompt, musicLengthMs: Math.round(Math.max(3, r.seconds) * 1000), modelId: ELEVENLABS_MODELS.music, forceInstrumental: r.brief.instrumental,
      })),
      extension: 'mp3', provenance: provenance(ELEVENLABS_MODELS.music, 'music-generation'),
    })),
    sfx: (r) => run('sound generation', async (c) => ({
      data: await collect(await c.textToSoundEffects.convert({
        text: r.prompt, modelId: ELEVENLABS_MODELS.sfx, ...(r.seconds ? { durationSeconds: Math.min(30, Math.max(0.5, r.seconds)) } : {}), promptInfluence: 0.6,
      })),
      extension: 'mp3', provenance: provenance(ELEVENLABS_MODELS.sfx, 'sound-generation'),
    })),
    align: (file, text) => run('forced alignment', async (c) => {
      const res = await c.forcedAlignment.create({ file: createReadStream(file), text });
      return res.words.filter((w) => w.text.trim()).map(({ text: t, start, end }) => ({ text: t.trim(), start, end }));
    }),
  };
};
