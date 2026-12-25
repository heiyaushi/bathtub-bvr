import type { GameModule, ModManifest } from '../../src/mods/types';
import { createMaxLogoTexture } from './logo';
import manifest from './manifest.json';
import { stepMaxFromContext } from './maxAi';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aiStrategies: [
    {
      id: 'MAX',
      order: 1,
      inRandomPool: true,
      scansMissiles: true,
      initialVolley: 2,
      supportsMixedLoadout: true,
      logoBrand: 'MAX',
      badgeClass: 'sb-ai-max',
      createLogoTexture: createMaxLogoTexture,
      step: stepMaxFromContext,
    },
  ],
};

export default mod;
