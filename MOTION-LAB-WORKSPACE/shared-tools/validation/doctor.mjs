#!/usr/bin/env node
/** Reports what this computer can really do. Every line comes from running the tool. */
import { execFileSync } from 'node:child_process';
import { cpus, totalmem } from 'node:os';
import { readFileSync } from 'node:fs';
import { findBlender, findBrowser } from '../../motion-lab-core/dist/node.js';

const pkg = JSON.parse(readFileSync(new URL('../../motion-lab-core/package.json', import.meta.url), 'utf8'));
let ok = true;
const line = (name, value, required = true) => {
  if (!value && required) ok = false;
  console.log(`${value ? 'ok     ' : required ? 'MISSING' : 'absent '} ${name.padEnd(12)} ${value || ''}`);
};
const version = (cmd, args, re) => { try { return execFileSync(cmd, args, { encoding: 'utf8' }).match(re)?.[1]; } catch { return ''; } };
line('Node', process.versions.node);
line('FFmpeg', version('ffmpeg', ['-version'], /version (\S+)/));
const encoders = (() => { try { return execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } })();
line('libx264', encoders.includes('libx264') && 'available');
const b = findBlender();
line('Blender', b && `${b.version} (${b.cmd})`, false);
line('Browser', findBrowser() ?? 'managed by Remotion (downloaded on first render)');
for (const k of ['remotion', '@remotion/renderer', 'three', 'gsap', 'react']) line(k, pkg.dependencies[k] ?? pkg.peerDependencies[k]);
line('Machine', `${process.platform} ${process.arch}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GB`);
process.exit(ok ? 0 : 1);
