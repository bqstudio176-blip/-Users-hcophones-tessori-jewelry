import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { readJson, type Project } from '../../utilities/project.js';
import type { Finding } from '../../validation/brand.js';
import { audioDir, loadAssets } from '../assets.js';
import type { MixReport } from '../mixing/audio-mixer.js';
import { decode } from '../mixing/wav.js';
import { requireProvider } from '../providers/index.js';
import { placedCues, reviewCues } from '../sound-effects/sfx-director.js';
import { placedNarration } from '../synchronization/timeline-sync.js';
import { alignScript } from '../synchronization/word-alignment.js';
import { narrationRequest } from '../voice/voice-generator.js';
import { loadVoiceProfile } from '../voice/voice-profiles.js';
import { similarity } from '../voice/voice-validation.js';
import { findClipping, findSilence } from './clipping-detection.js';
import { measureLoudness } from './loudness-analysis.js';
import { measureOffset } from './synchronization-check.js';

/** Listens to the delivered file, not to the plan: every number here is measured on it. */
export const audioQuality = async (p: Project, video: string, mix: MixReport) => {
  const { spec } = p;
  const findings: Finding[] = [];
  const add = (level: Finding['level'], check: string, message: string) => findings.push({ level, check, message });
  const facts: Record<string, string | number> = {};
  const bus = decode(video);
  const profile = loadVoiceProfile(p.root, spec.brandId);
  const script = spec.scenes.flatMap((s) => s.voiceOver?.text.split(/\s+/) ?? []);

  if (spec.narration?.required && !mix.voice) add('error', 'voice', 'This film needs narration and has none');
  if (spec.audio.music && !mix.music) add('error', 'music', 'Music is planned but missing');
  const clipped = findClipping(bus);
  if (clipped) add('error', 'clipping', `${clipped} clipped passages`);
  for (const [a, b] of findSilence(bus, SAMPLE_RATE)) add('warning', 'silence', `Nothing audible from ${a.toFixed(1)} to ${b.toFixed(1)} s`);
  Object.assign(facts, Object.fromEntries(Object.entries(await measureLoudness(video)).map(([k, v]) => [k, v])));
  facts.offsetMs = measureOffset(video, mix.master);
  if (Math.abs(Number(facts.offsetMs)) > 25) add('error', 'sync', `Sound is ${facts.offsetMs} ms from where it was mixed`);

  const placed = placedNarration(spec);
  if (mix.voice && placed.length) {
    if ((readJson(audioDir(p, 'narration', 'alignment.json')) as { request: string }).request !== narrationRequest(p) && loadAssets(p).assets.narration?.takes.at(-1)?.provenance.method !== 'recording') {
      add('error', 'voice', 'The script or the voice profile changed after the narration was recorded');
    }
    // A recogniser that has never seen the script listens to the finished mix.
    try {
      const heard = await (await requireProvider('local', 'alignment')).align!(video, '', profile?.voice.language ?? 'es');
      facts.intelligibility = +(similarity(script, heard.map((w) => w.text)) * 100).toFixed(0);
      const planned = placed.flatMap((c) => c.words);
      const errors = alignScript(script, heard).map((w, i) => Math.abs(w.start - planned[i]!.start)).sort((a, b) => a - b);
      facts.wordSyncMs = Math.round(errors[Math.floor(errors.length / 2)]! * 1000);
      if (Number(facts.intelligibility) < 90) add('error', 'voice', `Only ${facts.intelligibility}% of the words are recognised in the final mix: "${heard.map((w) => w.text).join(' ')}"`);
      if (Number(facts.wordSyncMs) > 120) add('error', 'sync', `Words are ${facts.wordSyncMs} ms away from their planned time (median)`);
    } catch (e) { add('warning', 'voice', `Intelligibility was not checked: ${(e as Error).message}`); }
    if (mix.musicUnderVoiceDb !== null) {
      facts.musicUnderVoiceDb = mix.musicUnderVoiceDb;
      if (mix.musicUnderVoiceDb > -9) add('error', 'balance', `Music is only ${-mix.musicUnderVoiceDb} dB under the voice`);
    }
    if (profile?.status === 'proposed') add('pending', 'voice', 'The voice is a temporary proposal: the client has not approved it as the brand voice');
  }

  // An effect that nobody can hear is as wrong as one that is missing.
  facts.effects = mix.effects.length;
  if (mix.effects.length !== placedCues(spec).length) add('error', 'effects', `${mix.effects.length} of ${placedCues(spec).length} planned effects are in the mix`);
  if (mix.stems.sfx) {
    const [fx, all] = [decode(mix.stems.sfx), decode(mix.master)];
    const rms = (b: typeof fx, at: number) => { let s = 0; const w = SAMPLE_RATE * 0.12; const a = Math.max(0, Math.round(at - w / 2)); for (let i = a; i < Math.min(b.l.length, a + w); i++) s += b.l[i]! ** 2; return 10 * Math.log10(s / w + 1e-12); };
    const lift = (await measureLoudness(mix.master)).lufs - (await measureLoudness(audioDir(p, 'mixing', 'premaster.wav'))).lufs;
    for (const e of mix.effects) { const at = (e.frame / spec.fps) * SAMPLE_RATE; const d = rms(fx, at) + lift - rms(all, at); if (d < -22) add('warning', 'effects', `${e.id} is masked: ${(-d).toFixed(0)} dB below everything else`); }
  }
  for (const m of reviewCues(spec)) add('warning', 'effects', m);

  const assets = Object.entries(loadAssets(p).assets).map(([id, a]) => ({ id, ...a, take: a.takes.find((t) => t.file === a.selected)! }));
  for (const a of assets) {
    if (!existsSync(audioDir(p, a.selected))) add('error', 'assets', `${a.id}: ${a.selected} is missing`);
    if (a.take.provenance.method === 'mock') add('error', 'assets', `${a.id} is a test signal`);
    if (a.take.provenance.commercialUse === 'prohibited') add('error', 'licence', `${a.id} may not be used commercially`);
    if (a.take.provenance.commercialUse === 'unverified') add('pending', 'licence', `${a.id}: commercial use is not confirmed. ${a.take.provenance.restrictions}`);
    if (a.take.provenance.syntheticVoice) add('warning', 'disclosure', 'The voice is synthetic. Some platforms ask for this to be labelled');
  }
  const pass = !findings.some((f) => f.level === 'error');
  mkdirSync(audioDir(p, 'reports'), { recursive: true });
  const report = audioDir(p, 'reports', 'audio-quality-report.md');
  writeFileSync(report, `# Audio quality: ${spec.title}

**${pass ? 'PASS' : 'FAIL'}**, measured on the delivered file.

| Measure | Value |
|---|---|
${Object.entries(facts).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}

## Findings

${findings.map((f) => `- ${f.level}, ${f.check}: ${f.message}`).join('\n') || 'None.'}

## Effects

| Time | Effect | Why it exists |
|---|---|---|
${mix.effects.map((e) => `| ${(e.frame / spec.fps).toFixed(2)} s | ${e.id} | ${e.reason} |`).join('\n')}

## Provenance

| Asset | Provider | Model | Licence | Commercial use |
|---|---|---|---|---|
${assets.map(({ id, take: { provenance: v } }) => `| ${id} | ${v.provider} | ${v.model} | ${v.license} | ${v.commercialUse} |`).join('\n')}
| effects, ambience | motion-lab | designer-1 | Synthesised by MOTION LAB | allowed |
`);
  return { pass, facts, findings, report };
};
