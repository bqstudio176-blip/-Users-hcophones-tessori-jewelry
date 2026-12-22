import { z } from 'zod';
import { HEX } from '../utilities/color.js';
import { MusicBriefSchema, WordSchema } from '../audio-studio/schemas/schemas.js';

const Colour = z.looseObject({
  name: z.string().min(1),
  hex: z.string().regex(HEX, 'must be a 6-digit hex colour'),
  rgb: z.tuple([z.number(), z.number(), z.number()]).nullish(),
  function: z.string().optional(),
  status: z.string().optional(),
});

const FontRole = z.looseObject({
  family: z.string().min(1),
  weights: z.array(z.number()).optional(),
  italic: z.boolean().optional(),
});

/**
 * BRAND_CONFIG.json, schema "motion_lab.brand_config" 1.x. Loose on purpose: a
 * brand may document more than the engine reads. Named palettes and type systems
 * sit side by side; `active_for_video` picks the one used in production.
 */
export const BrandConfigSchema = z.looseObject({
  meta: z.looseObject({
    schema: z.literal('motion_lab.brand_config'),
    version: z.string(),
    brand_id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    client_isolation: z.literal(true),
  }),
  general: z.looseObject({ brand_name: z.string().nullable() }),
  color_palette: z.looseObject({ status: z.string(), active_for_video: z.string().nullable() }),
  typography: z.looseObject({}),
  voice_tone: z.looseObject({ emojis: z.boolean().optional(), avoid: z.array(z.string()).optional() }).optional(),
  motion: z.looseObject({}).optional(),
});
export type BrandConfig = z.infer<typeof BrandConfigSchema>;

export const FontManifestSchema = z.object({
  faces: z.array(z.object({
    family: z.string(),
    weight: z.number(),
    style: z.enum(['normal', 'italic']),
    file: z.string(),
    license: z.string(),
  })),
});
export type FontManifest = z.infer<typeof FontManifestSchema>;

export interface BrandSystem {
  id: string;
  name: string;
  /** Colour name as documented by the brand -> hex. */
  palette: Record<string, string>;
  /** Role as documented by the brand -> family. */
  fonts: Record<string, { family: string; weights?: number[]; italic?: boolean }>;
}

/** Resolves the brand's active system. Throws instead of falling back to any default look. */
export const resolveBrandSystem = (input: unknown): BrandSystem => {
  const config = BrandConfigSchema.parse(input);
  const key = config.color_palette.active_for_video;
  if (!config.general.brand_name) throw new Error('general.brand_name is not defined');
  if (!key) throw new Error('color_palette.active_for_video is not defined: this brand has no approved video palette');
  const colours = z.array(Colour).min(1).parse(config.color_palette[key]);
  const type = z.record(z.string(), z.unknown()).parse(config.typography[key]);
  const fonts: BrandSystem['fonts'] = {};
  for (const [role, value] of Object.entries(type)) {
    const parsed = FontRole.safeParse(value);
    if (parsed.success) fonts[role] = parsed.data;
  }
  if (!Object.keys(fonts).length) throw new Error(`typography.${key} defines no font roles`);
  return {
    id: config.meta.brand_id,
    name: config.general.brand_name,
    palette: Object.fromEntries(colours.map((c) => [c.name, c.hex])),
    fonts,
  };
};

export const TECHNIQUES = [
  'motion-graphics', 'kinetic-typography', '2d-illustration', 'photography', 'footage',
  '3d', 'three', 'particles', 'infographic',
] as const;

const Text = z.string().min(1);
const Frames = z.int().min(0);

export const SOUNDS = [
  'whoosh', 'swipe', 'pop', 'click', 'tick', 'impact', 'riser', 'type', 'shutter',
  'topple', 'rattle', 'ring', 'servo', 'blades', 'lamp', 'touch', 'heart',
] as const;

const Cue = z.object({
  sound: z.enum(SOUNDS),
  /** Scene-local frame at which the sound's hit point lands. With `word`, an offset from that word. */
  frame: z.int(),
  /** Anchors the cue to a spoken word, so it follows the voice if the narration changes. */
  word: z.string().optional(),
  gainDb: z.number().max(6).default(0),
  pan: z.number().min(-1).max(1).default(0),
  /** What on screen this sound belongs to. A cue with no reason should not exist. */
  reason: Text,
  /** Description for external sound generators. */
  prompt: z.string().optional(),
  /** Uses this recording instead of the built-in instrument. */
  file: z.string().optional(),
});

export const VoiceOverSchema = z.object({
  text: Text,
  /** How to say it. */
  direction: Text,
  /** Frames of picture before the first word and after the last one. */
  lead: Frames,
  tail: Frames,
  /** Written by `motion-lab narrate` from the recording itself. */
  /** `offset`: scene seconds minus recording seconds. */
  timing: z.object({ offset: z.number(), clipStart: z.number(), clipEnd: z.number(), words: z.array(WordSchema) }).nullable().default(null),
});

export const SceneSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  durationInFrames: z.int().positive(),
  narrativeObjective: Text,
  visualObjective: Text,
  techniques: z.array(z.enum(TECHNIQUES)).min(1),
  copy: z.array(z.string()),
  assets: z.array(z.string()),
  composition: Text,
  camera: Text,
  lighting: Text,
  animation: Text,
  typography: Text,
  transitionOut: z.object({
    type: z.string(),
    durationInFrames: Frames,
    params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  }).nullable(),
  audio: z.array(Cue),
  voiceOver: VoiceOverSchema.nullable().default(null),
  /** Storyboard fields that narrated productions must fill in. */
  visualConcept: Text.optional(),
  primaryElement: Text.optional(),
  secondaryElements: z.array(Text).optional(),
  soundDesign: Text.optional(),
  implementation: Text.optional(),
  rendering: z.record(z.string(), z.unknown()).default({}),
});
export type SceneSpec = z.infer<typeof SceneSchema>;

const Track = z.object({
  id: Text,
  kind: z.enum(['voice', 'music', 'ambience']),
  /** Path inside the brand project, or null for the built-in synthesised ambience. */
  file: z.string().nullable(),
  /** Licence or origin. Required so that nothing unauthorised reaches a mix. */
  license: Text,
  startFrame: Frames.default(0),
  gainDb: z.number().max(6).default(0),
  fadeInFrames: Frames.default(0),
  fadeOutFrames: Frames.default(0),
  /** Volume automation: [global frame, dB offset]. */
  automation: z.array(z.tuple([Frames, z.number()])).default([]),
});

export const ProductionSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  brandId: z.string(),
  title: Text,
  outputName: z.string().regex(/^[\w-]+$/),
  objective: Text,
  audience: Text,
  copySource: Text,
  width: z.int().positive().multipleOf(2),
  height: z.int().positive().multipleOf(2),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]),
  /** Whether this film needs a narrator. Decided for every film, never assumed. */
  narration: z.object({ required: z.boolean(), reason: Text }).nullable().default(null),
  audio: z.object({
    voice: z.object({ provider: Text }).nullable().default(null),
    music: z.object({ provider: Text, seed: z.int().default(1), brief: MusicBriefSchema }).nullable().default(null),
    sfx: z.object({ provider: Text }).default({ provider: 'designer' }),
    tracks: z.array(Track),
    /** Overrides the brand's loudness target. Requires a reason. */
    loudness: z.object({ lufs: z.number(), reason: Text }).nullable().default(null),
  }),
  scenes: z.array(SceneSchema).min(1),
});
export type ProductionSpec = z.infer<typeof ProductionSchema>;
