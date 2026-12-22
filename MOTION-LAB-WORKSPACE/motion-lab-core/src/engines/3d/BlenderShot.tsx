import type { CSSProperties } from 'react';
import { Img, staticFile, useCurrentFrame } from 'remotion';

/**
 * Plays an image sequence rendered by `motion-lab blender`. Frames are numbered
 * from 0; outside the range the nearest frame holds, which covers transitions.
 */
export const BlenderShot = ({ shot, frames, offset = 0, style }: { shot: string; frames: number; offset?: number; style?: CSSProperties }) => {
  const frame = Math.min(frames - 1, Math.max(0, useCurrentFrame() - offset));
  return <Img src={staticFile(`project/3d/${shot}/${String(frame).padStart(4, '0')}.png`)}
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', ...style }} />;
};
