import { z } from 'zod';

const Text = z.string().min(1);

export const ProvenanceSchema = z.object({
  provider: Text,
  model: Text,
  voiceId: z.string().nullable(),
  method: z.enum(['text-to-speech', 'voice-design', 'music-generation', 'sound-generation', 'composition', 'synthesis', 'recording', 'mock']),
  generatedAt: Text,
  license: Text,
  /** "unverified" is reported by quality control until a person confirms the terms. */
  commercialUse: z.enum(['allowed', 'unverified', 'prohibited']),
  restrictions: z.string(),
  attribution: z.string().nullable(),
  /** True when a synthetic voice speaks. Some platforms require it to be disclosed. */
  syntheticVoice: z.boolean(),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

/** BRAND/audio-profile.json. One per brand, never shared. */
export const VoiceProfileSchema = z.object({
  brandId: Text,
  /** "proposed" may be used for reviews. Only "approved" is the brand's permanent voice. */
  status: z.enum(['proposed', 'approved']),
  approvedBy: z.string().nullable(),
  voice: z.object({
    provider: Text,
    model: Text,
    voiceId: z.string().nullable(),
    /** Description for providers that design a voice from text. */
    design: z.string().nullable(),
    language: z.string().regex(/^[a-z]{2}$/),
    accent: Text,
    characteristics: z.array(Text),
    personality: z.array(Text),
    /** 1 is the provider's natural pace. */
    speed: z.number().min(0.7).max(1.3),
    /** 0 is flat and stable, 1 is widest emotional range. */
    expressiveness: z.number().min(0).max(1),
    seed: z.int().nullable(),
    /** Set only when the voice belongs to a real person who has authorised it. */
    clonedFrom: z.object({ person: Text, authorization: Text }).nullable(),
  }),
  pronunciation: z.array(z.object({ word: Text, say: Text })),
  forbiddenStyles: z.array(Text),
  music: z.object({
    character: z.array(Text), instruments: z.array(Text), avoid: z.array(Text),
    /** Music level relative to the voice. */
    underVoiceDb: z.tuple([z.number().negative(), z.number().negative()]),
  }).nullable(),
});
export type VoiceProfile = z.infer<typeof VoiceProfileSchema>;

export const MusicBriefSchema = z.object({
  title: Text,
  style: z.enum(['cinematic', 'ambient', 'editorial', 'corporate', 'emotional', 'energetic', 'minimalist', 'dramatic', 'promotional']),
  intent: Text,
  tempo: z.number().min(40).max(200),
  /** Root as a MIDI note, plus mode. */
  key: z.object({ root: z.int().min(36).max(71), mode: z.enum(['major', 'minor', 'dorian', 'lydian']) }),
  instrumental: z.boolean().default(true),
  /** Emotional arc, one entry per scene. Intensity drives density and register. */
  arc: z.array(z.object({ scene: Text, intensity: z.number().min(0).max(1), mood: Text })).min(1),
  prompt: Text,
});
export type MusicBrief = z.infer<typeof MusicBriefSchema>;
export const MusicProfileSchema = VoiceProfileSchema.shape.music;

export const WordSchema = z.object({ text: z.string(), start: z.number(), end: z.number() });
export type Word = z.infer<typeof WordSchema>;

/** audio/assets.json: every generated or imported file and where it came from. */
export const AudioProjectSchema = z.object({
  assets: z.record(z.string(), z.object({
    kind: z.enum(['voice', 'music', 'sfx', 'ambience']),
    request: Text,
    selected: Text,
    takes: z.array(z.object({ file: Text, sha256: Text, provenance: ProvenanceSchema })),
  })),
});
export type AudioProject = z.infer<typeof AudioProjectSchema>;
