import { afterEach, describe, expect, it } from 'vitest';
import defaultNpcNamesJson from '../default_modules/13-npc-names-default/callsigns.json';
import {
  getCallsignPool,
  pickUniqueCallsigns,
  setCallsignPool,
  setGuaranteedCallsignPool,
  syncCallsignPoolFromMods,
} from '../src/core/names';
import type { GameModule } from '../src/mods/types';
import { getTerrainHeight } from '../src/core/math';
import { SIM_DT } from '../src/core/constants';
import {
  sanitizeAircraftType,
  sanitizeAiStrategyOrder,
} from '../src/core/settingsStorage';
import {
  getAircraftLabel,
  getStrategyLabel,
  getStrategyShortLabel,
  setLanguage,
  t,
} from '../src/i18n';
import {
  getActiveAiLogoTexture,
  getActiveAiStrategies,
  getActiveArm1dConfig,
  getActiveAircraftConfig,
  getActiveAircraftModel,
  getActiveLocales,
  getActiveMapId,
  getActiveMapModule,
  getActiveMissileModel,
  getActiveNpcCallsigns,
  getActiveIrs1mConfig,
  getActiveReplayContribution,
  getActiveSamMissileConfig,
  getActiveSamTurretConfig,
  getActiveSamTurretModel,
  getActiveWikiContribution,
  getAircraftConfigById,
  getAircraftModelById,
  getAllAiStrategyIds,
  getAllAircraftEntries,
  getAllMapModules,
  getDefaultAircraftForStrategy,
  isRegisteredAiStrategy,
  isRegisteredAircraftType,
  modRegistry,
  setActiveMapId,
} from '../src/mods/registry';
import {
  decodeReplayPayload,
  encodeReplayPayload,
} from '../default_modules/16-battle-replay/codec';
import { REPLAY_FORMAT_VERSION } from '../default_modules/16-battle-replay/types';
import { createDefaultCustomMatchConfig, SimulationWorld } from '../src/sim/world';
import {
  buildWikiSections,
  getWikiAiCards,
  getWikiUiStrings,
} from '../default_modules/15-game-wiki/wikiContent';

const TEST_EXT_NAMES_ID = 'ext.test-npc-names';
const TEST_EXT_CALLSIGNS = ['Viper', 'Phoenix', 'Falcon', 'Mirage'];
const TEST_EXT_GUARANTEED = ['Viper'];
const TEST_EXT_NAMES_MOD: GameModule = {
  manifest: {
    id: TEST_EXT_NAMES_ID,
    number: 'ExtTest',
    name: { zh: '测试扩展呼号包', en: 'Test External Callsign Pack' },
    description: { zh: '单元测试用外部呼号包', en: 'External callsign pack fixture for tests' },
    version: '1.0.0',
    category: 'names',
    order: 101,
    defaultEnabled: false,
    supportsNpcNameMode: true,
    defaultNpcNameMode: 'coexist',
  },
  npcNames: {
    callsigns: TEST_EXT_CALLSIGNS,
    guaranteedCallsigns: TEST_EXT_GUARANTEED,
    defaultMode: 'coexist',
  },
};

describe('Modular Architecture (20 Default Modules + External Module Protocol)', () => {
  afterEach(() => {
    modRegistry.unregisterRuntimeMod(TEST_EXT_NAMES_ID);
    modRegistry.resetToDefaults(false);
    syncCallsignPoolFromMods();
  });

  it('auto-discovers all 20 default modules and supports registering external modules', () => {
    const defaults = modRegistry.getModsBySource('default');

    expect(defaults.length).toBe(20);
    expect(defaults.map((m) => m.module.manifest.number)).toEqual([
      '01',
      '02',
      '03',
      '04',
      '05',
      '06',
      '07',
      '08',
      '09',
      '10',
      '11',
      '12',
      '13',
      '14',
      '15',
      '16',
      '17',
      '18',
      '19',
      '20',
    ]);

    expect(modRegistry.registerRuntimeMod(TEST_EXT_NAMES_MOD, 'external', 'test-ext-npc-names')).toBe(true);
    const ext = modRegistry.getModById(TEST_EXT_NAMES_ID)!;
    expect(ext.source).toBe('external');
    expect(ext.canDisable).toBe(true);
    expect(ext.module.manifest.number).toBe('ExtTest');
  });

  it('prevents disabling default_modules while allowing external_modules to be toggled freely', () => {
    const defaults = modRegistry.getModsBySource('default');
    for (const mod of defaults) {
      expect(mod.canDisable).toBe(false);
      expect(modRegistry.isModEnabled(mod.id)).toBe(true);
      expect(modRegistry.setModEnabled(mod.id, false, false)).toBe(false);
      expect(modRegistry.isModEnabled(mod.id)).toBe(true);
    }

    // External mod starts disabled by default and can be enabled/disabled freely
    modRegistry.registerRuntimeMod(TEST_EXT_NAMES_MOD, 'external', 'test-ext-npc-names');
    expect(modRegistry.isModEnabled(TEST_EXT_NAMES_ID)).toBe(false);
    expect(modRegistry.setModEnabled(TEST_EXT_NAMES_ID, true, false)).toBe(true);
    expect(modRegistry.isModEnabled(TEST_EXT_NAMES_ID)).toBe(true);
    expect(modRegistry.setModEnabled(TEST_EXT_NAMES_ID, false, false)).toBe(true);
    expect(modRegistry.isModEnabled(TEST_EXT_NAMES_ID)).toBe(false);
  });

  it('Mod 13 contains exactly 64 unique non-meme names (2-char CJK or single-word EN/DE/FR given names)', () => {
    const names = defaultNpcNamesJson.callsigns;

    expect(names.length).toBe(64);
    expect(new Set(names).size).toBe(64);

    const twoCharCjk = /^[\u4e00-\u9fff]{2}$/;
    const singleLatinWord = /^[A-Za-z]+$/;

    for (const name of names) {
      expect(twoCharCjk.test(name) || singleLatinWord.test(name)).toBe(true);
    }
  });

  it('External NPC name packs support both Coexist (merge with Mod 13) and Override (replace Mod 13) modes and persist cleanly', () => {
    const cleanCount = defaultNpcNamesJson.callsigns.length;
    const extCount = TEST_EXT_CALLSIGNS.length;

    modRegistry.registerRuntimeMod(TEST_EXT_NAMES_MOD, 'external', 'test-ext-npc-names');

    // Default: external mod disabled -> only Mod 13 (64 clean names)
    expect(getActiveNpcCallsigns().length).toBe(cleanCount);
    expect(getCallsignPool().length).toBe(cleanCount);
    expect(getActiveNpcCallsigns()).toContain(defaultNpcNamesJson.callsigns[0]);
    expect(getActiveNpcCallsigns()).not.toContain(TEST_EXT_CALLSIGNS[0]);

    // Enable external mod in Coexist mode -> merged pool (64 + extCount)
    modRegistry.setModEnabled(TEST_EXT_NAMES_ID, true, false);
    modRegistry.setNpcNamesMode(TEST_EXT_NAMES_ID, 'coexist', false);
    expect(getActiveNpcCallsigns().length).toBe(cleanCount + extCount);
    expect(getCallsignPool().length).toBe(cleanCount + extCount);
    expect(getActiveNpcCallsigns()).toContain(defaultNpcNamesJson.callsigns[0]);
    expect(getActiveNpcCallsigns()).toContain(TEST_EXT_CALLSIGNS[0]);

    // Switch external mod to Override mode -> only external names
    modRegistry.setNpcNamesMode(TEST_EXT_NAMES_ID, 'override', false);
    expect(getActiveNpcCallsigns().length).toBe(extCount);
    expect(getCallsignPool().length).toBe(extCount);
    expect(getActiveNpcCallsigns()).not.toContain(defaultNpcNamesJson.callsigns[0]);
    expect(getActiveNpcCallsigns()).toContain(TEST_EXT_CALLSIGNS[0]);

    // Persistence round-trip
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    modRegistry.savePersistedState(fakeStorage);
    modRegistry.resetToDefaults(false);
    expect(modRegistry.isModEnabled(TEST_EXT_NAMES_ID)).toBe(false);

    modRegistry.loadPersistedState(fakeStorage);
    expect(modRegistry.isModEnabled(TEST_EXT_NAMES_ID)).toBe(true);
    expect(modRegistry.getNpcNamesMode(TEST_EXT_NAMES_ID)).toBe('override');
    expect(getActiveNpcCallsigns().length).toBe(extCount);
  });

  it('guarantees configured required callsigns always appear in sampled rosters', () => {
    // Verify pickUniqueCallsigns always includes guaranteed names without leading *
    setCallsignPool(['Maverick', 'Iceman', 'Goose', 'Alpha', 'Bravo', 'Charlie', 'Delta']);
    setGuaranteedCallsignPool(['Maverick', 'Iceman']);
    for (let i = 0; i < 25; i++) {
      const picked = pickUniqueCallsigns(3);
      expect(picked.length).toBe(3);
      expect(picked).toContain('Maverick');
      expect(picked).toContain('Iceman');
      expect(new Set(picked).size).toBe(3);
      expect(picked.some((n) => n.startsWith('*'))).toBe(false);
    }

    // More guaranteed names than slots -> picks count unique guaranteed names
    const limited = pickUniqueCallsigns(1);
    expect(limited.length).toBe(1);
    expect(['Maverick', 'Iceman']).toContain(limited[0]);
  });

  it('wires all 14 default module contributions cleanly into runtime getters', () => {
    // 01: Map & terrain
    const mapMod = getActiveMapModule();
    expect(mapMod.config.mapHalfSize).toBe(95000);
    expect(getTerrainHeight(0, 58000)).toBe(0);
    expect(getTerrainHeight(-35000, 0)).toBeGreaterThan(100);
    expect(typeof mapMod.buildScene).toBe('function');
    expect(typeof mapMod.bakeTacticalMap).toBe('function');

    // 02: ARM-1D (+ radar seeker)
    const arm = getActiveArm1dConfig();
    expect(arm.pitbullRange).toBe(16000);
    expect(arm.maxG).toBe(40);
    expect(arm.seekerGimbalDeg).toBe(60);

    // 03: Default aircraft (+ AESA radar)
    const jet = getActiveAircraftConfig();
    expect(jet.massEmpty).toBe(21500);
    expect(jet.maxGStructural).toBe(11.5);
    expect(jet.radar.maxRange).toBe(85000);
    expect(jet.radar.halfAzDeg).toBe(75);

    // 04: Missile 3D model
    const mslModel = getActiveMissileModel();
    expect(mslModel.getBodyColor('ARM1D', 0)).toBe('#3333ff');
    expect(mslModel.getBodyColor('SAM', 1)).toBe('#fde047');

    // 05: Default aircraft 3D model (excluding LOD)
    const jetModel = getActiveAircraftModel();
    expect(typeof jetModel.createSharedMaterials).toBe('function');
    expect(typeof jetModel.createDetailModel).toBe('function');

    // 06: SAM missile config
    const samMsl = getActiveSamMissileConfig();
    expect(samMsl.maxG).toBe(55);
    expect(samMsl.thrust).toBe(42000);

    // 07: SAM turret 3D model
    const samModel = getActiveSamTurretModel();
    expect(samModel.yOffset).toBe(4);
    expect(samModel.getTeamColor(0)).toBe('#3333ff');

    // 08: SAM turret (+ radar) config
    const samTurret = getActiveSamTurretConfig();
    expect(samTurret.perAirfield).toBe(3);
    expect(samTurret.radarRange).toBe(12000);
    expect(samTurret.fireRange).toBe(8000);

    // 09, 10, 11: MAX, Gemini-Neon (+ F2), DeepSeek dual AI strategies & logo factories
    const strats = getActiveAiStrategies();
    expect(strats.has('MAX')).toBe(true);
    expect(strats.has('GEMINI_NEON')).toBe(true);
    expect(strats.has('GEMINI_NEON_F2')).toBe(true);
    expect(strats.get('GEMINI_NEON_F2')?.defaultAircraft).toBe('FIGHTER_2');
    expect(strats.get('GEMINI_NEON_F2')?.supportsMixedLoadout).toBe(true);
    expect(strats.has('DS41F1214')).toBe(true);
    expect(strats.has('DS41F1214_V3')).toBe(true);
    expect(strats.get('DS41F1214_V3')?.inRandomPool).toBe(false);
    expect(typeof getActiveAiLogoTexture('MAX')).toBe('function');
    expect(typeof getActiveAiLogoTexture('GEMINI')).toBe('function');
    expect(typeof getActiveAiLogoTexture('DEEPSEEK')).toBe('function');

    // 12: i18n zh/en packs
    const locales = getActiveLocales();
    expect(locales.zh).toBeDefined();
    expect(locales.en).toBeDefined();
    setLanguage('zh');
    expect(t('start.btnMods')).toContain('模组');
    setLanguage('en');
    expect(t('start.btnMods')).toContain('Mods');
    setLanguage('zh');

    // 14: IRS-1M (+ IRCCM seeker)
    const irs = getActiveIrs1mConfig();
    expect(irs.maxG).toBe(50);
    expect(irs.seekerGimbalDeg).toBe(75);
    expect(irs.irccmFovDeg).toBe(1.15);
    expect(irs.lockRangeRear).toBe(12000);

    // 15: Game Wiki default module
    const wikiMod = getActiveWikiContribution();
    expect(wikiMod).toBeDefined();
    expect(wikiMod?.startButtonLabelKey).toBe('wiki.startBtn');
    expect(typeof wikiMod?.mount).toBe('function');

    setLanguage('zh');
    expect(t('start.title')).toBe('澡盆空战模拟器');
    expect(t('pageTitle')).toContain('澡盆空战模拟器');
    expect(t('start.btnAiGuide')).toContain('Wiki');
    expect(t('mods.categories.wiki')).toBe('游戏百科');
    expect(t('weapons.arm1d')).toBe('主动-1D');
    expect(t('weapons.irs1m')).toBe('红外-1M');
    const zhSections = buildWikiSections('zh');
    expect(zhSections.length).toBe(10);
    expect(getWikiUiStrings('zh').badge).toContain('MOD 15');
    const aiCards = getWikiAiCards();
    expect(aiCards.map((c) => c.id)).toEqual([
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
    ]);
    expect(aiCards.filter((c) => c.inRandomPool).length).toBe(10);
    expect(aiCards.find((c) => c.id === 'TARGET_DRONE')?.inRandomPool).toBe(false);
    expect(aiCards.find((c) => c.id === 'MISSILE_INTERCEPTOR')?.scansMissiles).toBe(true);
    expect(aiCards.find((c) => c.id === 'BVR_SNIPER')?.initialVolley).toBe(2);
    expect(aiCards.find((c) => c.id === 'FLANKER')?.initialVolley).toBe(1);
    expect(zhSections.find((s) => s.id === 'ai-profiles')?.title).toContain('12');

    // 19 & 20: Fighter 2 aircraft config + low-poly single-engine 3D model
    const aircraftEntries = getAllAircraftEntries();
    expect(aircraftEntries.map((a) => a.id)).toEqual(['FIGHTER_1', 'FIGHTER_2']);
    const f1 = getAircraftConfigById('FIGHTER_1');
    const f2 = getAircraftConfigById('FIGHTER_2');
    expect(f2.missileCapacity).toBe(8);
    expect(f2.massEmpty).toBeCloseTo(f1.massEmpty * 0.9, 5);
    expect(f2.cd0Subsonic).toBeCloseTo(f1.cd0Subsonic * 0.9, 6);
    expect(f2.cd0TransonicPeak).toBeCloseTo(f1.cd0TransonicPeak * 0.9, 6);
    expect(f2.cd0Supersonic).toBeCloseTo(f1.cd0Supersonic * 0.9, 6);
    expect(f2.inducedK).toBeCloseTo(f1.inducedK * 0.9, 6);
    expect(f2.clMax).toBeCloseTo(f1.clMax * 0.9, 6);
    expect(f2.turnRateMult).toBeCloseTo(0.85, 6);
    expect(f2.rollRateDeg).toBeCloseTo(f1.rollRateDeg * 0.85, 5);
    expect(f2.radar.type).toBe('MECHANICAL');
    expect(f2.radar.maxRange).toBe(f1.radar.maxRange);
    expect(f2.radar.halfAzDeg).toBe(25);
    expect(f2.radar.halfElDeg).toBe(5);
    expect(f2.radar.updateInterval).toBeCloseTo(0.75, 6);
    const f2Model = getAircraftModelById('FIGHTER_2');
    expect(f2Model).not.toBe(getAircraftModelById('FIGHTER_1'));
    expect(typeof f2Model.createSharedMaterials).toBe('function');
    expect(typeof f2Model.createDetailModel).toBe('function');

    setLanguage('en');
    expect(t('start.title')).toBe('Bathtub BVR Simulator');
    expect(t('pageTitle')).toContain('Bathtub BVR Simulator');
    expect(t('start.btnAiGuide')).toContain('Wiki');
    expect(t('mods.categories.wiki')).toBe('Game Wiki');
    expect(t('mods.categories.replay')).toBe('Replay');
    expect(t('weapons.arm1d')).toBe('ARM-1D');
    expect(t('weapons.irs1m')).toBe('IRS-1M');
    const enSections = buildWikiSections('en');
    expect(enSections.length).toBe(10);

    // 16: Battle Recording & Replay default module
    const replayMod = getActiveReplayContribution();
    expect(replayMod).toBeDefined();
    expect(typeof replayMod?.mount).toBe('function');

    setLanguage('zh');
    expect(t('mods.categories.replay')).toBe('录制回放');
    expect(t('replay.btnHistory')).toBe('历史记录');
    expect(t('replay.chkRecord')).toBe('录制战斗');
  });

  it('registers new Mountain Ridge (>=2500m) and Desert Oasis maps with randomized offset/rotated airfields', () => {
    const maps = getAllMapModules();
    expect(maps.map((m) => m.id)).toEqual([
      'default.map-tactical',
      'default.map-mountain-ridge',
      'default.map-desert-oasis',
    ]);

    // 17: Transverse Ridge >= 2500m across middle + offset/rotated airfields
    expect(setActiveMapId('default.map-mountain-ridge')).toBe(true);
    expect(getActiveMapId()).toBe('default.map-mountain-ridge');
    const ridgeMap = getActiveMapModule();
    ridgeMap.configureLayout?.(12345);
    const ridgeAirfieldsA = ridgeMap.getAirfieldLayout!(12345);
    const ridgeAirfieldsB = ridgeMap.getAirfieldLayout!(67890);
    expect(ridgeAirfieldsA.length).toBe(4);
    expect(ridgeAirfieldsA[0].x).not.toBe(ridgeAirfieldsB[0].x);
    expect(ridgeAirfieldsA[0].runwayHeading).not.toBe(ridgeAirfieldsB[0].runwayHeading);
    for (const af of ridgeAirfieldsA) {
      expect(ridgeMap.getTerrainHeight(af.x, af.z)).toBe(0);
    }
    let ridgeMaxH = 0;
    for (let x = -60000; x <= 60000; x += 4000) {
      for (let z = -12000; z <= 12000; z += 2000) {
        ridgeMaxH = Math.max(ridgeMaxH, ridgeMap.getTerrainHeight(x, z));
      }
    }
    expect(ridgeMaxH).toBeGreaterThanOrEqual(2500);

    // 18: Desert Oasis central lake basin + offset/rotated airfields
    expect(setActiveMapId('default.map-desert-oasis')).toBe(true);
    const oasisMap = getActiveMapModule();
    oasisMap.configureLayout?.(24680);
    const oasisAirfieldsA = oasisMap.getAirfieldLayout!(24680);
    const oasisAirfieldsB = oasisMap.getAirfieldLayout!(13579);
    expect(oasisAirfieldsA[0].x).not.toBe(oasisAirfieldsB[0].x);
    expect(oasisAirfieldsA[0].runwayHeading).not.toBe(oasisAirfieldsB[0].runwayHeading);
    expect(oasisMap.getTerrainHeight(0, 0)).toBe(0); // Central oasis lake basin
    for (const af of oasisAirfieldsA) {
      expect(oasisMap.getTerrainHeight(af.x, af.z)).toBe(0);
    }
    // Outside the central lake, desert dunes have gentle positive elevation
    expect(oasisMap.getTerrainHeight(22000, 12000)).toBeGreaterThan(20);
  });

  it('allows self-contained external mods to register brand-new aircraft & AI strategy IDs without editing core files', () => {
    const baseCfg = getAircraftConfigById('FIGHTER_1');
    let customAiStepped = false;
    const modId = 'ext.test-dynamic-pack';

    modRegistry.registerRuntimeMod({
      manifest: {
        id: modId,
        number: 'ExtTest',
        name: { zh: '测试扩展包', en: 'Test Dynamic Pack' },
        description: { zh: '新增战机三与自定义 AI', en: 'Adds Fighter 3 & custom AI' },
        version: '1.0.0',
        category: 'mixed',
        order: 200,
        defaultEnabled: true,
      },
      aircraftVariant: {
        id: 'FIGHTER_3',
        name: { zh: '战机三·重截', en: 'Fighter 3 Heavy' },
        config: {
          ...baseCfg,
          missileCapacity: 12,
          massEmpty: 25000,
        },
      },
      aiStrategies: [
        {
          id: 'EXT_ACE_TEST',
          order: 200,
          inRandomPool: true,
          scansMissiles: true,
          initialVolley: 2,
          defaultAircraft: 'FIGHTER_3',
          logoBrand: 'EXT_ACE',
          badgeClass: 'sb-ai-neon',
          label: { zh: '测试王牌 AI', en: 'Test Ace AI' },
          shortLabel: { zh: '测试王牌', en: 'TestAce' },
          badgeText: { zh: '外部扩展', en: 'External' },
          description: { zh: '动态外部 AI 描述', en: 'Dynamic external AI desc' },
          step: (ctx) => {
            customAiStepped = true;
            ctx.ac.throttle = 1.0;
          },
        },
      ],
    });

    try {
      // Dynamic discovery & sanitization
      expect(isRegisteredAircraftType('FIGHTER_3')).toBe(true);
      expect(isRegisteredAiStrategy('EXT_ACE_TEST')).toBe(true);
      expect(sanitizeAircraftType('FIGHTER_3')).toBe('FIGHTER_3');
      expect(getDefaultAircraftForStrategy('EXT_ACE_TEST')).toBe('FIGHTER_3');
      expect(getAllAiStrategyIds()).toContain('EXT_ACE_TEST');
      expect(sanitizeAiStrategyOrder(['EXT_ACE_TEST'])[0]).toBe('EXT_ACE_TEST');

      // Labels & Wiki automatic fallback without editing default i18n
      setLanguage('zh');
      expect(getAircraftLabel('FIGHTER_3')).toBe('战机三·重截');
      expect(getStrategyLabel('EXT_ACE_TEST')).toBe('测试王牌 AI');
      expect(getStrategyShortLabel('EXT_ACE_TEST')).toBe('测试王牌');
      const wikiCard = getWikiAiCards().find((c) => c.id === 'EXT_ACE_TEST');
      expect(wikiCard?.title).toBe('测试王牌 AI');
      expect(wikiCard?.badge).toBe('外部扩展');
      expect(wikiCard?.descHtml).toBe('动态外部 AI 描述');

      // SimulationWorld spawns custom aircraft (12 missiles) & runs custom AI step
      const world = new SimulationWorld();
      const cfg = createDefaultCustomMatchConfig();
      cfg.spectatorMode = true;
      cfg.blue.teamSize = 1;
      cfg.red.teamSize = 1;
      cfg.blue.strategyCards = [
        { id: 'c1', strategy: 'EXT_ACE_TEST', count: 1, loadout: 'AUTO', locked: true },
      ];
      cfg.red.strategyCards = [
        { id: 'c2', strategy: 'TARGET_DRONE', count: 1, loadout: 'AUTO', locked: true },
      ];
      world.resetMatch(1, cfg, 7);
      const blueJet = world.aircraft[0];
      expect(blueJet.strategy).toBe('EXT_ACE_TEST');
      expect(blueJet.aircraftType).toBe('FIGHTER_3');
      expect(blueJet.missilesLeft).toBe(12);
      for (let i = 0; i < 6; i++) world.step(SIM_DT);
      expect(customAiStepped).toBe(true);

      // Replay v4 codec round-trips custom aircraftType & strategy IDs losslessly
      const encoded = encodeReplayPayload({
        header: {
          version: REPLAY_FORMAT_VERSION,
          startedAtMs: 1700000000000,
          durationMs: 1000,
          result: 'DRAW',
          spectatorMode: true,
          teamNames: ['BLUE', 'RED'],
          teamSizes: [1, 1],
          mapId: 'default.map-tactical',
          mapSeed: 7,
        },
        aircraftTracks: [
          {
            meta: {
              id: 0,
              team: 0,
              tailNumber: '01',
              callsign: 'ACE-1',
              isPlayer: false,
              aircraftType: 'FIGHTER_3',
              strategy: 'EXT_ACE_TEST',
              maxArm1d: 12,
              maxIrs1m: 0,
            },
            samples: [],
          },
        ],
        missileTracks: [],
        explosions: [],
        killFeed: [],
        chaffEvents: [],
        deathMarkers: [],
      });
      const decoded = decodeReplayPayload(encoded, REPLAY_FORMAT_VERSION);
      expect(decoded.aircraftTracks[0].meta.aircraftType).toBe('FIGHTER_3');
      expect(decoded.aircraftTracks[0].meta.strategy).toBe('EXT_ACE_TEST');

      // Disabling the external mod cleanly removes its IDs and falls back safely
      modRegistry.setModEnabled(modId, false, false);
      expect(isRegisteredAircraftType('FIGHTER_3')).toBe(false);
      expect(isRegisteredAiStrategy('EXT_ACE_TEST')).toBe(false);
      expect(sanitizeAircraftType('FIGHTER_3')).toBe('FIGHTER_1');
      expect(sanitizeAiStrategyOrder(['EXT_ACE_TEST'])).not.toContain('EXT_ACE_TEST');
    } finally {
      modRegistry.unregisterRuntimeMod(modId);
    }
  });
});
