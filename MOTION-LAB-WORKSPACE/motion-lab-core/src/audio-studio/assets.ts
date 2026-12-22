import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readJson, type Project } from '../utilities/project.js';
import type { Generated } from './providers/provider-interface.js';
import { AudioProjectSchema, type AudioProject } from './schemas/schemas.js';

export const audioDir = (p: Project, ...d: string[]) => path.join(p.dir, 'audio', ...d);
const FOLDER = { voice: 'narration', music: 'music', sfx: 'sound-effects', ambience: 'sound-effects' } as const;
const file = (p: Project) => audioDir(p, 'assets.json');

export const loadAssets = (p: Project): AudioProject => (existsSync(file(p)) ? AudioProjectSchema.parse(readJson(file(p))) : { assets: {} });
export const selectedAsset = (p: Project, id: string) => {
  const a = loadAssets(p).assets[id];
  return a ? { ...a, file: audioDir(p, a.selected), take: a.takes.find((t) => t.file === a.selected)! } : null;
};
export const hashText = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** Stores a new take. Existing takes are never overwritten. */
export const storeAsset = (p: Project, id: string, kind: keyof typeof FOLDER, request: string, g: Generated) => {
  const all = loadAssets(p);
  const dir = FOLDER[kind];
  mkdirSync(audioDir(p, dir), { recursive: true });
  const n = readdirSync(audioDir(p, dir)).filter((f) => f.startsWith(`${id}.take-`)).length + 1;
  const rel = `${dir}/${id}.take-${n}.${g.extension}`;
  writeFileSync(audioDir(p, rel), g.data, { flag: 'wx' });
  const takes = [...(all.assets[id]?.takes ?? []), { file: rel, sha256: createHash('sha256').update(g.data).digest('hex'), provenance: g.provenance }];
  all.assets[id] = { kind, request, selected: rel, takes };
  writeFileSync(file(p), JSON.stringify(all, null, 2));
  return audioDir(p, rel);
};
export const selectTake = (p: Project, id: string, take: number) => {
  const all = loadAssets(p);
  const a = all.assets[id];
  const t = a?.takes.find((x) => x.file.includes(`.take-${take}.`));
  if (!a || !t) throw new Error(`"${id}" has no take ${take}`);
  a.selected = t.file;
  writeFileSync(file(p), JSON.stringify(all, null, 2));
};
