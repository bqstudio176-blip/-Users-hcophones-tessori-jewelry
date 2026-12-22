import { useId, type CSSProperties, type ReactNode } from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { alpha } from '../../utilities/color.js';
export { CameraMotionBlur, Trail } from '@remotion/motion-blur';

/** Directional gradient that protects text contrast. Eased stops avoid a visible edge. */
export const Scrim = ({ color, opacity, from = 'top', size = 0.45 }: { color: string; opacity: number; from?: 'top' | 'bottom'; size?: number }) => {
  const stops = Array.from({ length: 9 }, (_, i) => {
    const k = i / 8;
    return `${alpha(color, opacity * (1 - k * k * (3 - 2 * k)))} ${k * size * 100}%`;
  });
  return <AbsoluteFill style={{ background: `linear-gradient(to ${from === 'top' ? 'bottom' : 'top'}, ${stops.join(', ')})` }} />;
};

export const Vignette = ({ color, opacity, inner = 0.45 }: { color: string; opacity: number; inner?: number }) => (
  <AbsoluteFill style={{ background: `radial-gradient(ellipse 75% 75% at 50% 50%, ${alpha(color, 0)} ${inner * 100}%, ${alpha(color, opacity)} 100%)` }} />
);

/**
 * Film grain, reseeded every frame. Also breaks up banding in dark gradients.
 * The noise averages mid-grey in sRGB, which is neutral for soft-light: brand
 * colours keep their mean value. Filtering in linearRGB would lift the blacks.
 */
export const Grain = ({ opacity = 0.06, size = 0.9 }: { opacity?: number; size?: number }) => {
  const id = useId();
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ mixBlendMode: 'soft-light', opacity }}>
      <svg width="100%" height="100%">
        <filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency={size} numOctaves={2} seed={frame % 997} stitchTiles="stitch" />
          <feColorMatrix values="0.33 0.33 0.33 0 0 0.33 0.33 0.33 0 0 0.33 0.33 0.33 0 0 0 0 0 0 1" />
        </filter>
        <rect width="100%" height="100%" filter={`url(#${id})`} />
      </svg>
    </AbsoluteFill>
  );
};

/** Directional blur, for whips and fast passes. */
export const DirectionalBlur = ({ x = 0, y = 0, children, style }: { x?: number; y?: number; children: ReactNode; style?: CSSProperties }) => {
  const id = useId();
  const on = x > 0.2 || y > 0.2;
  return (
    <AbsoluteFill style={{ ...style, filter: on ? `url(#${id})` : undefined }}>
      {on ? <svg width={0} height={0} style={{ position: 'absolute' }}><filter id={id} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation={`${x} ${y}`} /></filter></svg> : null}
      {children}
    </AbsoluteFill>
  );
};

/** Corrective grade. Values are the ones a colourist would write down, not a look. */
export const Grade = ({ contrast = 1, saturation = 1, brightness = 1, children }: { contrast?: number; saturation?: number; brightness?: number; children: ReactNode }) => (
  <AbsoluteFill style={{ filter: `contrast(${contrast}) saturate(${saturation}) brightness(${brightness})` }}>{children}</AbsoluteFill>
);
