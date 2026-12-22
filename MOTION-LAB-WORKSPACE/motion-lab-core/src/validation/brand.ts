import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { resolveTimeline } from '../engines/motion/timeline.js';
import { hexToRgb } from '../utilities/color.js';
import { findBrandRoot, listProjects, loadProject, readJson, walk } from '../utilities/project.js';
import { BrandConfigSchema, FontManifestSchema, resolveBrandSystem, type BrandSystem } from './schemas.js';

/** error: blocks every master. pending: an open brand decision, blocks the final only until approved. */
export interface Finding { level: 'error' | 'pending' | 'warning'; check: string; message: string; where?: string }

export const REQUIRED_DOCS = [
  'BRAND_DNA.md', 'BRAND_GUIDELINES.md', 'BRAND_MOTION_GUIDELINES.md', 'BRAND_ASSETS_INVENTORY.md', 'BRAND_CONFIG.json',
];
const UNFILLED = 'STATUS: NOT PROVIDED';
const SOURCE = /\.(tsx?|jsx?|mjs|css|json|py|svg)$/;

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const at = (o: unknown, keys: string): unknown => keys.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);
const undecided = (v: unknown) => typeof v === 'string' && /pending|unknown|conflict|unconfirmed/i.test(v);

export const validateBrand = (start?: string): { root: string; system: BrandSystem | null; findings: Finding[] } => {
  const root = realpathSync(findBrandRoot(start));
  const out: Finding[] = [];
  const add = (level: Finding['level'], check: string, message: string, where?: string) => out.push({ level, check, message, where });

  // Documentation
  for (const doc of REQUIRED_DOCS) {
    const f = path.join(root, 'BRAND', doc);
    if (!existsSync(f)) add('error', 'documentation', `BRAND/${doc} is missing`);
    else if (readFileSync(f, 'utf8').includes(UNFILLED)) add('error', 'documentation', `BRAND/${doc} has not been filled in`);
  }

  // Configuration and colour values
  let system: BrandSystem | null = null;
  const raw = readJson(path.join(root, 'BRAND', 'BRAND_CONFIG.json'));
  const parsed = BrandConfigSchema.safeParse(raw);
  if (!parsed.success) {
    for (const i of parsed.error.issues) add('error', 'configuration', `${i.path.join('.')}: ${i.message}`, 'BRAND/BRAND_CONFIG.json');
  } else {
    try { system = resolveBrandSystem(raw); } catch (e) { add('error', 'configuration', (e as Error).message, 'BRAND/BRAND_CONFIG.json'); }
    if (undecided(parsed.data.color_palette.status)) add('pending', 'configuration', `The palette status is "${parsed.data.color_palette.status}"`, 'BRAND/BRAND_CONFIG.json');
    for (const [set, list] of Object.entries(parsed.data.color_palette)) {
      if (!Array.isArray(list)) continue;
      for (const c of list as { name?: string; hex?: string; rgb?: number[] | null }[]) {
        if (c?.hex && c.rgb && hexToRgb(c.hex).join() !== c.rgb.join()) add('error', 'colour', `${set}.${c.name}: hex ${c.hex} is not rgb(${c.rgb.join(', ')})`, 'BRAND/BRAND_CONFIG.json');
      }
    }
  }

  // Approved fonts
  const manifestFile = path.join(root, 'ASSETS', 'fonts', 'fonts.json');
  const manifest = existsSync(manifestFile) ? FontManifestSchema.safeParse(readJson(manifestFile)) : null;
  if (!manifest?.success) add('error', 'fonts', 'ASSETS/fonts/fonts.json is missing or invalid');
  else {
    for (const f of manifest.data.faces) if (!existsSync(path.join(root, f.file))) add('error', 'fonts', `Font file not found: ${f.file}`);
    if (system) {
      const approved = new Set(Object.values(system.fonts).map((f) => f.family));
      for (const f of manifest.data.faces) if (!approved.has(f.family)) add('error', 'fonts', `"${f.family}" is installed but is not an approved family`);
      for (const [role, f] of Object.entries(system.fonts)) for (const w of f.weights ?? []) {
        if (!manifest.data.faces.some((x) => x.family === f.family && x.weight === w)) add('error', 'fonts', `${role}: ${f.family} ${w} has no font file`);
      }
    }
  }

  // Isolation: nothing in this project may resolve outside it
  const neighbours = neighbourIds(root);
  for (const file of ['BRAND', 'ASSETS', 'PROJECTS', 'TEMPLATES'].flatMap((d) => walk(path.join(root, d)))) {
    const rel = path.relative(root, file);
    if (lstatSync(file).isSymbolicLink()) {
      if (!existsSync(file) || !inside(root, realpathSync(file))) add('error', 'isolation', 'Symlink leaves the brand project', rel);
      continue;
    }
    if (!SOURCE.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (!rel.startsWith('BRAND')) for (const n of neighbours) if (text.includes(n)) add('error', 'isolation', `Mentions another brand project: "${n}"`, rel);
    if (/\.(tsx?|jsx?|mjs)$/.test(file)) {
      for (const m of text.matchAll(/(?:from\s+|import\s*\(?\s*|require\(\s*)['"](\.{1,2}\/[^'"]+|\/[^'"]+)['"]/g)) {
        if (!inside(root, path.resolve(path.dirname(file), m[1]!))) add('error', 'isolation', `Import leaves the brand project: ${m[1]}`, rel);
      }
      if (system && rel.startsWith('PROJECTS')) checkSource(text, rel, system, add);
    }
  }
  return { root, system, findings: out };
};

const neighbourIds = (root: string): string[] => {
  const parent = path.dirname(root);
  return readdirSync(parent).map((d) => path.join(parent, d)).filter((d) => d !== root && existsSync(path.join(d, 'BRAND'))).flatMap((d) => {
    try { return [(readJson(path.join(d, 'BRAND', 'BRAND_CONFIG.json')) as { meta: { brand_id: string } }).meta.brand_id]; } catch { return []; }
  }).filter((id): id is string => typeof id === 'string' && id.length > 3);
};

type Add = (level: Finding['level'], check: string, message: string, where?: string) => void;
const checkSource = (text: string, rel: string, system: BrandSystem, add: Add) => {
  const approved = new Set(Object.values(system.palette).map((h) => h.toLowerCase()));
  const line = (i: number) => `${rel}:${text.slice(0, i).split('\n').length}`;
  for (const m of text.matchAll(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi)) {
    if (!approved.has(m[0].toLowerCase())) add('error', 'colour', `${m[0]} is not in the approved palette`, line(m.index));
    else add('warning', 'colour', `Hard-coded ${m[0]}: use theme.color()`, line(m.index));
  }
  for (const m of text.matchAll(/\b(?:rgba?|hsla?|oklch|lab)\(\s*\d/gi)) add('error', 'colour', 'Literal colour function: use theme.color() with alpha()', line(m.index));
  for (const m of text.matchAll(/(?:color|background|fill|stroke)\s*[:=]\s*\{?['"]([a-z]+)['"]/gi)) {
    if (!/^(none|transparent|inherit|currentcolor)$/i.test(m[1]!)) add('error', 'colour', `Named CSS colour "${m[1]}"`, line(m.index));
  }
  for (const m of text.matchAll(/fontFamily\s*:\s*['"`]([^'"`]+)['"`]/g)) add('error', 'fonts', `Literal font family "${m[1]}": use theme.font()`, line(m.index));
  for (const m of text.matchAll(/Math\.random|Date\.now|new Date\(/g)) add('error', 'determinism', `${m[0]} makes frames differ between renders`, line(m.index));
};

/** Techniques that a brand may have left undecided, and where that is recorded in its config. */
const DECISIONS: Record<string, string> = { '3d': 'motion.three_d.status', three: 'motion.three_d.status', particles: 'motion.particles.status' };

export const validateProject = (root: string, id: string, config: unknown, system: BrandSystem | null): Finding[] => {
  const out: Finding[] = [];
  const add: Add = (level, check, message, where = `PROJECTS/${id}/project.json`) => out.push({ level, check, message, where });
  let p;
  try { p = loadProject(root, id); } catch (e) { add('error', 'project', (e as Error).message); return out; }
  const { spec } = p;
  if (system && spec.brandId !== system.id) add('error', 'ownership', `Belongs to "${spec.brandId}", but this is "${system.id}"`);
  try { resolveTimeline(spec); } catch (e) { add('error', 'timeline', (e as Error).message); }

  const refs = [...spec.scenes.flatMap((s) => s.assets.map((a) => [a, s.id] as const)), ...spec.audio.tracks.flatMap((t) => (t.file ? [[t.file, `audio:${t.id}`] as const] : []))];
  for (const [ref, who] of refs) {
    const f = path.resolve(root, ref);
    if (!inside(root, f)) add('error', 'assets', `${who}: "${ref}" is outside the brand project`);
    else if (!existsSync(f)) add('error', 'assets', `${who}: "${ref}" does not exist`);
  }

  const c = (config ?? {}) as Record<string, unknown>;
  const flagged = new Set<string>();
  const decide = (label: string, key: string) => {
    if (flagged.has(key) || !undecided(at(c, key))) return;
    flagged.add(key);
    add('pending', 'brand decision', `Uses ${label}, but ${key} is "${String(at(c, key))}"`);
  };
  for (const s of spec.scenes) for (const t of s.techniques) if (DECISIONS[t]) decide(t, DECISIONS[t]);
  if (spec.scenes.some((s) => s.audio.length)) decide('sound effects', 'motion.audio.sfx');
  if (spec.audio.music || spec.audio.tracks.some((t) => t.kind === 'music')) decide('music', 'motion.audio.music');

  // Narration is a decision about the film. A silent film must be silent on purpose.
  if (!spec.narration) add('warning', 'narration', 'Nobody decided whether this film needs a narrator: set "narration" in project.json');
  else if (spec.narration.required) {
    if (!spec.scenes.some((s) => s.voiceOver) && !spec.audio.tracks.some((t) => t.kind === 'voice')) add('error', 'narration', 'Narration is required but no scene has a voiceOver');
    for (const s of spec.scenes) {
      if (s.voiceOver && !s.voiceOver.timing) add('error', 'narration', `Scene "${s.id}" has a line but no recording. Run: motion-lab narrate ${id}`);
      const missing = (['visualConcept', 'primaryElement', 'secondaryElements', 'soundDesign', 'implementation'] as const).filter((k) => !s[k]);
      if (missing.length) add('error', 'storyboard', `Scene "${s.id}" does not define ${missing.join(', ')}`);
      // Reading and listening to the same sentence at once is what makes a film feel like slides.
      const words = (t: string): string[] => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const [spoken, shown] = [words(s.voiceOver?.text ?? ''), words(s.copy.join(' '))];
      if (spoken.length > 4 && shown.filter((w) => spoken.includes(w)).length / spoken.length > 0.7) add('warning', 'storyboard', `Scene "${s.id}" prints most of what the voice already says`);
    }
    const still = spec.scenes.filter((s) => s.techniques.every((t) => t === 'kinetic-typography'));
    for (const s of still) add('warning', 'storyboard', `Scene "${s.id}" relies on type alone`);
  }

  const voice = at(c, 'voice_tone') as { avoid?: string[]; emojis?: boolean } | undefined;
  const norm = (s: string) => s.toLowerCase().replace(/[….]+/g, '').replace(/\s+/g, ' ').trim();
  for (const s of spec.scenes) for (const text of [...s.copy, ...(s.voiceOver ? [s.voiceOver.text] : [])]) {
    for (const bad of voice?.avoid ?? []) {
      const b = norm(bad).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(^|[^\\p{L}])${b}($|[^\\p{L}])`, 'u').test(norm(text))) add('error', 'voice', `Scene "${s.id}" uses avoided wording "${bad}"`);
    }
    if (voice?.emojis === false && /\p{Extended_Pictographic}/u.test(text)) add('error', 'voice', `Scene "${s.id}" contains an emoji`);
  }
  const target = at(c, 'motion.audio.lufs');
  if (spec.audio.loudness && typeof target === 'number' && spec.audio.loudness.lufs !== target) {
    add('warning', 'loudness', `Mixes to ${spec.audio.loudness.lufs} LUFS instead of the brand's ${target}: ${spec.audio.loudness.reason}`);
  }
  const output = at(c, 'motion.output') as { width?: number; height?: number; fps?: number } | undefined;
  for (const k of ['width', 'height', 'fps'] as const) if (output?.[k] && output[k] !== spec[k]) add('warning', 'format', `${k} is ${spec[k]}, the brand's standard is ${output[k]}`);
  return out;
};

export const validateAll = (start?: string, projectId?: string) => {
  const { root, system, findings } = validateBrand(start);
  const config = readJson(path.join(root, 'BRAND', 'BRAND_CONFIG.json'));
  const ids = projectId ? [projectId] : listProjects(root);
  return { root, system, findings: [...findings, ...ids.flatMap((id) => validateProject(root, id, config, system))] };
};
