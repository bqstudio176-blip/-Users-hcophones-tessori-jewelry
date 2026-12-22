import { useLayoutEffect, useRef, type RefObject } from 'react';
import gsap from 'gsap';
import { useCurrentFrame, useVideoConfig } from 'remotion';

/**
 * Frame-driven GSAP. The timeline is built once, kept paused, and seeked to the
 * current frame, so renders are deterministic across parallel browser tabs.
 */
export const useGsap = <T extends Element>(
  build: (tl: gsap.core.Timeline, scope: T) => void,
): RefObject<T | null> => {
  const scope = useRef<T>(null);
  const timeline = useRef<gsap.core.Timeline | null>(null);
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  useLayoutEffect(() => {
    if (!scope.current) return;
    const el = scope.current;
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ paused: true });
      build(tl, el);
      timeline.current = tl;
    }, el);
    return () => ctx.revert();
    // The timeline is structural: it is rebuilt only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    timeline.current?.seek(frame / fps, true);
  }, [frame, fps]);
  return scope;
};
