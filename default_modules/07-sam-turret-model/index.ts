import * as THREE from 'three';
import type { GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  samTurretModel: {
    createGeometry: () => new THREE.CylinderGeometry(8, 12, 12, 6),
    createMaterial: () => new THREE.MeshLambertMaterial({ color: '#e2e8f0' }),
    yOffset: 4,
    getTeamColor: (team) => (team === 0 ? '#3333ff' : '#ff3333'),
  },
};

export default mod;
