import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import * as ml from '../../dist/node.js';
import { spawnSync } from 'node:child_process';
import { addProject, generate, identify, production, scene, tempDir } from '../helpers.mjs';

const cue = (sound, frame) => ({ sound, frame, gainDb: 0, pan: 0, reason: 'test' });
const spec = (scenes) => ml.ProductionSchema.parse(production('x', { scenes }));

test('timeline: total equals durations minus overlaps, and scenes touch exactly', () => {
  const t = ml.resolveTimeline(spec([
    scene('a', { transitionOut: { type: 'wipe', durationInFrames: 10 } }),
    scene('b', { durationInFrames: 45, transitionOut: { type: 'cut', durationInFrames: 0 } }),
    scene('c'),
  ]));
  assert.equal(t.durationInFrames, 30 + 45 + 30 - 10);
  assert.deepEqual(t.scenes.map((s) => [s.from, s.end]), [[0, 30], [20, 65], [65, 95]]);
});

test('timeline: rejects impossible timing', () => {
  const tr = (n) => ({ type: 'wipe', durationInFrames: n });
  assert.throws(() => ml.resolveTimeline(spec([scene('a', { transitionOut: tr(16) }), scene('b', { transitionOut: tr(16) }), scene('c')])), /transitions need 32f/);
  assert.throws(() => ml.resolveTimeline(spec([scene('a', { transitionOut: tr(4) })])), /Last scene/);
  assert.throws(() => ml.resolveTimeline(spec([scene('a'), scene('a')])), /Duplicate/);
  assert.throws(() => ml.resolveTimeline(spec([scene('a', { audio: [cue('pop', 30)] })])), /outside the scene/);
});

test('colour: contrast and exact conversion', () => {
  assert.deepEqual(ml.hexToRgb('#1a2B3c'), [26, 43, 60]);
  assert.equal(Math.round(ml.contrast('#000000', '#ffffff')), 21);
  assert.throws(() => ml.hexToRgb('red'));
});

test('synth: deterministic, audible, never clips, and hits where it says', () => {
  for (const [name, make] of Object.entries(ml.synth)) {
    const [a, b] = [make(5), make(5)];
    assert.deepEqual(a.l, b.l, `${name} is not deterministic`);
    const peak = a.l.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak > 0.03 && peak <= 1, `${name} peak ${peak}`);
    assert.ok(a.hit >= 0 && a.hit <= a.l.length, name);
  }
});

test('mix: cue lands on its frame, length is sample-exact', async () => {
  const out = tempDir();
  generate(['mixer', '--name', 'Mixer', '--out', out]);
  const root = path.join(out, 'mixer');
  identify(root);
  addProject(root, production('mixer', {
    scenes: [scene('a', { durationInFrames: 60, transitionOut: { type: 'wipe', durationInFrames: 12 } }), scene('b', { durationInFrames: 60, audio: [cue('impact', 18)] })],
  }));
  const r = await ml.mixProject(ml.loadProject(root, 'demo'));
  const pcm = spawnSync('ffmpeg', ['-v', 'error', '-i', r.master, '-f', 'f32le', '-ac', '1', '-'], { maxBuffer: 1e9 }).stdout;
  assert.equal(pcm.length / 4, (108 / 30) * 48000);
  let first = 0;
  while (Math.abs(pcm.readFloatLE(first * 4)) < 0.01) first++;
  assert.ok(Math.abs(first / 48000 - (48 + 18) / 30) < 1 / 60, `onset at ${first / 48000}s, expected 2.2s`);
});

test('mix: music is lowered while the voice speaks and recovers after', () => {
  const n = 48000 * 4;
  const flat = () => ({ l: new Float32Array(n).fill(0.5), r: new Float32Array(n).fill(0.5) });
  const music = flat();
  const voice = flat();
  voice.l.fill(0, 48000); voice.r.fill(0, 48000);
  ml.duck(music, voice, -10);
  assert.ok(Math.abs(20 * Math.log10(music.l[40000] / 0.5) + 10) < 0.5);
  assert.ok(music.l[n - 1] > 0.49);
});
