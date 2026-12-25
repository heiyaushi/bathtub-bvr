import type { GameModule, ModManifest } from '../../src/mods/types';
import config from './config.json';
import manifest from './manifest.json';
import { buildMountainRidgeMapScene } from './sceneBuilder';
import { bakeMountainRidgeTacticalMap } from './tacticalMapBaker';
import {
  configureRidgeLayout,
  getMountainRidgeTerrainHeight,
  getRidgeActiveSeed,
  getRidgeAirfieldLayout,
} from './terrain';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  map: {
    id: manifest.id,
    config,
    getTerrainHeight: getMountainRidgeTerrainHeight,
    buildScene: buildMountainRidgeMapScene,
    bakeTacticalMap: bakeMountainRidgeTacticalMap,
    configureLayout: configureRidgeLayout,
    getAirfieldLayout: getRidgeAirfieldLayout,
    getActiveSeed: getRidgeActiveSeed,
  },
};

export default mod;
