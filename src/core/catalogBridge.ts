import type { AircraftType, AIStrategy } from './types';

export const BUILTIN_AI_STRATEGY_ORDER: readonly AIStrategy[] = [
  'MAX',
  'DS41F1214',
  'DS41F1214_V3',
  'GEMINI_NEON',
  'GEMINI_NEON_F2',
  'BVR_SNIPER',
  'MISSILE_INTERCEPTOR',
  'DEFENSIVE_NOTCHER',
  'DECK_HUGGER',
  'FLANKER',
  'RTB_OPPORTUNIST',
  'TARGET_DRONE',
];

export const BUILTIN_AIRCRAFT_IDS: readonly AircraftType[] = ['FIGHTER_1', 'FIGHTER_2'];

export interface DynamicCatalogProviders {
  getAircraftIds: () => readonly AircraftType[];
  getStrategyIds: () => readonly AIStrategy[];
}

let catalogProviders: DynamicCatalogProviders | null = null;

export function setDynamicCatalogProviders(providers: DynamicCatalogProviders): void {
  catalogProviders = providers;
}

export function getDynamicAircraftIds(): readonly AircraftType[] {
  return catalogProviders ? catalogProviders.getAircraftIds() : BUILTIN_AIRCRAFT_IDS;
}

export function getDynamicStrategyIds(): readonly AIStrategy[] {
  return catalogProviders ? catalogProviders.getStrategyIds() : BUILTIN_AI_STRATEGY_ORDER;
}
