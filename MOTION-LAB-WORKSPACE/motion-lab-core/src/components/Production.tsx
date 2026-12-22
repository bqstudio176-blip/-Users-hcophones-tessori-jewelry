import { createContext, useContext, useMemo, type ComponentType, type ReactNode } from 'react';
import { AbsoluteFill, Composition, Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import { resolveTimeline, type PlacedScene } from '../engines/motion/timeline.js';
import { coreTransitions } from '../transitions/index.js';
import { ProductionSchema, type FontManifest, type SceneSpec } from '../validation/schemas.js';
import { BrandProvider, type Theme } from './Brand.js';

const SceneContext = createContext<SceneSpec | null>(null);
/** The storyboard entry behind the current scene: copy and cues are read from here, never duplicated. */
export const useScene = () => {
  const s = useContext(SceneContext);
  if (!s) throw new Error('useScene() outside a scene');
  return s;
};

type Transitions = typeof coreTransitions;

const Placed = ({ placed, prev, transitions, children }: { placed: PlacedScene; prev?: PlacedScene; transitions: Transitions; children: ReactNode }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const wrap = (node: ReactNode, tr: SceneSpec['transitionOut'], role: 'in' | 'out', start: number) => {
    if (!tr || !tr.durationInFrames) return node;
    const def = transitions[tr.type];
    if (!def) throw new Error(`Unknown transition "${tr.type}" (${Object.keys(transitions).join(', ')})`);
    const local = frame - start;
    if (local < 0 || local >= tr.durationInFrames) return node;
    const p = (local + 1) / (tr.durationInFrames + 1);
    return def.render({ p, role, width, height, params: tr.params, children: node });
  };
  const incoming = wrap(children, prev?.scene.transitionOut ?? null, 'in', 0);
  return <>{wrap(incoming, placed.scene.transitionOut, 'out', placed.scene.durationInFrames - placed.overlapOut)}</>;
};

export interface ProductionProps {
  /** Raw project.json. Validated on load. */
  spec: unknown;
  scenes: Record<string, ComponentType>;
  theme: Theme;
  fonts: FontManifest;
  /** Bespoke transitions for this project, merged over the core set. */
  transitions?: Transitions;
  /** Finishing layer over the whole film: grain, safe-area guides. */
  overlay?: ComponentType;
}

const build = ({ spec: raw, scenes, theme, fonts, transitions, overlay: Overlay }: ProductionProps) => {
  const spec = ProductionSchema.parse(raw);
  if (spec.brandId !== theme.id) throw new Error(`Project "${spec.id}" belongs to "${spec.brandId}" but was given the identity of "${theme.id}"`);
  const timeline = resolveTimeline(spec);
  const all = { ...coreTransitions, ...transitions };
  const renderScene = (s: SceneSpec) => {
    const C = scenes[s.id];
    if (!C) throw new Error(`No component for scene "${s.id}"`);
    return <SceneContext.Provider value={s}><C /></SceneContext.Provider>;
  };
  const Shell = ({ children }: { children: ReactNode }) => (
    <BrandProvider theme={theme} fonts={fonts}><AbsoluteFill>
      {/* Scenes stack inside their own context, so the overlay needs no z-index. A z-index would isolate it and break blend modes. */}
      <AbsoluteFill style={{ isolation: 'isolate' }}>{children}</AbsoluteFill>
      {Overlay ? <Overlay /> : null}
    </AbsoluteFill></BrandProvider>
  );
  const Film = () => (
    <Shell>
      {timeline.scenes.map((p, i) => {
        const tr = p.scene.transitionOut;
        const under = tr ? all[tr.type]?.under : false;
        return (
          <Sequence key={p.scene.id} name={p.scene.id} from={p.from} durationInFrames={p.scene.durationInFrames}
            style={{ zIndex: i * 2 + (under ? 3 : 0), overflow: 'hidden' }}>
            <Placed placed={p} prev={timeline.scenes[i - 1]} transitions={all}>{renderScene(p.scene)}</Placed>
          </Sequence>
        );
      })}
    </Shell>
  );
  const base = { fps: spec.fps, width: spec.width, height: spec.height };
  return (
    <>
      <Composition id={spec.id} component={Film} durationInFrames={timeline.durationInFrames} {...base} />
      {spec.scenes.map((s) => (
        <Composition key={s.id} id={`${spec.id}--${s.id}`} component={() => <Shell>{renderScene(s)}</Shell>} durationInFrames={s.durationInFrames} {...base} />
      ))}
    </>
  );
};

/** Registers the full film plus one composition per scene ("<project>--<scene>"). */
export const Production = (props: ProductionProps) =>
  // Built once: a new component identity would remount every scene and reload fonts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useMemo(() => build(props), []);
