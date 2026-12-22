import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { mixProject } from '../audio-studio/mixing/audio-mixer.js';
import { exec } from '../utilities/exec.js';
import type { Project } from '../utilities/project.js';
import { missingFrames } from './blender.js';
import { profiles, type ProfileName } from './profiles.js';

/** Uses a preinstalled headless shell when there is one; otherwise Remotion manages its own. */
export const findBrowser = (): string | null => {
  if (process.env.MOTION_LAB_BROWSER) return process.env.MOTION_LAB_BROWSER;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers';
  if (!existsSync(root)) return null;
  for (const d of readdirSync(root).filter((x) => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const f = path.join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    if (existsSync(f)) return f;
  }
  return null;
};

export interface Session { serveUrl: string; project: Project; close: () => void }

/** Bundles one project with only its own media: brand assets plus this project's renders. */
export const openSession = async (project: Project, scene?: string): Promise<Session> => {
  const uses3d = !scene || project.spec.scenes.find((s) => s.id === scene)?.techniques.includes('3d');
  const missing = uses3d ? missingFrames(project) : [];
  if (missing.length) throw new Error(`3D frames missing: ${missing.map((m) => `${m.shot} (${m.missing.length})`).join(', ')}. Run: motion-lab blender ${project.spec.id}`);
  const work = path.join(project.root, '.motion-lab', `${project.spec.id}-${process.pid}`);
  const publicDir = path.join(work, 'public');
  mkdirSync(publicDir, { recursive: true });
  cpSync(path.join(project.root, 'ASSETS'), path.join(publicDir, 'brand'), { recursive: true });
  const shots = path.join(project.renders, '3d');
  if (uses3d && existsSync(shots)) cpSync(shots, path.join(publicDir, 'project', '3d'), { recursive: true, filter: (f) => !/\.(blend1?|json)$/.test(f) });
  // The webpack cache is shared per project and is not safe when two renders run at once.
  const serveUrl = await bundle({ enableCaching: false, entryPoint: path.join(project.dir, 'src', 'index.tsx'), publicDir, outDir: path.join(work, 'bundle'), rootDir: project.root });
  rmSync(publicDir, { recursive: true, force: true });
  return { serveUrl, project, close: () => rmSync(work, { recursive: true, force: true }) };
};

const common = () => ({ browserExecutable: findBrowser(), chromiumOptions: { gl: 'swangle' as const }, logLevel: 'error' as const, timeoutInMilliseconds: 120_000 });

export const still = async (s: Session, compositionId: string, frame: number, output: string, scale = 1) => {
  const composition = await selectComposition({ serveUrl: s.serveUrl, id: compositionId, ...common() });
  await renderStill({ composition, serveUrl: s.serveUrl, frame, output, scale, imageFormat: 'png', ...common() });
  return output;
};

/** Evenly spaced frames on one image, for reviewing composition and motion at a glance. */
export const contactSheet = async (video: string, output: string, columns = 6, rows = 4) => {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', video]);
  const step = Math.max(1, Math.floor(parseInt(stdout, 10) / (columns * rows)));
  await exec('ffmpeg', ['-y', '-v', 'error', '-i', video, '-vf', `select=not(mod(n\\,${step})),scale=320:-2:flags=lanczos,tile=${columns}x${rows}:padding=6`, '-frames:v', '1', output]);
  return output;
};

export interface RenderOptions { profile: ProfileName; output: string; scene?: string; onProgress?: (p: number) => void }

/** Picture is rendered once, silent; sound is mixed from the same timeline and muxed without re-encoding the picture. */
export const renderFilm = async (s: Session, o: RenderOptions) => {
  const { spec, renders } = s.project;
  const q = profiles[o.profile];
  const id = o.scene ? `${spec.id}--${o.scene}` : spec.id;
  const composition = await selectComposition({ serveUrl: s.serveUrl, id, ...common() });
  mkdirSync(path.join(renders, 'picture'), { recursive: true });
  mkdirSync(path.dirname(o.output), { recursive: true });
  const picture = path.join(renders, 'picture', `${id}.${o.profile}.mp4`);
  await renderMedia({
    composition, serveUrl: s.serveUrl, outputLocation: picture, codec: 'h264', muted: true, scale: q.scale, crf: q.crf, x264Preset: q.preset,
    pixelFormat: 'yuv420p', colorSpace: 'bt709', concurrency: Math.max(1, cpus().length),
    ...(q.capture === 'png' ? { imageFormat: 'png' as const } : { imageFormat: 'jpeg' as const, jpegQuality: 92 }),
    onProgress: ({ progress }) => o.onProgress?.(progress), ...common(),
  });
  const audio = o.scene ? null : await mixProject(s.project);
  await exec('ffmpeg', ['-y', '-v', 'error', '-i', picture, ...(audio ? ['-i', audio.master, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', q.audioBitrate, '-ar', '48000'] : []),
    '-c:v', 'copy', '-movflags', '+faststart', '-metadata', `title=${spec.title}`, o.output]);
  return { output: o.output, audio };
};
