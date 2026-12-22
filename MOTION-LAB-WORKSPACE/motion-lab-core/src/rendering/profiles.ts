export interface Profile {
  scale: number;
  crf: number;
  preset: 'veryfast' | 'medium' | 'slow' | 'slower';
  /** Frame capture. PNG is lossless; JPEG is only for drafts. */
  capture: 'png' | 'jpeg';
  audioBitrate: string;
}
/** Quality is a production setting. Resolution and frame rate belong to the project. */
export const profiles = {
  draft: { scale: 0.5, crf: 24, preset: 'veryfast', capture: 'jpeg', audioBitrate: '160k' },
  review: { scale: 1, crf: 20, preset: 'medium', capture: 'jpeg', audioBitrate: '256k' },
  master: { scale: 1, crf: 16, preset: 'slow', capture: 'png', audioBitrate: '256k' },
} satisfies Record<string, Profile>;
export type ProfileName = keyof typeof profiles;
