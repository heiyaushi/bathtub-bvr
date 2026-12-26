export type Team = 0 | 1; // 0 = Blue (Player team), 1 = Red (Enemy)

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type AircraftLifeState = 'ALIVE' | 'DYING' | 'DEAD';

export type RTBState =
  | 'NONE'
  | 'EN_ROUTE'
  | 'APPROACH'
  | 'ROLLOUT'
  | 'REARMING';

export type AirfieldKind = 'FORWARD' | 'MAIN';

export type BuiltinAircraftType = 'FIGHTER_1' | 'FIGHTER_2';
export type AircraftType = BuiltinAircraftType | (string & {});

export type BuiltinAIStrategy =
  | 'MAX'
  | 'DS41F1214'
  | 'DS41F1214_V3'
  | 'GEMINI_NEON'
  | 'GEMINI_NEON_F2'
  | 'BVR_SNIPER'
  | 'MISSILE_INTERCEPTOR'
  | 'DEFENSIVE_NOTCHER'
  | 'DECK_HUGGER'
  | 'FLANKER'
  | 'RTB_OPPORTUNIST'
  | 'TARGET_DRONE';
export type AIStrategy = BuiltinAIStrategy | (string & {});

export type PlayerLoadout = '10xARM1D' | '8xARM1D_2xIRS1M';
export type ActiveWeapon = 'ARM1D' | 'IRS1M';
export type MechanicalRadarMode = 'MANUAL' | 'TWS_AUTO' | 'STT';
export type CountermeasureKind = 'CHAFF' | 'FLARE';

export type CustomTeamSize = number; // Valid range: integer 1..32

export type CustomWeaponLoadout = 'AUTO' | '10xARM1D' | '8xARM1D_2xIRS1M';

export interface CustomStrategyCard {
  id: string;
  strategy: AIStrategy;
  count: number;
  aircraft?: AircraftType;
  loadout: CustomWeaponLoadout;
  locked: boolean;
}

export interface CustomTeamConfig {
  name: string;             // Custom team display name (default: 'BLUE' / 'RED')
  teamSize: CustomTeamSize;
  strategyCounts: Record<AIStrategy, number>; // Legacy aggregate counts (kept for compat)
  strategyCards?: CustomStrategyCard[];       // Per-card AI allocation (default empty array)
  spawnAlt: number;         // Engagement altitude in meters
  spawnDistKm: number;      // Initial distance from map center (Z=0) in km
  spawnWidthKm: number;     // Initial formation horizontal width in km (2..60)
  spawnOffsetXKm: number;   // Initial formation horizontal center offset X in km (-40..40)
  spawnRotationDeg: number; // Initial formation & heading rotation offset in degrees (-180..180)
}

export interface CustomMatchConfig {
  blue: CustomTeamConfig;
  red: CustomTeamConfig;
  spectatorMode: boolean; // Pure AI spectator match: player cannot control any aircraft
  mapId?: string;         // 'RANDOM' (default) or registered map module ID
}

export interface RadarTrack {
  targetId: number;       // Aircraft ID (if !isMissile) or Missile pool ID (if isMissile)
  isMissile: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  dist: number;
  closingSpeed: number;
  azRad: number;          // Relative to aircraft nose horizontal
  elRad: number;          // Relative to aircraft nose vertical
  notchTimer: number;     // Accumulated time target has held 3-9 notch (breaks at ~1.0s)
  memoryTimer: number;    // 0 = live TWS return, >0 = decaying IOG memory ghost
  lastSeenTime: number;
  sampleAge?: number;     // Seconds elapsed since last mechanical radar refresh (0 for AESA)
}

export type RWRThreatType = 'SEARCH' | 'MSL' | 'SAM';

export interface RWRContact {
  sourceId: number;
  type: RWRThreatType;
  bearingRad: number;     // 0 = nose, +PI/2 = right, PI = tail, -PI/2 = left
  dist: number;
  signalStrength: number; // 0..1
  isRadarLock?: boolean;  // True when enemy airborne radar is actively locking this aircraft
  isSttLock?: boolean;    // True when enemy mechanical radar has a dedicated STT hard lock on this aircraft
}

export interface Aircraft {
  id: number;
  team: Team;
  tailNumber: string;     // "01".."16"
  callsign: string;
  isPlayer: boolean;
  aircraftType: AircraftType;
  strategy: AIStrategy;
  lifeState: AircraftLifeState;

  // Spatial state (current & previous tick for render interpolation)
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  speed: number;
  mach: number;
  ias: number;

  // Orientation (heading 0 = -Z North, +PI/2 = +X East)
  heading: number;
  pitch: number;
  roll: number;
  prevHeading: number;
  prevPitch: number;
  prevRoll: number;
  rollLevelHoldTimer?: number; // Delay (s) before rolling back toward wings-level

  // Flight control targets
  targetHeading: number;
  targetPitch: number;
  throttle: number;       // 0..1 (1 = WEP)
  currentG: number;

  // Weapons & Countermeasures
  missilesLeft: number;       // ARM-1D remaining
  maxArm1d: number;          // ARM-1D capacity for RTB rearm (10 or 8)
  irs1mLeft: number;            // IRS-1M remaining
  maxIrs1m: number;             // IRS-1M capacity for RTB rearm (0 or 2)
  loadoutLocked?: boolean;      // True when custom match card explicitly pinned this loadout
  activeWeapon: ActiveWeapon; // Currently selected player weapon
  fireCooldown: number;
  chaffLeft: number;
  flaresLeft: number;
  chaffCooldown: number;
  chaffActiveTimer: number; // >0 means recently dispensed chaff/flare pair near plane

  // Modular Damage
  airframeHp: number;     // 0..100
  engineHp: number;       // 0..100
  lastDamagedBy: number;  // aircraftId or -1
  damagedBySet: Set<number>;

  // Death wreck tumble state
  deathTimer: number;
  wreckSpin: Vec3;

  // RTB Landing & Respawn state
  rtbState: RTBState;
  rtbAirfield: AirfieldKind;
  rtbTimer: number;
  rtbStartPos: Vec3;
  rtbProgress: number;

  // Radar & RWR state
  tracks: RadarTrack[];
  selectedTargetId: number;       // -1 if none
  selectedTargetIsMissile: boolean;
  radarScanAzRad: number;         // Mechanical radar azimuth scan center relative to nose (0 for AESA)
  radarScanElRad: number;         // Mechanical radar elevation scan center relative to nose (0 for AESA)
  radarUpdateTimer: number;       // Accumulator for mechanical radar discrete update interval (0.75s)
  radarMode?: MechanicalRadarMode; // Mechanical radar mode: MANUAL (arrows), TWS_AUTO (follow lock), STT (single-target track)
  rwrContacts: RWRContact[];
  hasMissileWarning: boolean;
  hasSamWarning: boolean;

  // AI internal timers/state
  aiTimer: number;
  aiPhase: 'CLIMB_BVR' | 'CRANK' | 'NOTCH' | 'DECK' | 'FLANK' | 'REENGAGE';
  aiCrankSign: number;    // +1 or -1
  aiVolleyLeft: number;
  aiBurstCooldown: number;
  aiNotchCommitTimer: number; // Holds steady 3-9 notch direction long enough to break 1s gate
  aiFiredTargets: Set<number>; // Tracks targets already shot in current full-salvo sweep

  // Optional shuttle patrol endpoints for TARGET_DRONE strategy
  droneHomePos?: Vec3;
  droneAwayPos?: Vec3;
  droneHeadingToAway?: boolean;
  droneLegDirX?: number;
  droneLegDirZ?: number;

  // Scoreboard statistics
  kills: number;
  assists: number;
  damageDealt: number;
  missilesEvaded: number;
  rearms: number;
  score: number;
}

export type MissileKind = 'ARM1D' | 'IRS1M' | 'SAM';

export type MissileGuidanceState =
  | 'DATALINK'
  | 'IOG'
  | 'ACTIVE'
  | 'CHAFF_SEDUCED'
  | 'IR_LOCK'
  | 'FLARE_SEDUCED';

export interface Missile {
  id: number;
  active: boolean;
  kind: MissileKind;
  team: Team;
  shooterId: number;      // Aircraft ID, or -100 - samIndex for SAM
  targetId: number;       // Aircraft ID (or missile ID if SAM intercepting missile)
  targetIsMissile: boolean;

  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  speed: number;
  age: number;
  mass: number;
  motorBurning: boolean;

  guidance: MissileGuidanceState;
  lastKnownPos: Vec3;
  lastKnownVel: Vec3;
  timeSinceUpdate: number;
  seducedPos: Vec3;
  seducedTimer: number;
  notchHoldTimer: number;     // Accumulated time target has held 3-9 notch against active seeker
  loftBias: number;
  threatenedTargetId: number; // Used to credit missile evasion when it misses
  hasTriggeredPitbull: boolean;
  prevAimVel: Vec3;
  estTargetAccel: Vec3;
  hasPrevAimVel: boolean;
}

export interface ChaffCloud {
  active: boolean;
  kind: CountermeasureKind;
  team: Team;
  ownerId: number;
  pos: Vec3;
  vel: Vec3;
  age: number;
}

export interface SamTurret {
  id: number;
  team: Team;
  pos: Vec3;
  ammo: number;
  reloadTimer: number;
  cooldown: number;
  lastTargetPos: Vec3 | null;
  tracks: RadarTrack[];
}

export interface Airfield {
  team: Team;
  kind: AirfieldKind;
  label: string;
  hasSam: boolean;
  center: Vec3;
  runwayHeading: number;  // Heading when landing toward friendly rear or battle
  approachDirZ: number;   // -1 for Blue (+Z airfield approached from North), +1 for Red
}

export interface ExplosionEvent {
  pos: Vec3;
  scale: number;
  isKill: boolean;
  age: number;
  maxAge: number;
}

export interface KillFeedEntry {
  time: number;
  killerName: string;
  killerTeam: Team | -1;
  victimName: string;
  victimTeam: Team;
  weapon: string;
}

export type RadarDisplayMode = 'B_SCOPE' | 'PPI';
export type Language = 'zh' | 'en';

export interface GameSettings {
  language: Language;
  playerCallsign: string;         // Customizable player callsign/ID (default 'YOU')
  ecoMode: boolean;
  fpsCap: 30 | 60;
  simHz: 30 | 60;
  mouseSensitivity: number;
  audioVolume: number;
  friendlyPitbull: boolean;
  radarMode: RadarDisplayMode;
  invertPitch: boolean;
  holdToSteer: boolean;           // Hold WASD to steer; releasing immediately stops turning/pitching (default true)
  radarTrackMissiles: boolean;    // Allow AESA radar to detect & lock enemy missiles (default false)
  playerAircraft: AircraftType;   // Pre-match player aircraft selection (FIGHTER_1 / FIGHTER_2)
  playerLoadout: PlayerLoadout;   // Pre-match player missile loadout (non-spectator)
  aiTakeoverOrder: AIStrategy[];    // Customizable cycling order for [I] AI takeover
  aiTakeoverDisabled: AIStrategy[]; // Strategies excluded from [I] AI takeover cycling
}
