import { clamp } from '../core/math';
import { DEFAULT_TEAM_NAMES, sanitizeAircraftType, sanitizeTeamName } from '../core/settingsStorage';
import type {
  AIStrategy,
  CustomMatchConfig,
  CustomStrategyCard,
  CustomTeamConfig,
  CustomWeaponLoadout,
} from '../core/types';
import { getAllAiStrategyIds, isRegisteredAiStrategy } from '../mods/registry';
import {
  createDefaultCustomMatchConfig,
  createEmptyStrategyCounts,
  sanitizeCustomTeamSize,
} from '../sim/world';

export const CUSTOM_PRESETS_STORAGE_KEY = 'missile-rush-custom-presets-v1';
export const MAX_PRESET_NAME_LENGTH = 40;
export const CUSTOM_PRESET_FILE_FORMAT = 'missile-rush-custom-config';

let idCounter = 0;
function nextPresetId(prefix = 'preset'): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export interface SavedCustomPreset {
  id: string;
  name: string;
  savedAt: number;
  config: CustomMatchConfig;
}

export interface ExportedCustomPresetFile {
  format: typeof CUSTOM_PRESET_FILE_FORMAT;
  version: 1;
  name: string;
  exportedAt: string;
  config: CustomMatchConfig;
}

export function sanitizePresetName(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return raw.trim().slice(0, MAX_PRESET_NAME_LENGTH) || fallback;
}

function sanitizeLoadout(raw: unknown): CustomWeaponLoadout {
  if (raw === '10xARM1D' || raw === '8xARM1D_2xIRS1M' || raw === 'AUTO') {
    return raw;
  }
  return 'AUTO';
}

export function cloneStrategyCards(
  cards: readonly CustomStrategyCard[] | undefined
): CustomStrategyCard[] {
  if (!Array.isArray(cards)) return [];
  return cards.map((c) => ({
    id: typeof c.id === 'string' && c.id.length > 0 ? c.id : nextPresetId('sc'),
    strategy: isRegisteredAiStrategy(c.strategy) ? c.strategy : 'MAX',
    count: Number.isFinite(Number(c.count)) ? Math.max(0, Math.floor(Number(c.count))) : 0,
    ...(c.aircraft ? { aircraft: sanitizeAircraftType(c.aircraft) } : {}),
    loadout: sanitizeLoadout(c.loadout),
    locked: Boolean(c.locked),
  }));
}

export function syncStrategyCountsFromCards(cfg: CustomTeamConfig): void {
  const counts = createEmptyStrategyCounts();
  const cards = Array.isArray(cfg.strategyCards) ? cfg.strategyCards : [];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    counts[c.strategy] = (counts[c.strategy] || 0) + Math.max(0, Math.floor(c.count || 0));
  }
  cfg.strategyCounts = counts;
}

export function trimCardsToCapacity(cfg: CustomTeamConfig, capacity: number): void {
  if (!Array.isArray(cfg.strategyCards)) {
    cfg.strategyCards = [];
  }
  const safeCap = Math.max(0, capacity);
  let sum = 0;
  for (let i = 0; i < cfg.strategyCards.length; i++) {
    sum += Math.max(0, Math.floor(cfg.strategyCards[i].count || 0));
  }
  let excess = sum - safeCap;
  for (let i = cfg.strategyCards.length - 1; i >= 0 && excess > 0; i--) {
    const take = Math.min(cfg.strategyCards[i].count, excess);
    cfg.strategyCards[i].count -= take;
    excess -= take;
  }
  syncStrategyCountsFromCards(cfg);
}

function legacyCountsToCards(rawCounts: unknown): CustomStrategyCard[] {
  if (!rawCounts || typeof rawCounts !== 'object') return [];
  const dict = rawCounts as Record<string, unknown>;
  const cards: CustomStrategyCard[] = [];
  const allStratIds = getAllAiStrategyIds();
  for (let i = 0; i < allStratIds.length; i++) {
    const s = allStratIds[i];
    const v = Number(dict[s]);
    if (Number.isFinite(v) && Math.floor(v) > 0) {
      cards.push({
        id: nextPresetId('sc'),
        strategy: s,
        count: Math.floor(v),
        loadout: 'AUTO',
        locked: false,
      });
    }
  }
  return cards;
}

export function sanitizeCustomTeamConfig(
  raw: Partial<CustomTeamConfig> | undefined,
  fallback: CustomTeamConfig,
  reservePlayer: boolean
): CustomTeamConfig {
  const teamSize = sanitizeCustomTeamSize(raw?.teamSize, fallback.teamSize);
  const cards = Array.isArray(raw?.strategyCards)
    ? cloneStrategyCards(raw.strategyCards)
    : legacyCountsToCards(raw?.strategyCounts);
  const alt = Number(raw?.spawnAlt);
  const dist = Number(raw?.spawnDistKm);
  const width = Number(raw?.spawnWidthKm);
  const offsetX = Number(raw?.spawnOffsetXKm);
  const rotDeg = Number(raw?.spawnRotationDeg);

  const cfg: CustomTeamConfig = {
    name: sanitizeTeamName(raw?.name, fallback.name),
    teamSize,
    strategyCounts: createEmptyStrategyCounts(),
    strategyCards: cards,
    spawnAlt: Number.isFinite(alt)
      ? clamp(Math.round(alt / 100) * 100, 1200, 12000)
      : fallback.spawnAlt,
    spawnDistKm: Number.isFinite(dist)
      ? clamp(Math.round(dist), 10, 52)
      : fallback.spawnDistKm,
    spawnWidthKm: Number.isFinite(width)
      ? clamp(Math.round(width), 2, 60)
      : fallback.spawnWidthKm,
    spawnOffsetXKm: Number.isFinite(offsetX)
      ? clamp(Math.round(offsetX), -40, 40)
      : fallback.spawnOffsetXKm,
    spawnRotationDeg: Number.isFinite(rotDeg)
      ? clamp(Math.round(rotDeg / 5) * 5, -180, 180)
      : fallback.spawnRotationDeg,
  };
  const aiCap = Math.max(0, teamSize - (reservePlayer ? 1 : 0));
  trimCardsToCapacity(cfg, aiCap);
  return cfg;
}

export function sanitizeMapId(raw: unknown): string {
  if (typeof raw !== 'string') return 'RANDOM';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : 'RANDOM';
}

export function cloneSanitizedCustomConfig(raw: Partial<CustomMatchConfig>): CustomMatchConfig {
  const defaults = createDefaultCustomMatchConfig();
  const spectatorMode = Boolean(raw.spectatorMode);
  return {
    blue: sanitizeCustomTeamConfig(raw.blue, defaults.blue, !spectatorMode),
    red: sanitizeCustomTeamConfig(raw.red, defaults.red, false),
    spectatorMode,
    mapId: sanitizeMapId(raw.mapId),
  };
}

export function loadSavedPresets(
  storage?: Pick<Storage, 'getItem'>
): SavedCustomPreset[] {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return [];
    const raw = store.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: SavedCustomPreset[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i] as Partial<SavedCustomPreset> | null;
      if (!item || typeof item !== 'object' || !item.config || typeof item.config !== 'object') {
        continue;
      }
      const name = sanitizePresetName(item.name);
      if (!name) continue;
      const savedAt =
        typeof item.savedAt === 'number' && Number.isFinite(item.savedAt)
          ? item.savedAt
          : Date.now();
      out.push({
        id: typeof item.id === 'string' && item.id.length > 0 ? item.id : nextPresetId(),
        name,
        savedAt,
        config: cloneSanitizedCustomConfig(item.config),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function savePresetsList(
  presets: readonly SavedCustomPreset[],
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    store.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export function upsertPreset(
  presets: readonly SavedCustomPreset[],
  name: string,
  config: CustomMatchConfig,
  now = Date.now()
): { presets: SavedCustomPreset[]; preset: SavedCustomPreset; overwritten: boolean } {
  const cleanName = sanitizePresetName(name);
  const existingIdx = presets.findIndex((p) => p.name === cleanName);
  const cloned = cloneSanitizedCustomConfig(config);
  if (existingIdx >= 0) {
    const updated: SavedCustomPreset = {
      ...presets[existingIdx],
      name: cleanName,
      savedAt: now,
      config: cloned,
    };
    const next = [...presets];
    next[existingIdx] = updated;
    return { presets: next, preset: updated, overwritten: true };
  }
  const created: SavedCustomPreset = {
    id: nextPresetId(),
    name: cleanName,
    savedAt: now,
    config: cloned,
  };
  return { presets: [created, ...presets], preset: created, overwritten: false };
}

export function deletePresetById(
  presets: readonly SavedCustomPreset[],
  id: string
): SavedCustomPreset[] {
  return presets.filter((p) => p.id !== id);
}

export function renamePresetById(
  presets: readonly SavedCustomPreset[],
  id: string,
  newName: string
):
  | { ok: true; presets: SavedCustomPreset[]; preset: SavedCustomPreset }
  | { ok: false; error: 'emptyName' | 'duplicateName' | 'notFound' } {
  const cleanName = sanitizePresetName(newName);
  if (!cleanName) return { ok: false, error: 'emptyName' };
  const idx = presets.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, error: 'notFound' };
  const current = presets[idx];
  if (current.name === cleanName) {
    return { ok: true, presets: [...presets], preset: current };
  }
  if (presets.some((p) => p.id !== id && p.name === cleanName)) {
    return { ok: false, error: 'duplicateName' };
  }
  const updated: SavedCustomPreset = {
    ...current,
    name: cleanName,
  };
  const next = [...presets];
  next[idx] = updated;
  return { ok: true, presets: next, preset: updated };
}

export function serializePresetExport(
  name: string,
  config: CustomMatchConfig,
  now = new Date()
): string {
  const payload: ExportedCustomPresetFile = {
    format: CUSTOM_PRESET_FILE_FORMAT,
    version: 1,
    name: sanitizePresetName(name, `${DEFAULT_TEAM_NAMES[0]} vs ${DEFAULT_TEAM_NAMES[1]}`),
    exportedAt: now.toISOString(),
    config: cloneSanitizedCustomConfig(config),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseImportedPresetJson(
  jsonText: string,
  fallbackName: string
): { ok: true; name: string; config: CustomMatchConfig } | { ok: false; error: 'invalidJson' | 'invalidFormat' } {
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
  let rawConfig: unknown = null;
  let embeddedName: unknown = undefined;

  if (obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)) {
    rawConfig = obj.config;
    embeddedName = obj.name;
  } else if (
    obj.blue &&
    typeof obj.blue === 'object' &&
    obj.red &&
    typeof obj.red === 'object'
  ) {
    rawConfig = obj;
    embeddedName = obj.name;
  } else {
    return { ok: false, error: 'invalidFormat' };
  }

  const cfgObj = rawConfig as Record<string, unknown>;
  if (
    !cfgObj.blue ||
    typeof cfgObj.blue !== 'object' ||
    Array.isArray(cfgObj.blue) ||
    !cfgObj.red ||
    typeof cfgObj.red !== 'object' ||
    Array.isArray(cfgObj.red)
  ) {
    return { ok: false, error: 'invalidFormat' };
  }

  const cleanFallback = sanitizePresetName(
    fallbackName.replace(/\.json$/i, ''),
    'Imported'
  );
  return {
    ok: true,
    name: sanitizePresetName(embeddedName, cleanFallback),
    config: cloneSanitizedCustomConfig(cfgObj as Partial<CustomMatchConfig>),
  };
}

export function buildPresetFilename(name: string): string {
  const cleaned = sanitizePresetName(name, 'custom-match-config')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '-');
  return `${cleaned || 'custom-match-config'}.json`;
}

export function makeUniquePresetName(
  presets: readonly SavedCustomPreset[],
  baseName: string
): string {
  const cleanBase = sanitizePresetName(baseName, 'Imported');
  const existing = new Set(presets.map((p) => p.name));
  if (!existing.has(cleanBase)) return cleanBase;
  for (let i = 2; i < 1000; i++) {
    const suffix = ` (${i})`;
    const candidate = `${cleanBase.slice(0, MAX_PRESET_NAME_LENGTH - suffix.length)}${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
  return cleanBase;
}
