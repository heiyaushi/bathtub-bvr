import type { GameModule, ModManifest } from '../../src/mods/types';
import config from './config.json';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  samTurretConfig: config,
};

export default mod;
