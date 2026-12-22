import { AbsoluteFill } from 'remotion';
import { useClock, useScene, useTheme } from '@motion-lab/core';

/** Empty stage: the storyboard decides what goes here. */
export const Opening = () => {
  useTheme();
  useScene();
  useClock();
  return <AbsoluteFill />;
};
