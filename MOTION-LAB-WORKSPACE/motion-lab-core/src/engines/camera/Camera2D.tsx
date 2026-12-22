import { createContext, useContext, type CSSProperties, type ReactNode } from 'react';
import { AbsoluteFill } from 'remotion';
import { noise2 } from '../../utilities/random.js';

export interface CameraState {
  /** Offset in px of the point the camera looks at. */
  x?: number; y?: number; zoom?: number; rotate?: number;
}
const CameraContext = createContext<Required<CameraState>>({ x: 0, y: 0, zoom: 1, rotate: 0 });

/** Virtual 2.5D camera. Layers inside react according to their depth, which gives real parallax. */
export const Camera2D = ({ x = 0, y = 0, zoom = 1, rotate = 0, children }: CameraState & { children: ReactNode }) => (
  <CameraContext.Provider value={{ x, y, zoom, rotate }}>
    <AbsoluteFill style={{ transform: `rotate(${rotate}deg)` }}>{children}</AbsoluteFill>
  </CameraContext.Provider>
);

/** depth 1 is the focal plane, below 1 is farther (moves less), above 1 is nearer. */
export const Layer = ({ depth = 1, style, children }: { depth?: number; style?: CSSProperties; children?: ReactNode }) => {
  const cam = useContext(CameraContext);
  const zoom = 1 + (cam.zoom - 1) * depth;
  return <AbsoluteFill style={{ ...style, transform: `scale(${zoom}) translate(${-cam.x * depth}px, ${-cam.y * depth}px)` }}>{children}</AbsoluteFill>;
};

/** Hand-held drift: low-frequency noise, never a loop. */
export const handheld = (t: number, amount = 6, seed = 1): Required<CameraState> => ({
  x: noise2(t * 0.7, 0, seed) * amount,
  y: noise2(t * 0.6, 5, seed + 1) * amount,
  rotate: noise2(t * 0.5, 9, seed + 2) * amount * 0.03,
  zoom: 1,
});
