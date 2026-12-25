import type { GameModule, ModManifest } from '../../src/mods/types';
import en from './en.json';
import manifest from './manifest.json';
import zh from './zh.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  i18n: {
    locales: {
      zh,
      en,
    },
  },
};

export default mod;
