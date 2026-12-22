import type { Provenance, VoiceProfile, MusicBrief, Word } from '../schemas/schemas.js';

export type Capability = 'voice' | 'music' | 'sfx' | 'alignment';

/** Encoded audio exactly as the provider returned it. It is stored untouched. */
export interface Generated {
  data: Uint8Array;
  extension: 'wav' | 'mp3' | 'flac';
  provenance: Provenance;
  /** Word times, when the provider reports them. */
  words?: Word[];
}

export interface VoiceRequest {
  text: string;
  /** Delivery in words, for providers that accept direction. */
  direction: string;
  profile: VoiceProfile;
  /** Neighbouring lines, for continuity of intonation. */
  previousText?: string;
  nextText?: string;
  seed: number;
}
export interface MusicRequest { brief: MusicBrief; seconds: number; scenes: { id: string; start: number; end: number }[]; hits: number[]; seed: number }
export interface SfxRequest { sound: string; prompt: string; seconds: number | null; seed: number }

export interface AudioProvider {
  id: string;
  capabilities: readonly Capability[];
  /** Whether it can work right now and, if not, exactly what is missing. Never includes a secret. */
  status: () => Promise<{ ready: boolean; detail: string }>;
  voice?: (r: VoiceRequest) => Promise<Generated>;
  music?: (r: MusicRequest) => Promise<Generated>;
  sfx?: (r: SfxRequest) => Promise<Generated>;
  align?: (audioFile: string, text: string, language: string) => Promise<Word[]>;
}

export class ProviderError extends Error {
  constructor(provider: string, action: string, cause: unknown) {
    const text = cause instanceof Error ? cause.message : String(cause);
    // Providers sometimes echo request headers. Nothing that looks like a key leaves this class.
    super(`${provider}: ${action} failed. ${text.replace(/(sk_|xi-api-key['":\s]*)[\w-]+/gi, '$1[hidden]').slice(-900)}`);
    this.name = 'ProviderError';
  }
}
