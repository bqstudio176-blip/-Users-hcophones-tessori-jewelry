import * as THREE from 'three';
import { noise2 } from '../../utilities/random.js';

/** Bevelled slab with true rounded corners, centred on the origin. */
export const roundedSlab = (w: number, h: number, depth: number, radius: number, bevel = depth * 0.2) => {
  const x = w / 2 - bevel;
  const y = h / 2 - bevel;
  const r = Math.max(0.001, radius - bevel);
  const s = new THREE.Shape();
  s.moveTo(-x + r, -y);
  s.lineTo(x - r, -y).absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x, y - r).absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  s.lineTo(-x + r, y).absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-x, -y + r).absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  const g = new THREE.ExtrudeGeometry(s, { depth: depth - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 6, curveSegments: 20 });
  g.center();
  return g;
};

/** Ribbon swept along a curve with width and twist functions. */
export const ribbon = (curve: THREE.Curve<THREE.Vector3>, width: (u: number) => number, twist: (u: number) => number, segments = 200) => {
  const { tangents, normals } = curve.computeFrenetFrames(segments);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const side = normals[i]!.clone().applyAxisAngle(tangents[i]!, twist(u)).multiplyScalar(width(u) / 2);
    const p = curve.getPointAt(u);
    pos.push(...p.clone().add(side).toArray(), ...p.clone().sub(side).toArray());
    if (i < segments) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
};

/** Noise-displaced plane lying on XZ; `phase` moves the field for flowing surfaces. */
export const terrain = (size: number, segments: number, amplitude: number, frequency: number, phase = 0, seed = 1) => {
  const g = new THREE.PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2);
  const p = g.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    p.setY(i, noise2(p.getX(i) * frequency + phase, p.getZ(i) * frequency, seed) * amplitude);
  }
  g.computeVertexNormals();
  return g;
};
