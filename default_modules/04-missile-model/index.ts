import * as THREE from 'three';
import type { GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  missileModel: {
    createBodyGeometry: () => new THREE.ConeGeometry(0.42, 5.2, 5),
    createBodyMaterial: () => new THREE.MeshBasicMaterial({ color: '#f8fafc' }),
    createPlumeGeometry: () => {
      const geo = new THREE.ConeGeometry(1.15, 18.0, 6);
      geo.rotateX(Math.PI); // Tip points backward (-Y)
      geo.translate(0, -11.0, 0);
      return geo;
    },
    createPlumeMaterial: () =>
      new THREE.MeshBasicMaterial({
        color: '#ffba52',
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    getBodyColor: (kind, team) =>
      kind === 'SAM' ? '#fde047' : team === 0 ? '#3333ff' : '#ff3333',
    getPlumeColor: (kind) => (kind === 'SAM' ? '#fef08a' : '#ffae42'),
    getBodyScale: () => 1.3,
    getPlumeLengthScale: (kind) => (kind === 'SAM' ? 1.5 : 1.15),
  },
};

export default mod;
