import type { CSSProperties } from 'react';
import { clamp, useClock } from '../motion/animate.js';
import { curves, type Ease } from '../motion/easing.js';

export interface GlyphState {
  x?: number; y?: number; rotate?: number; scale?: number; opacity?: number; blur?: number;
}

export interface KineticTextProps {
  text: string;
  by?: 'char' | 'word' | 'line';
  at?: number;
  /** Duration of each unit's move, seconds. */
  dur?: number;
  stagger?: number;
  ease?: Ease;
  /** Clip every unit to its own line box, so type rises out of an invisible edge. */
  mask?: boolean;
  /** Order in which units move. */
  order?: 'forward' | 'reverse' | 'center';
  /** State at progress p (0 to 1) of unit i of n. `t` is scene time, for continuous motion after entry. */
  motion?: (p: number, i: number, n: number, t: number) => GlyphState;
  style?: CSSProperties;
  unitStyle?: (unit: string, i: number) => CSSProperties | undefined;
}

const rise = (p: number): GlyphState => ({ y: (1 - p) * 110, opacity: p > 0 ? 1 : 0 });

const toStyle = (s: GlyphState): CSSProperties => ({
  display: 'inline-block',
  whiteSpace: 'pre',
  transform: `translate(${s.x ?? 0}%, ${s.y ?? 0}%) rotate(${s.rotate ?? 0}deg) scale(${s.scale ?? 1})`,
  opacity: s.opacity ?? 1,
  filter: s.blur ? `blur(${s.blur}px)` : undefined,
});

/**
 * Splits text into chars, words or lines and drives each unit with `motion`.
 * Offsets are percentages of the unit's own size, so moves scale with type size.
 * Words never break across lines when splitting by char.
 */
export const KineticText = ({
  text, by = 'word', at = 0, dur = 0.6, stagger = 0.05, ease = curves.settle, mask = false,
  order = 'forward', motion = rise, style, unitStyle,
}: KineticTextProps) => {
  const { t } = useClock();
  const lines = text.split('\n').map((line) =>
    by === 'line' ? [[line]] : line.split(' ').map((w) => (by === 'char' ? Array.from(w) : [w])));
  const n = lines.flat(2).length;
  const delay = (i: number) =>
    (order === 'forward' ? i : order === 'reverse' ? n - 1 - i : Math.abs(i - (n - 1) / 2)) * stagger;
  let i = -1;
  return (
    <div style={style}>
      {lines.map((words, li) => (
        <div key={li}>
          {words.map((units, wi) => (
            <span key={wi} style={{ whiteSpace: 'nowrap' }}>
              {units.map((unit, ui) => {
                i += 1;
                const p = ease(clamp((t - at - delay(i)) / dur));
                const inner = <span style={{ ...toStyle(motion(p, i, n, t)), ...unitStyle?.(unit, i) }}>{unit}</span>;
                return mask ? (
                  // Padding keeps ascenders, descenders and italic overhang inside the clip.
                  <span key={ui} style={{ display: 'inline-block', overflow: 'hidden', padding: '0.18em 0.12em', margin: '-0.18em -0.12em', verticalAlign: 'bottom' }}>{inner}</span>
                ) : <span key={ui}>{inner}</span>;
              })}
              {wi < words.length - 1 ? ' ' : null}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
};
