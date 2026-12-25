import type { GameModule, ModManifest } from '../../src/mods/types';
import config from './config.json';
import manifest from './manifest.json';
import { buildDesertOasisMapScene } from './sceneBuilder';
import { bakeDesertOasisTacticalMap } from './tacticalMapBaker';
import {
  configureOasisLayout,
  getDesertOasisTerrainHeight,
  getOasisActiveSeed,
  getOasisAirfieldLayout,
} from './terrain';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  map: {
    id: manifest.id,
    config,
    getTerrainHeight: getDesertOasisTerrainHeight,
    buildScene: buildDesertOasisMapScene,
    bakeTacticalMap: bakeDesertOasisTacticalMap,
    configureLayout: configureOasisLayout,
    getAirfieldLayout: getOasisAirfieldLayout,
    getActiveSeed: getOasisActiveSeed,
  },
};

export default mod;
