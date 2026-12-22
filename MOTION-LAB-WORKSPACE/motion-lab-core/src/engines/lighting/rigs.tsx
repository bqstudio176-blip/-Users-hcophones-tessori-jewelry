import { useLayoutEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';

export interface SoftLight {
  position: [number, number, number];
  target?: [number, number, number];
  /** Panel size in scene units. Larger panels give softer reflections. */
  size: [number, number];
  color: string;
  intensity: number;
}

/**
 * Studio rig. The panels are rendered into an environment map, so reflective
 * materials show believable softboxes instead of point highlights, and the first
 * panel also casts the shadow.
 */
export const StudioRig = ({ panels, ambient = 0.02, shadow = true }: { panels: SoftLight[]; ambient?: number; shadow?: boolean }) => {
  const { gl, scene } = useThree();
  const key = panels[0];
  const env = useMemo(() => {
    const room = new THREE.Scene();
    for (const p of panels) {
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(...p.size),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(p.color).multiplyScalar(p.intensity), side: THREE.DoubleSide }),
      );
      mesh.position.set(...p.position);
      mesh.lookAt(...(p.target ?? [0, 0, 0]));
      room.add(mesh);
    }
    const fill = new THREE.AmbientLight('white', ambient);
    room.add(fill);
    const gen = new THREE.PMREMGenerator(gl);
    const target = gen.fromScene(room, 0.03);
    gen.dispose();
    return target.texture;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, JSON.stringify(panels), ambient]);
  useLayoutEffect(() => {
    scene.environment = env;
    return () => { scene.environment = null; env.dispose(); };
  }, [env, scene]);
  if (!key || !shadow) return null;
  return (
    <directionalLight position={key.position} color={key.color} intensity={Math.min(4, key.intensity * 0.25)} castShadow
      shadow-mapSize={[2048, 2048]} shadow-radius={8} shadow-bias={-0.0005} />
  );
};
