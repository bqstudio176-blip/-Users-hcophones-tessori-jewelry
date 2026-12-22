import type { VoiceProfile } from '../schemas/schemas.js';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Respells words for the synthesiser. The written script, the captions and the alignment keep the original. */
export const applyPronunciation = (text: string, rules: VoiceProfile['pronunciation']) =>
  rules.reduce((t, { word, say }) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'giu'), say), text);
