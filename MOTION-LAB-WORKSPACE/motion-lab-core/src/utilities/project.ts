import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { ProductionSchema, type ProductionSpec } from '../validation/schemas.js';

export const readJson = (file: string): unknown => {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`Cannot read ${file}: ${(e as Error).message}`); }
};

/** Nearest ancestor that is a brand project. The core never works outside of one. */
export const findBrandRoot = (from = process.cwd()): string => {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'BRAND', 'BRAND_CONFIG.json'))) return dir;
    if (dir === path.dirname(dir)) throw new Error(`No brand project found at or above ${from} (looked for BRAND/BRAND_CONFIG.json)`);
  }
};

const SKIP = new Set(['node_modules', '.git', '.motion-lab', 'renders', 'OUTPUT']);
/** Every file under dir, generated output excluded. Symlinks are listed, not followed. */
export const walk = (dir: string): string[] => existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter((e) => !SKIP.has(e.name)).flatMap((e) => {
      const f = path.join(dir, e.name);
      return e.isDirectory() ? walk(f) : [f];
    }).sort()
  : [];

export interface Project { root: string; dir: string; spec: ProductionSpec; renders: string }

export const loadProject = (root: string, id: string): Project => {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`Invalid project id "${id}"`);
  const dir = path.join(root, 'PROJECTS', id);
  const spec = ProductionSchema.parse(readJson(path.join(dir, 'project.json')));
  if (spec.id !== id) throw new Error(`PROJECTS/${id}/project.json has id "${spec.id}"`);
  return { root, dir, spec, renders: path.join(dir, 'renders') };
};

export const listProjects = (root: string) => {
  const dir = path.join(root, 'PROJECTS');
  return existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(path.join(dir, d, 'project.json'))) : [];
};

/** Fingerprint of everything that determines the picture and sound: project, brand identity, assets, engine version. */
export const productionHash = (p: Project): string => {
  const h = createHash('sha256');
  const files = [...walk(p.dir), ...walk(path.join(p.root, 'BRAND')).filter((f) => f.endsWith('.json')), ...walk(path.join(p.root, 'ASSETS')), path.join(p.root, 'package.json')]
    .filter((f) => path.basename(f) !== 'APPROVAL.json' && !/[\\/]audio[\\/](mixing|reports|sound-effects[\\/]effects-manifest)/.test(f) && statSync(f).isFile());
  for (const f of files) h.update(path.relative(p.root, f)).update('\0').update(readFileSync(f)).update('\0');
  return h.digest('hex');
};
