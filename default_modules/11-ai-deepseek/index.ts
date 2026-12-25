import type { GameModule, ModManifest } from '../../src/mods/types';
import { stepDs41ApexFromContext } from './ds41Apex';
import { stepDs41V3FromContext } from './ds41V3';
import { createDeepSeekLogoTexture } from './logo';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aiStrategies: [
    {
      id: 'DS41F1214',
      order: 2,
      inRandomPool: true,
      scansMissiles: true,
      initialVolley: 2,
      logoBrand: 'DEEPSEEK',
      badgeClass: 'sb-ai-ds41',
      createLogoTexture: createDeepSeekLogoTexture,
      step: stepDs41ApexFromContext,
    },
    {
      id: 'DS41F1214_V3',
      order: 3,
      inRandomPool: false,
      scansMissiles: true,
      initialVolley: 2,
      logoBrand: 'DEEPSEEK',
      badgeClass: 'sb-ai-ds41',
      createLogoTexture: createDeepSeekLogoTexture,
      step: stepDs41V3FromContext,
    },
  ],
};

export default mod;
