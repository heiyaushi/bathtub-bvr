import type { GameModule, ModManifest } from '../../src/mods/types';
import data from './callsigns.json';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  npcNames: {
    callsigns: data.callsigns,
  },
};

export default mod;
