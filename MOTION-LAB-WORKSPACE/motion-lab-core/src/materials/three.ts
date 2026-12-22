import * as THREE from 'three';

/**
 * Physical surface behaviours. None carries a colour: the brand supplies it. The
 * same names exist in blender/materials/library.py so a look can move between engines.
 */
export const surfaces = {
  paper: { roughness: 0.92, metalness: 0, sheen: 0.25 },
  satin: { roughness: 0.42, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.35 },
  gloss: { roughness: 0.18, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05 },
  metal: { roughness: 0.26, metalness: 1 },
  brushed: { roughness: 0.42, metalness: 1, anisotropy: 0.8 },
  glass: { roughness: 0.04, metalness: 0, transmission: 1, thickness: 0.4, ior: 1.46 },
} satisfies Record<string, THREE.MeshPhysicalMaterialParameters>;
export type SurfaceName = keyof typeof surfaces;

export const surface = (name: SurfaceName, color: string, overrides: THREE.MeshPhysicalMaterialParameters = {}) =>
  new THREE.MeshPhysicalMaterial({ ...surfaces[name], color, ...overrides });
