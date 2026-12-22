import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import { resolveBrandSystem } from '../validation/schemas.js';
import { exec } from '../utilities/exec.js';
import { readJson, type Project } from '../utilities/project.js';

const CORE_BLENDER = fileURLToPath(new URL('../../blender/', import.meta.url));

/** Either the full application, or Python with the official `bpy` module. Both run the same scripts. */
export const findBlender = (): { cmd: string; prefix: string[]; version: string } | null => {
  const venv = path.join(homedir(), '.motion-lab', 'blender-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const candidates = [process.env.MOTION_LAB_BLENDER, venv, 'blender', '/Applications/Blender.app/Contents/MacOS/Blender'].filter((c): c is string => !!c);
  for (const cmd of candidates) {
    if (path.isAbsolute(cmd) && !existsSync(cmd)) continue;
    const python = /python/i.test(path.basename(cmd));
    const r = spawnSync(cmd, python ? ['-c', 'import bpy; print("Blender", bpy.app.version_string)'] : ['--version'], { encoding: 'utf8' });
    const version = r.stdout?.match(/Blender (\d+\.\d+\.\d+)/)?.[1];
    if (r.status === 0 && version) return { cmd, prefix: python ? [] : ['--background', '--factory-startup', '--python-exit-code', '1', '--python'], version };
  }
  return null;
};

export const ShotSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** Python file in the project's blender/ folder, exposing build(ctx). */
  script: z.string().regex(/^[\w-]+\.py$/),
  frames: z.int().positive(),
  samples: z.int().positive().default(64),
  noiseThreshold: z.number().positive().default(0.02),
  /** ACCURATE denoises the guide passes too; FAST is enough when they are already clean. */
  prefilter: z.enum(['ACCURATE', 'FAST']).default('ACCURATE'),
  transparent: z.boolean().default(false),
  motionBlur: z.boolean().default(true),
  params: z.record(z.string(), z.unknown()).default({}),
});

export interface ShotOptions { scale?: number; samples?: number; frames?: number[]; force?: boolean; outDir?: string; log?: (l: string) => void }

export const renderShot = async (p: Project, shotId: string, o: ShotOptions = {}) => {
  const blender = findBlender();
  if (!blender) throw new Error('Blender not found. Run shared-tools/setup/setup.sh, install Blender, or set MOTION_LAB_BLENDER');
  const shots = z.array(ShotSchema).parse(readJson(path.join(p.dir, 'blender', 'shots.json')));
  const shot = shots.find((s) => s.id === shotId);
  if (!shot) throw new Error(`Shot "${shotId}" not in blender/shots.json (${shots.map((s) => s.id).join(', ')})`);
  const system = resolveBrandSystem(readJson(path.join(p.root, 'BRAND', 'BRAND_CONFIG.json')));
  const out = o.outDir ?? path.join(p.renders, '3d', shotId);
  mkdirSync(out, { recursive: true });
  const job = {
    script: path.join(p.dir, 'blender', shot.script), core: CORE_BLENDER, out,
    source: o.outDir ? null : path.join(p.renders, '3d', `${shotId}.blend`),
    width: spec(p.spec.width, o.scale), height: spec(p.spec.height, o.scale), fps: p.spec.fps,
    frameCount: shot.frames, only: o.frames ?? null, force: o.force ?? false,
    samples: o.samples ?? shot.samples, noiseThreshold: shot.noiseThreshold, prefilter: shot.prefilter,
    transparent: shot.transparent, motionBlur: shot.motionBlur, palette: system.palette, params: shot.params,
  };
  const jobFile = path.join(out, 'job.json');
  writeFileSync(jobFile, JSON.stringify(job, null, 2));
  await exec(blender.cmd, [...blender.prefix, path.join(CORE_BLENDER, 'scripts', 'render_shot.py'), '--', jobFile], { onLine: (l) => { if (l.startsWith('[shot]')) o.log?.(l); } });
  return { out, shot };
};
const spec = (v: number, scale = 1) => Math.round((v * scale) / 2) * 2;

/** A shot is complete when every frame exists at full size and is not empty. */
export const missingFrames = (p: Project): { shot: string; missing: number[] }[] => {
  const file = path.join(p.dir, 'blender', 'shots.json');
  if (!existsSync(file)) return [];
  return z.array(ShotSchema).parse(readJson(file)).map((s) => {
    const dir = path.join(p.renders, '3d', s.id);
    const have = new Set(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png') && statSync(path.join(dir, f)).size > 0) : []);
    return { shot: s.id, missing: Array.from({ length: s.frames }, (_, i) => i).filter((i) => !have.has(`${String(i).padStart(4, '0')}.png`)) };
  }).filter((s) => s.missing.length);
};
