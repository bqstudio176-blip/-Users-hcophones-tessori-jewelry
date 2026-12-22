#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as ml from '../dist/node.js';

const HELP = `motion-lab <command> [project]   (run inside a brand project)

  validate [project]                Brand, isolation, asset and timeline checks
  blender <project> [--shot id]     Render 3D shots; resumes where it stopped
          [--frames 0,40] [--scale 0.5] [--samples 16] [--force]  (--frames writes tests to renders/tests)
  providers                         What can generate voice, music and effects right now
  narrate <project> [--seeds 1,2,3] Record the script, check it, and set every scene's length from it
          [--take n]                Use an earlier take
          [--from file --speaker "Name" --authorization text]   Use a person's own recording
  music <project> [--force]         Compose or generate the score from its brief
  effects <project> [--force]       Fetch effects when the provider is external
  audio <project>                   Mix voice, music, effects and ambience
  still <project> --frame n [--scene id] [--scale 0.5]
  preview <project> [--scene id]    Fast half-size render
  master <project>                  Full-quality master for client review
  approve <project> --by "Name" [--note text]   Record the client's approval
  final <project>                   Deliver to OUTPUT/final (requires approval)
  qc <project> <file>               Inspect a rendered file`;

const { values: o, positionals: [cmd, id, extra] } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(['shot', 'frames', 'scale', 'samples', 'scene', 'frame', 'by', 'note', 'seeds', 'take', 'from', 'speaker', 'authorization'].map((k) => [k, { type: 'string' }]).concat([['force', { type: 'boolean' }], ['help', { type: 'boolean' }]])),
});
const say = (...a) => console.log(...a);
const print = (findings) => findings.forEach((f) => say(`  ${f.level.toUpperCase().padEnd(8)} ${f.check}: ${f.message}${f.where ? `  [${f.where}]` : ''}`));

const check = (project) => {
  const r = ml.validateAll(undefined, project);
  print(r.findings);
  const n = (l) => r.findings.filter((f) => f.level === l).length;
  say(`${r.system?.name ?? 'Unconfigured brand'}: ${n('error')} errors, ${n('pending')} pending decisions, ${n('warning')} warnings`);
  if (n('error')) throw new Error('Validation failed. Nothing was rendered.');
  return r;
};
const progress = () => {
  let last = -1;
  return (p) => { const k = Math.floor(p * 10); if (k > last) { last = k; say(`  ${k * 10}%`); } };
};
const inspect = async (p, file, audio) => {
  const { spec } = p;
  const cfg = ml.readJson(path.join(p.root, 'BRAND', 'BRAND_CONFIG.json')).motion?.audio ?? {};
  const report = await ml.qualityControl(file, {
    width: spec.width, height: spec.height, fps: spec.fps, durationInFrames: ml.resolveTimeline(spec).durationInFrames,
    lufs: audio?.targetLufs ?? spec.audio.loudness?.lufs ?? cfg.lufs, truePeak: audio?.truePeak ?? cfg.true_peak_dbtp,
  });
  say('Quality control:', report.pass ? 'PASS' : 'FAIL', report.facts);
  print(report.findings);
  writeFileSync(`${file}.qc.json`, JSON.stringify({ ...report, file: path.basename(file) }, null, 2));
  if (!report.pass) throw new Error('Quality control failed');
};
const withSession = async (p, fn, scene) => {
  const s = await ml.openSession(p, scene);
  try { return await fn(s); } finally { s.close(); }
};

const main = async () => {
  if (!cmd || o.help) return say(HELP);
  if (cmd === 'validate') return void check(id);
  if (cmd === 'providers') {
    for (const p of Object.values(ml.providers)) { const s = await p.status(); say(`${s.ready ? 'READY  ' : 'MISSING'} ${p.id.padEnd(11)} ${p.capabilities.join(', ').padEnd(30)} ${s.detail}`); }
    return;
  }
  if (!id) throw new Error(`"${cmd}" needs a project id\n\n${HELP}`);
  const p = ml.loadProject(ml.findBrandRoot(), id);
  const { spec } = p;
  const previews = path.join(p.root, 'OUTPUT', 'previews');
  const reviewFile = path.join(previews, `${spec.outputName}.review.mp4`);
  const stamp = `${reviewFile}.hash`;

  switch (cmd) {
    case 'blender': {
      check(id);
      const shots = o.shot ? [o.shot] : ml.readJson(path.join(p.dir, 'blender', 'shots.json')).map((s) => s.id);
      const frames = o.frames?.split(',').map(Number);
      if (o.scale && !frames) throw new Error('--scale only applies to test frames: add --frames');
      for (const shot of shots) {
        const r = await ml.renderShot(p, shot, {
          frames, scale: o.scale && Number(o.scale), samples: o.samples && Number(o.samples), force: o.force || !!frames,
          outDir: frames && path.join(p.renders, 'tests', shot), log: say,
        });
        say(`${shot}: ${r.out}`);
      }
      return;
    }
    case 'narrate': {
      if (o.from && !(o.speaker && o.authorization)) throw new Error('A recording needs --speaker and --authorization: whose voice it is and who allowed its use');
      const r = await ml.narrate(p, {
        seeds: o.seeds?.split(',').map(Number), take: o.take && Number(o.take), log: say,
        from: o.from && { file: path.resolve(o.from), speaker: o.speaker, authorization: o.authorization },
      });
      return say(r, '\nScene lengths changed: update blender/shots.json before rendering 3D.');
    }
    case 'music': return say((await ml.produceMusic(p, o.force)) ?? 'The current score already matches the brief and the timeline');
    case 'effects': return say(await ml.produceEffects(p, o.force));
    case 'audio': return say(await ml.mixProject(p));
    case 'still': {
      check(id);
      const comp = o.scene ? `${spec.id}--${o.scene}` : spec.id;
      mkdirSync(path.join(p.renders, 'stills'), { recursive: true });
      return withSession(p, async (s) => {
        for (const f of (o.frame ?? '0').split(',').map(Number)) say(await ml.still(s, comp, f, path.join(p.renders, 'stills', `${comp}.${f}.png`), Number(o.scale ?? 1)));
      }, o.scene);
    }
    case 'preview': {
      check(id);
      const file = path.join(previews, `${spec.outputName}${o.scene ? `.${o.scene}` : ''}.draft.mp4`);
      await withSession(p, (s) => ml.renderFilm(s, { profile: 'draft', output: file, scene: o.scene, onProgress: progress() }), o.scene);
      say(await ml.contactSheet(file, file.replace(/mp4$/, 'sheet.png')));
      return say(file);
    }
    case 'master': {
      check(id);
      const hash = ml.productionHash(p);
      const { audio } = await withSession(p, (s) => ml.renderFilm(s, { profile: 'master', output: reviewFile, onProgress: progress() }));
      await inspect(p, reviewFile, audio);
      const heard = await ml.audioQuality(p, reviewFile, audio);
      say('Audio quality:', heard.pass ? 'PASS' : 'FAIL', heard.facts);
      print(heard.findings);
      if (!heard.pass) throw new Error('Audio quality control failed: ' + heard.report);
      writeFileSync(stamp, hash);
      await ml.contactSheet(reviewFile, reviewFile.replace(/mp4$/, 'sheet.png'));
      return say(reviewFile);
    }
    case 'approve': {
      if (!o.by) throw new Error('--by "<name>" is required: an approval belongs to a person');
      const { findings } = check(id);
      const hash = ml.productionHash(p);
      if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== hash) throw new Error('The current version has no master to approve. Run: motion-lab master ' + id);
      return say(ml.approve(p, o.by, o.note ?? '', findings.filter((f) => f.level === 'pending').map((f) => f.message)));
    }
    case 'final': {
      check(id);
      const a = ml.requireApproval(p);
      if (!existsSync(reviewFile) || readFileSync(stamp, 'utf8') !== a.hash) throw new Error('The approved master is not on disk. Run: motion-lab master ' + id);
      const file = path.join(p.root, 'OUTPUT', 'final', `${spec.outputName}.mp4`);
      mkdirSync(path.dirname(file), { recursive: true });
      // The approved file is the delivered file: no second render that could differ.
      copyFileSync(reviewFile, file);
      await inspect(p, file);
      return say(file);
    }
    case 'qc': return inspect(p, path.resolve(extra ?? reviewFile));
    default: throw new Error(`Unknown command "${cmd}"\n\n${HELP}`);
  }
};
main().catch((e) => { console.error(`\n${e.message}`); process.exit(1); });
