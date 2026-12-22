import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import * as ml from '../../dist/node.js';
import { addProject, generate, identify, json, production, put, scene, tempDir } from '../helpers.mjs';

const profile = (brandId, over = {}) => ({
  brandId, status: 'proposed', approvedBy: null,
  voice: { provider: 'mock', model: 'tone', voiceId: 'v1', design: 'test', language: 'es', accent: 'test', characteristics: ['a'], personality: ['b'], speed: 1, expressiveness: 0.5, seed: 1, clonedFrom: null },
  pronunciation: [{ word: 'reel', say: 'ril' }], forbiddenStyles: ['robot'], music: { character: ['a'], instruments: ['b'], avoid: ['c'], underVoiceDb: [-18, -12] }, ...over,
});
const line = (text) => ({ text, direction: 'calm', lead: 10, tail: 12 });
const extra = { visualConcept: 'x', primaryElement: 'x', secondaryElements: ['x'], soundDesign: 'x', implementation: 'x' };
const brief = (ids) => ({ title: 't', style: 'editorial', intent: 'i', tempo: 84, key: { root: 50, mode: 'dorian' }, prompt: 'p', arc: ids.map((s, i) => ({ scene: s, intensity: 0.4 + i * 0.4, mood: 'm' })) });

const narrated = () => {
  const dir = tempDir();
  generate(['alpha-brand', '--name', 'Alpha', '--out', dir]);
  const root = path.join(dir, 'alpha-brand');
  identify(root);
  put(path.join(root, 'BRAND/audio-profile.json'), profile('alpha-brand'));
  addProject(root, production('alpha-brand', {
    narration: { required: true, reason: 'story' },
    audio: { voice: { provider: 'mock' }, music: { provider: 'composer', seed: 3, brief: brief(['a', 'b']) }, tracks: [], loudness: null },
    scenes: [
      scene('a', { ...extra, voiceOver: line('Yo publicaba lo que funcionaba'), transitionOut: { type: 'whip', durationInFrames: 6 }, audio: [{ sound: 'topple', frame: -2, word: 'funcionaba', reason: 'falls' }] }),
      scene('b', { ...extra, voiceOver: line('Hazlo con miedo pero hazlo'), audio: [{ sound: 'lamp', frame: 0, word: 'hazlo#2', reason: 'light' }, { sound: 'ring', frame: 30, reason: 'gold' }] }),
    ],
  }));
  return { root, p: () => ml.loadProject(root, 'demo') };
};

test('word alignment keeps the script and takes its times from what was heard', () => {
  const heard = [['Yo', 0], ['publicava', 1], ['que', 3], ['funcionaba.', 4]].map(([text, s]) => ({ text, start: s, end: s + 0.5 }));
  const w = ml.alignScript(['Yo', 'publicaba', 'lo', 'que', 'funcionaba'], heard);
  assert.deepEqual(w.map((x) => x.text), ['Yo', 'publicaba', 'lo', 'que', 'funcionaba']);
  assert.equal(w[1].start, 1);
  assert.ok(w[2].start >= 1.5 && w[2].end <= 3);
  assert.equal(w[4].start, 4);
  assert.equal(ml.similarity(['Hazlo', 'con', 'miedo'], ['hazlo,', 'con', 'miedo']), 1);
  assert.ok(ml.similarity(['uno', 'dos'], ['tres', 'cuatro']) === 0);
});

test('pronunciation changes what is said, never the script, and only whole words', () => {
  assert.equal(ml.applyPronunciation('Un reel, no un reelato', [{ word: 'reel', say: 'ril' }]), 'Un ril, no un reelato');
});

test('ducking lowers music before the first syllable and lets it return', () => {
  const n = 48000 * 4;
  const [m, v] = [ml.newBus(n), ml.newBus(n)];
  m.l.fill(0.5); m.r.fill(0.5);
  for (let i = 48000; i < 96000; i++) v.l[i] = v.r[i] = 0.3 * Math.sin(i / 20);
  ml.duck(m, v, -10);
  assert.ok(m.l[40000] > 0.49 && m.l[48000] < 0.35 && Math.abs(m.l[90000] - 0.158) < 0.01 && m.l[n - 1] > 0.45);
});

test('compression reduces only what is above the threshold; clipping and silence are found', () => {
  const b = ml.newBus(48000);
  for (let i = 0; i < 48000; i++) b.l[i] = b.r[i] = Math.sin(i / 10) * (i < 24000 ? 0.02 : 0.8);
  ml.compress(b, { thresholdDb: -20, ratio: 4, attackMs: 2, releaseMs: 50 });
  const max = (a, z) => Math.max(...b.l.subarray(a, z));
  assert.ok(Math.abs(max(5000, 20000) - 0.02) < 0.001);
  assert.ok(max(40000, 48000) < 0.35);
  const c = ml.newBus(48000 * 3);
  c.l.fill(1, 10, 20);
  assert.equal(ml.findClipping(c), 1);
  assert.equal(ml.findSilence(c, 48000).length, 1);
});

test('the score is deterministic, original per seed, and follows the arc', () => {
  const req = { brief: brief(['a', 'b']), seconds: 12, scenes: [{ id: 'a', start: 0, end: 6 }, { id: 'b', start: 6, end: 12 }], hits: [], seed: 1 };
  const [x, y, z] = [ml.compose(req), ml.compose(req), ml.compose({ ...req, seed: 2 })];
  assert.deepEqual(x.l.subarray(0, 2000), y.l.subarray(0, 2000));
  assert.notDeepEqual(x.l.subarray(20000, 90000), z.l.subarray(20000, 90000));
  const rms = (a, b) => Math.sqrt(x.l.subarray(a * 48000, b * 48000).reduce((s, v) => s + v * v, 0));
  assert.ok(rms(6.5, 10) > rms(0.5, 4) * 1.15, 'the second scene should be fuller');
});

test('narration sets scene lengths, anchors cues to words, and nothing is overwritten', async () => {
  const { root, p } = narrated();
  assert.ok(ml.validateAll(root, 'demo').findings.some((f) => f.check === 'narration' && f.level === 'error'), 'unrecorded narration blocks');
  await assert.rejects(ml.mixProject(p()), /outside the scene|has no measured narration|has no recording/);
  await ml.narrate(p());
  await ml.narrate(p());
  const q = p();
  assert.ok(existsSync(path.join(q.dir, 'audio/narration/narration.take-1.wav')) && existsSync(path.join(q.dir, 'audio/narration/narration.take-2.wav')));
  const [a, b] = q.spec.scenes;
  assert.equal(Math.round(a.voiceOver.timing.words[0].start * 30), 10);
  const spoken = a.voiceOver.timing.words.at(-1).end - a.voiceOver.timing.words[0].start;
  assert.ok(Math.abs(a.durationInFrames - (22 + spoken * 30)) <= 1);
  assert.ok(ml.wordTime(b, 'hazlo#2').start > ml.wordTime(b, 'hazlo').start);
  assert.throws(() => ml.wordTime(b, 'nunca'), /does not say/);

  await ml.produceMusic(q);
  assert.equal(await ml.produceMusic(p()), null, 'an up-to-date score is kept');
  const before = ml.productionHash(p());
  const mix = await ml.mixProject(p());
  assert.equal(ml.productionHash(p()), before, 'mixing does not invalidate an approval');
  assert.deepEqual(Object.keys(mix.stems).sort(), ['music', 'sfx', 'voice']);
  assert.ok(mix.musicUnderVoiceDb >= -18 && mix.musicUnderVoiceDb <= -12, `${mix.musicUnderVoiceDb}`);
  const m = await ml.measureLoudness(mix.master);
  assert.ok(Math.abs(m.lufs + 16) < 0.7, `${m.lufs} LUFS`);
  assert.ok(m.truePeak <= -1.4, `${m.truePeak} dBTP`);
  // The beep for the first word must sound exactly where the picture expects it.
  const v = ml.decode(mix.stems.voice);
  const onset = v.l.findIndex((x) => Math.abs(x) > 0.03) / 48000;
  assert.ok(Math.abs(onset - 10 / 30) < 0.02, `voice starts at ${onset}`);
  assert.equal(ml.measureOffset(mix.master, mix.master), 0);
  // Test signals can never pass as a finished film.
  const r = await ml.audioQuality(p(), mix.master, mix);
  assert.equal(r.pass, false);
  assert.ok(r.findings.some((f) => f.message.includes('test signal')));
  assert.match(readFileSync(r.report, 'utf8'), /Provenance/);
});

test('a 3D shot takes its length from the scenes it covers', async () => {
  const { p } = narrated();
  await ml.narrate(p());
  const q = p();
  const t = ml.resolveTimeline(q.spec);
  const shot = (o) => ml.ShotSchema.parse({ id: 's', script: 's.py', ...o });
  assert.equal(ml.shotFrames(q, shot({ scenes: ['a', 'b'] })), t.durationInFrames);
  assert.equal(ml.shotFrames(q, shot({ scenes: ['b'] })), q.spec.scenes[1].durationInFrames);
  assert.throws(() => ml.shotFrames(q, shot({ scenes: ['zzz'] })), /unknown scene/);
  assert.throws(() => ml.shotFrames(q, shot({})), /frames or scenes/);
});

test('frames of an earlier version of a shot are cleared, finished current ones are kept', () => {
  const out = tempDir();
  const script = path.join(out, 's.py');
  const frame = path.join(out, '0000.png');
  const job = (words, extra = {}) => ({ frameCount: 2, words, only: null, force: false, ...extra });
  writeFileSync(script, 'a'); writeFileSync(frame, 'x');
  assert.equal(ml.clearStaleFrames(out, job([1]), [script]), 1, 'unknown origin');
  writeFileSync(frame, 'x');
  assert.equal(ml.clearStaleFrames(out, job([1], { only: [0] }), [script]), 0, 'same shot resumes');
  assert.ok(existsSync(frame));
  assert.equal(ml.clearStaleFrames(out, job([2]), [script]), 1, 'new word times');
  writeFileSync(frame, 'x'); writeFileSync(script, 'b');
  assert.equal(ml.clearStaleFrames(out, job([2]), [script]), 1, 'new script');
});

test('changing a line after recording it is caught, and a voice never crosses brands', async () => {
  const { root, p } = narrated();
  await ml.narrate(p());
  await ml.produceMusic(p());
  const f = path.join(root, 'PROJECTS/demo/project.json');
  const s = json(f);
  s.scenes[0].voiceOver.text = 'Yo publicaba lo que gustaba';
  put(f, s);
  const mix = await ml.mixProject(p());
  assert.ok((await ml.audioQuality(p(), mix.master, mix)).findings.some((x) => x.message.includes('changed after')));
  put(path.join(root, 'BRAND/audio-profile.json'), profile('other-brand'));
  await assert.rejects(ml.narrate(p()), /never reused/);
});

test('a recorded human voice replaces the synthetic one', async () => {
  const { p } = narrated();
  await ml.narrate(p());
  const file = path.join(tempDir(), 'me.wav');
  writeFileSync(file, readFileSync(path.join(p().dir, 'audio/narration/narration.take-1.wav')));
  const g = ml.storeAsset(p(), 'narration', 'voice', 'x', (await import('../../dist/audio-studio/providers/fallback-providers/recorded-voice.js')).recordedVoice(file, 'Ana', 'Signed release'));
  assert.match(g, /take-2\.wav$/);
  const a = ml.selectedAsset(p(), 'narration');
  assert.equal(a.take.provenance.syntheticVoice, false);
  assert.equal(a.take.provenance.license, 'Signed release');
});

test('ElevenLabs: the official SDK sends the documented requests (local server, no real generation)', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d)).on('end', () => {
      const raw = Buffer.concat(parts).toString();
      seen.push({ url: req.url, key: req.headers['xi-api-key'], body: raw.startsWith('{') ? JSON.parse(raw) : raw });
      if (req.url.includes('with-timestamps')) {
        const characters = [...'[calm] Hola mundo'];
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ audio_base64: Buffer.from('mp3').toString('base64'), alignment: { characters, character_start_times_seconds: characters.map((_, i) => i / 10), character_end_times_seconds: characters.map((_, i) => (i + 1) / 10) } }));
      }
      if (req.url.includes('sound-generation')) { res.statusCode = 401; res.setHeader('content-type', 'application/json'); return res.end('{"detail":"bad sk_secret123"}'); }
      res.setHeader('content-type', 'audio/mpeg');
      return res.end('mp3');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const e = ml.elevenLabs(async () => new ElevenLabsClient({ apiKey: 'sk_secret123', baseUrl: url, maxRetries: 0 }));
    const prof = profile('x'); prof.voice.model = ml.ELEVENLABS_MODELS.voice;
    const v = await e.voice({ text: 'Hola mundo', direction: 'calm', profile: prof, seed: 5 });
    assert.deepEqual(v.words.map((w) => w.text), ['Hola', 'mundo']);
    assert.match(seen[0].url, /^\/v1\/text-to-speech\/v1\/with-timestamps/);
    assert.equal(seen[0].body.model_id, 'eleven_v4');
    assert.equal(seen[0].body.language_code, 'es');
    assert.equal(seen[0].key, 'sk_secret123');
    await e.music({ brief: { ...brief(['a']), instrumental: true }, seconds: 30, scenes: [], hits: [], seed: 1 });
    assert.match(seen[1].url, /^\/v1\/music/);
    assert.deepEqual([seen[1].body.model_id, seen[1].body.music_length_ms, seen[1].body.force_instrumental], ['music_v2_5', 30000, true]);
    await assert.rejects(e.sfx({ sound: 'x', prompt: 'door', seconds: 1, seed: 1 }), (err) => /sound generation failed/.test(err.message) && !err.message.includes('secret123'));
    assert.equal(seen[2].body.model_id, 'eleven_text_to_sound_v3');
  } finally { server.close(); }
});

test('without a key ElevenLabs says what is missing and nothing takes its place', async () => {
  const k = process.env.ELEVENLABS_API_KEY; delete process.env.ELEVENLABS_API_KEY;
  await assert.rejects(ml.requireProvider('elevenlabs', 'voice'), /ELEVENLABS_API_KEY/);
  if (k) process.env.ELEVENLABS_API_KEY = k;
});
