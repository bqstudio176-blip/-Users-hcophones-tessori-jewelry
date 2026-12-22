import { existsSync } from 'node:fs';
import path from 'node:path';
import { readJson } from '../../utilities/project.js';
import { VoiceProfileSchema, type VoiceProfile } from '../schemas/schemas.js';

export const loadVoiceProfile = (root: string, brandId: string): VoiceProfile | null => {
  const file = path.join(root, 'BRAND', 'audio-profile.json');
  if (!existsSync(file)) return null;
  const p = VoiceProfileSchema.parse(readJson(file));
  if (p.brandId !== brandId) throw new Error(`audio-profile.json belongs to "${p.brandId}", not "${brandId}". A brand's voice is never reused`);
  if (p.status === 'approved' && !p.approvedBy) throw new Error('audio-profile.json is marked approved but does not say by whom');
  return p;
};
