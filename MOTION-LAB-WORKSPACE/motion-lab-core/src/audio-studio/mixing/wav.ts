import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { SAMPLE_RATE } from '../../engines/audio/synth.js';

export type Bus = { l: Float32Array; r: Float32Array };
export const db = (v: number) => 10 ** (v / 20);
export const newBus = (n: number): Bus => ({ l: new Float32Array(n), r: new Float32Array(n) });

export const encodeWav = (b: Bus): Uint8Array => {
  const n = b.l.length;
  const buf = Buffer.alloc(44 + n * 6);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 6, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24); buf.writeUInt32LE(SAMPLE_RATE * 6, 28);
  buf.writeUInt16LE(6, 32); buf.writeUInt16LE(24, 34); buf.write('data', 36); buf.writeUInt32LE(n * 6, 40);
  for (let i = 0; i < n; i++) {
    buf.writeIntLE(Math.round(Math.max(-1, Math.min(1, b.l[i]!)) * 8388607), 44 + i * 6, 3);
    buf.writeIntLE(Math.round(Math.max(-1, Math.min(1, b.r[i]!)) * 8388607), 47 + i * 6, 3);
  }
  return buf;
};
export const writeWav = (file: string, b: Bus) => writeFileSync(file, encodeWav(b));

export const decode = (file: string, filter?: string): Bus => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, ...(filter ? ['-af', filter] : []), '-f', 'f32le', '-ac', '2', '-ar', String(SAMPLE_RATE), '-'], { maxBuffer: 2 ** 31 - 1 });
  if (r.status !== 0) throw new Error(`Cannot decode ${file}: ${r.stderr}`);
  const n = Math.floor(r.stdout.length / 8);
  const b = newBus(n);
  for (let i = 0; i < n; i++) { b.l[i] = r.stdout.readFloatLE(i * 8); b.r[i] = r.stdout.readFloatLE(i * 8 + 4); }
  return b;
};
