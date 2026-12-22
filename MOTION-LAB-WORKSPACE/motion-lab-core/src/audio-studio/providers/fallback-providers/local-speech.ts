import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from '../../../utilities/exec.js';
import type { Word } from '../../schemas/schemas.js';
import { type AudioProvider, ProviderError } from '../provider-interface.js';

const SCRIPT = fileURLToPath(new URL('../../../../speech/speech.py', import.meta.url));
const PYTHON = process.env.MOTION_LAB_SPEECH_PYTHON ?? path.join(homedir(), '.motion-lab', 'speech-venv', 'bin', 'python');

const call = async (job: Record<string, unknown>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'motion-lab-speech-'));
  const file = path.join(dir, 'job.json');
  const out = path.join(dir, 'out.json');
  const wav = path.join(dir, 'out.wav');
  writeFileSync(file, JSON.stringify({ ...job, wav, out }));
  await exec(PYTHON, [SCRIPT, file]);
  return { result: JSON.parse(readFileSync(out, 'utf8')) as Record<string, unknown>, wav };
};

/** Open models on this computer: no account, no key, nothing leaves the machine. */
export const localSpeech: AudioProvider = {
  id: 'local',
  capabilities: ['voice', 'alignment'],
  status: async () => {
    if (!existsSync(PYTHON)) return { ready: false, detail: 'Run shared-tools/setup/setup-speech.sh (needs Python 3.13 and access to huggingface.co the first time)' };
    try { const { result } = await call({ action: 'status' }); return { ready: result.ready === true, detail: String(result.detail) }; }
    catch (e) { return { ready: false, detail: (e as Error).message.slice(-300) }; }
  },
  voice: async (r) => {
    try {
      const v = r.profile.voice;
      const { result, wav } = await call({ action: 'speak', model: v.model, text: r.text, direction: r.direction, design: v.design, language: v.language, seed: r.seed, speed: v.speed });
      return {
        data: new Uint8Array(readFileSync(wav)), extension: 'wav',
        provenance: {
          provider: 'local', model: v.model, voiceId: v.voiceId, method: 'text-to-speech', generatedAt: new Date().toISOString(),
          license: String(result.license), commercialUse: 'allowed', restrictions: 'Do not use to impersonate a real person.', attribution: null, syntheticVoice: true,
        },
      };
    } catch (e) { throw new ProviderError('local', 'voice generation', e); }
  },
  align: async (file, text, language) => {
    try { return (await call({ action: 'align', file, text, language })).result.words as Word[]; }
    catch (e) { throw new ProviderError('local', 'alignment', e); }
  },
};
