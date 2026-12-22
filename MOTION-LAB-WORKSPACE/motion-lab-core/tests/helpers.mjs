import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const core = fileURLToPath(new URL('../', import.meta.url));
export const workspace = path.dirname(core.replace(/\/$/, ''));
const generator = path.join(workspace, 'shared-tools/project-generation/create-brand.mjs');
export const generate = (args) => execFileSync('node', [generator, ...args], { encoding: 'utf8', stdio: 'pipe' });
export const tempDir = () => mkdtempSync(path.join(tmpdir(), 'motion-lab-test-'));
export const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
export const put = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };

/** Fills a generated brand with an invented identity that exists only in tests. */
export const identify = (root, { name = 'Fixture', palette = { ink: '#102030', signal: '#E04A2F', paper: '#F5F7FA' } } = {}) => {
  const file = path.join(root, 'BRAND/BRAND_CONFIG.json');
  const c = json(file);
  c.general.brand_name = name;
  c.color_palette = { status: 'confirmed', active_for_video: 'main', main: Object.entries(palette).map(([n, hex]) => ({ name: n, hex })) };
  c.typography = { main: { text: { family: 'Inter', weights: [700] } } };
  c.voice_tone = { emojis: false, avoid: ['guaranteed'] };
  c.motion.audio = { lufs: -16, true_peak_dbtp: -1.5, music: 'confirmed', sfx: 'confirmed' };
  put(file, c);
  for (const d of ['BRAND_DNA', 'BRAND_GUIDELINES', 'BRAND_MOTION_GUIDELINES', 'BRAND_ASSETS_INVENTORY']) put(path.join(root, `BRAND/${d}.md`), '# Test fixture\n');
  cpSync(path.join(core, 'node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf'), path.join(root, 'ASSETS/fonts/Inter_700Bold.ttf'));
  put(path.join(root, 'ASSETS/fonts/fonts.json'), { faces: [{ family: 'Inter', weight: 700, style: 'normal', file: 'ASSETS/fonts/Inter_700Bold.ttf', license: 'SIL OFL 1.1' }] });
};

export const scene = (id, over = {}) => ({
  id, durationInFrames: 30, narrativeObjective: 'test', visualObjective: 'test', techniques: ['motion-graphics'], copy: [], assets: [],
  composition: 'test', camera: 'test', lighting: 'test', animation: 'test', typography: 'test', transitionOut: null, audio: [], ...over,
});
export const production = (brandId, over = {}) => ({
  id: 'demo', brandId, title: 'Demo', outputName: 'demo', objective: 'test', audience: 'test', copySource: 'test',
  width: 360, height: 640, fps: 30, audio: { tracks: [], loudness: null }, scenes: [scene('a')], ...over,
});
export const addProject = (root, spec, source = 'export {};\n') => {
  put(path.join(root, `PROJECTS/${spec.id}/project.json`), spec);
  put(path.join(root, `PROJECTS/${spec.id}/src/index.tsx`), source);
};
