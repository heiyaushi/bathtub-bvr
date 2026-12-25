import {
  BUILTIN_AI_STRATEGY_ORDER,
  getDynamicAircraftIds,
  getDynamicStrategyIds,
  setDynamicCatalogProviders,
} from './catalogBridge';
import { clamp } from './math';
import type { AircraftType, AIStrategy, GameSettings } from './types';

export { setDynamicCatalogProviders };

export const SETTINGS_STORAGE_KEY = 'missile-rush-settings-v1';

export const DEFAULT_TEAM_NAMES: readonly [string, string] = ['BLUE', 'RED'];
export const MAX_TEAM_NAME_LENGTH = 20;
export const DEFAULT_PLAYER_CALLSIGN = 'YOU';
export const MAX_PLAYER_CALLSIGN_LENGTH = 16;

export const DEFAULT_AI_STRATEGY_ORDER: readonly AIStrategy[] = BUILTIN_AI_STRATEGY_ORDER;

export function getRegisteredAircraftIds(): readonly AircraftType[] {
  return getDynamicAircraftIds();
}

export function getDefaultAiStrategyOrder(): AIStrategy[] {
  return [...getDynamicStrategyIds()];
}

export function sanitizeAircraftType(
  raw: unknown,
  fallback: AircraftType = 'FIGHTER_1'
): AircraftType {
  const validList = getRegisteredAircraftIds();
  if (typeof raw === 'string' && validList.includes(raw)) {
    return raw;
  }
  return validList.includes(fallback) ? fallback : (validList[0] ?? 'FIGHTER_1');
}

/**
 * Sanitize a custom team display name: trim whitespace, clamp length, fall back if blank.
 */
export function sanitizeTeamName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, MAX_TEAM_NAME_LENGTH);
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * Sanitize a user-configured player callsign/ID: trim whitespace, clamp length, fall back to 'YOU'.
 */
export function sanitizePlayerCallsign(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_PLAYER_CALLSIGN;
  const trimmed = raw.trim().slice(0, MAX_PLAYER_CALLSIGN_LENGTH);
  return trimmed.length > 0 ? trimmed : DEFAULT_PLAYER_CALLSIGN;
}

/**
 * Sanitize a persisted/user-configured AI takeover strategy order so it always contains
 * every valid AIStrategy exactly once (preserving user order and appending any missing ones).
 */
export function sanitizeAiStrategyOrder(raw: unknown): AIStrategy[] {
  const allOrder = getDefaultAiStrategyOrder();
  const validSet = new Set<string>(allOrder);
  const result: AIStrategy[] = [];
  const seen = new Set<AIStrategy>();
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (typeof item === 'string' && validSet.has(item)) {
        const s = item as AIStrategy;
        if (!seen.has(s)) {
          seen.add(s);
          result.push(s);
        }
      }
    }
  }
  for (let i = 0; i < allOrder.length; i++) {
    const s = allOrder[i];
    if (!seen.has(s)) {
      seen.add(s);
      result.push(s);
    }
  }
  return result;
}

export function sanitizeAiDisabledStrategies(raw: unknown): AIStrategy[] {
  const allOrder = getDefaultAiStrategyOrder();
  const validSet = new Set<string>(allOrder);
  const result: AIStrategy[] = [];
  const seen = new Set<AIStrategy>();
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (typeof item === 'string' && validSet.has(item)) {
        const s = item as AIStrategy;
        if (!seen.has(s)) {
          seen.add(s);
          result.push(s);
        }
      }
    }
  }
  // Never allow every strategy to be disabled simultaneously
  if (result.length >= allOrder.length) {
    return [];
  }
  return result;
}

export function createDefaultSettings(): GameSettings {
  return {
    language: 'zh',
    playerCallsign: DEFAULT_PLAYER_CALLSIGN,
    ecoMode: false,
    fpsCap: 60,
    simHz: 60,
    mouseSensitivity: 1.0,
    audioVolume: 0.45,
    friendlyPitbull: false,
    radarMode: 'B_SCOPE',
    invertPitch: true,
    holdToSteer: true,
    radarTrackMissiles: false,
    playerAircraft: 'FIGHTER_1',
    playerLoadout: '10xARM1D',
    aiTakeoverOrder: getDefaultAiStrategyOrder(),
    aiTakeoverDisabled: [],
  };
}

export const SETTINGS_EXPORT_FORMAT = 'missile-rush-settings';

export function sanitizeSettingsObject(
  parsed: Partial<Record<keyof GameSettings, unknown>>
): GameSettings {
  const defaults = createDefaultSettings();
  return {
    language:
      parsed.language === 'en' || parsed.language === 'zh'
        ? parsed.language
        : defaults.language,
    playerCallsign: sanitizePlayerCallsign(parsed.playerCallsign),
    ecoMode: typeof parsed.ecoMode === 'boolean' ? parsed.ecoMode : defaults.ecoMode,
    fpsCap: parsed.fpsCap === 30 || parsed.fpsCap === 60 ? parsed.fpsCap : defaults.fpsCap,
    simHz: parsed.simHz === 30 || parsed.simHz === 60 ? parsed.simHz : defaults.simHz,
    mouseSensitivity:
      typeof parsed.mouseSensitivity === 'number' && Number.isFinite(parsed.mouseSensitivity)
        ? clamp(parsed.mouseSensitivity, 0.3, 2.5)
        : defaults.mouseSensitivity,
    audioVolume:
      typeof parsed.audioVolume === 'number' && Number.isFinite(parsed.audioVolume)
        ? clamp(parsed.audioVolume, 0, 1)
        : defaults.audioVolume,
    friendlyPitbull:
      typeof parsed.friendlyPitbull === 'boolean'
        ? parsed.friendlyPitbull
        : defaults.friendlyPitbull,
    radarMode:
      parsed.radarMode === 'PPI' || parsed.radarMode === 'B_SCOPE'
        ? parsed.radarMode
        : defaults.radarMode,
    invertPitch:
      typeof parsed.invertPitch === 'boolean' ? parsed.invertPitch : defaults.invertPitch,
    holdToSteer:
      typeof parsed.holdToSteer === 'boolean' ? parsed.holdToSteer : defaults.holdToSteer,
    radarTrackMissiles:
      typeof parsed.radarTrackMissiles === 'boolean'
        ? parsed.radarTrackMissiles
        : defaults.radarTrackMissiles,
    playerAircraft: sanitizeAircraftType(parsed.playerAircraft, defaults.playerAircraft),
    playerLoadout:
      parsed.playerLoadout === '10xARM1D' || parsed.playerLoadout === '8xARM1D_2xIRS1M'
        ? parsed.playerLoadout
        : defaults.playerLoadout,
    aiTakeoverOrder: sanitizeAiStrategyOrder(parsed.aiTakeoverOrder),
    aiTakeoverDisabled: sanitizeAiDisabledStrategies(parsed.aiTakeoverDisabled),
  };
}

const SETTINGS_KEYS = new Set<string>(Object.keys(createDefaultSettings()));

/**
 * Load persisted user settings from browser localStorage (falling back safely to defaults).
 */
export function loadSavedSettings(storage?: Pick<Storage, 'getItem'>): GameSettings {
  const defaults = createDefaultSettings();
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return defaults;
    const raw = store.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<keyof GameSettings, unknown>>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;

    return sanitizeSettingsObject(parsed);
  } catch {
    return defaults;
  }
}

export function serializeSettingsExport(settings: GameSettings, now = new Date()): string {
  return JSON.stringify(
    {
      format: SETTINGS_EXPORT_FORMAT,
      version: 1,
      exportedAt: now.toISOString(),
      settings: sanitizeSettingsObject(settings as unknown as Partial<Record<keyof GameSettings, unknown>>),
    },
    null,
    2
  );
}

export function parseImportedSettingsJson(
  jsonText: string
): { ok: true; settings: GameSettings } | { ok: false; error: 'invalidJson' | 'invalidFormat' } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'invalidJson' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'invalidFormat' };
  }

  const obj = parsed as Record<string, unknown>;
  const target =
    obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? (obj.settings as Record<string, unknown>)
      : obj;

  const hasKnownKey = Object.keys(target).some((k) => SETTINGS_KEYS.has(k));
  if (!hasKnownKey) {
    return { ok: false, error: 'invalidFormat' };
  }

  return {
    ok: true,
    settings: sanitizeSettingsObject(target as Partial<Record<keyof GameSettings, unknown>>),
  };
}

/**
 * Persist user settings to browser localStorage cleanly (ignores private-mode/quota errors).
 */
export function saveSettings(
  settings: GameSettings,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    store.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage unavailable / quota errors
  }
}
