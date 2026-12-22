import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decode } from '../mixing/wav.js';
import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { readJson, type Project } from '../../utilities/project.js';
import { audioDir, hashText, selectedAsset, selectTake, storeAsset } from '../assets.js';
import { requireProvider } from '../providers/index.js';
import { recordedVoice } from '../providers/fallback-providers/recorded-voice.js';
import type { Word } from '../schemas/schemas.js';
import { syncScenes } from '../synchronization/scene-audio-sync.js';
import { alignScript } from '../synchronization/word-alignment.js';
import { applyPronunciation } from './pronunciation.js';
import { directionBrief, directNarration, scriptDocument } from './voice-director.js';
import { loadVoiceProfile } from './voice-profiles.js';
import { similarity, validateVoice } from './voice-validation.js';

export interface NarrateOptions { seeds?: number[]; take?: number; from?: { file: string; speaker: string; authorization: string }; log?: (s: string) => void }

/** Below this, what was said is not what was written. */
export const MIN_SIMILARITY = 0.93;

/**
 * Script to timing: direct, generate, listen back, measure, then set the length of every scene.
 * The whole script is read in one take, so breath and intonation carry across cuts.
 */
export const narrate = async (p: Project, o: NarrateOptions = {}) => {
  const log = o.log ?? (() => {});
  const profile = loadVoiceProfile(p.root, p.spec.brandId);
  if (!profile) throw new Error('BRAND/audio-profile.json does not exist. Propose a voice and have the client review it first');
  const lines = directNarration(p.spec, profile);
  if (!lines.length) throw new Error('No scene has a voiceOver');
  const dir = audioDir(p, 'narration');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'script.md'), scriptDocument(p.spec, lines));
  writeFileSync(path.join(dir, 'voice-direction.md'), directionBrief(p.spec, profile, lines));

  const script = lines.map((l) => l.text).join('\n\n');
  const words = lines.flatMap((l) => l.text.split(/\s+/));
  const say = applyPronunciation(script, profile.pronunciation);
  const direction = [...new Set(lines.map((l) => l.direction))].join(', ');
  const request = hashText(JSON.stringify([say, direction, profile.voice]));
  const { language, provider } = profile.voice;

  /** What a recogniser hears, with no knowledge of the script. */
  const listen = async (file: string, reported?: Word[]) => {
    if (reported) return { heard: reported, method: 'timestamps from the provider' };
    const aligner = await requireProvider(provider === 'elevenlabs' ? 'elevenlabs' : 'local', 'alignment');
    return { heard: await aligner.align!(file, script, language), method: provider === 'elevenlabs' ? 'forced alignment' : 'independent recognition' };
  };
  const score = async (file: string, reported?: Word[]) => {
    const { heard, method } = await listen(file, reported);
    const issues = validateVoice(decode(file), words.length);
    return { file, heard, method, match: similarity(words, heard.map((w) => w.text)), issues };
  };

  const results = [];
  if (o.from) {
    results.push(await score(storeAsset(p, 'narration', 'voice', request, recordedVoice(o.from.file, o.from.speaker, o.from.authorization))));
  } else if (o.take) {
    selectTake(p, 'narration', o.take);
    results.push(await score(selectedAsset(p, 'narration')!.file));
  } else {
    const v = await requireProvider(provider, 'voice');
    for (const seed of o.seeds ?? [profile.voice.seed ?? 1]) {
      log(`Recording take with seed ${seed}`);
      const g = await v.voice!({ text: say, direction, profile, seed });
      const r = await score(storeAsset(p, 'narration', 'voice', request, g), g.words);
      log(`  ${path.basename(r.file)}: ${(r.match * 100).toFixed(0)}% as written, ${(decode(r.file).l.length / SAMPLE_RATE).toFixed(1)} s${r.issues.length ? `. ${r.issues.join(', ')}` : ''}`);
      log(`  heard: ${r.heard.map((w) => w.text).join(' ')}`);
      results.push(r);
    }
  }
  const best = results.sort((a, b) => b.match - a.match || a.issues.length - b.issues.length)[0]!;
  selectTake(p, 'narration', Number(best.file.match(/\.take-(\d+)\./)![1]));
  if (best.match < MIN_SIMILARITY) throw new Error(`The narration does not match the script (${(best.match * 100).toFixed(0)}%). Heard: "${best.heard.map((w) => w.text).join(' ')}"`);

  const synced = syncScenes(p.spec, decode(best.file), alignScript(words, best.heard));
  const file = path.join(p.dir, 'project.json');
  const raw = readJson(file) as { scenes: Record<string, unknown>[] };
  raw.scenes.forEach((s, i) => {
    s.durationInFrames = synced.scenes[i]!.durationInFrames;
    if (s.voiceOver) (s.voiceOver as Record<string, unknown>).timing = synced.scenes[i]!.voiceOver!.timing;
  });
  writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
  writeFileSync(path.join(dir, 'alignment.json'), JSON.stringify({ file: path.basename(best.file), request, method: best.method, similarity: best.match, issues: best.issues, heard: best.heard }, null, 2));
  return { file: best.file, match: best.match, issues: best.issues, scenes: synced.scenes.map((s) => ({ id: s.id, frames: s.durationInFrames })) };
};

export const narrationRequest = (p: Project) => {
  const profile = loadVoiceProfile(p.root, p.spec.brandId);
  if (!profile) return null;
  const lines = directNarration(p.spec, profile);
  const say = applyPronunciation(lines.map((l) => l.text).join('\n\n'), profile.pronunciation);
  return hashText(JSON.stringify([say, [...new Set(lines.map((l) => l.direction))].join(', '), profile.voice]));
};
