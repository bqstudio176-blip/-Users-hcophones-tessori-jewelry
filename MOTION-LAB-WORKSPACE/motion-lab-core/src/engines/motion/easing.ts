import { Easing } from 'remotion';

export type Ease = (t: number) => number;

/** Named by what the motion feels like, so a scene states an intention rather than a preset. */
export const curves = {
  linear: (t: number) => t,
  /** Arrives fast, lands softly: type and UI elements coming to rest. */
  settle: Easing.bezier(0.16, 1, 0.3, 1) as Ease,
  /** Heavy start, heavy stop: cameras and large masses. */
  glide: Easing.bezier(0.65, 0, 0.15, 1) as Ease,
  /** Very late acceleration: things leaving frame. */
  release: Easing.bezier(0.7, 0, 0.84, 0) as Ease,
  /** Gravity: constant acceleration. */
  fall: (t: number) => t * t,
  cubicOut: (t: number) => 1 - (1 - t) ** 3,
  /** Pulls back before going: use when a subject "decides" to move. */
  anticipate: Easing.bezier(0.6, -0.28, 0.2, 1) as Ease,
} satisfies Record<string, Ease>;

/**
 * Closed-form damped spring normalised to finish at 1. `bounce` 0 is critically
 * damped, 0.3 shows one visible overshoot. Deterministic at any frame.
 */
export const springEase = (bounce = 0.15, settle = 6): Ease => (t) => {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const zeta = Math.max(0.05, 1 - bounce);
  const w = settle / zeta;
  const raw = (x: number) => {
    if (zeta >= 0.999) return 1 - Math.exp(-w * x) * (1 + w * x);
    const wd = w * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w * x) * (Math.cos(wd * x) + ((zeta * w) / wd) * Math.sin(wd * x));
  };
  // Blend out the residual so the last frame is exactly 1.
  return raw(t) + (1 - raw(1)) * t;
};
