import type * as THREE from 'three';
import type {
  Aircraft,
  AircraftType,
  Airfield,
  AirfieldKind,
  AIStrategy,
  Missile,
  RadarTrack,
  Team,
} from '../core/types';

export type ModSource = 'default' | 'external';

export type ModCategory =
  | 'map'
  | 'weapon'
  | 'aircraft'
  | 'model'
  | 'sam'
  | 'ai'
  | 'i18n'
  | 'names'
  | 'wiki'
  | 'replay'
  | 'mixed';

export type NpcNamesMergeMode = 'coexist' | 'override';

export interface LocalizedText {
  zh: string;
  en: string;
}

export interface ModManifest {
  id: string;
  number?: string;
  name: LocalizedText;
  description: LocalizedText;
  version: string;
  author?: string;
  category: ModCategory;
  order?: number;
  defaultEnabled?: boolean;
  supportsNpcNameMode?: boolean;
  defaultNpcNameMode?: NpcNamesMergeMode;
}

// ---------------------------------------------------------------------------
// 1. Map & Pre-baked Tactical Map
// ---------------------------------------------------------------------------

export interface MapConfig {
  mapHalfSize: number;
  spawnZOffset: number;
  spawnXSpread: number;
  spawnAltBase: number;
  spawnAltJitter: number;
  spawnMachBase: number;
  spawnMachJitter: number;
  airfieldZOffset: number;
  forwardAirfieldZOffset: number;
  runwayLength: number;
  runwayWidth: number;
  visualSpotRange: number;
}

export interface BuiltMapScene {
  skyDome: THREE.Mesh;
  root?: THREE.Group;
}

export interface AirfieldPose {
  team: Team;
  kind: AirfieldKind;
  x: number;
  z: number;
  runwayHeading: number;
  approachDirZ: number;
  hasSam: boolean;
}

export interface MapModuleContribution {
  id?: string;
  config: MapConfig;
  getTerrainHeight: (x: number, z: number) => number;
  buildScene: (scene: THREE.Scene) => BuiltMapScene;
  bakeTacticalMap: (resolution?: number) => HTMLCanvasElement;
  configureLayout?: (seed: number) => void;
  getAirfieldLayout?: (seed: number) => AirfieldPose[];
  getActiveSeed?: () => number;
}

export interface RegisteredMapEntry {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  map: MapModuleContribution;
}

// ---------------------------------------------------------------------------
// 2. ARM-1D (+ Active Radar Seeker) Config
// ---------------------------------------------------------------------------

export interface Arm1dConfig {
  massInit: number;
  massEnd: number;
  thrust: number;
  burnTime: number;
  refArea: number;
  cd0Subsonic: number;
  cd0Base: number;
  cd0Transonic: number;
  inducedDragK: number;
  aeroInducedK: number;
  clMax: number;
  maxG: number;
  pnGain: number;
  railKick: number;
  pitbullRange: number;
  seekerGimbalDeg: number;
  seekerFovDeg: number;
  seekerNotchSpeedDown: number;
  seekerNotchSpeedUp: number;
  seekerChaffNotchBonus: number;
  seekerChaffDetectDist: number;
  notchBreakDuration: number;
  armTime: number;
  proxRadius: number;
  interceptProxRadius: number;
  blastMaxDist: number;
  damageMultiplier: number;
  maxLifetime: number;
  minSpeed: number;
  multipathAlt: number;
  loftMinRange: number;
}

// ---------------------------------------------------------------------------
// 3. Default Aircraft (+ AESA Radar) Config
// ---------------------------------------------------------------------------

export interface AircraftRadarConfig {
  type?: 'AESA' | 'MECHANICAL';
  halfAzDeg: number;
  halfElDeg: number;
  gimbalHalfAzDeg?: number;
  gimbalHalfElDeg?: number;
  updateInterval?: number;
  maxRange: number;
  coldRange: number;
  missileMaxRange: number;
  missileColdRange: number;
  trackMemory: number;
  missileTrackMemory: number;
  notchSpeedDown: number;
  notchSpeedUp: number;
  notchChaffBonus: number;
  notchBreakDuration: number;
  runwayGmtiRange: number;
  visualSpotRange: number;
}

export interface AircraftConfig {
  massEmpty: number;
  maxThrustSL: number;
  wingArea: number;
  cd0Subsonic: number;
  cd0TransonicPeak: number;
  cd0Supersonic: number;
  inducedK: number;
  clMax: number;
  maxGStructural: number;
  turnRateMult?: number;
  rollRateDeg: number;
  minSpeed: number;
  maxSpeed: number;
  maxAlt: number;
  missileCapacity: number;
  chaffCapacity: number;
  flareCapacity: number;
  fireCooldown: number;
  chaffBurstInterval: number;
  chaffLifetime: number;
  flareLifetime: number;
  engineDmgDrainPerSec: number;
  engineDmgWepMultiplier: number;
  engineWepThreshold: number;
  engineOffThreshold: number;
  rtbApproachDist: number;
  rtbRearmDuration: number;
  rtbRespawnAlt: number;
  rtbRespawnMach: number;
  radar: AircraftRadarConfig;
}

export interface AircraftVariantContribution {
  id: AircraftType;
  name: LocalizedText;
  modelId?: string;
  config: AircraftConfig;
}

export interface RegisteredAircraftEntry {
  id: AircraftType;
  modId: string;
  name: LocalizedText;
  modelId?: string;
  config: AircraftConfig;
}

export interface AircraftModelVariantContribution {
  id: string;
  aircraftId: AircraftType;
  model: AircraftModelContribution;
}

// ---------------------------------------------------------------------------
// 4. Missile 3D Model
// ---------------------------------------------------------------------------

export interface MissileModelContribution {
  createBodyGeometry: () => THREE.BufferGeometry;
  createBodyMaterial: () => THREE.Material;
  createPlumeGeometry: () => THREE.BufferGeometry;
  createPlumeMaterial: () => THREE.Material;
  getBodyColor: (kind: Missile['kind'], team: Team) => string;
  getPlumeColor: (kind: Missile['kind']) => string;
  getBodyScale: (kind: Missile['kind']) => number;
  getPlumeLengthScale: (kind: Missile['kind']) => number;
}

// ---------------------------------------------------------------------------
// 5. Default Aircraft 3D Model (EXCLUDING LOD!)
// ---------------------------------------------------------------------------

export interface AircraftModelMaterials {
  blueBody: THREE.MeshStandardMaterial;
  redBody: THREE.MeshStandardMaterial;
  blueEdge: THREE.LineBasicMaterial;
  redEdge: THREE.LineBasicMaterial;
  fire: THREE.MeshBasicMaterial;
}

export interface BuiltAircraftDetailModel {
  detailGroup: THREE.Group;
  plumeGroup: THREE.Group;
  outerPlumeMat: THREE.ShaderMaterial;
  innerPlumeMat: THREE.ShaderMaterial;
  fireMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  logoMount: {
    position: [number, number, number];
    rotationX: number;
    size: number;
  };
}

export interface AircraftModelContribution {
  createSharedMaterials: () => AircraftModelMaterials;
  createDetailModel: (
    ac: Aircraft,
    materials: AircraftModelMaterials,
    tailNumberMaterial: THREE.MeshBasicMaterial,
    numberGeo: THREE.PlaneGeometry
  ) => BuiltAircraftDetailModel;
}

// ---------------------------------------------------------------------------
// 6. SAM Missile Config
// ---------------------------------------------------------------------------

export interface SamMissileConfig {
  speedInit: number;
  thrust: number;
  burnTime: number;
  massInit: number;
  massEnd: number;
  maxG: number;
  pnGain: number;
  clMax: number;
  inducedK: number;
  armTime: number;
  proxRadius: number;
  lifetime: number;
  minSpeed: number;
}

// ---------------------------------------------------------------------------
// 7. SAM Turret 3D Model
// ---------------------------------------------------------------------------

export interface SamTurretModelContribution {
  createGeometry: () => THREE.BufferGeometry;
  createMaterial: () => THREE.Material;
  yOffset: number;
  getTeamColor: (team: Team) => string;
}

// ---------------------------------------------------------------------------
// 8. SAM Turret (+ Radar) Config
// ---------------------------------------------------------------------------

export interface SamTurretConfig {
  perAirfield: number;
  runwaySpacingRatio: number;
  sideOffsetX: number;
  radarRange: number;
  fireRange: number;
  cooldown: number;
  ammoCapacity: number;
  reloadTime: number;
  aircraftTrackMemory: number;
  missileTrackMemory: number;
  launchHeightOffset: number;
}

// ---------------------------------------------------------------------------
// 9-11. AI Strategy Modules
// ---------------------------------------------------------------------------

export interface AiStepHelpers {
  gravity: number;
  mapHalfSize: number;
  aircraftConfig: AircraftConfig;
  getAircraftConfig: (aircraftType?: AircraftType) => AircraftConfig;
  arm1dConfig: Arm1dConfig;
  irs1mConfig: Irs1mConfig;
  getTerrainHeight: (x: number, z: number) => number;
  airDensity: (altMeters: number) => number;
  engageRTB: (ac: Aircraft, airfieldKind?: AirfieldKind) => void;
  cancelRTB: (ac: Aircraft) => void;
  canIrs1mSeekerLockTarget: (shooter: Aircraft, target: Aircraft) => boolean;
  computeBvrDlz: (ac: Aircraft, tr: RadarTrack, tgt: Aircraft) => number;
}

export interface AiStepContext {
  ac: Aircraft;
  aircraft: Aircraft[];
  missiles: Missile[];
  friendlyField: Airfield;
  dt: number;
  fireMissile: (shooter: Aircraft, targetId: number, targetIsMissile?: boolean) => boolean;
  fireIrs1m?: (shooter: Aircraft, targetId: number) => boolean;
  helpers: AiStepHelpers;
}

export type AiLogoBrand = 'NONE' | 'DEEPSEEK' | 'GEMINI' | 'MAX' | (string & {});

export interface AiStrategyContribution {
  id: AIStrategy;
  order: number;
  inRandomPool: boolean;
  scansMissiles: boolean;
  initialVolley: number;
  supportsMixedLoadout?: boolean;
  defaultAircraft?: AircraftType;
  logoBrand: AiLogoBrand;
  badgeClass: string;
  label?: LocalizedText;
  shortLabel?: LocalizedText;
  badgeText?: LocalizedText;
  description?: LocalizedText;
  createLogoTexture?: () => THREE.CanvasTexture;
  step: (ctx: AiStepContext) => void;
}

// ---------------------------------------------------------------------------
// 12. i18n Language Pack
// ---------------------------------------------------------------------------

export interface I18nContribution {
  locales: Record<string, Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// 13 & Ext1. NPC Callsign Pack
// ---------------------------------------------------------------------------

export interface NpcNamesContribution {
  callsigns: string[];
  guaranteedCallsigns?: string[];
  defaultMode?: NpcNamesMergeMode;
}

// ---------------------------------------------------------------------------
// 14. IRS-1M (+ IRCCM Seeker) Config
// ---------------------------------------------------------------------------

export interface Irs1mConfig {
  massInit: number;
  massEnd: number;
  thrust: number;
  burnTime: number;
  refArea: number;
  cd0Multiplier: number;
  clMax: number;
  inducedK: number;
  maxG: number;
  tvcMinG: number;
  pnGain: number;
  railKick: number;
  hobsPursuitDot: number;
  hobsPursuitPull: number;
  seekerGimbalDeg: number;
  irccmFovDeg: number;
  lockRangeFront: number;
  lockRangeRear: number;
  wepRangeMult: number;
  idleHeatMult: number;
  armTime: number;
  proxRadius: number;
  maxLifetime: number;
  minSpeed: number;
  flareDetectDist: number;
  mawWarningRange: number;
}

// ---------------------------------------------------------------------------
// 15. Game Wiki Page Contribution
// ---------------------------------------------------------------------------

export interface WikiController {
  isVisible: () => boolean;
  setVisible: (visible: boolean) => void;
  refreshLanguage: () => void;
  refreshData: () => void;
}

export interface WikiContribution {
  startButtonLabelKey?: string;
  mount: (container: HTMLElement) => WikiController;
}

// ---------------------------------------------------------------------------
// 16. Battle Recording & Replay Contribution
// ---------------------------------------------------------------------------

export type ReplayResult =
  | 'BLUE_WIN'
  | 'RED_WIN'
  | 'DRAW'
  | 'ABORTED_RESTART'
  | 'ABORTED_EXIT';

export interface ReplayHostWorld {
  aircraft: Aircraft[];
  missiles: Missile[];
  chaffPool: import('../core/types').ChaffCloud[];
  explosions: import('../core/types').ExplosionEvent[];
  killFeed: import('../core/types').KillFeedEntry[];
  samTurrets: import('../core/types').SamTurret[];
  airfields: [Airfield, Airfield];
  forwardAirfields: [Airfield, Airfield];
  activeMapId: string;
  mapSeed: number;
  simTime: number;
  teamSize: import('../core/types').CustomTeamSize;
  spectatorMode: boolean;
  spectateTeam: Team;
  teamNames: [string, string];
  playerId: number;
  spectateId: number;
  playerAiControl: boolean;
  winner: Team | null;
  getCameraSubject: () => Aircraft;
}

export interface ReplayAudioHooks {
  onMissileFired?: (pos: import('../core/types').Vec3, kind: Missile['kind'], shooterId: number) => void;
  onExplosion?: (pos: import('../core/types').Vec3, isKill: boolean) => void;
  onChaffDispensed?: (aircraftId: number) => void;
}

export interface ReplayController {
  isRecordingEnabled: () => boolean;
  isRecording: () => boolean;
  isReplaying: () => boolean;
  isReplayPaused: () => boolean;
  isHistoryOpen: () => boolean;
  setHistoryOpen: (open: boolean) => void;
  refreshLanguage: () => void;

  // Recording hooks called by host app
  onMatchStart: (world: ReplayHostWorld) => void;
  onSimTick: (world: ReplayHostWorld) => void;
  onAircraftRespawn: (world: ReplayHostWorld, ac: Aircraft) => void;
  onAircraftDamaged: (
    world: ReplayHostWorld,
    victim: Aircraft,
    shooterId: number,
    weaponName: string,
    airframeDmg: number,
    engineDmg: number,
    killed: boolean,
    pos: import('../core/types').Vec3
  ) => void;
  onAirfieldStopped: (world: ReplayHostWorld, ac: Aircraft) => void;
  onMissileFired: (world: ReplayHostWorld, msl: Missile, shooter: Aircraft | null) => void;
  onMissileEnded: (
    world: ReplayHostWorld,
    msl: Missile,
    pos: import('../core/types').Vec3,
    exploded: boolean,
    scale: number,
    isKill: boolean
  ) => void;
  onExplosion: (world: ReplayHostWorld, pos: import('../core/types').Vec3, scale: number, isKill: boolean) => void;
  onChaffDispensed: (world: ReplayHostWorld, ac: Aircraft) => void;
  onMissileIntercepted: (world: ReplayHostWorld, shooter: Aircraft, victimTeam: Team) => void;
  finalizeRecording: (world: ReplayHostWorld, result: ReplayResult) => Promise<void>;

  // Replay playback hooks called by host app
  stepReplay: (world: ReplayHostWorld, dt: number, audioHooks?: ReplayAudioHooks) => {
    advanced: boolean;
    endedNow: boolean;
    seeked: boolean;
  };
  toggleReplayPause: () => boolean;
  setReplayPaused: (paused: boolean) => void;
  seekReplayBy: (deltaSec: number) => void;
  restartReplay: () => void;
  stopReplay: () => void;
}

export interface ReplayMountContext {
  appEl: HTMLElement;
  startCardEl: HTMLElement;
  onEnterReplay: (prepareWorld: (world: ReplayHostWorld) => void) => void;
  onSeekClearedTrails: () => void;
  onPauseChanged: (paused: boolean) => void;
  onCameraSubjectSwitched?: () => void;
}

export interface ReplayContribution {
  mount: (ctx: ReplayMountContext) => ReplayController;
}

// ---------------------------------------------------------------------------
// Unified GameModule & Registry State
// ---------------------------------------------------------------------------

export interface GameModule {
  manifest: ModManifest;
  map?: MapModuleContribution;
  arm1dConfig?: Partial<Arm1dConfig>;
  aircraftConfig?: Partial<Omit<AircraftConfig, 'radar'>> & {
    radar?: Partial<AircraftRadarConfig>;
  };
  aircraftVariant?: AircraftVariantContribution;
  aircraftVariants?: AircraftVariantContribution[];
  missileModel?: MissileModelContribution;
  aircraftModel?: AircraftModelContribution;
  aircraftModelVariant?: AircraftModelVariantContribution;
  aircraftModelVariants?: AircraftModelVariantContribution[];
  samMissileConfig?: Partial<SamMissileConfig>;
  samTurretModel?: SamTurretModelContribution;
  samTurretConfig?: Partial<SamTurretConfig>;
  aiStrategies?: AiStrategyContribution[];
  i18n?: I18nContribution;
  npcNames?: NpcNamesContribution;
  irs1mConfig?: Partial<Irs1mConfig>;
  wiki?: WikiContribution;
  replay?: ReplayContribution;
}

export interface RegisteredMod {
  id: string;
  dirName: string;
  source: ModSource;
  canDisable: boolean;
  module: GameModule;
}

export interface PersistedModState {
  disabledIds: string[];
  npcNamesModes: Record<string, NpcNamesMergeMode>;
}
