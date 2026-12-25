import { describe, expect, it } from 'vitest';
import {
  createDefaultSettings,
  parseImportedSettingsJson,
  serializeSettingsExport,
} from '../src/core/settingsStorage';
import { createDefaultCustomMatchConfig } from '../src/sim/world';
import {
  buildPresetFilename,
  deletePresetById,
  loadSavedPresets,
  makeUniquePresetName,
  parseImportedPresetJson,
  renamePresetById,
  savePresetsList,
  serializePresetExport,
  upsertPreset,
} from '../src/ui/customPresetStorage';

describe('Custom Match Preset Storage & Import/Export', () => {
  it('saves, overwrites, deletes, and persists presets cleanly', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = true;
    cfg.blue.teamSize = 5;
    cfg.blue.strategyCards = [
      { id: 'c1', strategy: 'MAX', count: 3, loadout: '8xARM1D_2xIRS1M', locked: true },
    ];
    cfg.red.teamSize = 11;

    let res = upsertPreset([], '  Test Preset  ', cfg, 1000);
    expect(res.overwritten).toBe(false);
    expect(res.preset.name).toBe('Test Preset');
    expect(res.presets.length).toBe(1);

    savePresetsList(res.presets, fakeStorage);
    const loaded = loadSavedPresets(fakeStorage);
    expect(loaded.length).toBe(1);
    expect(loaded[0].name).toBe('Test Preset');
    expect(loaded[0].config.blue.teamSize).toBe(5);
    expect(loaded[0].config.red.teamSize).toBe(11);
    expect(loaded[0].config.blue.strategyCards?.[0]).toMatchObject({
      strategy: 'MAX',
      count: 3,
      loadout: '8xARM1D_2xIRS1M',
      locked: true,
    });

    // Overwrite by exact name
    const updatedCfg = createDefaultCustomMatchConfig();
    updatedCfg.blue.teamSize = 12;
    res = upsertPreset(loaded, 'Test Preset', updatedCfg, 2000);
    expect(res.overwritten).toBe(true);
    expect(res.presets.length).toBe(1);
    expect(res.presets[0].config.blue.teamSize).toBe(12);

    // Rename validations & update
    const pA = upsertPreset([], 'Alpha', cfg).presets;
    const pAB = upsertPreset(pA, 'Beta', cfg).presets;
    const alphaId = pAB.find((p) => p.name === 'Alpha')!.id;
    expect(renamePresetById(pAB, alphaId, '   ')).toEqual({ ok: false, error: 'emptyName' });
    expect(renamePresetById(pAB, alphaId, 'Beta')).toEqual({ ok: false, error: 'duplicateName' });
    expect(renamePresetById(pAB, 'missing', 'Gamma')).toEqual({ ok: false, error: 'notFound' });
    const renamed = renamePresetById(pAB, alphaId, '  Alpha Pro  ');
    expect(renamed.ok).toBe(true);
    if (renamed.ok) {
      expect(renamed.preset.name).toBe('Alpha Pro');
      expect(renamed.presets.find((p) => p.id === alphaId)?.name).toBe('Alpha Pro');
    }

    // Delete by ID
    const afterDelete = deletePresetById(res.presets, res.preset.id);
    expect(afterDelete).toEqual([]);
  });

  it('exports and re-imports wrapped preset JSON, raw config JSON, and rejects invalid input', () => {
    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = false;
    cfg.blue.teamSize = 4;
    cfg.blue.strategyCards = [
      { id: 'c1', strategy: 'DS41F1214', count: 99, loadout: '10xARM1D', locked: true },
    ];
    cfg.red.teamSize = 6;
    cfg.red.name = 'Red Hawks';

    const exported = serializePresetExport('My Duel: 4v6', cfg);
    expect(buildPresetFilename('My Duel: 4v6')).toBe('My-Duel_-4v6.json');

    const imported = parseImportedPresetJson(exported, 'fallback.json');
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.name).toBe('My Duel: 4v6');
      // Non-spectator Blue reserves 1 player slot -> max AI card count trimmed to 3
      expect(imported.config.blue.strategyCards?.[0].count).toBe(3);
      expect(imported.config.red.name).toBe('Red Hawks');
      expect(imported.config.red.teamSize).toBe(6);
    }

    // Raw config JSON with legacy strategyCounts converts cleanly into cards
    const rawLegacy = JSON.stringify({
      spectatorMode: true,
      blue: {
        name: 'ALPHA',
        teamSize: 8,
        strategyCounts: { MAX: 4, FLANKER: 4 },
        spawnAlt: 5000,
        spawnDistKm: 30,
      },
      red: {
        name: 'BETA',
        teamSize: 8,
        strategyCounts: {},
        spawnAlt: 6000,
        spawnDistKm: 30,
      },
    });
    const legacyRes = parseImportedPresetJson(rawLegacy, 'legacy-duel.json');
    expect(legacyRes.ok).toBe(true);
    if (legacyRes.ok) {
      expect(legacyRes.name).toBe('legacy-duel');
      expect(legacyRes.config.blue.strategyCards?.length).toBe(2);
      expect(legacyRes.config.blue.strategyCounts.MAX).toBe(4);
      expect(legacyRes.config.blue.strategyCounts.FLANKER).toBe(4);
    }

    // Invalid inputs rejected cleanly
    expect(parseImportedPresetJson('{broken', 'x.json')).toEqual({ ok: false, error: 'invalidJson' });
    expect(parseImportedPresetJson('{"hello":"world"}', 'x.json')).toEqual({
      ok: false,
      error: 'invalidFormat',
    });

    // Unique name deduplication
    const p1 = upsertPreset([], 'Demo', cfg).presets;
    expect(makeUniquePresetName(p1, 'Demo')).toBe('Demo (2)');
    expect(makeUniquePresetName(p1, 'Other')).toBe('Other');
  });

  it('exports and re-imports game settings JSON with sanitization and validation', () => {
    const settings = createDefaultSettings();
    settings.language = 'en';
    settings.playerCallsign = 'Viper';
    settings.ecoMode = true;
    settings.fpsCap = 30;
    settings.mouseSensitivity = 1.6;
    settings.audioVolume = 0.25;
    settings.radarMode = 'PPI';
    settings.playerLoadout = '8xARM1D_2xIRS1M';

    const exported = serializeSettingsExport(settings);
    const parsed = parseImportedSettingsJson(exported);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.settings.language).toBe('en');
      expect(parsed.settings.playerCallsign).toBe('Viper');
      expect(parsed.settings.ecoMode).toBe(true);
      expect(parsed.settings.fpsCap).toBe(30);
      expect(parsed.settings.mouseSensitivity).toBeCloseTo(1.6, 4);
      expect(parsed.settings.audioVolume).toBeCloseTo(0.25, 4);
      expect(parsed.settings.radarMode).toBe('PPI');
      expect(parsed.settings.playerLoadout).toBe('8xARM1D_2xIRS1M');
    }

    // Raw settings JSON with out-of-range values clamps safely
    const rawRes = parseImportedSettingsJson('{"mouseSensitivity": 99, "audioVolume": -5}');
    expect(rawRes.ok).toBe(true);
    if (rawRes.ok) {
      expect(rawRes.settings.mouseSensitivity).toBe(2.5);
      expect(rawRes.settings.audioVolume).toBe(0);
    }

    // Invalid inputs rejected cleanly
    expect(parseImportedSettingsJson('{bad',)).toEqual({ ok: false, error: 'invalidJson' });
    expect(parseImportedSettingsJson('{"unrelated": 123}')).toEqual({
      ok: false,
      error: 'invalidFormat',
    });
  });
});
