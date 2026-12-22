import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { resolveTimeline } from '../motion/timeline.js';
import { exec } from '../../utilities/exec.js';
import { readJson, type Project } from '../../utilities/project.js';
import { SAMPLE_RATE, ambience, room, synth, type Clip } from './synth.js';

const db = (v: number) => 10 ** (v / 20);
type Bus = { l: Float32Array; r: Float32Array };
const bus = (n: number): Bus => ({ l: new Float32Array(n), r: new Float32Array(n) });

export const writeWav = (file: string, b: Bus) => {
  const n = b.l.length;
  const buf = Buffer.alloc(44 + n * 6);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 6, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24); buf.writeUInt32LE(SAMPLE_RATE * 6, 28);
  buf.writeUInt16LE(6, 32); buf.writeUInt16LE(24, 34); buf.write('data', 36); buf.writeUInt32LE(n * 6, 40);
  for (let i = 0; i < n; i++) for (const [k, ch] of [b.l, b.r].entries()) {
    buf.writeIntLE(Math.round(Math.max(-1, Math.min(1, ch[i]!)) * 8388607), 44 + i * 6 + k * 3, 3);
  }
  writeFileSync(file, buf);
};

const decode = (file: string, filter?: string): Bus => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, ...(filter ? ['-af', filter] : []), '-f', 'f32le', '-ac', '2', '-ar', String(SAMPLE_RATE), '-'], { maxBuffer: 2 ** 31 - 1 });
  if (r.status !== 0) throw new Error(`Cannot decode ${file}: ${r.stderr}`);
  const n = Math.floor(r.stdout.length / 8);
  const b = bus(n);
  for (let i = 0; i < n; i++) { b.l[i] = r.stdout.readFloatLE(i * 8); b.r[i] = r.stdout.readFloatLE(i * 8 + 4); }
  return b;
};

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

/** Lowers `target` while `key` is speaking. 20 ms attack, 350 ms release. */
export const duck = (target: Bus, key: Bus, amountDb: number, threshold = 0.02) => {
  let env = 0;
  let gain = 1;
  const floor = db(amountDb);
  for (let i = 0; i < target.l.length; i++) {
    env = Math.max(Math.abs(key.l[i]!), Math.abs(key.r[i]!), env * 0.9995);
    const want = env > threshold ? floor : 1;
    gain += (want - gain) * (want < gain ? 1 / (0.02 * SAMPLE_RATE) : 1 / (0.35 * SAMPLE_RATE));
    target.l[i]! *= gain;
    target.r[i]! *= gain;
  }
};

export interface MixReport { master: string; stems: string[]; durationInFrames: number; targetLufs: number; truePeak: number; voice: boolean }

/**
 * Builds stems and master from project.json. Cue times come from the same
 * timeline that places the picture, so sync cannot drift. Stems stay editable in any DAW.
 */
export const mixProject = async (p: Project): Promise<MixReport> => {
  const { spec } = p;
  const timeline = resolveTimeline(spec);
  const samples = Math.round((timeline.durationInFrames / spec.fps) * SAMPLE_RATE);
  const at = (frame: number) => Math.round((frame / spec.fps) * SAMPLE_RATE);
  const cfg = (readJson(path.join(p.root, 'BRAND', 'BRAND_CONFIG.json')) as { motion?: { audio?: { lufs?: number; true_peak_dbtp?: number; highpass_hz?: number } } }).motion?.audio ?? {};
  const buses = { voice: bus(samples), music: bus(samples), ambience: bus(samples), sfx: bus(samples) };

  const cues = timeline.scenes.flatMap((s) => s.scene.audio.map((c) => ({ ...c, at: s.from + c.frame, scene: s.scene.id })));
  cues.forEach((cue, n) => {
    // A different seed per cue: no two hits are the same recording.
    const c: Clip = room(synth[cue.sound](1000 + n * 37), cue.sound === 'impact' ? 0.16 : 0.1);
    const start = at(cue.at) - c.hit;
    const [gl, gr] = [db(cue.gainDb) * Math.min(1, 1 - cue.pan), db(cue.gainDb) * Math.min(1, 1 + cue.pan)];
    for (let i = Math.max(0, -start); i < c.l.length && start + i < samples; i++) {
      buses.sfx.l[start + i]! += c.l[i]! * gl;
      buses.sfx.r[start + i]! += c.r[i]! * gr;
    }
  });

  for (const t of spec.audio.tracks) {
    if (!t.file && t.kind !== 'ambience') throw new Error(`Track "${t.id}" (${t.kind}) needs a file`);
    const clean = t.kind === 'voice' ? `highpass=f=${cfg.highpass_hz ?? 75},afftdn=nf=-28,acompressor=threshold=-21dB:ratio=2.8:attack=8:release=140` : undefined;
    const src = t.file ? decode(path.join(p.root, t.file), clean) : ambience(samples / SAMPLE_RATE);
    const auto = automation(t.automation, spec.fps);
    const start = at(t.startFrame);
    const len = Math.min(src.l.length, samples - start);
    const [fi, fo] = [at(t.fadeInFrames), at(t.fadeOutFrames)];
    for (let i = 0; i < len; i++) {
      const g = db(t.gainDb) * auto(start + i) * (fi ? Math.min(1, i / fi) : 1) * (fo ? Math.min(1, (len - i) / fo) : 1);
      buses[t.kind].l[start + i]! += src.l[i]! * g;
      buses[t.kind].r[start + i]! += src.r[i]! * g;
    }
  }
  const voice = spec.audio.tracks.some((t) => t.kind === 'voice');
  if (voice) { duck(buses.music, buses.voice, -10); duck(buses.ambience, buses.voice, -6); }

  const dir = path.join(p.renders, 'audio');
  mkdirSync(dir, { recursive: true });
  const stems = Object.entries(buses).filter(([, b]) => b.l.some((v) => v !== 0)).map(([name, b]) => {
    const f = path.join(dir, `stem-${name}.wav`);
    writeWav(f, b);
    return f;
  });
  const sum = bus(samples);
  for (const b of Object.values(buses)) for (let i = 0; i < samples; i++) { sum.l[i]! += b.l[i]!; sum.r[i]! += b.r[i]!; }
  // Headroom for the pre-master: loudnorm sets the final level.
  const peak = sum.l.reduce((m, v, i) => Math.max(m, Math.abs(v), Math.abs(sum.r[i]!)), 0);
  if (peak > 0.89) for (let i = 0; i < samples; i++) { sum.l[i]! *= 0.89 / peak; sum.r[i]! *= 0.89 / peak; }
  const pre = path.join(dir, 'premaster.wav');
  const master = path.join(dir, 'master.wav');
  writeWav(pre, sum);

  const targetLufs = spec.audio.loudness?.lufs ?? cfg.lufs ?? -14;
  const truePeak = cfg.true_peak_dbtp ?? -1.5;
  const base = `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11`;
  let filter = 'anull';
  if (peak > 0) {
    const { stderr } = await exec('ffmpeg', ['-hide_banner', '-i', pre, '-af', `${base}:print_format=json`, '-f', 'null', '-']);
    const m = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1)) as Record<string, string>;
const gain = targetLufs - Number(m.input_i);
    // Second loudnorm pass is linear only while the peaks fit. Past that it turns dynamic and
    // pumps quiet backgrounds, so sparse mixes get plain gain and an oversampled peak limiter.
    filter = Number(m.input_tp) + gain <= truePeak
      ? `${base}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
      : `volume=${gain.toFixed(2)}dB,aresample=192000,alimiter=limit=${db(truePeak - 0.3).toFixed(4)}:attack=3:release=80:level=false:latency=true`;
  }
  await exec('ffmpeg', ['-y', '-v', 'error', '-i', pre, '-af', `${filter},aresample=${SAMPLE_RATE}`, '-c:a', 'pcm_s24le', master]);
  writeFileSync(path.join(dir, 'cue-sheet.json'), JSON.stringify({ fps: spec.fps, durationInFrames: timeline.durationInFrames, cues, tracks: spec.audio.tracks }, null, 2));
  return { master, stems, durationInFrames: timeline.durationInFrames, targetLufs, truePeak, voice };
};
