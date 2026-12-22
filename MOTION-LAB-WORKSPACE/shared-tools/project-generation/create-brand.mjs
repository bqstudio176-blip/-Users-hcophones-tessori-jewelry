#!/usr/bin/env node
/**
 * Creates an independent brand project with its own Git repository and its own
 * packed copy of the core. It never overwrites an existing folder.
 *   node create-brand.mjs <brand-id> --name "Brand Name" [--sector text] [--out dir] [--install]
 * Moves a brand to the current core version, leaving everything else untouched:
 *   node create-brand.mjs --upgrade <brand folder>
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const core = path.join(workspace, 'motion-lab-core');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

/** Rebuilding deletes dist/, which another running command may be reading: only do it when sources changed. JSON schemas are build output. */
const newest = (dir) => readdirSync(dir, { recursive: true }).filter((f) => !f.endsWith('.schema.json')).reduce((m, f) => Math.max(m, statSync(path.join(dir, f)).mtimeMs), 0);
const isBuilt = () => existsSync(path.join(core, 'dist', 'node.js')) && newest(path.join(core, 'src')) <= newest(path.join(core, 'dist'));

const packCore = (vendor) => {
  if (!existsSync(path.join(core, 'node_modules'))) throw new Error('Core dependencies are missing. Run shared-tools/setup/setup.sh first');
  if (!isBuilt()) run('npm', ['run', 'build', '--silent'], core);
  mkdirSync(vendor, { recursive: true });
  const { version } = JSON.parse(readFileSync(path.join(core, 'package.json'), 'utf8'));
  const tmp = mkdtempSync(path.join(tmpdir(), 'motion-lab-'));
  const [{ filename }] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp], core));
  cpSync(path.join(tmp, path.basename(filename)), path.join(vendor, `motion-lab-core-${version}.tgz`));
  rmSync(tmp, { recursive: true });
  return version;
};

const { values, positionals: [id] } = parseArgs({
  allowPositionals: true,
  options: { name: { type: 'string' }, sector: { type: 'string' }, out: { type: 'string' }, install: { type: 'boolean' }, upgrade: { type: 'boolean' } },
});

if (values.upgrade) {
  const root = path.resolve(id);
  const file = path.join(root, 'package.json');
  if (!existsSync(path.join(root, 'BRAND', 'BRAND_CONFIG.json'))) throw new Error(`${root} is not a brand project`);
  const version = packCore(path.join(root, 'vendor'));
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  pkg.dependencies['@motion-lab/core'] = `file:vendor/motion-lab-core-${version}.tgz`;
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  // Same version rebuilt during development: drop the lock entry so that npm takes the new contents.
  rmSync(path.join(root, 'node_modules', '@motion-lab', 'core'), { recursive: true, force: true });
  run('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline', `./vendor/motion-lab-core-${version}.tgz`], root);
  console.log(`${path.basename(root)} now uses core ${version}`);
  process.exit(0);
}

if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('Usage: create-brand.mjs <brand-id> --name "Brand Name"  (id: lowercase letters, digits, hyphens)');
if (!values.name) throw new Error('--name is required: the generator does not guess brand names');
const dest = path.join(path.resolve(values.out ?? path.join(workspace, 'brands')), id);
if (existsSync(dest)) throw new Error(`${dest} already exists. Nothing was changed`);

const stage = `${dest}.creating`;
rmSync(stage, { recursive: true, force: true });
cpSync(path.join(workspace, 'brands', 'brand-template'), stage, { recursive: true });
renameSync(path.join(stage, 'gitignore'), path.join(stage, '.gitignore'));
const version = packCore(path.join(stage, 'vendor'));
const json = (s) => JSON.stringify(s).slice(1, -1);
const fill = (dir) => {
  for (const e of readdirSync(dir)) {
    const f = path.join(dir, e);
    if (statSync(f).isDirectory()) { fill(f); continue; }
    if (!/\.(md|json|tsx?)$/.test(e)) continue;
    const esc = e.endsWith('.json') ? json : (s) => s;
    writeFileSync(f, readFileSync(f, 'utf8')
      .replaceAll('{{SECTOR}}', values.sector ? JSON.stringify(values.sector) : 'null')
      .replaceAll('{{BRAND_ID}}', id).replaceAll('{{BRAND_NAME}}', () => esc(values.name)).replaceAll('{{CORE_VERSION}}', version));
  }
};
fill(stage);
renameSync(stage, dest);
run('git', ['init', '-q', '-b', 'main'], dest);
if (values.install) run('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline'], dest);
console.log(`Created ${dest} (core ${version}, own Git repository${values.install ? ', dependencies installed' : ''}).
Next: ${values.install ? '' : 'npm install, '}fill in BRAND/, add fonts to ASSETS/fonts, then npx motion-lab validate`);
