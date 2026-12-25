import { clamp } from '../core/math';
import {
  DEFAULT_PLAYER_CALLSIGN,
  DEFAULT_TEAM_NAMES,
  loadSavedSettings,
  MAX_TEAM_NAME_LENGTH,
  sanitizeAircraftType,
  sanitizePlayerCallsign,
  sanitizeTeamName,
} from '../core/settingsStorage';
import type {
  AircraftType,
  AIStrategy,
  CustomMatchConfig,
  CustomStrategyCard,
  CustomTeamConfig,
  CustomTeamSize,
  CustomWeaponLoadout,
  PlayerLoadout,
} from '../core/types';
import { getAircraftLabel, getLanguage, getStrategyShortLabel, t } from '../i18n';
import {
  getAircraftConfigById,
  getAllAiStrategyIds,
  getAllAircraftEntries,
  getAllMapModules,
  getDefaultAircraftForStrategy,
  getRandomPoolAiStrategies,
  isRegisteredAiStrategy,
} from '../mods/registry';
import {
  createDefaultCustomMatchConfig,
  createEmptyStrategyCounts,
  sanitizeCustomTeamSize,
} from '../sim/world';
import {
  buildPresetFilename,
  cloneSanitizedCustomConfig,
  deletePresetById,
  loadSavedPresets,
  makeUniquePresetName,
  MAX_PRESET_NAME_LENGTH,
  parseImportedPresetJson,
  renamePresetById,
  sanitizePresetName,
  sanitizeMapId,
  type SavedCustomPreset,
  savePresetsList,
  serializePresetExport,
  upsertPreset,
} from './customPresetStorage';

const CUSTOM_STORAGE_KEY = 'missile-rush-custom-match-v2';

const LOADOUT_OPTIONS: readonly CustomWeaponLoadout[] = [
  'AUTO',
  '10xARM1D',
  '8xARM1D_2xIRS1M',
];

let cardIdSeq = 0;
function nextCardId(): string {
  cardIdSeq += 1;
  return `sc-${Date.now().toString(36)}-${cardIdSeq}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeLoadout(raw: unknown): CustomWeaponLoadout {
  if (raw === '10xARM1D' || raw === '8xARM1D_2xIRS1M' || raw === 'AUTO') {
    return raw;
  }
  return 'AUTO';
}

function getLoadoutLabel(loadout: CustomWeaponLoadout, aircraft: AircraftType = 'FIGHTER_1'): string {
  const cap = getAircraftConfigById(aircraft).missileCapacity;
  const mixedArm = Math.max(0, cap - 2);
  if (loadout === '10xARM1D') return t('start.loadoutFullDyn', { n: cap });
  if (loadout === '8xARM1D_2xIRS1M') return t('start.loadoutMixedDyn', { arm: mixedArm, ir: 2 });
  return t('custom.loadoutAuto');
}

function cloneCards(cards: readonly CustomStrategyCard[] | undefined): CustomStrategyCard[] {
  if (!Array.isArray(cards)) return [];
  return cards.map((c) => {
    const strategy: AIStrategy = isRegisteredAiStrategy(c.strategy) ? c.strategy : 'MAX';
    return {
      id: typeof c.id === 'string' && c.id.length > 0 ? c.id : nextCardId(),
      strategy,
      count: Number.isFinite(Number(c.count)) ? Math.max(0, Math.floor(Number(c.count))) : 0,
      aircraft: c.aircraft
        ? sanitizeAircraftType(c.aircraft)
        : getDefaultAircraftForStrategy(strategy),
      loadout: sanitizeLoadout(c.loadout),
      locked: Boolean(c.locked),
    };
  });
}

function ensureCards(cfg: CustomTeamConfig): CustomStrategyCard[] {
  if (!Array.isArray(cfg.strategyCards)) {
    cfg.strategyCards = [];
  }
  return cfg.strategyCards;
}

function totalCardCount(cfg: CustomTeamConfig): number {
  const cards = ensureCards(cfg);
  let sum = 0;
  for (let i = 0; i < cards.length; i++) {
    sum += Math.max(0, Math.floor(cards[i].count || 0));
  }
  return sum;
}

function syncStrategyCountsFromCards(cfg: CustomTeamConfig): void {
  const counts = createEmptyStrategyCounts();
  const cards = ensureCards(cfg);
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    counts[c.strategy] = (counts[c.strategy] || 0) + Math.max(0, Math.floor(c.count || 0));
  }
  cfg.strategyCounts = counts;
}

function trimCardsToCapacity(cfg: CustomTeamConfig, capacity: number): void {
  const cards = ensureCards(cfg);
  const safeCap = Math.max(0, capacity);
  let excess = totalCardCount(cfg) - safeCap;
  for (let i = cards.length - 1; i >= 0 && excess > 0; i--) {
    const take = Math.min(cards[i].count, excess);
    cards[i].count -= take;
    excess -= take;
  }
  syncStrategyCountsFromCards(cfg);
}

function distributeCardsEvenly(cfg: CustomTeamConfig, capacity: number): void {
  const safeCap = Math.max(0, capacity);
  if (safeCap <= 0) {
    cfg.strategyCards = [];
    syncStrategyCountsFromCards(cfg);
    return;
  }
  const randomPool = getRandomPoolAiStrategies();
  const n = randomPool.length;
  const base = n > 0 ? Math.floor(safeCap / n) : 0;
  let rem = n > 0 ? safeCap % n : 0;
  const nextCards: CustomStrategyCard[] = [];
  for (let i = 0; i < n; i++) {
    const count = base + (rem > 0 ? 1 : 0);
    if (rem > 0) rem -= 1;
    if (count > 0) {
      const strat = randomPool[i];
      nextCards.push({
        id: nextCardId(),
        strategy: strat,
        count,
        aircraft: getDefaultAircraftForStrategy(strat),
        loadout: 'AUTO',
        locked: false,
      });
    }
  }
  cfg.strategyCards = nextCards;
  syncStrategyCountsFromCards(cfg);
}

function sanitizeTeamConfig(
  raw: Partial<CustomTeamConfig> | undefined,
  fallback: CustomTeamConfig,
  aiCapacity: number
): CustomTeamConfig {
  const teamSize: CustomTeamSize = sanitizeCustomTeamSize(raw?.teamSize, fallback.teamSize);
  const effectiveCap = Math.max(0, teamSize - (fallback.teamSize - aiCapacity));
  const cards = cloneCards(raw?.strategyCards);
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
    spawnAlt: Number.isFinite(alt) ? clamp(Math.round(alt / 100) * 100, 1200, 12000) : fallback.spawnAlt,
    spawnDistKm: Number.isFinite(dist) ? clamp(Math.round(dist), 10, 52) : fallback.spawnDistKm,
    spawnWidthKm: Number.isFinite(width) ? clamp(Math.round(width), 2, 60) : fallback.spawnWidthKm,
    spawnOffsetXKm: Number.isFinite(offsetX) ? clamp(Math.round(offsetX), -40, 40) : fallback.spawnOffsetXKm,
    spawnRotationDeg: Number.isFinite(rotDeg)
      ? clamp(Math.round(rotDeg / 5) * 5, -180, 180)
      : fallback.spawnRotationDeg,
  };
  trimCardsToCapacity(cfg, effectiveCap);
  return cfg;
}

function loadCustomConfig(): CustomMatchConfig {
  const defaults = createDefaultCustomMatchConfig();
  try {
    const raw = window.localStorage?.getItem(CUSTOM_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<CustomMatchConfig>;
    const spectatorMode = Boolean(parsed.spectatorMode);
    const blueCap = spectatorMode ? defaults.blue.teamSize : defaults.blue.teamSize - 1;
    return {
      blue: sanitizeTeamConfig(parsed.blue, defaults.blue, blueCap),
      red: sanitizeTeamConfig(parsed.red, defaults.red, defaults.red.teamSize),
      spectatorMode,
      mapId: sanitizeMapId(parsed.mapId),
    };
  } catch {
    return defaults;
  }
}

function saveCustomConfig(cfg: CustomMatchConfig): void {
  try {
    window.localStorage?.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota/privacy failures
  }
}

interface TeamDomRefs {
  titleEl: HTMLElement;
  nameInput: HTMLInputElement;
  sizeBtns: HTMLButtonElement[];
  sizeCustomWrap: HTMLElement;
  sizeCustomInput: HTMLInputElement;
  sizeStepBtns: HTMLButtonElement[];
  altInput: HTMLInputElement;
  altVal: HTMLElement;
  distInput: HTMLInputElement;
  distVal: HTMLElement;
  widthInput: HTMLInputElement;
  widthVal: HTMLElement;
  offsetXInput: HTMLInputElement;
  offsetXVal: HTMLElement;
  rotInput: HTMLInputElement;
  rotVal: HTMLElement;
  assignedEl: HTMLElement;
  lockedNoteEl: HTMLElement;
  cardListEl: HTMLElement;
  addCardBtn: HTMLButtonElement;
}

export interface CustomMatchMenuCallbacks {
  onStartCustom: (config: CustomMatchConfig) => void;
  onClose: () => void;
  getPlayerLoadout?: () => PlayerLoadout;
  getPlayerAircraft?: () => AircraftType;
  getPlayerCallsign?: () => string;
}

type PendingPresetConfirm =
  | { kind: 'apply'; presetId: string; presetName: string }
  | { kind: 'delete'; presetId: string; presetName: string }
  | { kind: 'overwrite'; presetName: string }
  | { kind: 'importApply'; presetId: string; presetName: string };

export class CustomMatchMenuUI {
  private overlay = document.getElementById('custom-match-overlay')!;
  private summaryEl = document.getElementById('custom-match-summary')!;
  private spectatorCheckbox = document.getElementById('opt-custom-spectator') as HTMLInputElement;
  private mapSelect = document.getElementById('custom-map-select') as HTMLSelectElement;
  private openPresetsBtn = document.getElementById('btn-custom-presets')!;
  private playerSetupRowEl = document.getElementById('custom-player-setup-row');
  private blueContainer = document.getElementById('custom-team-blue')!;
  private redContainer = document.getElementById('custom-team-red')!;
  private startBtn = document.getElementById('btn-custom-start')!;
  private swapBtn = document.getElementById('btn-custom-swap')!;
  private cancelBtn = document.getElementById('btn-custom-cancel')!;

  private presetsOverlay = document.getElementById('custom-presets-overlay')!;
  private presetsNameInput = document.getElementById('input-preset-name') as HTMLInputElement;
  private presetsSaveBtn = document.getElementById('btn-preset-save')!;
  private presetsExportBtn = document.getElementById('btn-preset-export')!;
  private presetsImportBtn = document.getElementById('btn-preset-import')!;
  private presetsFileInput = document.getElementById('input-preset-import-file') as HTMLInputElement;
  private presetsStatusEl = document.getElementById('custom-presets-status')!;
  private presetsConfirmEl = document.getElementById('custom-presets-confirm')!;
  private presetsConfirmMsgEl = document.getElementById('custom-presets-confirm-msg')!;
  private presetsConfirmOkBtn = document.getElementById('btn-presets-confirm-ok')!;
  private presetsConfirmCancelBtn = document.getElementById('btn-presets-confirm-cancel')!;
  private presetsListEl = document.getElementById('custom-presets-list')!;
  private presetsCloseBtn = document.getElementById('btn-presets-close')!;
  private presetsCloseXBtn = document.getElementById('btn-presets-close-x')!;

  private config: CustomMatchConfig;
  private presets: SavedCustomPreset[];
  private cb: CustomMatchMenuCallbacks;
  private teamRefs: { blue: TeamDomRefs; red: TeamDomRefs };
  private isOpen = false;
  private isPresetsOpen = false;
  private pendingConfirm: PendingPresetConfirm | null = null;
  private editingPresetId: string | null = null;

  constructor(cb: CustomMatchMenuCallbacks) {
    this.cb = cb;
    this.config = loadCustomConfig();
    this.presets = loadSavedPresets();

    this.teamRefs = {
      blue: this.buildTeamPanel(this.blueContainer, 'blue'),
      red: this.buildTeamPanel(this.redContainer, 'red'),
    };

    this.rebuildMapOptions();
    this.syncAllUI();
    this.bindPresetEvents();

    this.mapSelect.addEventListener('change', () => {
      this.config.mapId = sanitizeMapId(this.mapSelect.value);
      saveCustomConfig(this.config);
      this.updateSummaryAndTitles();
    });

    this.spectatorCheckbox.addEventListener('change', () => {
      this.config.spectatorMode = this.spectatorCheckbox.checked;
      trimCardsToCapacity(this.config.blue, this.getAiCapacity('blue'));
      saveCustomConfig(this.config);
      this.syncAllUI();
    });

    this.startBtn.addEventListener('click', () => {
      this.config.blue.name = sanitizeTeamName(this.teamRefs.blue.nameInput.value, DEFAULT_TEAM_NAMES[0]);
      this.config.red.name = sanitizeTeamName(this.teamRefs.red.nameInput.value, DEFAULT_TEAM_NAMES[1]);
      trimCardsToCapacity(this.config.blue, this.getAiCapacity('blue'));
      trimCardsToCapacity(this.config.red, this.getAiCapacity('red'));
      saveCustomConfig(this.config);
      this.cb.onStartCustom(this.config);
    });
    this.swapBtn.addEventListener('click', () => {
      const prevBlue = this.config.blue;
      const prevRed = this.config.red;
      const bothDefaultNames =
        prevBlue.name === DEFAULT_TEAM_NAMES[0] && prevRed.name === DEFAULT_TEAM_NAMES[1];
      this.config.blue = {
        name: bothDefaultNames ? DEFAULT_TEAM_NAMES[0] : prevRed.name,
        teamSize: prevRed.teamSize,
        strategyCounts: createEmptyStrategyCounts(),
        strategyCards: cloneCards(prevRed.strategyCards),
        spawnAlt: prevRed.spawnAlt,
        spawnDistKm: prevRed.spawnDistKm,
        spawnWidthKm: prevRed.spawnWidthKm,
        spawnOffsetXKm: prevRed.spawnOffsetXKm,
        spawnRotationDeg: prevRed.spawnRotationDeg,
      };
      this.config.red = {
        name: bothDefaultNames ? DEFAULT_TEAM_NAMES[1] : prevBlue.name,
        teamSize: prevBlue.teamSize,
        strategyCounts: createEmptyStrategyCounts(),
        strategyCards: cloneCards(prevBlue.strategyCards),
        spawnAlt: prevBlue.spawnAlt,
        spawnDistKm: prevBlue.spawnDistKm,
        spawnWidthKm: prevBlue.spawnWidthKm,
        spawnOffsetXKm: prevBlue.spawnOffsetXKm,
        spawnRotationDeg: prevBlue.spawnRotationDeg,
      };
      trimCardsToCapacity(this.config.blue, this.getAiCapacity('blue'));
      trimCardsToCapacity(this.config.red, this.getAiCapacity('red'));
      saveCustomConfig(this.config);
      this.syncAllUI();
    });
    this.cancelBtn.addEventListener('click', () => this.cb.onClose());
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) this.cb.onClose();
    });
  }

  private getMapDisplayName(mapId: string | undefined): string {
    const id = sanitizeMapId(mapId);
    if (id === 'RANDOM') return t('custom.mapRandom');
    const lang = getLanguage();
    const found = getAllMapModules().find((m) => m.id === id);
    if (found) return found.name[lang] ?? found.name.zh;
    return t('custom.mapRandom');
  }

  private rebuildMapOptions(): void {
    const lang = getLanguage();
    const maps = getAllMapModules();
    const current = sanitizeMapId(this.config.mapId);
    const validIds = new Set(['RANDOM', ...maps.map((m) => m.id)]);
    const effective = validIds.has(current) ? current : 'RANDOM';
    this.config.mapId = effective;
    const opts = [
      `<option value="RANDOM">${escapeHtml(t('custom.mapRandom'))}</option>`,
      ...maps.map(
        (m) =>
          `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name[lang] ?? m.name.zh)}</option>`
      ),
    ];
    this.mapSelect.innerHTML = opts.join('');
    this.mapSelect.value = effective;
  }

  public refreshLanguage(): void {
    this.teamRefs = {
      blue: this.buildTeamPanel(this.blueContainer, 'blue'),
      red: this.buildTeamPanel(this.redContainer, 'red'),
    };
    this.rebuildMapOptions();
    this.presetsNameInput.placeholder = t('custom.presets.namePlaceholder');
    this.syncAllUI();
    if (this.isPresetsOpen) {
      this.renderPresetsList();
      this.renderPendingConfirm();
    }
  }

  public refreshPlayerSlot(): void {
    if (!this.config.spectatorMode) {
      this.renderTeamCards('blue');
    }
  }

  public isVisible(): boolean {
    return this.isOpen;
  }

  public handleEscape(): boolean {
    if (this.isPresetsOpen) {
      if (this.editingPresetId) {
        this.editingPresetId = null;
        this.renderPresetsList();
      } else if (this.pendingConfirm) {
        this.clearPendingConfirm();
      } else {
        this.setPresetsVisible(false);
      }
      return true;
    }
    return false;
  }

  public setVisible(visible: boolean): void {
    this.isOpen = visible;
    if (visible) {
      this.syncAllUI();
    } else {
      this.setPresetsVisible(false);
    }
    this.overlay.classList.toggle('hidden', !visible);
  }

  private setPresetsVisible(visible: boolean): void {
    this.isPresetsOpen = visible;
    this.presetsOverlay.classList.toggle('hidden', !visible);
    if (visible) {
      this.presets = loadSavedPresets();
      this.presetsNameInput.placeholder = t('custom.presets.namePlaceholder');
      this.presetsNameInput.maxLength = MAX_PRESET_NAME_LENGTH;
      this.clearPresetsStatus();
      this.clearPendingConfirm();
      this.editingPresetId = null;
      this.renderPresetsList();
    } else {
      this.clearPendingConfirm();
      this.editingPresetId = null;
      this.presetsFileInput.value = '';
    }
  }

  private setPresetsStatus(message: string, kind: 'ok' | 'warn' | 'error'): void {
    this.presetsStatusEl.textContent = message;
    this.presetsStatusEl.className = `custom-presets-status is-${kind}`;
  }

  private clearPresetsStatus(): void {
    this.presetsStatusEl.textContent = '';
    this.presetsStatusEl.className = 'custom-presets-status hidden';
  }

  private setPendingConfirm(confirm: PendingPresetConfirm): void {
    this.pendingConfirm = confirm;
    this.renderPendingConfirm();
  }

  private clearPendingConfirm(): void {
    this.pendingConfirm = null;
    this.renderPendingConfirm();
  }

  private renderPendingConfirm(): void {
    const c = this.pendingConfirm;
    if (!c) {
      this.presetsConfirmEl.className = 'custom-presets-confirm hidden';
      this.presetsConfirmMsgEl.textContent = '';
      return;
    }
    const isDanger = c.kind === 'delete';
    this.presetsConfirmEl.className = `custom-presets-confirm${isDanger ? ' is-danger' : ''}`;
    this.presetsConfirmOkBtn.classList.toggle('is-danger', isDanger);
    if (c.kind === 'apply') {
      this.presetsConfirmMsgEl.textContent = t('custom.presets.confirmApply', { name: c.presetName });
      this.presetsConfirmOkBtn.textContent = t('custom.presets.confirmApplyBtn');
      this.presetsConfirmCancelBtn.textContent = t('custom.presets.btnCancel');
    } else if (c.kind === 'delete') {
      this.presetsConfirmMsgEl.textContent = t('custom.presets.confirmDelete', { name: c.presetName });
      this.presetsConfirmOkBtn.textContent = t('custom.presets.confirmDeleteBtn');
      this.presetsConfirmCancelBtn.textContent = t('custom.presets.btnCancel');
    } else if (c.kind === 'overwrite') {
      this.presetsConfirmMsgEl.textContent = t('custom.presets.confirmOverwrite', { name: c.presetName });
      this.presetsConfirmOkBtn.textContent = t('custom.presets.confirmOverwriteBtn');
      this.presetsConfirmCancelBtn.textContent = t('custom.presets.btnCancel');
    } else {
      this.presetsConfirmMsgEl.textContent = t('custom.presets.confirmImportApply', { name: c.presetName });
      this.presetsConfirmOkBtn.textContent = t('custom.presets.confirmImportApplyBtn');
      this.presetsConfirmCancelBtn.textContent = t('custom.presets.confirmImportKeepBtn');
    }
  }

  private getCurrentConfigSnapshot(): CustomMatchConfig {
    this.config.blue.name = sanitizeTeamName(this.teamRefs.blue.nameInput.value, DEFAULT_TEAM_NAMES[0]);
    this.config.red.name = sanitizeTeamName(this.teamRefs.red.nameInput.value, DEFAULT_TEAM_NAMES[1]);
    return cloneSanitizedCustomConfig(this.config);
  }

  private applyConfigToEditor(nextCfg: CustomMatchConfig): void {
    this.config = cloneSanitizedCustomConfig(nextCfg);
    trimCardsToCapacity(this.config.blue, this.getAiCapacity('blue'));
    trimCardsToCapacity(this.config.red, this.getAiCapacity('red'));
    saveCustomConfig(this.config);
    this.syncAllUI();
  }

  private downloadPresetJson(name: string, config: CustomMatchConfig): void {
    const filename = buildPresetFilename(name);
    const json = serializePresetExport(name, config);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setPresetsStatus(t('custom.presets.okExported', { filename }), 'ok');
  }

  private commitSavePreset(name: string): void {
    const snapshot = this.getCurrentConfigSnapshot();
    const res = upsertPreset(this.presets, name, snapshot);
    this.presets = res.presets;
    savePresetsList(this.presets);
    this.presetsNameInput.value = '';
    this.clearPendingConfirm();
    this.renderPresetsList();
    this.setPresetsStatus(
      t(res.overwritten ? 'custom.presets.okOverwritten' : 'custom.presets.okSaved', {
        name: res.preset.name,
      }),
      'ok'
    );
  }

  private bindPresetEvents(): void {
    this.openPresetsBtn.addEventListener('click', () => {
      this.setPresetsVisible(true);
    });
    this.presetsCloseBtn.addEventListener('click', () => this.setPresetsVisible(false));
    this.presetsCloseXBtn.addEventListener('click', () => this.setPresetsVisible(false));
    this.presetsOverlay.addEventListener('click', (e) => {
      if (e.target === this.presetsOverlay) this.setPresetsVisible(false);
    });

    const handleSaveClick = () => {
      const name = sanitizePresetName(this.presetsNameInput.value);
      if (!name) {
        this.setPresetsStatus(t('custom.presets.errEmptyName'), 'error');
        this.presetsNameInput.focus();
        return;
      }
      if (this.presets.some((p) => p.name === name)) {
        this.setPendingConfirm({ kind: 'overwrite', presetName: name });
        return;
      }
      this.commitSavePreset(name);
    };

    this.presetsSaveBtn.addEventListener('click', handleSaveClick);
    this.presetsNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSaveClick();
      }
    });

    this.presetsExportBtn.addEventListener('click', () => {
      const snapshot = this.getCurrentConfigSnapshot();
      const suggested =
        sanitizePresetName(this.presetsNameInput.value) ||
        `${snapshot.blue.name}_${snapshot.blue.teamSize}v${snapshot.red.teamSize}_${snapshot.red.name}`;
      this.downloadPresetJson(suggested, snapshot);
    });

    this.presetsImportBtn.addEventListener('click', () => {
      this.presetsFileInput.value = '';
      this.presetsFileInput.click();
    });

    this.presetsFileInput.addEventListener('change', async () => {
      const file = this.presetsFileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseImportedPresetJson(text, file.name);
        if (!parsed.ok) {
          this.setPresetsStatus(
            t(parsed.error === 'invalidJson' ? 'custom.presets.errInvalidJson' : 'custom.presets.errInvalidFormat'),
            'error'
          );
          return;
        }
        const uniqueName = makeUniquePresetName(this.presets, parsed.name);
        const res = upsertPreset(this.presets, uniqueName, parsed.config);
        this.presets = res.presets;
        savePresetsList(this.presets);
        this.renderPresetsList();
        this.setPresetsStatus(t('custom.presets.okImported', { name: res.preset.name }), 'ok');
        this.setPendingConfirm({
          kind: 'importApply',
          presetId: res.preset.id,
          presetName: res.preset.name,
        });
      } catch {
        this.setPresetsStatus(t('custom.presets.errInvalidJson'), 'error');
      } finally {
        this.presetsFileInput.value = '';
      }
    });

    this.presetsConfirmCancelBtn.addEventListener('click', () => {
      this.clearPendingConfirm();
    });

    this.presetsConfirmOkBtn.addEventListener('click', () => {
      const c = this.pendingConfirm;
      if (!c) return;
      if (c.kind === 'overwrite') {
        this.commitSavePreset(c.presetName);
      } else if (c.kind === 'apply' || c.kind === 'importApply') {
        const found = this.presets.find((p) => p.id === c.presetId);
        this.clearPendingConfirm();
        if (found) {
          this.applyConfigToEditor(found.config);
          this.setPresetsStatus(t('custom.presets.okApplied', { name: found.name }), 'ok');
        }
      } else if (c.kind === 'delete') {
        this.presets = deletePresetById(this.presets, c.presetId);
        if (this.editingPresetId === c.presetId) this.editingPresetId = null;
        savePresetsList(this.presets);
        this.clearPendingConfirm();
        this.renderPresetsList();
        this.setPresetsStatus(t('custom.presets.okDeleted', { name: c.presetName }), 'warn');
      }
    });

    const commitRename = (id: string) => {
      const input = this.presetsListEl.querySelector<HTMLInputElement>(
        `input.preset-rename-input[data-preset-id="${id}"]`
      );
      if (!input) return;
      const res = renamePresetById(this.presets, id, input.value);
      if (!res.ok) {
        const key =
          res.error === 'emptyName'
            ? 'custom.presets.errEmptyName'
            : res.error === 'duplicateName'
            ? 'custom.presets.errDuplicateName'
            : 'custom.presets.errInvalidFormat';
        this.setPresetsStatus(t(key), 'error');
        input.focus();
        input.select();
        return;
      }
      this.presets = res.presets;
      savePresetsList(this.presets);
      this.editingPresetId = null;
      this.renderPresetsList();
      this.setPresetsStatus(t('custom.presets.okRenamed', { name: res.preset.name }), 'ok');
    };

    this.presetsListEl.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (!(target instanceof HTMLInputElement) || !target.classList.contains('preset-rename-input')) {
        return;
      }
      const id = target.dataset.presetId;
      if (!id) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        commitRename(id);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.editingPresetId = null;
        this.renderPresetsList();
      }
    });

    this.presetsListEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>('button[data-preset-action]');
      if (!btn) return;
      const action = btn.dataset.presetAction;
      const id = btn.dataset.presetId;
      if (!id) return;
      const preset = this.presets.find((p) => p.id === id);
      if (!preset) return;
      if (action === 'apply') {
        this.editingPresetId = null;
        this.setPendingConfirm({ kind: 'apply', presetId: preset.id, presetName: preset.name });
        this.renderPresetsList();
      } else if (action === 'rename') {
        this.clearPendingConfirm();
        this.clearPresetsStatus();
        this.editingPresetId = preset.id;
        this.renderPresetsList();
      } else if (action === 'rename-save') {
        commitRename(preset.id);
      } else if (action === 'rename-cancel') {
        this.editingPresetId = null;
        this.renderPresetsList();
      } else if (action === 'export') {
        this.downloadPresetJson(preset.name, preset.config);
      } else if (action === 'delete') {
        this.editingPresetId = null;
        this.setPendingConfirm({ kind: 'delete', presetId: preset.id, presetName: preset.name });
        this.renderPresetsList();
      }
    });
  }

  private renderPresetsList(): void {
    if (this.presets.length === 0) {
      this.presetsListEl.innerHTML = `<div class="custom-cards-empty">${escapeHtml(
        t('custom.presets.empty')
      )}</div>`;
      return;
    }

    const useLabel = escapeHtml(t('custom.presets.btnUse'));
    const renameLabel = escapeHtml(t('custom.presets.btnRename'));
    const renameSaveLabel = escapeHtml(t('custom.presets.btnRenameSave'));
    const cancelLabel = escapeHtml(t('custom.presets.btnCancel'));
    const exportLabel = escapeHtml(t('custom.presets.btnExport'));
    const deleteLabel = escapeHtml(t('custom.presets.btnDelete'));

    this.presetsListEl.innerHTML = this.presets
      .map((p) => {
        const cfg = p.config;
        const modeLabel = cfg.spectatorMode
          ? t('custom.presets.metaSpectator')
          : t('custom.presets.metaPlayer');
        const dateStr = new Date(p.savedAt).toLocaleString();
        const meta = `${cfg.blue.name} ${cfg.blue.teamSize}v${cfg.red.teamSize} ${cfg.red.name} · ${modeLabel} · ${dateStr}`;
        const safeId = escapeHtml(p.id);
        if (this.editingPresetId === p.id) {
          return `
            <div class="custom-preset-row is-editing">
              <div class="custom-preset-info">
                <input
                  type="text"
                  class="custom-team-name-input preset-rename-input"
                  data-preset-id="${safeId}"
                  maxlength="${MAX_PRESET_NAME_LENGTH}"
                  value="${escapeHtml(p.name)}"
                />
              </div>
              <div class="custom-preset-actions">
                <button type="button" class="mini-btn preset-act-use" data-preset-action="rename-save" data-preset-id="${safeId}">${renameSaveLabel}</button>
                <button type="button" class="mini-btn" data-preset-action="rename-cancel" data-preset-id="${safeId}">${cancelLabel}</button>
              </div>
            </div>
          `;
        }
        return `
          <div class="custom-preset-row">
            <div class="custom-preset-info">
              <div class="custom-preset-name">${escapeHtml(p.name)}</div>
              <div class="custom-preset-meta">${escapeHtml(meta)}</div>
            </div>
            <div class="custom-preset-actions">
              <button type="button" class="mini-btn preset-act-use" data-preset-action="apply" data-preset-id="${safeId}">${useLabel}</button>
              <button type="button" class="mini-btn" data-preset-action="rename" data-preset-id="${safeId}">${renameLabel}</button>
              <button type="button" class="mini-btn" data-preset-action="export" data-preset-id="${safeId}">${exportLabel}</button>
              <button type="button" class="mini-btn preset-act-del" data-preset-action="delete" data-preset-id="${safeId}">${deleteLabel}</button>
            </div>
          </div>
        `;
      })
      .join('');

    if (this.editingPresetId) {
      const input = this.presetsListEl.querySelector<HTMLInputElement>(
        `input.preset-rename-input[data-preset-id="${this.editingPresetId}"]`
      );
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  private getAiCapacity(side: 'blue' | 'red'): number {
    const reservePlayer = side === 'blue' && !this.config.spectatorMode ? 1 : 0;
    return Math.max(0, this.config[side].teamSize - reservePlayer);
  }

  private getPlayerLoadoutValue(): PlayerLoadout {
    if (this.cb.getPlayerLoadout) return this.cb.getPlayerLoadout();
    return loadSavedSettings().playerLoadout;
  }

  private getPlayerAircraftValue(): AircraftType {
    if (this.cb.getPlayerAircraft) return this.cb.getPlayerAircraft();
    return loadSavedSettings().playerAircraft;
  }

  private getPlayerCallsignValue(): string {
    if (this.cb.getPlayerCallsign) {
      return sanitizePlayerCallsign(this.cb.getPlayerCallsign());
    }
    return sanitizePlayerCallsign(loadSavedSettings().playerCallsign || DEFAULT_PLAYER_CALLSIGN);
  }

  private buildTeamPanel(container: HTMLElement, side: 'blue' | 'red'): TeamDomRefs {
    const sizes: CustomTeamSize[] = [8, 16, 32];
    const defaultName = side === 'blue' ? DEFAULT_TEAM_NAMES[0] : DEFAULT_TEAM_NAMES[1];

    const copyBtnHtml =
      side === 'blue'
        ? `<button type="button" class="mini-btn" data-action="copy-to-red">${t('custom.btnCopyToRed')}</button>`
        : '';

    container.innerHTML = `
      <div class="custom-team-title" data-role="team-title"></div>
      <div class="custom-team-body">
        <div class="custom-col-strats">
          <div class="custom-strat-header">
            <span class="custom-field-label">${t('custom.stratAlloc')}</span>
            <span class="custom-assigned" data-role="assigned">0 / 16</span>
          </div>
          <div class="custom-locked-note hidden" data-role="locked-note"></div>
          <div class="custom-card-list" data-role="card-list"></div>
          <button type="button" class="custom-add-card-btn" data-role="add-card">${t('custom.btnAddCard')}</button>
          <div class="custom-quick-row">
            <button type="button" class="mini-btn" data-action="clear">${t('custom.btnClear')}</button>
            <button type="button" class="mini-btn" data-action="even">${t('custom.btnEven')}</button>
            ${copyBtnHtml}
          </div>
        </div>
        <div class="custom-col-params">
          <div class="custom-field">
            <span class="custom-field-label">${t('custom.teamName')}</span>
            <input type="text" class="custom-team-name-input" data-role="team-name" maxlength="${MAX_TEAM_NAME_LENGTH}" placeholder="${escapeHtml(defaultName)}" />
          </div>
          <div class="custom-field">
            <span class="custom-field-label">${t('custom.teamSize')}</span>
            <div class="size-pills">
              <div class="size-custom-wrap" data-role="size-custom-wrap" title="${escapeHtml(t('custom.sizeCustomTitle'))}">
                <button type="button" class="size-step-btn" data-delta="-1" title="${escapeHtml(t('custom.sizeStepMinusTitle'))}" aria-label="${escapeHtml(t('custom.sizeStepMinusTitle'))}">−</button>
                <input
                  type="number"
                  class="size-custom-input"
                  data-role="size-custom-input"
                  min="1"
                  max="32"
                  step="1"
                  value="16"
                  placeholder="1-32"
                  aria-label="${escapeHtml(t('custom.sizeCustomTitle'))}"
                />
                <button type="button" class="size-step-btn" data-delta="1" title="${escapeHtml(t('custom.sizeStepPlusTitle'))}" aria-label="${escapeHtml(t('custom.sizeStepPlusTitle'))}">+</button>
              </div>
              ${sizes.map((n) => `<button type="button" class="size-pill" data-size="${n}">${t('custom.unitAircraft', { n })}</button>`).join('')}
            </div>
          </div>
          <div class="custom-field">
            <div class="custom-field-head">
              <span class="custom-field-label">${t('custom.spawnAlt')}</span>
              <span class="custom-field-val" data-role="alt-val">6600 m</span>
            </div>
            <input type="range" class="custom-range" data-role="alt-input" min="1200" max="12000" step="100" value="6600" />
          </div>
          <div class="custom-field">
            <div class="custom-field-head">
              <span class="custom-field-label">${t('custom.spawnDist')}</span>
              <span class="custom-field-val" data-role="dist-val">34 km</span>
            </div>
            <input type="range" class="custom-range" data-role="dist-input" min="10" max="52" step="1" value="34" />
          </div>
          <div class="custom-field">
            <div class="custom-field-head">
              <span class="custom-field-label">${t('custom.spawnOffsetX')}</span>
              <span class="custom-field-val" data-role="offset-x-val">0 km</span>
            </div>
            <input type="range" class="custom-range" data-role="offset-x-input" min="-40" max="40" step="1" value="0" />
          </div>
          <div class="custom-field">
            <div class="custom-field-head">
              <span class="custom-field-label">${t('custom.spawnWidth')}</span>
              <span class="custom-field-val" data-role="width-val">17 km</span>
            </div>
            <input type="range" class="custom-range" data-role="width-input" min="2" max="60" step="1" value="17" />
          </div>
          <div class="custom-field">
            <div class="custom-field-head">
              <span class="custom-field-label">${t('custom.spawnRotation')}</span>
              <span class="custom-field-val" data-role="rot-val">0°</span>
            </div>
            <input type="range" class="custom-range" data-role="rot-input" min="-180" max="180" step="5" value="0" />
          </div>
        </div>
      </div>
    `;

    const titleEl = container.querySelector<HTMLElement>('[data-role="team-title"]')!;
    const nameInput = container.querySelector<HTMLInputElement>('[data-role="team-name"]')!;
    const sizeBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.size-pill'));
    const sizeCustomWrap = container.querySelector<HTMLElement>('[data-role="size-custom-wrap"]')!;
    const sizeCustomInput = container.querySelector<HTMLInputElement>('[data-role="size-custom-input"]')!;
    const sizeStepBtns = Array.from(sizeCustomWrap.querySelectorAll<HTMLButtonElement>('.size-step-btn'));
    const altInput = container.querySelector<HTMLInputElement>('[data-role="alt-input"]')!;
    const altVal = container.querySelector<HTMLElement>('[data-role="alt-val"]')!;
    const distInput = container.querySelector<HTMLInputElement>('[data-role="dist-input"]')!;
    const distVal = container.querySelector<HTMLElement>('[data-role="dist-val"]')!;
    const widthInput = container.querySelector<HTMLInputElement>('[data-role="width-input"]')!;
    const widthVal = container.querySelector<HTMLElement>('[data-role="width-val"]')!;
    const offsetXInput = container.querySelector<HTMLInputElement>('[data-role="offset-x-input"]')!;
    const offsetXVal = container.querySelector<HTMLElement>('[data-role="offset-x-val"]')!;
    const rotInput = container.querySelector<HTMLInputElement>('[data-role="rot-input"]')!;
    const rotVal = container.querySelector<HTMLElement>('[data-role="rot-val"]')!;
    const assignedEl = container.querySelector<HTMLElement>('[data-role="assigned"]')!;
    const lockedNoteEl = container.querySelector<HTMLElement>('[data-role="locked-note"]')!;
    const cardListEl = container.querySelector<HTMLElement>('[data-role="card-list"]')!;
    const addCardBtn = container.querySelector<HTMLButtonElement>('[data-role="add-card"]')!;

    const getCfg = () => this.config[side];
    const changed = () => {
      syncStrategyCountsFromCards(getCfg());
      saveCustomConfig(this.config);
      this.syncAllUI();
    };

    const adjustCardCount = (cardId: string, nextRaw: number) => {
      const cfg = getCfg();
      const cards = ensureCards(cfg);
      const card = cards.find((c) => c.id === cardId);
      if (!card) return;
      const aiCap = this.getAiCapacity(side);
      const others = totalCardCount(cfg) - card.count;
      const maxAllowed = Math.max(0, aiCap - others);
      card.count = Number.isFinite(nextRaw) ? clamp(Math.floor(nextRaw), 0, maxAllowed) : 0;
      changed();
    };

    cardListEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const removeBtn = target.closest<HTMLButtonElement>('.card-remove-btn');
      if (removeBtn) {
        const cardId = removeBtn.dataset.cardId;
        const cfg = getCfg();
        cfg.strategyCards = ensureCards(cfg).filter((c) => c.id !== cardId);
        changed();
        return;
      }

      const stepBtn = target.closest<HTMLButtonElement>('.card-step-btn');
      if (stepBtn) {
        const cardId = stepBtn.dataset.cardId;
        const delta = Number(stepBtn.dataset.delta);
        if (!cardId || !Number.isFinite(delta)) return;
        const card = ensureCards(getCfg()).find((c) => c.id === cardId);
        if (!card) return;
        if (e.shiftKey) {
          adjustCardCount(cardId, delta > 0 ? Number.MAX_SAFE_INTEGER : 0);
        } else {
          adjustCardCount(cardId, card.count + delta);
        }
        return;
      }

      const lockBtn = target.closest<HTMLButtonElement>('.custom-lock-toggle');
      if (lockBtn) {
        const cardId = lockBtn.dataset.cardId;
        const card = ensureCards(getCfg()).find((c) => c.id === cardId);
        if (!card) return;
        card.locked = !card.locked;
        changed();
      }
    });

    cardListEl.addEventListener('change', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target instanceof HTMLSelectElement && target.classList.contains('card-strat-select')) {
        const cardId = target.dataset.cardId;
        const card = ensureCards(getCfg()).find((c) => c.id === cardId);
        if (!card) return;
        const nextStrat = target.value as AIStrategy;
        if (isRegisteredAiStrategy(nextStrat)) {
          card.strategy = nextStrat;
          card.aircraft = getDefaultAircraftForStrategy(nextStrat);
          changed();
        }
        return;
      }

      if (target instanceof HTMLSelectElement && target.classList.contains('card-aircraft-select')) {
        const cardId = target.dataset.cardId;
        const card = ensureCards(getCfg()).find((c) => c.id === cardId);
        if (!card) return;
        card.aircraft = sanitizeAircraftType(target.value, getDefaultAircraftForStrategy(card.strategy));
        changed();
        return;
      }

      if (target instanceof HTMLSelectElement && target.classList.contains('card-loadout-select')) {
        const cardId = target.dataset.cardId;
        const card = ensureCards(getCfg()).find((c) => c.id === cardId);
        if (!card) return;
        card.loadout = sanitizeLoadout(target.value);
        changed();
        return;
      }

      if (target instanceof HTMLInputElement && target.classList.contains('card-count-input')) {
        const cardId = target.dataset.cardId;
        if (!cardId) return;
        adjustCardCount(cardId, Number(target.value));
      }
    });

    addCardBtn.addEventListener('click', () => {
      const cfg = getCfg();
      const aiCap = this.getAiCapacity(side);
      if (aiCap <= 0) return;
      const cards = ensureCards(cfg);
      const allStratIds = getAllAiStrategyIds();
      const usedStrats = new Set(cards.map((c) => c.strategy));
      const defaultStrat =
        allStratIds.find((s) => !usedStrats.has(s)) ?? allStratIds[0] ?? 'MAX';
      const rem = Math.max(0, aiCap - totalCardCount(cfg));
      cards.push({
        id: nextCardId(),
        strategy: defaultStrat,
        count: rem > 0 ? 1 : 0,
        aircraft: getDefaultAircraftForStrategy(defaultStrat),
        loadout: 'AUTO',
        locked: false,
      });
      changed();
    });

    nameInput.addEventListener('input', () => {
      getCfg().name = sanitizeTeamName(nameInput.value, defaultName);
      saveCustomConfig(this.config);
      this.updateSummaryAndTitles();
    });

    nameInput.addEventListener('blur', () => {
      const sanitized = sanitizeTeamName(nameInput.value, defaultName);
      getCfg().name = sanitized;
      nameInput.value = sanitized;
      saveCustomConfig(this.config);
      this.updateSummaryAndTitles();
    });

    sizeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSize = sanitizeCustomTeamSize(btn.dataset.size, 16);
        const cfg = getCfg();
        cfg.teamSize = nextSize;
        trimCardsToCapacity(cfg, this.getAiCapacity(side));
        changed();
      });
    });

    const applyCustomTeamSize = (rawVal: string, forceClamp: boolean) => {
      const trimmed = rawVal.trim();
      if (trimmed === '') {
        if (forceClamp) {
          sizeCustomInput.value = String(getCfg().teamSize);
        }
        return;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        if (forceClamp) {
          sizeCustomInput.value = String(getCfg().teamSize);
        }
        return;
      }
      if (!forceClamp && (parsed < 1 || parsed > 32)) {
        return;
      }
      const nextSize = sanitizeCustomTeamSize(parsed, getCfg().teamSize);
      const cfg = getCfg();
      cfg.teamSize = nextSize;
      trimCardsToCapacity(cfg, this.getAiCapacity(side));
      if (forceClamp) {
        sizeCustomInput.value = String(nextSize);
      }
      changed();
    };

    sizeStepBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const delta = Number(btn.dataset.delta);
        if (!Number.isFinite(delta)) return;
        const cfg = getCfg();
        const nextSize = e.shiftKey
          ? delta > 0
            ? 32
            : 1
          : sanitizeCustomTeamSize(cfg.teamSize + delta, cfg.teamSize);
        cfg.teamSize = nextSize;
        trimCardsToCapacity(cfg, this.getAiCapacity(side));
        sizeCustomInput.value = String(nextSize);
        changed();
      });
    });

    sizeCustomInput.addEventListener('input', () => {
      applyCustomTeamSize(sizeCustomInput.value, false);
    });
    sizeCustomInput.addEventListener('change', () => {
      applyCustomTeamSize(sizeCustomInput.value, true);
    });
    sizeCustomInput.addEventListener('blur', () => {
      applyCustomTeamSize(sizeCustomInput.value, true);
    });

    altInput.addEventListener('input', () => {
      getCfg().spawnAlt = Number(altInput.value);
      changed();
    });

    distInput.addEventListener('input', () => {
      getCfg().spawnDistKm = Number(distInput.value);
      changed();
    });

    widthInput.addEventListener('input', () => {
      getCfg().spawnWidthKm = Number(widthInput.value);
      changed();
    });

    offsetXInput.addEventListener('input', () => {
      getCfg().spawnOffsetXKm = Number(offsetXInput.value);
      changed();
    });

    rotInput.addEventListener('input', () => {
      getCfg().spawnRotationDeg = Number(rotInput.value);
      changed();
    });

    container.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
      getCfg().strategyCards = [];
      changed();
    });
    container.querySelector('[data-action="even"]')?.addEventListener('click', () => {
      distributeCardsEvenly(getCfg(), this.getAiCapacity(side));
      changed();
    });
    container.querySelector('[data-action="copy-to-red"]')?.addEventListener('click', () => {
      this.config.red = {
        name: this.config.red.name,
        teamSize: this.config.blue.teamSize,
        strategyCounts: createEmptyStrategyCounts(),
        strategyCards: cloneCards(this.config.blue.strategyCards),
        spawnAlt: this.config.blue.spawnAlt,
        spawnDistKm: this.config.blue.spawnDistKm,
        spawnWidthKm: this.config.blue.spawnWidthKm,
        spawnOffsetXKm: this.config.blue.spawnOffsetXKm,
        spawnRotationDeg: this.config.blue.spawnRotationDeg,
      };
      trimCardsToCapacity(this.config.red, this.getAiCapacity('red'));
      saveCustomConfig(this.config);
      this.syncAllUI();
    });

    return {
      titleEl,
      nameInput,
      sizeBtns,
      sizeCustomWrap,
      sizeCustomInput,
      sizeStepBtns,
      altInput,
      altVal,
      distInput,
      distVal,
      widthInput,
      widthVal,
      offsetXInput,
      offsetXVal,
      rotInput,
      rotVal,
      assignedEl,
      lockedNoteEl,
      cardListEl,
      addCardBtn,
    };
  }

  private renderPlayerPlaceholderHtml(): string {
    const callsign = escapeHtml(this.getPlayerCallsignValue());
    const playerAircraft = this.getPlayerAircraftValue();
    const aircraftLabel = escapeHtml(getAircraftLabel(playerAircraft));
    const loadoutLabel = escapeHtml(getLoadoutLabel(this.getPlayerLoadoutValue(), playerAircraft));
    return `
      <div class="custom-strat-card is-player-placeholder" aria-disabled="true">
        <div class="custom-card-top">
          <span class="custom-player-slot-title">${escapeHtml(t('custom.playerSlotTitle', { callsign }))}</span>
          <span class="custom-player-slot-badge">${escapeHtml(t('custom.playerSlotBadge'))}</span>
        </div>
        <div class="custom-player-slot-meta">
          <span class="custom-player-chip">1</span>
          <span class="custom-player-chip">${escapeHtml(t('custom.playerSlotManual'))}</span>
          <span class="custom-player-chip">${aircraftLabel}</span>
          <span class="custom-player-chip">${loadoutLabel}</span>
        </div>
      </div>
    `;
  }

  private renderTeamCards(side: 'blue' | 'red'): void {
    const cfg = this.config[side];
    const refs = this.teamRefs[side];
    const cards = ensureCards(cfg);
    const hasPlayerSlot = side === 'blue' && !this.config.spectatorMode;
    const aiCap = this.getAiCapacity(side);
    const aiUsed = totalCardCount(cfg);
    const totalUsed = aiUsed + (hasPlayerSlot ? 1 : 0);
    const rem = Math.max(0, aiCap - aiUsed);

    if (hasPlayerSlot) {
      refs.assignedEl.textContent =
        rem > 0
          ? t('custom.assignedWithPlayer', { used: totalUsed, total: cfg.teamSize, rem })
          : t('custom.assignedWithPlayerFull', { used: totalUsed, total: cfg.teamSize });
    } else {
      refs.assignedEl.textContent =
        rem > 0
          ? t('custom.assignedRem', { used: totalUsed, total: cfg.teamSize, rem })
          : t('custom.assignedFull', { used: totalUsed, total: cfg.teamSize });
    }

    // Locked strategy exclusion note
    const lockedSet = new Set<AIStrategy>();
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].locked) lockedSet.add(cards[i].strategy);
    }
    if (lockedSet.size > 0 && rem > 0) {
      const remainingRandom = getRandomPoolAiStrategies().filter((s) => !lockedSet.has(s));
      const allRandomLocked = remainingRandom.length === 0;
      refs.lockedNoteEl.classList.remove('hidden');
      refs.lockedNoteEl.classList.toggle('is-warning', allRandomLocked);
      if (allRandomLocked) {
        refs.lockedNoteEl.textContent = t('custom.lockedAllWarning');
      } else {
        const list = Array.from(lockedSet)
          .map((s) => getStrategyShortLabel(s))
          .join(', ');
        refs.lockedNoteEl.textContent = t('custom.lockedExcluded', { list });
      }
    } else {
      refs.lockedNoteEl.classList.add('hidden');
      refs.lockedNoteEl.classList.remove('is-warning');
      refs.lockedNoteEl.textContent = '';
    }

    const parts: string[] = [];
    if (hasPlayerSlot) {
      parts.push(this.renderPlayerPlaceholderHtml());
    }

    if (cards.length === 0) {
      const hintText =
        aiCap === 0
          ? t('custom.emptyHintNoAi')
          : hasPlayerSlot
          ? t('custom.emptyHint', { rem })
          : t('custom.emptyHintAll', { total: cfg.teamSize });
      parts.push(`<div class="custom-cards-empty">${escapeHtml(hintText)}</div>`);
    } else {
      const allStratIds = getAllAiStrategyIds();
      const allAircraftEntries = getAllAircraftEntries();
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (!isRegisteredAiStrategy(card.strategy)) {
          card.strategy = 'MAX';
        }
        const cardId = escapeHtml(card.id);
        const others = aiUsed - card.count;
        const maxForCard = Math.max(0, aiCap - others);
        const stratOptionsHtml = allStratIds
          .map(
            (s) =>
              `<option value="${s}"${s === card.strategy ? ' selected' : ''}>${escapeHtml(
                getStrategyShortLabel(s)
              )}</option>`
          )
          .join('');
        const cardAircraft: AircraftType = card.aircraft
          ? sanitizeAircraftType(card.aircraft, getDefaultAircraftForStrategy(card.strategy))
          : getDefaultAircraftForStrategy(card.strategy);
        card.aircraft = cardAircraft;
        const aircraftOptionsHtml = allAircraftEntries
          .map(
            (entry) =>
              `<option value="${entry.id}"${entry.id === cardAircraft ? ' selected' : ''}>${escapeHtml(
                getAircraftLabel(entry.id)
              )}</option>`
          )
          .join('');
        const loadoutOptionsHtml = LOADOUT_OPTIONS.map(
          (lo) =>
            `<option value="${lo}"${lo === card.loadout ? ' selected' : ''}>${escapeHtml(
              getLoadoutLabel(lo, cardAircraft)
            )}</option>`
        ).join('');
        const lockText = t('custom.lockLabel');
        const lockTitle = escapeHtml(t('custom.lockTitle'));
        const removeTitle = escapeHtml(t('custom.removeCard'));
        const minusTitle = escapeHtml(t('custom.stepMinusTitle'));
        const plusTitle = escapeHtml(t('custom.stepPlusTitle'));
        const plusDisabled = card.count >= maxForCard ? ' disabled' : '';
        const minusDisabled = card.count <= 0 ? ' disabled' : '';

        parts.push(`
          <div class="custom-strat-card${card.locked ? ' is-locked' : ''}" data-card-id="${cardId}">
            <div class="custom-card-top">
              <select class="custom-card-select card-strat-select" data-card-id="${cardId}">
                ${stratOptionsHtml}
              </select>
              <button type="button" class="card-remove-btn" data-card-id="${cardId}" title="${removeTitle}" aria-label="${removeTitle}">×</button>
            </div>
            <div class="custom-card-bottom">
              <div class="custom-stepper">
                <button type="button" class="step-btn card-step-btn" data-card-id="${cardId}" data-delta="-1" title="${minusTitle}"${minusDisabled}>−</button>
                <input type="number" class="strat-num card-count-input" data-card-id="${cardId}" min="0" max="${maxForCard}" value="${card.count}" />
                <button type="button" class="step-btn card-step-btn" data-card-id="${cardId}" data-delta="1" title="${plusTitle}"${plusDisabled}>+</button>
              </div>
              <select class="custom-card-select card-aircraft-select" data-card-id="${cardId}">
                ${aircraftOptionsHtml}
              </select>
              <select class="custom-card-select card-loadout-select" data-card-id="${cardId}">
                ${loadoutOptionsHtml}
              </select>
              <button
                type="button"
                class="custom-lock-toggle${card.locked ? ' active' : ''}"
                data-card-id="${cardId}"
                title="${lockTitle}"
                aria-pressed="${card.locked ? 'true' : 'false'}"
              >${card.locked ? '🔒' : '🔓'} ${escapeHtml(lockText)}</button>
            </div>
          </div>
        `);
      }
    }

    refs.cardListEl.innerHTML = parts.join('');
    refs.addCardBtn.disabled = aiCap <= 0;
    refs.addCardBtn.textContent =
      aiCap <= 0 ? t('custom.btnAddCardDisabled') : t('custom.btnAddCard');
  }

  private syncTeamUI(side: 'blue' | 'red'): void {
    const cfg = this.config[side];
    const refs = this.teamRefs[side];
    if (document.activeElement !== refs.nameInput) {
      refs.nameInput.value = cfg.name;
    }
    const isPreset = cfg.teamSize === 8 || cfg.teamSize === 16 || cfg.teamSize === 32;
    refs.sizeBtns.forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.size) === cfg.teamSize);
    });
    refs.sizeCustomWrap.classList.toggle('active', !isPreset);
    if (document.activeElement !== refs.sizeCustomInput) {
      refs.sizeCustomInput.value = String(cfg.teamSize);
    }
    refs.sizeStepBtns.forEach((btn) => {
      const delta = Number(btn.dataset.delta);
      btn.disabled = (delta < 0 && cfg.teamSize <= 1) || (delta > 0 && cfg.teamSize >= 32);
    });
    refs.altInput.value = String(cfg.spawnAlt);
    refs.altVal.textContent = `${cfg.spawnAlt} m`;
    refs.distInput.value = String(cfg.spawnDistKm);
    refs.distVal.textContent = `${cfg.spawnDistKm} km`;
    refs.widthInput.value = String(cfg.spawnWidthKm);
    refs.widthVal.textContent = `${cfg.spawnWidthKm} km`;
    refs.offsetXInput.value = String(cfg.spawnOffsetXKm);
    refs.offsetXVal.textContent =
      cfg.spawnOffsetXKm > 0 ? `+${cfg.spawnOffsetXKm} km` : `${cfg.spawnOffsetXKm} km`;
    refs.rotInput.value = String(cfg.spawnRotationDeg);
    refs.rotVal.textContent =
      cfg.spawnRotationDeg > 0 ? `+${cfg.spawnRotationDeg}°` : `${cfg.spawnRotationDeg}°`;

    this.renderTeamCards(side);
  }

  private updateSummaryAndTitles(): void {
    const blueName = this.config.blue.name;
    const redName = this.config.red.name;
    this.teamRefs.blue.titleEl.textContent = this.config.spectatorMode
      ? t('custom.blueTitleSpectator', { name: blueName })
      : t('custom.blueTitle', { name: blueName });
    this.teamRefs.red.titleEl.textContent = t('custom.redTitle', { name: redName });

    this.startBtn.textContent = this.config.spectatorMode
      ? t('custom.btnStartSpectator')
      : t('custom.btnStart');

    const totalDist = this.config.blue.spawnDistKm + this.config.red.spawnDistKm;
    const modeSuffix = this.config.spectatorMode ? t('custom.summarySpectatorSuffix') : '';
    const fmtSigned = (n: number, unit: string) => (n > 0 ? `+${n}${unit}` : `${n}${unit}`);
    const extraSuffix =
      this.config.blue.spawnOffsetXKm !== 0 ||
      this.config.red.spawnOffsetXKm !== 0 ||
      this.config.blue.spawnRotationDeg !== 0 ||
      this.config.red.spawnRotationDeg !== 0
        ? t('custom.summaryExtra', {
            blueX: fmtSigned(this.config.blue.spawnOffsetXKm, 'km'),
            redX: fmtSigned(this.config.red.spawnOffsetXKm, 'km'),
            blueRot: fmtSigned(this.config.blue.spawnRotationDeg, '°'),
            redRot: fmtSigned(this.config.red.spawnRotationDeg, '°'),
          })
        : '';
    const mapSuffix = t('custom.summaryMap', { map: this.getMapDisplayName(this.config.mapId) });
    this.summaryEl.textContent = t('custom.summary', {
      blueName,
      blueSize: this.config.blue.teamSize,
      redName,
      redSize: this.config.red.teamSize,
      blueAlt: this.config.blue.spawnAlt,
      redAlt: this.config.red.spawnAlt,
      totalDist,
      blueDist: this.config.blue.spawnDistKm,
      redDist: this.config.red.spawnDistKm,
      blueWidth: this.config.blue.spawnWidthKm,
      redWidth: this.config.red.spawnWidthKm,
      modeSuffix: `${extraSuffix}${mapSuffix}${modeSuffix}`,
    });
  }

  private syncAllUI(): void {
    this.spectatorCheckbox.checked = this.config.spectatorMode;
    this.mapSelect.value = sanitizeMapId(this.config.mapId);
    this.playerSetupRowEl?.classList.toggle('hidden', this.config.spectatorMode);
    this.syncTeamUI('blue');
    this.syncTeamUI('red');
    this.updateSummaryAndTitles();
  }
}
