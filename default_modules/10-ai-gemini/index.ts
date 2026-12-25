import type { GameModule, ModManifest } from '../../src/mods/types';
import { stepGeminiNeonFromContext } from './geminiNeon';
import { stepGeminiNeonF2FromContext } from './geminiNeonF2';
import { createGeminiLogoTexture } from './logo';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aiStrategies: [
    {
      id: 'GEMINI_NEON',
      order: 4,
      inRandomPool: true,
      scansMissiles: true,
      initialVolley: 2,
      defaultAircraft: 'FIGHTER_1',
      logoBrand: 'GEMINI',
      badgeClass: 'sb-ai-neon',
      createLogoTexture: createGeminiLogoTexture,
      step: stepGeminiNeonFromContext,
    },
    {
      id: 'GEMINI_NEON_F2',
      order: 5,
      inRandomPool: true,
      scansMissiles: true,
      initialVolley: 2,
      supportsMixedLoadout: true,
      defaultAircraft: 'FIGHTER_2',
      logoBrand: 'GEMINI',
      badgeClass: 'sb-ai-neon-f2',
      createLogoTexture: createGeminiLogoTexture,
      step: stepGeminiNeonF2FromContext,
    },
  ],
};

export default mod;
