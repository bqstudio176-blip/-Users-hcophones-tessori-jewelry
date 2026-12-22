import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import * as ml from '../../dist/node.js';
import { addProject, core, generate, identify, json, production, put, scene, tempDir, workspace } from '../helpers.mjs';

const out = tempDir();
const A = path.join(out, 'alpha-co');
const B = path.join(out, 'beta-co');
before(() => {
  generate(['alpha-co', '--name', 'Alpha "A" & Co', '--sector', 'bakery', '--out', out]);
  generate(['beta-co', '--name', 'Beta', '--out', out]);
});
const errors = (root = A) => ml.validateAll(root).findings.filter((f) => f.level === 'error').map((f) => `${f.check}: ${f.message}`);
const expectError = (re) => assert.ok(errors().some((e) => re.test(e)), `expected ${re}, got ${JSON.stringify(errors())}`);

test('generator: complete, independent, no template residue', () => {
  for (const f of ['CLAUDE.md', '.claude/settings.json', '.claude/rules/brand-protection.md', '.gitignore', 'package.json', 'BRAND/PENDING_BRAND_DECISIONS.md', 'ASSETS/fonts', 'ASSETS/models-3d', 'PROJECTS', 'TEMPLATES/production/project.json', 'OUTPUT/previews', 'OUTPUT/final', ...ml.REQUIRED_DOCS.map((d) => `BRAND/${d}`)]) {
    assert.ok(existsSync(path.join(A, f)), f);
  }
  assert.equal(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: A, encoding: 'utf8' }).trim().endsWith('alpha-co'), true);
  assert.equal(json(path.join(A, 'BRAND/BRAND_CONFIG.json')).general.brand_name, 'Alpha "A" & Co');
  for (const f of ml.walk(A)) if (/\.(md|json|tsx)$/.test(f)) assert.ok(!/\{\{[A-Z_]+\}\}/.test(readFileSync(f, 'utf8')), f);
  assert.match(json(path.join(A, 'package.json')).dependencies['@motion-lab/core'], /^file:vendor\/motion-lab-core-\d+\.\d+\.\d+\.tgz$/);
});

test('generator: imposes no look, and never overwrites', () => {
  const text = ml.walk(A).filter((f) => /\.(md|json|tsx)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(text, /#[0-9a-f]{6}\b/i);
  assert.throws(() => generate(['alpha-co', '--name', 'Again', '--out', out]), /already exists/);
  assert.throws(() => generate(['Bad Name', '--name', 'x', '--out', out]));
});

test('unfilled brand is refused, not given defaults', () => {
  const e = errors(B).join('\n');
  assert.match(e, /BRAND_DNA\.md has not been filled in/);
  assert.match(e, /no approved video palette/);
});

test('filled brand is valid', () => {
  identify(A, { name: 'Alpha' });
  addProject(A, production('alpha-co'));
  assert.deepEqual(errors(), []);
});

test('source: unapproved colours, fonts and randomness are reported with a line', () => {
  const f = path.join(A, 'PROJECTS/demo/src/index.tsx');
  const attempt = (code, re) => { writeFileSync(f, `\n${code}\n`); expectError(re); };
  attempt("const c = '#ff0000';", /colour: #ff0000/);
  attempt("const c = 'rgba(1, 2, 3, 0.5)';", /colour: Literal colour function/);
  attempt("const s = { background: 'red' };", /colour: Named CSS colour "red"/);
  attempt("const s = { fontFamily: 'Arial' };", /fonts: Literal font family "Arial"/);
  attempt('const x = Math.random();', /determinism/);
  assert.equal(ml.validateAll(A).findings.find((x) => x.check === 'determinism').where, 'PROJECTS/demo/src/index.tsx:2');
  writeFileSync(f, 'export {};\n');
  assert.deepEqual(errors(), []);
});

test('isolation: imports, symlinks, mentions and assets cannot leave the brand', () => {
  const f = path.join(A, 'PROJECTS/demo/src/index.tsx');
  writeFileSync(f, "import x from '../../../../beta-co/BRAND/BRAND_CONFIG.json';\n");
  expectError(/isolation: Import leaves/);
  expectError(/isolation: Mentions another brand project: "beta-co"/);
  writeFileSync(f, 'export {};\n');
  const link = path.join(A, 'ASSETS/images/logo.svg');
  symlinkSync(path.join(B, 'CLAUDE.md'), link);
  expectError(/isolation: Symlink leaves/);
  unlinkSync(link);
  addProject(A, production('alpha-co', { scenes: [scene('a', { assets: ['../beta-co/CLAUDE.md', 'ASSETS/images/none.png'] })] }));
  expectError(/assets: a: "\.\.\/beta-co\/CLAUDE\.md" is outside/);
  expectError(/assets: a: "ASSETS\/images\/none\.png" does not exist/);
});

test('ownership, wording, emoji and colour values', () => {
  addProject(A, production('beta-co'));
  expectError(/ownership: Belongs to "beta-co"/);
  addProject(A, production('alpha-co', { scenes: [scene('a', { copy: ['Results GUARANTEED…', 'Hi 🙂'] })] }));
  expectError(/voice: .*"guaranteed"/);
  expectError(/voice: .*emoji/);
  addProject(A, production('alpha-co'));
  const file = path.join(A, 'BRAND/BRAND_CONFIG.json');
  const good = json(file);
  const bad = structuredClone(good);
  bad.color_palette.main[0].rgb = [1, 2, 3];
  put(file, bad);
  expectError(/colour: main\.ink/);
  put(file, good);
  assert.deepEqual(errors(), []);
});

test('undecided techniques are flagged as pending, not blocked and not hidden', () => {
  addProject(A, production('alpha-co', { scenes: [scene('a', { techniques: ['3d', 'particles'] })] }));
  const f = ml.validateAll(A).findings;
  assert.equal(f.filter((x) => x.level === 'pending').length, 2);
  assert.equal(f.filter((x) => x.level === 'error').length, 0);
});

test('approval: required, tied to the exact version', () => {
  addProject(A, production('alpha-co'));
  const p = () => ml.loadProject(A, 'demo');
  assert.throws(() => ml.requireApproval(p()), /no client approval/);
  ml.approve(p(), 'Test client', '', []);
  assert.equal(ml.requireApproval(p()).by, 'Test client');
  writeFileSync(path.join(A, 'PROJECTS/demo/src/index.tsx'), 'export const changed = 1;\n');
  assert.throws(() => ml.requireApproval(p()), /changed after Test client approved/);
});

test('core contains no client identity', () => {
  const files = [...ml.walk(path.join(core, 'src')), ...ml.walk(path.join(core, 'blender')), ...ml.walk(path.join(core, 'bin')), ...ml.walk(path.join(core, 'documentation')), path.join(core, 'CLAUDE.md')].filter((f) => !f.includes('__pycache__'));
  const text = files.map((f) => readFileSync(f, 'utf8')).join('\n').toLowerCase();
  assert.doesNotMatch(text, /#[0-9a-f]{6}\b/, 'the core must not define colours');
  const brands = path.join(workspace, 'brands');
  for (const b of readdirSync(brands)) {
    const c = path.join(brands, b, 'BRAND/BRAND_CONFIG.json');
    if (b === 'brand-template' || !existsSync(c)) continue;
    let s;
    try { s = ml.resolveBrandSystem(json(c)); } catch { continue; }
    for (const w of [s.id, s.name, ...Object.values(s.palette), ...Object.values(s.fonts).map((x) => x.family)]) assert.ok(!text.includes(w.toLowerCase()), `core mentions "${w}" from ${b}`);
  }
});
