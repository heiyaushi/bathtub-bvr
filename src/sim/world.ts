import {
  CHAFF_POOL_SIZE,
  MISSILE_POOL_SIZE,
  SIM_DT,
  SPAWN_ALT_BASE,
  SPAWN_X_SPREAD,
  SPAWN_Z_OFFSET,
  TEAM_SIZE,
} from '../core/constants';
import {
  clamp,
  copyVec3,
  forwardFromAngles,
  getTerrainHeight,
  vec3,
  wrapAngle,
} from '../core/math';
import { formatTailNumber, pickUniqueCallsigns } from '../core/names';
import {
  createDefaultSettings,
  DEFAULT_TEAM_NAMES,
  sanitizeAircraftType,
  sanitizeAiStrategyOrder,
  sanitizePlayerCallsign,
  sanitizeTeamName,
} from '../core/settingsStorage';
import type {
  Aircraft,
  AircraftType,
  Airfield,
  AIStrategy,
  ChaffCloud,
  CustomMatchConfig,
  CustomStrategyCard,
  CustomTeamConfig,
  CustomTeamSize,
  CustomWeaponLoadout,
  ExplosionEvent,
  GameSettings,
  KillFeedEntry,
  Missile,
  SamTurret,
  Team,
  Vec3,
} from '../core/types';
import {
  getActiveAiStrategies,
  getActiveAircraftConfig,
  getAircraftConfigById,
  getAllAiStrategyIds,
  getDefaultAircraftForStrategy,
  getActiveMapId,
  getActiveMapModule,
  getActiveSamTurretConfig,
  getRandomPoolAiStrategies,
  isRegisteredAiStrategy,
} from '../mods/registry';
import { AI_STRATEGY_ORDER, updateAI } from './ai';
import { machToTas, tasToIasKmh } from './atmosphere';
import { type DamageContext, destroyAircraft, spawnExplosion } from './damage';
import { stepAircraftFlight } from './flightPhysics';
import { initArm1dLaunch, initIRS1MLaunch, stepAllMissiles } from './missilePhysics';
import { updateRadarsAndRWR } from './radar';
import { initSamMissile, updateSamTurrets } from './samSystem';

// Legacy DS41 v3 and Target Drone are selectable in custom match cards,
// but excluded from normal random pools.
export const RANDOM_STRATEGIES: AIStrategy[] = AI_STRATEGY_ORDER.filter(
  (s) => s !== 'DS41F1214_V3' && s !== 'TARGET_DRONE'
);

interface TeamSlotSpec {
  strategy: AIStrategy;
  aircraft?: AircraftType;
  loadout: CustomWeaponLoadout;
}

function sanitizeWeaponLoadout(raw: unknown): CustomWeaponLoadout {
  if (raw === '10xARM1D' || raw === '8xARM1D_2xIRS1M' || raw === 'AUTO') {
    return raw;
  }
  return 'AUTO';
}

function cloneStrategyCards(raw: unknown): CustomStrategyCard[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CustomStrategyCard[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Partial<CustomStrategyCard> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const strat: AIStrategy = isRegisteredAiStrategy(item.strategy) ? item.strategy : 'MAX';
    const rawCount = Number(item.count);
    const count = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
    const id =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id
        : `card-${i}-${strat}`;
    out.push({
      id,
      strategy: strat,
      count,
      ...(item.aircraft ? { aircraft: sanitizeAircraftType(item.aircraft) } : {}),
      loadout: sanitizeWeaponLoadout(item.loadout),
      locked: Boolean(item.locked),
    });
  }
  return out;
}

export function createEmptyStrategyCounts(): Record<AIStrategy, number> {
  const counts = {} as Record<AIStrategy, number>;
  const allIds = getAllAiStrategyIds();
  for (let i = 0; i < allIds.length; i++) {
    counts[allIds[i]] = 0;
  }
  return counts;
}

export const DEFAULT_SPAWN_WIDTH_KM = (SPAWN_X_SPREAD * 2) / 1000; // 17 km total width

export function createDefaultCustomMatchConfig(): CustomMatchConfig {
  const mkTeam = (name: string): CustomTeamConfig => ({
    name,
    teamSize: 16,
    strategyCounts: createEmptyStrategyCounts(),
    strategyCards: [],
    spawnAlt: SPAWN_ALT_BASE,
    spawnDistKm: SPAWN_Z_OFFSET / 1000,
    spawnWidthKm: DEFAULT_SPAWN_WIDTH_KM,
    spawnOffsetXKm: 0,
    spawnRotationDeg: 0,
  });
  return {
    blue: mkTeam(DEFAULT_TEAM_NAMES[0]),
    red: mkTeam(DEFAULT_TEAM_NAMES[1]),
    spectatorMode: false,
    mapId: 'RANDOM',
  };
}

export function sanitizeCustomTeamSize(raw: unknown, fallback: CustomTeamSize = 16): CustomTeamSize {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n), 1, 32);
}

function cloneCustomMatchConfig(cfg: CustomMatchConfig): CustomMatchConfig {
  const cloneTeam = (t: CustomTeamConfig, fallbackName: string): CustomTeamConfig => {
    const rawWidth = Number(t.spawnWidthKm);
    const rawOffsetX = Number(t.spawnOffsetXKm);
    const rawRotDeg = Number(t.spawnRotationDeg);
    const clonedCards = cloneStrategyCards(t.strategyCards);
    const clonedCounts = createEmptyStrategyCounts();
    const allIds = getAllAiStrategyIds();
    for (let i = 0; i < allIds.length; i++) {
      const id = allIds[i];
      clonedCounts[id] = Math.max(0, Math.floor(t.strategyCounts[id] || 0));
    }
    return {
      name: sanitizeTeamName(t.name, fallbackName),
      teamSize: sanitizeCustomTeamSize(t.teamSize, 16),
      strategyCounts: clonedCounts,
      ...(clonedCards !== undefined ? { strategyCards: clonedCards } : {}),
      spawnAlt: clamp(Number(t.spawnAlt) || SPAWN_ALT_BASE, 1200, 12000),
      spawnDistKm: clamp(Number(t.spawnDistKm) || SPAWN_Z_OFFSET / 1000, 10, 52),
      spawnWidthKm: Number.isFinite(rawWidth) ? clamp(rawWidth, 2, 60) : DEFAULT_SPAWN_WIDTH_KM,
      spawnOffsetXKm: Number.isFinite(rawOffsetX) ? clamp(rawOffsetX, -40, 40) : 0,
      spawnRotationDeg: Number.isFinite(rawRotDeg) ? clamp(rawRotDeg, -180, 180) : 0,
    };
  };
  return {
    blue: cloneTeam(cfg.blue, DEFAULT_TEAM_NAMES[0]),
    red: cloneTeam(cfg.red, DEFAULT_TEAM_NAMES[1]),
    spectatorMode: Boolean(cfg.spectatorMode),
    mapId: typeof cfg.mapId === 'string' && cfg.mapId.trim().length > 0 ? cfg.mapId.trim() : 'RANDOM',
  };
}

function teamHasLegacyCounts(cfg: CustomTeamConfig): boolean {
  const allIds = getAllAiStrategyIds();
  for (let i = 0; i < allIds.length; i++) {
    if ((cfg.strategyCounts[allIds[i]] || 0) > 0) return true;
  }
  return false;
}

function buildTeamSlots(
  cfg: CustomTeamConfig,
  slotCount: number,
  useCards: boolean
): TeamSlotSpec[] {
  const list: TeamSlotSpec[] = [];
  const allRandom = getRandomPoolAiStrategies();
  let randomPool: readonly AIStrategy[] = allRandom.length > 0 ? allRandom : RANDOM_STRATEGIES;

  if (useCards && cfg.strategyCards) {
    const lockedSet = new Set<AIStrategy>();
    for (let i = 0; i < cfg.strategyCards.length; i++) {
      const card = cfg.strategyCards[i];
      if (card.locked) lockedSet.add(card.strategy);
      const count = Math.max(0, Math.floor(card.count || 0));
      for (let k = 0; k < count && list.length < slotCount; k++) {
        list.push({
          strategy: card.strategy,
          ...(card.aircraft ? { aircraft: card.aircraft } : {}),
          loadout: card.loadout,
        });
      }
    }
    if (lockedSet.size > 0) {
      const filtered = randomPool.filter((s) => !lockedSet.has(s));
      if (filtered.length > 0) {
        randomPool = filtered;
      }
    }
  } else {
    const allIds = getAllAiStrategyIds();
    for (let i = 0; i < allIds.length; i++) {
      const s = allIds[i];
      const count = Math.max(0, Math.floor(cfg.strategyCounts[s] || 0));
      for (let k = 0; k < count && list.length < slotCount; k++) {
        list.push({ strategy: s, loadout: 'AUTO' });
      }
    }
  }

  while (list.length < slotCount) {
    list.push({
      strategy: randomPool[Math.floor(Math.random() * randomPool.length)],
      loadout: 'AUTO',
    });
  }
  // Fisher-Yates shuffle so assigned strategies spread evenly across echelon slots
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = list[i];
    list[i] = list[j];
    list[j] = tmp;
  }
  return list;
}

export interface WorldCallbacks {
  onMissileFired?: (msl: Missile, shooter: Aircraft | null) => void;
  onMissileEnded?: (
    msl: Missile,
    pos: Vec3,
    exploded: boolean,
    scale: number,
    isKill: boolean
  ) => void;
  onExplosion?: (pos: Vec3, isKill: boolean, scale?: number) => void;
  onChaffDispensed?: (ac: Aircraft) => void;
  onPlayerHit?: (airframeDmg: number, engineDmg: number) => void;
  onAircraftDamaged?: (
    victim: Aircraft,
    shooterId: number,
    weaponName: string,
    airframeDmg: number,
    engineDmg: number,
    killed: boolean,
    pos: Vec3
  ) => void;
  onAircraftHit?: (
    shooter: Aircraft,
    victim: Aircraft,
    weaponName: string,
    airframeDmg: number,
    engineDmg: number,
    points: number
  ) => void;
  onAircraftKilled?: (killer: Aircraft | null, victim: Aircraft, weaponName: string) => void;
  onMissileIntercepted?: (shooter: Aircraft, victimTeam: Team) => void;
  onAircraftRespawn?: (ac: Aircraft) => void;
  onAirfieldStopped?: (ac: Aircraft) => void;
}

export class SimulationWorld {
  public aircraft: Aircraft[] = [];
  public missiles: Missile[] = [];
  public chaffPool: ChaffCloud[] = [];
  public samTurrets: SamTurret[] = [];
  public airfields: [Airfield, Airfield];         // Rear main airfields (±58 km, 3 SAMs each)
  public forwardAirfields: [Airfield, Airfield];  // Forward airfields (±29 km, NO SAM protection)
  public explosions: ExplosionEvent[] = [];
  public killFeed: KillFeedEntry[] = [];

  public activeMapId = getActiveMapId();
  public mapSeed = 0;
  public simTime = 0;
  public tickIndex = 0;
  public teamSize: CustomTeamSize = 16;
  public customConfig: CustomMatchConfig | null = null;
  public spectatorMode = false;
  public spectateTeam: Team = 0;
  public teamNames: [string, string] = [DEFAULT_TEAM_NAMES[0], DEFAULT_TEAM_NAMES[1]];
  public playerId = 0;
  public spectateId = 0;
  public playerAiControl = false;
  public playerAiWarmupTimer = 0; // 1.5s staging delay after switching AI strategy before engaging
  public winner: Team | null = null;
  public lastStepMs = 0;

  public settings: GameSettings = createDefaultSettings();

  public callbacks: WorldCallbacks = {};
  private chaffCursor = 0;
  private missileCursor = 0;

  constructor() {
    const mapCfg = getActiveMapModule().config;
    this.airfields = [
      {
        team: 0,
        kind: 'MAIN',
        label: '后方主机场 (SAM防空)',
        hasSam: true,
        center: vec3(0, 0, mapCfg.airfieldZOffset),
        runwayHeading: Math.PI, // Lands heading South (+Z) into Blue rear
        approachDirZ: -1,       // Approached from North (-Z)
      },
      {
        team: 1,
        kind: 'MAIN',
        label: '后方主机场 (SAM防空)',
        hasSam: true,
        center: vec3(0, 0, -mapCfg.airfieldZOffset),
        runwayHeading: 0,       // Lands heading North (-Z) into Red rear
        approachDirZ: 1,        // Approached from South (+Z)
      },
    ];

    this.forwardAirfields = [
      {
        team: 0,
        kind: 'FORWARD',
        label: '前线机场 (无防空)',
        hasSam: false,
        center: vec3(0, 0, mapCfg.forwardAirfieldZOffset),
        runwayHeading: Math.PI,
        approachDirZ: -1,
      },
      {
        team: 1,
        kind: 'FORWARD',
        label: '前线机场 (无防空)',
        hasSam: false,
        center: vec3(0, 0, -mapCfg.forwardAirfieldZOffset),
        runwayHeading: 0,
        approachDirZ: 1,
      },
    ];

    this.initPools();
    this.resetMatch();
  }

  private initPools(): void {
    this.missiles = [];
    for (let i = 0; i < MISSILE_POOL_SIZE; i++) {
      this.missiles.push({
        id: i,
        active: false,
        kind: 'ARM1D',
        team: 0,
        shooterId: -1,
        targetId: -1,
        targetIsMissile: false,
        pos: vec3(),
        prevPos: vec3(),
        vel: vec3(),
        speed: 0,
        age: 0,
        mass: 161,
        motorBurning: false,
        guidance: 'DATALINK',
        lastKnownPos: vec3(),
        lastKnownVel: vec3(),
        timeSinceUpdate: 0,
        seducedPos: vec3(),
        seducedTimer: 0,
        notchHoldTimer: 0,
        loftBias: 0,
        threatenedTargetId: -1,
        hasTriggeredPitbull: false,
        prevAimVel: vec3(),
        estTargetAccel: vec3(),
        hasPrevAimVel: false,
      });
    }

    this.chaffPool = [];
    for (let i = 0; i < CHAFF_POOL_SIZE; i++) {
      this.chaffPool.push({
        active: false,
        kind: 'CHAFF',
        team: 0,
        ownerId: -1,
        pos: vec3(),
        vel: vec3(),
        age: 0,
      });
    }
  }

  public resetMatch(
    teamSize?: CustomTeamSize,
    customConfig?: CustomMatchConfig | null,
    mapSeedOverride?: number
  ): void {
    const activeCustom = customConfig ? cloneCustomMatchConfig(customConfig) : null;
    if (activeCustom) {
      this.customConfig = activeCustom;
      this.teamSize = activeCustom.blue.teamSize;
    } else {
      this.customConfig = null;
      if (typeof teamSize === 'number' && Number.isFinite(teamSize)) {
        this.teamSize = sanitizeCustomTeamSize(teamSize, this.teamSize);
      }
    }
    const defaultBlueCfg: CustomTeamConfig = {
      name: DEFAULT_TEAM_NAMES[0],
      teamSize: this.teamSize,
      strategyCounts: createEmptyStrategyCounts(),
      spawnAlt: SPAWN_ALT_BASE,
      spawnDistKm: SPAWN_Z_OFFSET / 1000,
      spawnWidthKm: DEFAULT_SPAWN_WIDTH_KM,
      spawnOffsetXKm: 0,
      spawnRotationDeg: 0,
    };
    const defaultRedCfg: CustomTeamConfig = {
      name: DEFAULT_TEAM_NAMES[1],
      teamSize: this.teamSize,
      strategyCounts: createEmptyStrategyCounts(),
      spawnAlt: SPAWN_ALT_BASE,
      spawnDistKm: SPAWN_Z_OFFSET / 1000,
      spawnWidthKm: DEFAULT_SPAWN_WIDTH_KM,
      spawnOffsetXKm: 0,
      spawnRotationDeg: 0,
    };
    const teamConfigs: [CustomTeamConfig, CustomTeamConfig] = activeCustom
      ? [activeCustom.blue, activeCustom.red]
      : [defaultBlueCfg, defaultRedCfg];

    this.simTime = 0;
    this.tickIndex = 0;
    this.winner = null;
    this.spectatorMode = Boolean(activeCustom?.spectatorMode);
    this.spectateTeam = 0;
    this.teamNames = [teamConfigs[0].name, teamConfigs[1].name];
    this.playerId = this.spectatorMode ? -1 : 0;
    this.spectateId = 0;
    this.playerAiControl = false;
    this.playerAiWarmupTimer = 0;
    this.explosions.length = 0;
    this.killFeed.length = 0;

    for (let i = 0; i < this.missiles.length; i++) {
      this.missiles[i].active = false;
    }
    for (let i = 0; i < this.chaffPool.length; i++) {
      this.chaffPool[i].active = false;
    }

    const activeMap = getActiveMapModule();
    const mapCfg = activeMap.config;
    this.activeMapId = activeMap.id ?? getActiveMapId();
    const nextSeed =
      typeof mapSeedOverride === 'number' && Number.isFinite(mapSeedOverride)
        ? Math.floor(mapSeedOverride) >>> 0
        : (Math.random() * 0x7fffffff) >>> 0;
    this.mapSeed = nextSeed;
    activeMap.configureLayout?.(nextSeed);

    const samTurretCfg = getActiveSamTurretConfig();
    const activeStrategies = getActiveAiStrategies();

    // Reset airfields to map defaults, then apply randomized layout if provided by map module
    this.airfields[0].center.x = 0;
    this.airfields[0].center.y = 0;
    this.airfields[0].center.z = mapCfg.airfieldZOffset;
    this.airfields[0].runwayHeading = Math.PI;
    this.airfields[0].approachDirZ = -1;

    this.airfields[1].center.x = 0;
    this.airfields[1].center.y = 0;
    this.airfields[1].center.z = -mapCfg.airfieldZOffset;
    this.airfields[1].runwayHeading = 0;
    this.airfields[1].approachDirZ = 1;

    this.forwardAirfields[0].center.x = 0;
    this.forwardAirfields[0].center.y = 0;
    this.forwardAirfields[0].center.z = mapCfg.forwardAirfieldZOffset;
    this.forwardAirfields[0].runwayHeading = Math.PI;
    this.forwardAirfields[0].approachDirZ = -1;

    this.forwardAirfields[1].center.x = 0;
    this.forwardAirfields[1].center.y = 0;
    this.forwardAirfields[1].center.z = -mapCfg.forwardAirfieldZOffset;
    this.forwardAirfields[1].runwayHeading = 0;
    this.forwardAirfields[1].approachDirZ = 1;

    const layout = activeMap.getAirfieldLayout?.(nextSeed);
    if (layout) {
      for (let i = 0; i < layout.length; i++) {
        const pose = layout[i];
        const dst =
          pose.kind === 'MAIN' ? this.airfields[pose.team] : this.forwardAirfields[pose.team];
        dst.center.x = pose.x;
        dst.center.y = 0;
        dst.center.z = pose.z;
        dst.runwayHeading = pose.runwayHeading;
        dst.approachDirZ = pose.approachDirZ;
        dst.hasSam = pose.hasSam;
      }
    }

    // Spawn airfield SAM turrets (evenly spaced & rotated alongside each main runway)
    this.samTurrets = [];
    let samId = 0;
    const perAf = Math.max(1, samTurretCfg.perAirfield);
    for (let t = 0; t < 2; t++) {
      const af = this.airfields[t];
      const spacing = mapCfg.runwayLength * samTurretCfg.runwaySpacingRatio;
      const mid = (perAf - 1) * 0.5;
      const fwdX = Math.sin(af.runwayHeading);
      const fwdZ = -Math.cos(af.runwayHeading);
      const rightX = Math.cos(af.runwayHeading);
      const rightZ = Math.sin(af.runwayHeading);
      for (let idx = 0; idx < perAf; idx++) {
        const k = idx - mid;
        const sideX = k === 0 ? -samTurretCfg.sideOffsetX : samTurretCfg.sideOffsetX;
        const along = k * spacing;
        this.samTurrets.push({
          id: samId++,
          team: t as Team,
          pos: vec3(
            af.center.x + rightX * sideX + fwdX * along,
            4,
            af.center.z + rightZ * sideX + fwdZ * along
          ),
          ammo: samTurretCfg.ammoCapacity,
          reloadTimer: 0,
          cooldown: 0,
          lastTargetPos: null,
          tracks: [],
        });
      }
    }
    void TEAM_SIZE;

    // Spawn Aircraft (supports symmetric 8/16/32 as well as asymmetric custom teams)
    const totalCount = teamConfigs[0].teamSize + teamConfigs[1].teamSize;
    // Pick callsigns only for actual NPC slots so guaranteed names are never discarded on the player slot
    const npcCount = this.spectatorMode ? totalCount : Math.max(0, totalCount - 1);
    const names = pickUniqueCallsigns(npcCount);
    let nextNameIdx = 0;
    this.aircraft = [];
    const fwd = vec3();
    let nextId = 0;

    const spawnBound = mapCfg.mapHalfSize - 2000;
    const teamSpawnGeom = [0, 1].map((t) => {
      const tCfg = teamConfigs[t];
      const perTeam = tCfg.teamSize;
      const baseHeading = t === 0 ? 0 : Math.PI; // Blue faces -Z, Red faces +Z
      const rotRad = activeCustom ? (tCfg.spawnRotationDeg * Math.PI) / 180 : 0;
      const heading = wrapAngle(baseHeading + rotRad);
      const cosH = Math.cos(heading);
      const sinH = Math.sin(heading);
      const centerX = activeCustom ? tCfg.spawnOffsetXKm * 1000 : 0;
      const centerZ = (t === 0 ? 1 : -1) * tCfg.spawnDistKm * 1000;
      const xSpread = activeCustom
        ? tCfg.spawnWidthKm * 1000 * 0.5
        : perTeam <= 1
        ? 0
        : perTeam <= 4
        ? mapCfg.spawnXSpread * 0.45
        : perTeam <= 8
        ? mapCfg.spawnXSpread * 0.72
        : perTeam <= 16
        ? mapCfg.spawnXSpread
        : mapCfg.spawnXSpread * 1.45;
      return { perTeam, heading, cosH, sinH, centerX, centerZ, xSpread };
    });

    for (let team = 0; team < 2; team++) {
      const tCfg = teamConfigs[team];
      const geom = teamSpawnGeom[team];
      const enemyGeom = teamSpawnGeom[1 - team];
      const { perTeam, heading, cosH, sinH, centerX, centerZ, xSpread } = geom;
      const altBase = tCfg.spawnAlt;
      const altJitter = Math.min(mapCfg.spawnAltJitter, altBase * 0.12);
      const xJitter = Math.min(650, xSpread * 0.12);
      const hasCards = Array.isArray(tCfg.strategyCards);
      const useCards =
        hasCards && (tCfg.strategyCards!.length > 0 || !teamHasLegacyCounts(tCfg));
      const reservePlayerSlot = team === 0 && !this.spectatorMode && useCards;
      const aiSlotCount = reservePlayerSlot ? Math.max(0, perTeam - 1) : perTeam;
      const teamSlots = buildTeamSlots(tCfg, aiSlotCount, useCards);
      let nextAiSlotIdx = 0;

      for (let idx = 0; idx < perTeam; idx++) {
        const id = nextId++;
        const isPlayer = !this.spectatorMode && id === 0;
        const tailNumber = formatTailNumber(idx);
        const callsign = isPlayer
          ? sanitizePlayerCallsign(this.settings.playerCallsign)
          : names[nextNameIdx++];

        // Spread in clean centered 8-column combat echelons (centered for 1/4, 1 row for 8, 2 for 16, 4 for 32)
        const col = idx % 8;
        const row = Math.floor(idx / 8);
        const colsInRow = Math.min(8, perTeam - row * 8);
        const rawLocalX =
          colsInRow <= 1
            ? 0
            : ((col - (colsInRow - 1) * 0.5) / ((colsInRow - 1) * 0.5)) * xSpread +
              (Math.random() - 0.5) * xJitter;
        const localX = isPlayer && !activeCustom ? 0 : rawLocalX;
        const localZ = perTeam === 1 ? 0 : row * 1600 + (Math.random() - 0.5) * 700;
        // Rotate formation offsets so wingmen stay abreast of the team's rotated heading
        const x = clamp(centerX + (localX * cosH - localZ * sinH), -spawnBound, spawnBound);
        const z = clamp(centerZ + (localX * sinH + localZ * cosH), -spawnBound, spawnBound);
        const groundAtSpawn = getTerrainHeight(x, z);
        const rawY = isPlayer ? altBase : altBase + (Math.random() * 2 - 1) * altJitter;
        const y = Math.max(groundAtSpawn + 400, rawY);

        const mach = isPlayer
          ? mapCfg.spawnMachBase
          : mapCfg.spawnMachBase + (Math.random() * 2 - 1) * mapCfg.spawnMachJitter;
        const tas = machToTas(mach, y);
        forwardFromAngles(heading, 0, fwd);

        const droneLateralFrac = xSpread > 1 ? clamp(rawLocalX / xSpread, -1, 1) : 0;
        const enemyTargetLocalX = -droneLateralFrac * enemyGeom.xSpread;
        const awayX = clamp(
          enemyGeom.centerX + enemyTargetLocalX * enemyGeom.cosH,
          -spawnBound,
          spawnBound
        );
        const awayZ = clamp(
          enemyGeom.centerZ + enemyTargetLocalX * enemyGeom.sinH,
          -spawnBound,
          spawnBound
        );
        const legDx = awayX - x;
        const legDz = awayZ - z;
        const legLen = Math.hypot(legDx, legDz);
        const droneLegDirX = legLen > 1 ? legDx / legLen : sinH;
        const droneLegDirZ = legLen > 1 ? legDz / legLen : -cosH;

        const activeRandomPool = getRandomPoolAiStrategies();
        const slotSpec: TeamSlotSpec =
          isPlayer && reservePlayerSlot
            ? {
                strategy:
                  activeRandomPool[Math.floor(Math.random() * activeRandomPool.length)] ?? 'MAX',
                loadout: 'AUTO',
              }
            : teamSlots[nextAiSlotIdx++];
        const strategy = slotSpec.strategy;
        const stratMod = activeStrategies.get(strategy);
        const aircraftType: AircraftType = isPlayer
          ? sanitizeAircraftType(this.settings.playerAircraft, 'FIGHTER_1')
          : sanitizeAircraftType(
              slotSpec.aircraft ?? getDefaultAircraftForStrategy(strategy),
              'FIGHTER_1'
            );
        const jetCfg = getAircraftConfigById(aircraftType);

        const loadoutLocked = !isPlayer && slotSpec.loadout !== 'AUTO';
        const useMixedLoadout = isPlayer
          ? this.settings.playerLoadout === '8xARM1D_2xIRS1M'
          : slotSpec.loadout === '8xARM1D_2xIRS1M'
          ? true
          : slotSpec.loadout === '10xARM1D'
          ? false
          : Boolean(stratMod?.supportsMixedLoadout ?? strategy === 'MAX') && Math.random() < 0.5;
        const maxArm1d = useMixedLoadout
          ? Math.max(0, jetCfg.missileCapacity - 2)
          : jetCfg.missileCapacity;
        const maxIrs1m = useMixedLoadout ? 2 : 0;

        const ac: Aircraft = {
          id,
          team: team as Team,
          tailNumber,
          callsign,
          isPlayer,
          aircraftType,
          strategy,
          lifeState: 'ALIVE',

          pos: vec3(x, y, z),
          prevPos: vec3(x, y, z),
          vel: vec3(fwd.x * tas, fwd.y * tas, fwd.z * tas),
          speed: tas,
          mach,
          ias: tasToIasKmh(tas, y),

          heading,
          pitch: 0,
          roll: 0,
          prevHeading: heading,
          prevPitch: 0,
          prevRoll: 0,

          targetHeading: heading,
          targetPitch: 0,
          throttle: 1.0,
          currentG: 1.0,

          missilesLeft: maxArm1d,
          maxArm1d,
          irs1mLeft: maxIrs1m,
          maxIrs1m,
          loadoutLocked,
          activeWeapon: 'ARM1D',
          fireCooldown: 0,
          chaffLeft: jetCfg.chaffCapacity,
          flaresLeft: jetCfg.flareCapacity,
          chaffCooldown: 0,
          chaffActiveTimer: 0,

          airframeHp: 100,
          engineHp: 100,
          lastDamagedBy: -1,
          damagedBySet: new Set<number>(),

          deathTimer: 0,
          wreckSpin: vec3(),

          rtbState: 'NONE',
          rtbAirfield: 'FORWARD',
          rtbTimer: 0,
          rtbStartPos: vec3(),
          rtbProgress: 0,

          tracks: [],
          selectedTargetId: -1,
          selectedTargetIsMissile: false,
          radarScanAzRad: 0,
          radarScanElRad: 0,
          radarUpdateTimer: jetCfg.radar.updateInterval ?? 0,
          radarMode:
            jetCfg.radar.type === 'MECHANICAL' && !isPlayer ? 'TWS_AUTO' : 'MANUAL',
          rwrContacts: [],
          hasMissileWarning: false,
          hasSamWarning: false,

          aiTimer: Math.random() * 2,
          aiPhase: 'CLIMB_BVR',
          aiCrankSign: Math.random() < 0.5 ? -1 : 1,
          aiVolleyLeft:
            stratMod?.initialVolley ??
            (strategy === 'BVR_SNIPER' || strategy === 'MISSILE_INTERCEPTOR' ? 2 : 1),
          aiBurstCooldown: Math.random() * 2.5,
          aiNotchCommitTimer: 0,
          aiFiredTargets: new Set<number>(),

          droneHomePos: vec3(x, y, z),
          droneAwayPos: vec3(awayX, y, awayZ),
          droneHeadingToAway: true,
          droneLegDirX,
          droneLegDirZ,

          kills: 0,
          assists: 0,
          damageDealt: 0,
          missilesEvaded: 0,
          rearms: 0,
          score: 0,
        };

        this.aircraft.push(ac);
      }
    }
  }

  public getPlayer(): Aircraft {
    return this.aircraft[this.playerId >= 0 ? this.playerId : 0];
  }

  public getTeamName(team: Team): string {
    return this.teamNames[team];
  }

  public getAiTakeoverOrder(): AIStrategy[] {
    const order = sanitizeAiStrategyOrder(this.settings.aiTakeoverOrder);
    const disabled = new Set(this.settings.aiTakeoverDisabled ?? []);
    const enabled = order.filter((s) => !disabled.has(s));
    return enabled.length > 0 ? enabled : order;
  }

  public getTeamAirfields(team: Team): [Airfield, Airfield] {
    return [this.forwardAirfields[team], this.airfields[team]];
  }

  public getTargetAirfield(ac: Aircraft): Airfield {
    return ac.rtbAirfield === 'FORWARD'
      ? this.forwardAirfields[ac.team]
      : this.airfields[ac.team];
  }

  public isPlayerUnderAutopilot(): boolean {
    if (this.spectatorMode) return false;
    const p = this.aircraft[this.playerId];
    if (!p || p.lifeState !== 'ALIVE') return false;
    return this.playerAiControl || p.rtbState !== 'NONE';
  }

  public isSpectatingTeammate(): boolean {
    if (this.spectatorMode) return false;
    const p = this.aircraft[this.playerId];
    if (!p) return false;
    if (p.lifeState === 'DEAD') return true;
    return (
      p.lifeState === 'ALIVE' &&
      this.spectateId !== this.playerId &&
      this.isPlayerUnderAutopilot()
    );
  }

  public returnToPlayerCamera(): boolean {
    if (this.spectatorMode) return false;
    if (this.spectateId === this.playerId) return false;
    this.spectateId = this.playerId;
    return true;
  }

  public getCameraSubject(): Aircraft {
    if (this.spectatorMode) {
      const spec = this.aircraft[this.spectateId];
      if (spec && spec.team === this.spectateTeam && spec.lifeState === 'ALIVE') {
        return spec;
      }
      const nextSameTeam = this.findNextLivingOnTeam(this.spectateTeam, this.spectateId, 1);
      if (nextSameTeam !== -1) {
        this.spectateId = nextSameTeam;
        return this.aircraft[nextSameTeam];
      }
      const otherTeam: Team = this.spectateTeam === 0 ? 1 : 0;
      const nextOther = this.findNextLivingOnTeam(otherTeam, this.spectateId, 1);
      if (nextOther !== -1) {
        this.spectateTeam = otherTeam;
        this.spectateId = nextOther;
        return this.aircraft[nextOther];
      }
      return spec ?? this.aircraft[0];
    }

    const p = this.aircraft[this.playerId];
    if (p.lifeState === 'DYING') {
      return p;
    }
    if (p.lifeState === 'ALIVE') {
      if (this.spectateId !== this.playerId) {
        if (this.isPlayerUnderAutopilot()) {
          const spec = this.aircraft[this.spectateId];
          if (spec && spec.team === 0 && spec.lifeState === 'ALIVE') {
            return spec;
          }
          const next = this.findNextLivingTeammate(this.spectateId, 1);
          if (next !== -1) {
            this.spectateId = next;
            return this.aircraft[next];
          }
        }
        this.spectateId = this.playerId;
      }
      return p;
    }
    // Player is DEAD -> spectate living teammate
    const spec = this.aircraft[this.spectateId];
    if (spec && spec.team === 0 && spec.lifeState === 'ALIVE') {
      return spec;
    }
    const next = this.findNextLivingTeammate(this.spectateId, 1);
    if (next !== -1) {
      this.spectateId = next;
      return this.aircraft[next];
    }
    return p;
  }

  public findNextLivingOnTeam(team: Team, currentId: number, dir: -1 | 1): number {
    const living: number[] = [];
    for (let i = 0; i < this.aircraft.length; i++) {
      const ac = this.aircraft[i];
      if (ac && ac.team === team && ac.lifeState === 'ALIVE') {
        living.push(i);
      }
    }
    if (living.length === 0) return -1;
    const idx = living.indexOf(currentId);
    if (idx === -1) return living[0];
    return living[(idx + dir + living.length) % living.length];
  }

  public findNextLivingTeammate(currentId: number, dir: -1 | 1): number {
    return this.findNextLivingOnTeam(0, currentId, dir);
  }

  public cycleSpectate(dir: -1 | 1): void {
    const team: Team = this.spectatorMode ? this.spectateTeam : 0;
    const next = this.findNextLivingOnTeam(team, this.spectateId, dir);
    if (next !== -1) this.spectateId = next;
  }

  /**
   * Switch the spectated team in spectator mode (Blue <-> Red), focusing on a living aircraft of that team.
   */
  public switchSpectateTeam(): boolean {
    if (!this.spectatorMode) return false;
    const nextTeam: Team = this.spectateTeam === 0 ? 1 : 0;
    const nextId = this.findNextLivingOnTeam(nextTeam, -1, 1);
    if (nextId === -1) return false;
    this.spectateTeam = nextTeam;
    this.spectateId = nextId;
    return true;
  }

  /**
   * Take over a living AI teammate after player dies!
   */
  public takeoverTeammate(teammateId: number): boolean {
    if (this.spectatorMode) return false;
    const current = this.aircraft[this.playerId];
    if (!current || current.lifeState !== 'DEAD') return false;
    const target = this.aircraft[teammateId];
    if (!target || target.team !== 0 || target.lifeState !== 'ALIVE') return false;

    current.isPlayer = false;
    target.isPlayer = true;
    this.playerId = target.id;
    this.spectateId = target.id;
    this.playerAiControl = false;
    this.playerAiWarmupTimer = 0;
    // Align autopilot targets smoothly to current attitude
    target.targetHeading = target.heading;
    target.targetPitch = target.pitch;
    return true;
  }

  /**
   * Toggle player AI autopilot takeover and cycle through all tactical AI strategies
   * in the user's configured `settings.aiTakeoverOrder`.
   * Each strategy selection starts a 1.5s preparation countdown before AI actively takes over!
   */
  public cyclePlayerAiMode(): { active: boolean; strategy: AIStrategy; warmup: number } {
    const order = this.getAiTakeoverOrder();
    if (this.spectatorMode) {
      this.playerAiControl = false;
      this.playerAiWarmupTimer = 0;
      return { active: false, strategy: order[0], warmup: 0 };
    }
    const p = this.aircraft[this.playerId];
    if (!p || p.lifeState !== 'ALIVE') {
      this.playerAiControl = false;
      this.playerAiWarmupTimer = 0;
      return { active: false, strategy: order[0], warmup: 0 };
    }

    if (!this.playerAiControl) {
      this.playerAiControl = true;
      this.playerAiWarmupTimer = 1.5;
      p.strategy = order[0];
      p.aiPhase = 'CLIMB_BVR';
      p.aiTimer = 0;
      p.aiBurstCooldown = 0;
      p.aiFiredTargets.clear();
      return { active: true, strategy: p.strategy, warmup: this.playerAiWarmupTimer };
    }

    const idx = order.indexOf(p.strategy);
    // Wrap back to the first enabled strategy instead of returning to manual control;
    // holding [I] cancels AI takeover back to manual.
    p.strategy = idx === -1 ? order[0] : order[(idx + 1) % order.length];
    this.playerAiWarmupTimer = 1.5;
    p.aiPhase = 'CLIMB_BVR';
    p.aiTimer = 0;
    p.aiBurstCooldown = 0;
    p.aiFiredTargets.clear();
    return { active: true, strategy: p.strategy, warmup: this.playerAiWarmupTimer };
  }

  /** Immediately disable player AI takeover and return to manual flight control. */
  public cancelPlayerAiMode(): boolean {
    if (this.spectatorMode || !this.playerAiControl) return false;
    const p = this.aircraft[this.playerId];
    this.playerAiControl = false;
    this.playerAiWarmupTimer = 0;
    if (p && p.lifeState === 'ALIVE' && p.rtbState === 'NONE') {
      this.spectateId = this.playerId;
    }
    if (p && p.lifeState === 'ALIVE') {
      p.targetHeading = p.heading;
      p.targetPitch = p.pitch;
    }
    return true;
  }

  /** True only when player AI takeover is enabled AND the 1.5s warmup has finished. */
  public isPlayerAiEngaged(): boolean {
    if (this.spectatorMode) return false;
    return this.playerAiControl && this.playerAiWarmupTimer <= 0;
  }

  public allocMissileSlot(): Missile | null {
    const n = this.missiles.length;
    for (let k = 0; k < n; k++) {
      const idx = (this.missileCursor + k) % n;
      if (!this.missiles[idx].active) {
        this.missileCursor = (idx + 1) % n;
        return this.missiles[idx];
      }
    }
    return null;
  }

  public fireArm1d(shooter: Aircraft, targetId: number, targetIsMissile = false): boolean {
    if (shooter.lifeState !== 'ALIVE' || shooter.rtbState !== 'NONE') return false;
    if (shooter.missilesLeft <= 0 || shooter.fireCooldown > 0) return false;

    const slot = this.allocMissileSlot();
    if (!slot) return false;

    shooter.missilesLeft -= 1;
    shooter.fireCooldown = getAircraftConfigById(shooter.aircraftType).fireCooldown;
    initArm1dLaunch(slot, shooter, targetId, this.aircraft, targetIsMissile, this.missiles);
    this.callbacks.onMissileFired?.(slot, shooter);
    if (shooter.missilesLeft <= 0 && shooter.irs1mLeft > 0) {
      shooter.activeWeapon = 'IRS1M';
    }
    return true;
  }

  public fireIRS1M(shooter: Aircraft, targetId: number): boolean {
    if (shooter.lifeState !== 'ALIVE' || shooter.rtbState !== 'NONE') return false;
    if (shooter.irs1mLeft <= 0 || shooter.fireCooldown > 0 || targetId < 0) return false;

    const slot = this.allocMissileSlot();
    if (!slot) return false;

    shooter.irs1mLeft -= 1;
    shooter.fireCooldown = getAircraftConfigById(shooter.aircraftType).fireCooldown;
    initIRS1MLaunch(slot, shooter, targetId, this.aircraft);
    this.callbacks.onMissileFired?.(slot, shooter);
    if (shooter.irs1mLeft <= 0 && shooter.missilesLeft > 0) {
      shooter.activeWeapon = 'ARM1D';
    }
    return true;
  }

  public spawnChaff = (ac: Aircraft, spawnChaffRound = true, spawnFlareRound = true): void => {
    if (spawnChaffRound) {
      const ch = this.chaffPool[this.chaffCursor];
      this.chaffCursor = (this.chaffCursor + 1) % this.chaffPool.length;
      ch.active = true;
      ch.kind = 'CHAFF';
      ch.team = ac.team;
      ch.ownerId = ac.id;
      copyVec3(ch.pos, ac.pos);
      // Chaff rapidly decelerates behind jet
      ch.vel.x = ac.vel.x * 0.22 + (Math.random() - 0.5) * 18;
      ch.vel.y = ac.vel.y * 0.15 - 6;
      ch.vel.z = ac.vel.z * 0.22 + (Math.random() - 0.5) * 18;
      ch.age = 0;
    }
    if (spawnFlareRound) {
      const fl = this.chaffPool[this.chaffCursor];
      this.chaffCursor = (this.chaffCursor + 1) % this.chaffPool.length;
      fl.active = true;
      fl.kind = 'FLARE';
      fl.team = ac.team;
      fl.ownerId = ac.id;
      copyVec3(fl.pos, ac.pos);
      // Flare ejects slightly downward & laterally with higher initial momentum than chaff
      const side = Math.random() < 0.5 ? -1 : 1;
      const rx = Math.cos(ac.heading) * side * 24;
      const rz = Math.sin(ac.heading) * side * 24;
      fl.vel.x = ac.vel.x * 0.45 + rx + (Math.random() - 0.5) * 10;
      fl.vel.y = ac.vel.y * 0.35 - 16;
      fl.vel.z = ac.vel.z * 0.45 + rz + (Math.random() - 0.5) * 10;
      fl.age = 0;
    }
    this.callbacks.onChaffDispensed?.(ac);
  };

  public getAliveCounts(): { blue: number; red: number } {
    let blue = 0;
    let red = 0;
    for (let i = 0; i < this.aircraft.length; i++) {
      const ac = this.aircraft[i];
      if (ac.lifeState === 'ALIVE') {
        if (ac.team === 0) blue++;
        else red++;
      }
    }
    return { blue, red };
  }

  /**
   * Advance the entire simulation by one fixed timestep (dt = 1/30s).
   */
  public step(dt = SIM_DT): void {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;

    this.simTime += dt;
    this.tickIndex += 1;

    const dmgCtx: DamageContext = {
      aircraft: this.aircraft,
      explosions: this.explosions,
      killFeed: this.killFeed,
      simTime: this.simTime,
      teamNames: this.teamNames,
      onExplosionSound: this.callbacks.onExplosion,
      onPlayerHit: this.callbacks.onPlayerHit,
      onAircraftDamaged: this.callbacks.onAircraftDamaged,
      onAircraftHit: this.callbacks.onAircraftHit,
      onAircraftKilled: this.callbacks.onAircraftKilled,
      onMissileIntercepted: this.callbacks.onMissileIntercepted,
      onMissileEnded: this.callbacks.onMissileEnded,
    };

    // 1. Flight physics, modular damage penalties, RTB landing, and wreck tumble
    for (let i = 0; i < this.aircraft.length; i++) {
      const ac = this.aircraft[i];
      stepAircraftFlight(
        ac,
        this.getTargetAirfield(ac),
        dt,
        {
          onTerrainCrash: (crashed) => {
            destroyAircraft(dmgCtx, crashed, -1, 'TERRAIN');
          },
          onWreckGroundHit: (wreck) => {
            spawnExplosion(dmgCtx, wreck.pos, 48, true);
          },
          onRearmComplete: (respawned) => {
            this.callbacks.onAircraftRespawn?.(respawned);
          },
          onAirfieldStopped: (stopped) => {
            this.callbacks.onAirfieldStopped?.(stopped);
          },
        },
        this.getTeamAirfields(ac.team)
      );
    }

    // Advance 1.5s AI strategy staging timer before AI actively engages
    if (this.playerAiControl && this.playerAiWarmupTimer > 0) {
      this.playerAiWarmupTimer = Math.max(0, this.playerAiWarmupTimer - dt);
    }

    // 2. AESA TWS Radar scans (incl. enemy missiles if player enabled or in active INTERCEPTOR AI mode), RWR & Auto-Chaff
    const player = this.playerId >= 0 ? this.aircraft[this.playerId] : undefined;
    const aiEngaged = this.isPlayerAiEngaged();
    const playerStratMod = player ? getActiveAiStrategies().get(player.strategy) : undefined;
    const scanMissilesForPlayer =
      this.settings.radarTrackMissiles ||
      (aiEngaged &&
        (playerStratMod
          ? playerStratMod.scansMissiles
          : player?.strategy === 'MISSILE_INTERCEPTOR'));
    updateRadarsAndRWR(
      this.aircraft,
      this.missiles,
      this.simTime,
      dt,
      this.spawnChaff,
      scanMissilesForPlayer
    );

    // 3. Staggered Tactical AI decisions (~7.5 Hz per jet)
    updateAI(
      this.aircraft,
      this.missiles,
      this.airfields,
      this.tickIndex,
      dt * 4,
      (shooter, tgtId, isMsl) => this.fireArm1d(shooter, tgtId, isMsl),
      aiEngaged,
      (shooter, tgtId) => this.fireIRS1M(shooter, tgtId)
    );

    // 4. Airfield SAM Turrets (12km 360° radar pure DL guidance, 8km fire trigger, 2.5s CD)
    updateSamTurrets(
      this.samTurrets,
      this.aircraft,
      this.missiles,
      this.simTime,
      dt,
      (sam, tgtId, isMsl, tPos, tVel) => {
        const slot = this.allocMissileSlot();
        if (!slot) return null;
        initSamMissile(slot, sam, tgtId, isMsl, tPos, tVel);
        this.callbacks.onMissileFired?.(slot, null);
        return slot;
      }
    );

    // 5. ARM-1D & SAM Missile Physics, Guidance, Proximity Fuse & Damage
    stepAllMissiles(
      this.missiles,
      this.aircraft,
      this.chaffPool,
      dmgCtx,
      dt,
      this.settings.friendlyPitbull,
      this.samTurrets
    );

    // 6. Chaff & Flare Clouds decay & drift
    const jetCfg = getActiveAircraftConfig();
    for (let c = 0; c < this.chaffPool.length; c++) {
      const ch = this.chaffPool[c];
      if (!ch.active) continue;
      ch.age += dt;
      const maxLife = ch.kind === 'FLARE' ? jetCfg.flareLifetime : jetCfg.chaffLifetime;
      if (ch.age >= maxLife) {
        ch.active = false;
        continue;
      }
      // Chaff slows quickly into a hovering radar cloud; flares fall faster under gravity
      const drag = Math.max(0, 1 - dt * (ch.kind === 'FLARE' ? 1.55 : 2.4));
      ch.vel.x *= drag;
      ch.vel.y = ch.vel.y * drag - (ch.kind === 'FLARE' ? 8.5 : 2.5) * dt;
      ch.vel.z *= drag;
      ch.pos.x += ch.vel.x * dt;
      ch.pos.y = Math.max(2, ch.pos.y + ch.vel.y * dt);
      ch.pos.z += ch.vel.z * dt;
    }

    // 7. Age explosions
    for (let e = this.explosions.length - 1; e >= 0; e--) {
      this.explosions[e].age += dt;
      if (this.explosions[e].age >= this.explosions[e].maxAge) {
        this.explosions.splice(e, 1);
      }
    }

    // 8. Check Match Victory (when one entire team is eliminated, including finishing wreck cam)
    if (this.winner === null) {
      let blueRemaining = 0;
      let redRemaining = 0;
      for (let i = 0; i < this.aircraft.length; i++) {
        const ac = this.aircraft[i];
        if (ac.lifeState === 'ALIVE') {
          if (ac.team === 0) blueRemaining++;
          else redRemaining++;
        }
      }
      if (redRemaining === 0) {
        this.winner = 0;
      } else if (blueRemaining === 0) {
        this.winner = 1;
      }
    }

    if (typeof performance !== 'undefined') {
      this.lastStepMs = performance.now() - t0;
    }
  }
}
