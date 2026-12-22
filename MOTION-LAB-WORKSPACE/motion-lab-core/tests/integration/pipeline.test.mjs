/**
 * The whole production path on a throwaway brand: generate, install, render 3D in
 * Blender and Three.js, animate, mix, master, approve, deliver, inspect.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { addProject, generate, identify, json, production, put, scene, tempDir } from '../helpers.mjs';

const out = tempDir();
const root = path.join(out, 'render-co');
const cli = (...args) => execFileSync('npx', ['motion-lab', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
const pixels = (file, crop) => spawnSync('ffmpeg', ['-v', 'error', '-i', file, ...(crop ? ['-vf', `crop=${crop}`] : []), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1e9 }).stdout;
const hash = (f) => createHash('sha256').update(pixels(f)).digest('hex');

const SOURCE = `
import { registerRoot, AbsoluteFill } from 'remotion';
import { useMemo } from 'react';
import * as THREE from 'three';
import { BarChart, BlenderShot, Camera2D, createTheme, curves, FontManifestSchema, Grain, KineticText, Layer, morphPath, ParticleField, Production, resolveBrandSystem, ribbon, roundedSlab, StudioRig, surface, terrain, ThreeStage, useClock, useGsap, useScene, useTheme } from '@motion-lab/core';
import config from '../../../BRAND/BRAND_CONFIG.json';
import fonts from '../../../ASSETS/fonts/fonts.json';
import spec from '../project.json';

const Flat = () => {
  const { color, font } = useTheme();
  const { copy } = useScene();
  const { t, tween } = useClock();
  const box = useGsap<HTMLDivElement>((tl, el) => { tl.fromTo(el, { x: 0 }, { x: 200, duration: 1, ease: 'none' }); });
  return (
    <AbsoluteFill style={{ background: color('paper') }}>
      <Camera2D x={t * 40} zoom={1 + t * 0.05}>
        <Layer depth={0.4}><svg width={360} height={300}><path d={morphPath('M60 60H160V160H60Z', 'M110 40L180 170L40 170Z', tween({ dur: 1 }))} fill={color('ink')} /></svg></Layer>
      </Camera2D>
      <div style={{ position: 'absolute', top: 330, left: 20 }}><BarChart data={[{ id: 'a', value: 1 }, { id: 'b', value: 2 }]} width={300} height={80} progress={() => tween({ dur: 0.5 })} color={color('ink')} highlight={{ id: 'b', color: color('signal') }} /></div>
      <div ref={box} style={{ position: 'absolute', top: 560, left: 0, width: 40, height: 40, background: color('signal') }} />
      <KineticText text={copy[0]!} by="char" mask ease={curves.settle} style={{ position: 'absolute', top: 450, left: 20, fontFamily: font('text'), fontWeight: 700, fontSize: 40, color: color('ink') }} />
      <ParticleField count={60} seed={4} color={color('signal')} emit={[0, 0.5]} life={[0.5, 1]} size={[1, 3]} origin={(a) => [a * 360, 640]} direction={-90} spread={40} speed={[100, 300]} drag={1} turbulence={20} />
    </AbsoluteFill>
  );
};
const Three = () => {
  const { color } = useTheme();
  const { t } = useClock();
  const parts = useMemo(() => ({
    slab: roundedSlab(1, 1.6, 0.2, 0.15), ground: terrain(6, 40, 0.2, 0.8),
    band: ribbon(new THREE.CatmullRomCurve3([new THREE.Vector3(-1.5, 0, 0), new THREE.Vector3(0, 1.3, 0.6), new THREE.Vector3(1.5, 0.2, 0)]), () => 0.2, (u) => u * 3),
    signal: surface('satin', color('signal')), paper: surface('paper', color('paper')), metal: surface('metal', color('signal'), { side: THREE.DoubleSide }),
  }), [color]);
  return (
    <AbsoluteFill style={{ background: color('ink') }}>
      <ThreeStage lens={{ position: [1.5, 1.4, 4], target: [0, 0.3, 0], focal: 50 }}>
        <StudioRig panels={[{ position: [-3, 4, 3], size: [3, 3], color: color('paper'), intensity: 8 }, { position: [4, 2, -2], size: [2, 4], color: color('paper'), intensity: 5 }]} />
        <mesh geometry={parts.slab} material={parts.signal} position={[0, 0.5, 0]} rotation={[0, t * 2, 0]} castShadow />
        <mesh geometry={parts.ground} material={parts.paper} position={[0, -0.5, 0]} receiveShadow />
        <mesh geometry={parts.band} material={parts.metal} />
      </ThreeStage>
    </AbsoluteFill>
  );
};
const Cycles = () => <AbsoluteFill style={{ background: useTheme().color('paper') }}><BlenderShot shot="cube" frames={30} /></AbsoluteFill>;

registerRoot(() => <Production spec={spec} theme={createTheme(resolveBrandSystem(config))} fonts={FontManifestSchema.parse(fonts)} overlay={() => <Grain opacity={0.1} />} scenes={{ flat: Flat, three: Three, cycles: Cycles }} />);
`;
const SHOT = `
import math
def build(ctx):
    slab = ctx.builders.rounded_slab("slab", 1.2, 1.6, 0.3, 0.2, ctx.surface("satin", "signal"))
    ctx.bake(slab, lambda t: {"rotation_euler": (0, 0, t * 2)})
    ctx.rigs.softbox("key", (-3, -4, 4), (0, 0, 0), (2, 2), 500)
    ctx.rigs.world(ctx.linear("paper"), 0.4)
    ctx.camera(lambda t: {"position": (0, -6, 1), "target": (0, 0, 0), "focal": 50})
`;

before(() => {
  generate(['render-co', '--name', 'Render Co', '--out', out, '--install']);
  identify(root);
  const cue = (sound, frame) => ({ sound, frame, gainDb: 0, pan: 0, reason: 'test' });
  addProject(root, production('render-co', {
    audio: { tracks: [{ id: 'air', kind: 'ambience', file: null, license: 'Synthesised' }], loudness: { lufs: -20, reason: 'no voice' } },
    scenes: [
      scene('flat', { copy: ['Hello'], transitionOut: { type: 'whip', durationInFrames: 6 }, audio: [cue('pop', 4)] }),
      scene('three', { techniques: ['three'], transitionOut: { type: 'push', durationInFrames: 8 }, audio: [cue('impact', 10)] }),
      scene('cycles', { techniques: ['3d'] }),
    ],
  }), SOURCE);
  put(path.join(root, 'PROJECTS/demo/blender/cube.py'), SHOT);
  put(path.join(root, 'PROJECTS/demo/blender/shots.json'), [{ id: 'cube', script: 'cube.py', frames: 30, samples: 4, transparent: true }]);
}, { timeout: 180_000 });

test('brand project type-checks against the packed core', () => {
  execFileSync('npx', ['tsc', '--noEmit'], { cwd: root, stdio: 'pipe' });
});

test('full film is refused while 3D frames are missing', () => {
  assert.throws(() => cli('master', 'demo'), (e) => /3D frames missing: cube \(30\)/.test(e.stderr));
});

test('Blender renders real geometry with transparency, saves the .blend, and resumes', () => {
  cli('blender', 'demo');
  const frame = path.join(root, 'PROJECTS/demo/renders/3d/cube/0000.png');
  const px = pixels(frame);
  assert.equal(px[3], 0, 'corner should be transparent');
  const mid = (320 * 360 + 180) * 4;
  assert.equal(px[mid + 3], 255, 'centre should be opaque');
  assert.ok(px[mid] > px[mid + 2] * 1.5, 'centre should be the brand colour, lit');
  assert.ok(existsSync(path.join(root, 'PROJECTS/demo/renders/3d/cube.blend')));
  assert.match(cli('blender', 'demo'), /done 0 frames/);
});

test('frames are deterministic, and Three.js draws', () => {
  const f = path.join(root, 'PROJECTS/demo/renders/stills/demo--three.15.png');
  const g = path.join(root, 'PROJECTS/demo/renders/stills/demo--flat.12.png');
  cli('still', 'demo', '--scene', 'three', '--frame', '15'); cli('still', 'demo', '--scene', 'flat', '--frame', '12');
  const first = [hash(f), hash(g)];
  const px = pixels(f, '60:60:150:230');
  let r = 0; let b = 0;
  for (let i = 0; i < px.length; i += 4) { r += px[i]; b += px[i + 2]; }
  assert.ok(r > b * 1.4, `slab should be visible in brand colour (r ${r}, b ${b})`);
  cli('still', 'demo', '--scene', 'three', '--frame', '15'); cli('still', 'demo', '--scene', 'flat', '--frame', '12');
  assert.deepEqual([hash(f), hash(g)], first);
});

test('master, approval gate and final delivery', () => {
  assert.throws(() => cli('final', 'demo'), (e) => /no client approval/.test(e.stderr));
  assert.throws(() => cli('approve', 'demo', '--by', 'Test'), (e) => /no master to approve/.test(e.stderr));
  assert.match(cli('master', 'demo'), /Quality control: PASS/);
  cli('approve', 'demo', '--by', 'Test client');
  cli('final', 'demo');
  const final = path.join(root, 'OUTPUT/final/demo.mp4');
  assert.deepEqual(readFileSync(final), readFileSync(path.join(root, 'OUTPUT/previews/demo.review.mp4')));
  const { facts } = json(`${final}.qc.json`);
  assert.equal(facts.frames, 30 + 30 + 30 - 6 - 8);
  assert.equal(facts.codec, 'h264 High');
  assert.ok(Math.abs(facts.lufs + 20) <= 1.5, `loudness ${facts.lufs}`);
});
