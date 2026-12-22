import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { resolveTimeline } from '../../engines/motion/timeline.js';
import { readJson, type Project } from '../../utilities/project.js';
import { audioDir, selectedAsset } from '../assets.js';
import { measureLoudness } from '../quality-control/loudness-analysis.js';
import { ambience } from '../sound-effects/ambience-generator.js';
import { placedCues } from '../sound-effects/sfx-director.js';
import { designSound, recordedSound } from '../sound-effects/sfx-generator.js';
import { placedNarration } from '../synchronization/timeline-sync.js';
import { loadVoiceProfile } from '../voice/voice-profiles.js';
import { compress } from './compression.js';
import { duck } from './ducking.js';
import { equalize } from './equalization.js';
import { master } from './mastering.js';
import { db, decode, newBus, writeWav, type Bus } from './wav.js';

export interface MixReport {
  master: string; stems: Record<string, string>; durationInFrames: number; targetLufs: number; truePeak: number;
  voice: boolean; music: boolean;
  /** Measured level of the music under the voice, relative to it. */
  musicUnderVoiceDb: number | null;
  effects: { id: string; frame: number; peakDb: number; reason: string }[];
}

/** Piecewise-linear dB automation, evaluated per sample. */
const automation = (points: [number, number][], fps: number) => {
  let k = 0;
  return (i: number) => {
    if (!points.length) return 1;
    const f = (i / SAMPLE_RATE) * fps;
    while (k < points.length - 1 && points[k + 1]![0] <= f) k++;
    const a = points[k]!;
    const b = points[k + 1];
    if (f <= a[0] || !b) return db(a[1]);
    return db(a[1] + ((b[1] - a[1]) * (f - a[0])) / (b[0] - a[0]));
  };
};
const scale = (b: Bus, g: number) => { for (let i = 0; i < b.l.length; i++) { b.l[i]! *= g; b.r[i]! *= g; } };
const active = (b: Bus) => b.l.some((v) => v !== 0);
/** Level in dB over the moments in which `where` is speaking. */
const levelDuring = (b: Bus, where: Bus) => {
  let [s, n] = [0, 0];
  const w = SAMPLE_RATE / 50;
  for (let i = 0; i + w <= b.l.length; i += w) {
    let [k, e] = [0, 0];
    for (let j = i; j < i + w; j++) { k += where.l[j]! ** 2 + where.r[j]! ** 2; e += b.l[j]! ** 2 + b.r[j]! ** 2; }
    if (k / w > 2e-4) { s += e; n += w; }
  }
  return n ? 10 * Math.log10(s / n / 2 + 1e-12) : -120;
};

/** Working level of the voice inside the mix. Everything else is set relative to it. */
const VOICE_LUFS = -18;

/**
 * Builds stems and master from project.json. Voice, cues and picture read the same timeline,
 * so sync cannot drift. Stems stay editable in any audio workstation.
 */
export const mixProject = async (p: Project): Promise<MixReport> => {
  const { spec } = p;
  const timeline = resolveTimeline(spec);
  const n = Math.round((timeline.durationInFrames / spec.fps) * SAMPLE_RATE);
  const at = (frame: number) => Math.round((frame / spec.fps) * SAMPLE_RATE);
  const cfg = (readJson(path.join(p.root, 'BRAND', 'BRAND_CONFIG.json')) as { motion?: { audio?: { lufs?: number; true_peak_dbtp?: number; highpass_hz?: number } } }).motion?.audio ?? {};
  const profile = loadVoiceProfile(p.root, spec.brandId);
  const buses = { voice: newBus(n), music: newBus(n), ambience: newBus(n), sfx: newBus(n) };
  const add = (b: Bus, src: Bus, start: number, gain: (i: number) => [number, number], from = 0, to = src.l.length) => {
    for (let i = Math.max(from, from - start); i < to && start + i - from < n; i++) { const [l, r] = gain(i - from); b.l[start + i - from]! += src.l[i]! * l; b.r[start + i - from]! += src.r[i]! * r; }
  };
  const dir = audioDir(p, 'mixing');
  mkdirSync(dir, { recursive: true });

  // Voice: cleaned, then shaped, then set to its working level.
  const narration = placedNarration(spec);
  if (spec.scenes.some((s) => s.voiceOver) && !narration.length) throw new Error(`"${spec.id}" is narrated but has no recording. Run: motion-lab narrate ${spec.id}`);
  if (narration.length) {
    const asset = selectedAsset(p, 'narration');
    if (!asset) throw new Error('The narration has timing but no recording');
    // afftdn answers 1200 samples late at 48 kHz: pad the end and drop the start, or every word trails the picture.
    const src = decode(asset.file, `aresample=${SAMPLE_RATE},highpass=f=${cfg.highpass_hz ?? 75},apad=pad_len=1200,afftdn=nf=-28,atrim=start_sample=1200,asetpts=PTS-STARTPTS`);
    const edge = 0.012 * SAMPLE_RATE;
    for (const c of narration) {
      const [a, b] = [Math.round(c.clipStart * SAMPLE_RATE), Math.round(c.clipEnd * SAMPLE_RATE)];
      add(buses.voice, src, Math.round(c.at * SAMPLE_RATE), (i) => { const g = Math.min(1, i / edge, (b - a - i) / edge); return [g, g]; }, a, Math.min(b, src.l.length));
    }
  }
  for (const t of spec.audio.tracks) {
    if (!t.file && t.kind !== 'ambience') throw new Error(`Track "${t.id}" (${t.kind}) needs a file`);
    const src = t.file ? decode(path.join(p.root, t.file)) : ambience(n / SAMPLE_RATE);
    const auto = automation(t.automation, spec.fps);
    const start = at(t.startFrame);
    const len = Math.min(src.l.length, n - start);
    const [fi, fo] = [at(t.fadeInFrames), at(t.fadeOutFrames)];
    add(buses[t.kind], src, start, (i) => { const g = db(t.gainDb) * auto(start + i) * (fi ? Math.min(1, i / fi) : 1) * (fo ? Math.min(1, (len - i) / fo) : 1); return [g, g]; });
  }
  const voice = active(buses.voice);
  if (voice) {
    equalize(buses.voice, [{ type: 'peak', hz: 260, q: 1, gainDb: -1.5 }, { type: 'peak', hz: 3400, q: 0.8, gainDb: 1.8 }, { type: 'highshelf', hz: 9500, gainDb: 1 }]);
    compress(buses.voice, { thresholdDb: -21, ratio: 2.8, attackMs: 8, releaseMs: 140 });
    const raw = path.join(dir, 'stem-voice.wav');
    writeWav(raw, buses.voice);
    scale(buses.voice, db(VOICE_LUFS - (await measureLoudness(raw)).lufs));
  }

  // Music: its level under the voice is measured, not assumed.
  if (spec.audio.music) {
    const m = selectedAsset(p, 'music');
    if (!m) throw new Error(`"${spec.id}" needs music. Run: motion-lab music ${spec.id}`);
    add(buses.music, decode(m.file), 0, () => [1, 1]);
  }
  const music = active(buses.music);
  let musicUnderVoiceDb: number | null = null;
  if (music && voice) {
    // Room in the voice's own band, then a level change that follows speech.
    equalize(buses.music, [{ type: 'peak', hz: 2200, q: 0.7, gainDb: -3 }]);
    duck(buses.music, buses.voice, -9);
    const [low, high] = profile?.music?.underVoiceDb ?? [-18, -12];
    const want = (low + high) / 2;
    const ref = levelDuring(buses.voice, buses.voice);
    scale(buses.music, db(want - (levelDuring(buses.music, buses.voice) - ref)));
    musicUnderVoiceDb = +(levelDuring(buses.music, buses.voice) - ref).toFixed(1);
    duck(buses.ambience, buses.voice, -5);
  }

  const effects = placedCues(spec).map((c, i) => {
    const asset = selectedAsset(p, c.id);
    // A different seed per cue: no two hits are the same recording.
    const clip = c.file ? recordedSound(path.join(p.root, c.file)) : asset ? recordedSound(asset.file) : designSound(c.sound, 1000 + i * 37);
    const g = db(c.gainDb);
    add(buses.sfx, clip, at(c.at) - clip.hit, () => [g * Math.min(1, 1 - c.pan), g * Math.min(1, 1 + c.pan)]);
    const peak = clip.l.reduce((m, v, k) => Math.max(m, Math.abs(v), Math.abs(clip.r[k]!)), 0) * g;
    return { id: c.id, sound: c.sound, frame: c.at, seconds: +(c.at / spec.fps).toFixed(3), peakDb: +(20 * Math.log10(peak + 1e-9)).toFixed(1), reason: c.reason, source: c.file ?? (asset ? asset.selected : 'designer') };
  });
  // A light touch only: hits stay hits, syllables stay clear.
  if (voice) duck(buses.sfx, buses.voice, -2.5, { attack: 0.02, release: 0.15, hold: 0.08, lookahead: 0 });

  const sum = newBus(n);
  const stems: Record<string, string> = {};
  for (const [name, b] of Object.entries(buses)) {
    if (!active(b)) continue;
    stems[name] = path.join(dir, `stem-${name}.wav`);
    writeWav(stems[name], b);
    for (let i = 0; i < n; i++) { sum.l[i]! += b.l[i]!; sum.r[i]! += b.r[i]!; }
  }
  // Glue, barely moving: it joins the layers without flattening them.
  const glue = compress(sum, { thresholdDb: -14, ratio: 1.6, attackMs: 25, releaseMs: 220 });
  const peak = sum.l.reduce((m, v, i) => Math.max(m, Math.abs(v), Math.abs(sum.r[i]!)), 0);
  if (peak > 0.89) scale(sum, 0.89 / peak);
  const pre = path.join(dir, 'premaster.wav');
  const out = path.join(dir, 'final-audio.wav');
  writeWav(pre, sum);
  const targetLufs = spec.audio.loudness?.lufs ?? cfg.lufs ?? -14;
  const truePeak = cfg.true_peak_dbtp ?? -1;
  const result = peak ? await master(pre, out, targetLufs, truePeak) : (writeWav(out, sum), null);

  mkdirSync(audioDir(p, 'sound-effects'), { recursive: true });
  writeFileSync(audioDir(p, 'sound-effects', 'effects-manifest.json'), JSON.stringify({ fps: spec.fps, effects }, null, 2));
  writeFileSync(path.join(dir, 'mix-settings.json'), JSON.stringify({ voiceLufs: voice ? VOICE_LUFS : null, musicUnderVoiceDb, glueReductionDb: +glue.toFixed(1), targetLufs, truePeak, result, tracks: spec.audio.tracks }, null, 2));
  return { master: out, stems, durationInFrames: timeline.durationInFrames, targetLufs, truePeak, voice, music, musicUnderVoiceDb, effects };
};
