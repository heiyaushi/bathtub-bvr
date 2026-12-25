import type { AircraftConfig, GameModule, ModManifest } from '../../src/mods/types';
import config from './config.json';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aircraftVariant: {
    id: 'FIGHTER_2',
    name: {
      zh: '战机二',
      en: 'Fighter 2',
    },
    modelId: 'default.aircraft-model-fighter2',
    config: config as AircraftConfig,
  },
};

export default mod;
