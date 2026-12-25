import type { GameModule, ModManifest } from '../../src/mods/types';
import config from './config.json';
import manifest from './manifest.json';
import { buildDefaultMapScene } from './sceneBuilder';
import { bakeDefaultTacticalMap } from './tacticalMapBaker';
import { getDefaultTerrainHeight } from './terrain';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  map: {
    config,
    getTerrainHeight: getDefaultTerrainHeight,
    buildScene: buildDefaultMapScene,
    bakeTacticalMap: bakeDefaultTacticalMap,
  },
};

export default mod;
