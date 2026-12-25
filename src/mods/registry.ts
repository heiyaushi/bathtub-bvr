import {
  BUILTIN_AI_STRATEGY_ORDER,
  setDynamicCatalogProviders,
} from '../core/catalogBridge';
import type { AircraftType, AIStrategy } from '../core/types';
import type {
  AiLogoBrand,
  Arm1dConfig,
  AircraftConfig,
  AircraftModelContribution,
  AiStrategyContribution,
  GameModule,
  MapModuleContribution,
  MissileModelContribution,
  ModSource,
  NpcNamesMergeMode,
  PersistedModState,
  Irs1mConfig,
  RegisteredAircraftEntry,
  RegisteredMapEntry,
  RegisteredMod,
  ReplayContribution,
  SamMissileConfig,
  SamTurretConfig,
  SamTurretModelContribution,
  WikiContribution,
} from './types';

export const MOD_STATE_STORAGE_KEY = 'missile-rush-mods-v1';

type ModModuleExport = { default?: GameModule; mod?: GameModule };

// Discover every module subdirectory in BOTH default_modules and external_modules identically.
const DEFAULT_MOD_FILES = import.meta.glob<ModModuleExport>(
  '../../default_modules/*/index.ts',
  { eager: true }
);
const EXTERNAL_MOD_FILES = import.meta.glob<ModModuleExport>(
  '../../external_modules/*/index.ts',
  { eager: true }
);

function extractDirName(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts.length >= 2 ? parts[parts.length - 2] : filePath;
}

function collectModsFromGlob(
  entries: Record<string, ModModuleExport>,
  source: ModSource
): RegisteredMod[] {
  const mods: RegisteredMod[] = [];
  const canDisable = source === 'external';

  for (const [filePath, exported] of Object.entries(entries)) {
    const mod = exported?.default ?? exported?.mod;
    if (!mod || !mod.manifest || typeof mod.manifest.id !== 'string') continue;
    mods.push({
      id: mod.manifest.id,
      dirName: extractDirName(filePath),
      source,
      canDisable,
      module: mod,
    });
  }

  mods.sort((a, b) => {
    const ordA = a.module.manifest.order ?? 9999;
    const ordB = b.module.manifest.order ?? 9999;
    if (ordA !== ordB) return ordA - ordB;
    return a.dirName.localeCompare(b.dirName);
  });

  return mods;
}

function deepMergeRecord(
  target: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    const prev = out[k];
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      prev &&
      typeof prev === 'object' &&
      !Array.isArray(prev)
    ) {
      out[k] = deepMergeRecord(
        prev as Record<string, unknown>,
        v as Record<string, unknown>
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

function cleanCallsigns(raw: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const s = typeof raw[i] === 'string' ? raw[i].trim() : '';
    if (s.length === 0 || seen.has(s)) continue;
    seen.add(s);
    result.push(s);
  }
  return result;
}

export interface ResolvedModState {
  map: MapModuleContribution;
  maps: Map<string, RegisteredMapEntry>;
  mapList: RegisteredMapEntry[];
  arm1d: Arm1dConfig;
  aircraft: AircraftConfig;
  aircraftEntries: Map<AircraftType, RegisteredAircraftEntry>;
  aircraftList: RegisteredAircraftEntry[];
  missileModel: MissileModelContribution;
  aircraftModel: AircraftModelContribution;
  aircraftModels: Map<AircraftType, AircraftModelContribution>;
  samMissile: SamMissileConfig;
  samTurretModel: SamTurretModelContribution;
  samTurret: SamTurretConfig;
  aiStrategies: Map<AIStrategy, AiStrategyContribution>;
  aiStrategyOrder: AIStrategy[];
  aiRandomPool: AIStrategy[];
  aiLogoTextures: Map<AiLogoBrand, () => import('three').CanvasTexture>;
  locales: Record<string, Record<string, unknown>>;
  npcCallsigns: string[];
  guaranteedNpcCallsigns: string[];
  irs1m: Irs1mConfig;
  wiki?: WikiContribution;
  replay?: ReplayContribution;
}

export type ModsChangeListener = (resolved: ResolvedModState) => void;

class ModRegistry {
  private readonly allMods: RegisteredMod[];
  private disabledIds: Set<string>;
  private npcNamesModes: Map<string, NpcNamesMergeMode>;
  private activeMapId: string | null = null;
  private resolved!: ResolvedModState;
  private listeners = new Set<ModsChangeListener>();

  constructor() {
    const defaults = collectModsFromGlob(DEFAULT_MOD_FILES, 'default');
    const externals = collectModsFromGlob(EXTERNAL_MOD_FILES, 'external');
    this.allMods = [...defaults, ...externals];
    this.disabledIds = new Set();
    this.npcNamesModes = new Map();

    this.applyDefaultState();
    this.loadPersistedState();
    this.rebuildResolved();
  }

  private applyDefaultState(): void {
    this.disabledIds.clear();
    this.npcNamesModes.clear();
    for (let i = 0; i < this.allMods.length; i++) {
      const m = this.allMods[i];
      if (m.canDisable && m.module.manifest.defaultEnabled === false) {
        this.disabledIds.add(m.id);
      }
      if (m.module.manifest.supportsNpcNameMode || m.module.npcNames?.defaultMode) {
        const mode =
          m.module.manifest.defaultNpcNameMode ??
          m.module.npcNames?.defaultMode ??
          'coexist';
        this.npcNamesModes.set(m.id, mode);
      }
    }
  }

  public loadPersistedState(storage?: Pick<Storage, 'getItem'>): void {
    try {
      const store =
        storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
      if (!store) return;
      const raw = store.getItem(MOD_STATE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedModState>;
      if (!parsed || typeof parsed !== 'object') return;

      if (Array.isArray(parsed.disabledIds)) {
        const nextDisabled = new Set<string>();
        for (const id of parsed.disabledIds) {
          if (typeof id !== 'string') continue;
          const mod = this.getModById(id);
          if (mod && mod.canDisable) {
            nextDisabled.add(id);
          }
        }
        this.disabledIds = nextDisabled;
      }

      if (parsed.npcNamesModes && typeof parsed.npcNamesModes === 'object') {
        for (const [id, mode] of Object.entries(parsed.npcNamesModes)) {
          if (mode === 'coexist' || mode === 'override') {
            this.npcNamesModes.set(id, mode);
          }
        }
      }
      this.rebuildResolved();
    } catch {
      // Ignore invalid persisted mod state
    }
  }

  public savePersistedState(storage?: Pick<Storage, 'setItem'>): void {
    try {
      const store =
        storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
      if (!store) return;
      const payload: PersistedModState = {
        disabledIds: [...this.disabledIds],
        npcNamesModes: Object.fromEntries(this.npcNamesModes.entries()),
      };
      store.setItem(MOD_STATE_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota/privacy failures
    }
  }

  public resetToDefaults(persist = true): void {
    this.activeMapId = null;
    this.applyDefaultState();
    this.rebuildResolved();
    if (persist) this.savePersistedState();
    this.notifyListeners();
  }

  public getAllMaps(): readonly RegisteredMapEntry[] {
    return this.resolved.mapList;
  }

  public getMapEntryById(id: string): RegisteredMapEntry | undefined {
    return this.resolved.maps.get(id);
  }

  public getActiveMapId(): string {
    return this.activeMapId ?? this.resolved.mapList[0]?.id ?? '';
  }

  public setActiveMapId(id: string): boolean {
    const entry = this.resolved.maps.get(id);
    if (!entry) return false;
    this.activeMapId = entry.id;
    this.resolved.map = entry.map;
    return true;
  }

  public registerRuntimeMod(
    mod: GameModule,
    source: ModSource = 'external',
    dirName?: string
  ): boolean {
    if (!mod?.manifest || typeof mod.manifest.id !== 'string') return false;
    const id = mod.manifest.id;
    const idx = this.allMods.findIndex((m) => m.id === id);
    const entry: RegisteredMod = {
      id,
      dirName: dirName ?? id,
      source,
      canDisable: source === 'external',
      module: mod,
    };
    if (idx >= 0) {
      (this.allMods as RegisteredMod[])[idx] = entry;
    } else {
      (this.allMods as RegisteredMod[]).push(entry);
    }
    if (entry.canDisable && mod.manifest.defaultEnabled === false) {
      this.disabledIds.add(id);
    } else {
      this.disabledIds.delete(id);
    }
    this.rebuildResolved();
    this.notifyListeners();
    return true;
  }

  public unregisterRuntimeMod(id: string): boolean {
    const idx = this.allMods.findIndex((m) => m.id === id);
    if (idx < 0) return false;
    (this.allMods as RegisteredMod[]).splice(idx, 1);
    this.disabledIds.delete(id);
    this.npcNamesModes.delete(id);
    this.rebuildResolved();
    this.notifyListeners();
    return true;
  }

  public getAllMods(): readonly RegisteredMod[] {
    return this.allMods;
  }

  public getModsBySource(source: ModSource): RegisteredMod[] {
    return this.allMods.filter((m) => m.source === source);
  }

  public getModById(id: string): RegisteredMod | undefined {
    return this.allMods.find((m) => m.id === id);
  }

  public isModEnabled(id: string): boolean {
    const mod = this.getModById(id);
    if (!mod) return false;
    if (!mod.canDisable) return true;
    return !this.disabledIds.has(id);
  }

  public setModEnabled(id: string, enabled: boolean, persist = true): boolean {
    const mod = this.getModById(id);
    if (!mod) return false;
    if (!mod.canDisable && !enabled) {
      // Default modules cannot be disabled
      return false;
    }
    const wasEnabled = !this.disabledIds.has(id);
    if (wasEnabled === enabled) return true;

    if (enabled) {
      this.disabledIds.delete(id);
    } else {
      this.disabledIds.add(id);
    }
    this.rebuildResolved();
    if (persist) this.savePersistedState();
    this.notifyListeners();
    return true;
  }

  public getNpcNamesMode(id: string): NpcNamesMergeMode {
    const saved = this.npcNamesModes.get(id);
    if (saved) return saved;
    const mod = this.getModById(id);
    return (
      mod?.module.manifest.defaultNpcNameMode ??
      mod?.module.npcNames?.defaultMode ??
      'coexist'
    );
  }

  public setNpcNamesMode(id: string, mode: NpcNamesMergeMode, persist = true): boolean {
    const mod = this.getModById(id);
    if (!mod || !mod.module.npcNames) return false;
    if (this.npcNamesModes.get(id) === mode) return true;
    this.npcNamesModes.set(id, mode);
    this.rebuildResolved();
    if (persist) this.savePersistedState();
    this.notifyListeners();
    return true;
  }

  public getActiveMods(): RegisteredMod[] {
    return this.allMods.filter((m) => this.isModEnabled(m.id));
  }

  public onChange(listener: ModsChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    for (const fn of this.listeners) {
      fn(this.resolved);
    }
  }

  public getResolved(): ResolvedModState {
    return this.resolved;
  }

  private rebuildResolved(): void {
    const active = this.getActiveMods();

    let firstMap: RegisteredMapEntry | null = null;
    const maps = new Map<string, RegisteredMapEntry>();
    const mapList: RegisteredMapEntry[] = [];
    let arm1d: Partial<Arm1dConfig> = {};
    let aircraftBase: Partial<Omit<AircraftConfig, 'radar'>> = {};
    let aircraftRadar: Partial<AircraftConfig['radar']> = {};
    const aircraftEntries = new Map<AircraftType, RegisteredAircraftEntry>();
    const aircraftList: RegisteredAircraftEntry[] = [];
    let missileModel: MissileModelContribution | null = null;
    let aircraftModel: AircraftModelContribution | null = null;
    const aircraftModels = new Map<AircraftType, AircraftModelContribution>();
    let defaultAircraftModId = 'default.aircraft-config';
    let samMissile: Partial<SamMissileConfig> = {};
    let samTurretModel: SamTurretModelContribution | null = null;
    let samTurret: Partial<SamTurretConfig> = {};
    let irs1m: Partial<Irs1mConfig> = {};
    let wiki: WikiContribution | undefined;
    let replay: ReplayContribution | undefined;

    const aiStrategies = new Map<AIStrategy, AiStrategyContribution>();
    const aiLogoTextures = new Map<AiLogoBrand, () => import('three').CanvasTexture>();
    const locales: Record<string, Record<string, unknown>> = {};
    let npcCallsigns: string[] = [];
    let guaranteedNpcCallsigns: string[] = [];

    for (let i = 0; i < active.length; i++) {
      const reg = active[i];
      const mod = reg.module;

      if (mod.map) {
        const mapWithId: MapModuleContribution = {
          ...mod.map,
          id: mod.map.id ?? reg.id,
        };
        const entry: RegisteredMapEntry = {
          id: reg.id,
          name: reg.module.manifest.name,
          description: reg.module.manifest.description,
          map: mapWithId,
        };
        if (!firstMap) firstMap = entry;
        maps.set(reg.id, entry);
        mapList.push(entry);
      }
      if (mod.arm1dConfig) {
        arm1d = { ...arm1d, ...mod.arm1dConfig };
      }
      if (mod.aircraftConfig) {
        const { radar, ...rest } = mod.aircraftConfig;
        aircraftBase = { ...aircraftBase, ...rest };
        if (radar) {
          aircraftRadar = { ...aircraftRadar, ...radar };
        }
        if (reg.source === 'default') {
          defaultAircraftModId = reg.id;
        }
      }
      const variants = [
        ...(mod.aircraftVariant ? [mod.aircraftVariant] : []),
        ...(mod.aircraftVariants ?? []),
      ];
      for (let vIdx = 0; vIdx < variants.length; vIdx++) {
        const v = variants[vIdx];
        const entry: RegisteredAircraftEntry = {
          id: v.id,
          modId: reg.id,
          name: v.name,
          modelId: v.modelId,
          config: v.config,
        };
        aircraftEntries.set(v.id, entry);
      }
      if (mod.missileModel) {
        missileModel = mod.missileModel;
      }
      if (mod.aircraftModel) {
        aircraftModel = mod.aircraftModel;
      }
      const modelVariants = [
        ...(mod.aircraftModelVariant ? [mod.aircraftModelVariant] : []),
        ...(mod.aircraftModelVariants ?? []),
      ];
      for (let mvIdx = 0; mvIdx < modelVariants.length; mvIdx++) {
        const mv = modelVariants[mvIdx];
        aircraftModels.set(mv.aircraftId, mv.model);
      }
      if (mod.samMissileConfig) {
        samMissile = { ...samMissile, ...mod.samMissileConfig };
      }
      if (mod.samTurretModel) {
        samTurretModel = mod.samTurretModel;
      }
      if (mod.samTurretConfig) {
        samTurret = { ...samTurret, ...mod.samTurretConfig };
      }
      if (mod.irs1mConfig) {
        irs1m = { ...irs1m, ...mod.irs1mConfig };
      }
      if (mod.wiki) {
        wiki = mod.wiki;
      }
      if (mod.replay) {
        replay = mod.replay;
      }
      if (mod.aiStrategies) {
        for (let s = 0; s < mod.aiStrategies.length; s++) {
          const strat = mod.aiStrategies[s];
          aiStrategies.set(strat.id, strat);
          if (strat.createLogoTexture && strat.logoBrand !== 'NONE') {
            aiLogoTextures.set(strat.logoBrand, strat.createLogoTexture);
          }
        }
      }
      if (mod.i18n?.locales) {
        for (const [lang, dict] of Object.entries(mod.i18n.locales)) {
          locales[lang] = locales[lang]
            ? deepMergeRecord(locales[lang], dict)
            : deepMergeRecord({}, dict);
        }
      }
      if (mod.npcNames?.callsigns) {
        const cleaned = cleanCallsigns(mod.npcNames.callsigns);
        const cleanedGuaranteed = mod.npcNames.guaranteedCallsigns
          ? cleanCallsigns(mod.npcNames.guaranteedCallsigns)
          : [];
        if (reg.source === 'default') {
          npcCallsigns = cleanCallsigns([...npcCallsigns, ...cleaned]);
          guaranteedNpcCallsigns = cleanCallsigns([
            ...guaranteedNpcCallsigns,
            ...cleanedGuaranteed,
          ]);
        } else {
          const mode = this.getNpcNamesMode(reg.id);
          if (mode === 'override') {
            npcCallsigns = cleaned;
            guaranteedNpcCallsigns = cleanedGuaranteed;
          } else {
            npcCallsigns = cleanCallsigns([...npcCallsigns, ...cleaned]);
            guaranteedNpcCallsigns = cleanCallsigns([
              ...guaranteedNpcCallsigns,
              ...cleanedGuaranteed,
            ]);
          }
        }
      }
    }

    const selectedEntry =
      (this.activeMapId ? maps.get(this.activeMapId) : undefined) ?? firstMap!;
    this.activeMapId = selectedEntry.id;

    const fighter1Config: AircraftConfig = {
      ...(aircraftBase as Omit<AircraftConfig, 'radar'>),
      radar: aircraftRadar as AircraftConfig['radar'],
    };
    const fighter1Entry: RegisteredAircraftEntry = {
      id: 'FIGHTER_1',
      modId: defaultAircraftModId,
      name: { zh: '战机一', en: 'Fighter 1' },
      modelId: 'default.aircraft-model',
      config: fighter1Config,
    };
    aircraftList.push(fighter1Entry);
    for (const [aid, entry] of aircraftEntries.entries()) {
      if (aid !== 'FIGHTER_1') {
        aircraftList.push(entry);
      }
    }
    aircraftEntries.set('FIGHTER_1', fighter1Entry);
    if (aircraftModel) {
      aircraftModels.set('FIGHTER_1', aircraftModel);
    }

    // Build dynamic AI strategy order: built-in defaults first, followed by any extra mod strategies sorted by order
    const aiStrategyOrder: AIStrategy[] = [...BUILTIN_AI_STRATEGY_ORDER];
    const seenStrats = new Set<AIStrategy>(aiStrategyOrder);
    const extraStrats = [...aiStrategies.values()]
      .filter((s) => !seenStrats.has(s.id))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    for (let i = 0; i < extraStrats.length; i++) {
      aiStrategyOrder.push(extraStrats[i].id);
    }

    // Build dynamic random-pool AI list
    const aiRandomPool: AIStrategy[] = [];
    for (let i = 0; i < aiStrategyOrder.length; i++) {
      const id = aiStrategyOrder[i];
      const modded = aiStrategies.get(id);
      const inPool = modded
        ? modded.inRandomPool
        : id !== 'DS41F1214_V3' && id !== 'TARGET_DRONE';
      if (inPool) aiRandomPool.push(id);
    }

    this.resolved = {
      map: selectedEntry.map,
      maps,
      mapList,
      arm1d: arm1d as Arm1dConfig,
      aircraft: fighter1Config,
      aircraftEntries,
      aircraftList,
      missileModel: missileModel!,
      aircraftModel: aircraftModel!,
      aircraftModels,
      samMissile: samMissile as SamMissileConfig,
      samTurretModel: samTurretModel!,
      samTurret: samTurret as SamTurretConfig,
      aiStrategies,
      aiStrategyOrder,
      aiRandomPool,
      aiLogoTextures,
      locales,
      npcCallsigns,
      guaranteedNpcCallsigns,
      irs1m: irs1m as Irs1mConfig,
      wiki,
      replay,
    };
  }
}

export const modRegistry = new ModRegistry();

setDynamicCatalogProviders({
  getAircraftIds: () => modRegistry.getResolved().aircraftList.map((a) => a.id),
  getStrategyIds: () => modRegistry.getResolved().aiStrategyOrder,
});

export function getActiveMapModule(): MapModuleContribution {
  return modRegistry.getResolved().map;
}
export function getActiveMapId(): string {
  return modRegistry.getActiveMapId();
}
export function getAllMapModules(): readonly RegisteredMapEntry[] {
  return modRegistry.getAllMaps();
}
export function getMapModuleById(id: string): MapModuleContribution | undefined {
  return modRegistry.getMapEntryById(id)?.map;
}
export function setActiveMapId(id: string): boolean {
  return modRegistry.setActiveMapId(id);
}
export function getActiveArm1dConfig(): Arm1dConfig {
  return modRegistry.getResolved().arm1d;
}
export function getActiveAircraftConfig(): AircraftConfig {
  return modRegistry.getResolved().aircraft;
}
export function isRegisteredAircraftType(aircraftId: unknown): aircraftId is AircraftType {
  return typeof aircraftId === 'string' && modRegistry.getResolved().aircraftEntries.has(aircraftId);
}
export function getAllAircraftEntries(): readonly RegisteredAircraftEntry[] {
  return modRegistry.getResolved().aircraftList;
}
export function getAircraftEntryById(aircraftId?: AircraftType): RegisteredAircraftEntry {
  const resolved = modRegistry.getResolved();
  return (aircraftId ? resolved.aircraftEntries.get(aircraftId) : undefined) ?? resolved.aircraftEntries.get('FIGHTER_1')!;
}
export function getAircraftConfigById(aircraftId?: AircraftType): AircraftConfig {
  return getAircraftEntryById(aircraftId).config;
}
export function getActiveMissileModel(): MissileModelContribution {
  return modRegistry.getResolved().missileModel;
}
export function getActiveAircraftModel(): AircraftModelContribution {
  return modRegistry.getResolved().aircraftModel;
}
export function getAircraftModelById(aircraftId?: AircraftType): AircraftModelContribution {
  const resolved = modRegistry.getResolved();
  return (aircraftId ? resolved.aircraftModels.get(aircraftId) : undefined) ?? resolved.aircraftModel;
}
export function getActiveSamMissileConfig(): SamMissileConfig {
  return modRegistry.getResolved().samMissile;
}
export function getActiveSamTurretModel(): SamTurretModelContribution {
  return modRegistry.getResolved().samTurretModel;
}
export function getActiveSamTurretConfig(): SamTurretConfig {
  return modRegistry.getResolved().samTurret;
}
export function getActiveAiStrategies(): Map<AIStrategy, AiStrategyContribution> {
  return modRegistry.getResolved().aiStrategies;
}
export function getAllAiStrategyIds(): readonly AIStrategy[] {
  return modRegistry.getResolved().aiStrategyOrder;
}
export function getRandomPoolAiStrategies(): readonly AIStrategy[] {
  return modRegistry.getResolved().aiRandomPool;
}
export function isRegisteredAiStrategy(strategy: unknown): strategy is AIStrategy {
  return typeof strategy === 'string' && modRegistry.getResolved().aiStrategyOrder.includes(strategy);
}
export function getDefaultAircraftForStrategy(strategy: AIStrategy): AircraftType {
  const resolved = modRegistry.getResolved();
  const preferred = resolved.aiStrategies.get(strategy)?.defaultAircraft;
  if (preferred && resolved.aircraftEntries.has(preferred)) return preferred;
  return 'FIGHTER_1';
}
export function getAllActiveAiLogoTextures(): Map<AiLogoBrand, () => import('three').CanvasTexture> {
  return modRegistry.getResolved().aiLogoTextures;
}
export function getActiveAiLogoTexture(
  brand: AiLogoBrand
): (() => import('three').CanvasTexture) | undefined {
  return modRegistry.getResolved().aiLogoTextures.get(brand);
}
export function getActiveLocales(): Record<string, Record<string, unknown>> {
  return modRegistry.getResolved().locales;
}
export function getActiveNpcCallsigns(): string[] {
  return modRegistry.getResolved().npcCallsigns;
}
export function getActiveGuaranteedNpcCallsigns(): string[] {
  return modRegistry.getResolved().guaranteedNpcCallsigns;
}
export function getActiveIrs1mConfig(): Irs1mConfig {
  return modRegistry.getResolved().irs1m;
}
export function getActiveWikiContribution(): WikiContribution | undefined {
  return modRegistry.getResolved().wiki;
}
export function getActiveReplayContribution(): ReplayContribution | undefined {
  return modRegistry.getResolved().replay;
}
