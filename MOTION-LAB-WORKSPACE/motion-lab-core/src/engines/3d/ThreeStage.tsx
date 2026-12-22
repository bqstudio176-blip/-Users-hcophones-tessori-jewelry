import type { ReactNode } from 'react';
import { ThreeCanvas } from '@remotion/three';
import { useThree } from '@react-three/fiber';
import { useVideoConfig } from 'remotion';
import * as THREE from 'three';

export interface LensState {
  position: [number, number, number];
  target: [number, number, number];
  /** Full-frame equivalent focal length, mm. */
  focal?: number;
  roll?: number;
}

const Lens = ({ position, target, focal = 50, roll = 0 }: LensState) => {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  // Applied during render: the frame is drawn synchronously after this commit.
  camera.setFocalLength(focal);
  camera.position.set(...position);
  camera.lookAt(...target);
  camera.rotateZ((roll * Math.PI) / 180);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return null;
};

/** Transparent, colour-managed Three.js stage at output resolution. */
export const ThreeStage = ({ lens, exposure = 1, children }: { lens: LensState; exposure?: number; children: ReactNode }) => {
  const { width, height } = useVideoConfig();
  return (
    <ThreeCanvas width={width} height={height} shadows="percentage"
      gl={{ antialias: true, alpha: true, toneMapping: THREE.NeutralToneMapping, toneMappingExposure: exposure }}>
      <Lens {...lens} />
      {children}
    </ThreeCanvas>
  );
};
