import type {
  AircraftLifeState,
  AircraftType,
  AirfieldKind,
  AIStrategy,
  MissileGuidanceState,
  MissileKind,
  RTBState,
  Team,
} from '../../src/core/types';
import type { ReplayResult } from '../../src/mods/types';

export type { ReplayResult };

export const REPLAY_MAGIC = [0x4d, 0x52, 0x52, 0x50] as const; // "MRRP"
export const REPLAY_FORMAT_VERSION = 4;
export const REPLAY_MIN_SUPPORTED_VERSION = 1;
export const REPLAY_SAMPLE_HZ = 5;
export const REPLAY_SAMPLE_INTERVAL_SEC = 1 / REPLAY_SAMPLE_HZ; // 0.2s
export const REPLAY_FILE_EXT = '.mrrep';

export type ReplayKeyEventKind =
  | 'SPAWN'
  | 'RESPAWN'
  | 'DAMAGE'
  | 'DEATH'
  | 'MISSILE_LAUNCH'
  | 'MISSILE_EXPLODE'
  | 'AIRFIELD_STOPPED';

export interface ReplayAircraftMeta {
  id: number;
  team: Team;
  tailNumber: string;
  callsign: string;
  isPlayer: boolean;
  aircraftType?: AircraftType;
  strategy: AIStrategy;
  maxArm1d: number;
  maxIrs1m: number;
}

export interface ReplayAircraftSample {
  tMs: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  throttle: number;
  lifeState: AircraftLifeState;
  rtbState: RTBState;
  rtbAirfield: AirfieldKind;
  rtbTimer: number;
  airframeHp: number;
  engineHp: number;
  missilesLeft: number;
  irs1mLeft: number;
  maxArm1d: number;
  maxIrs1m: number;
  chaffLeft: number;
  flaresLeft: number;
  kills: number;
  assists: number;
  missilesEvaded: number;
  rearms: number;
  score: number;
  strategy: AIStrategy;
  discontinuous: boolean;
}

export interface ReplayAircraftTrack {
  meta: ReplayAircraftMeta;
  samples: ReplayAircraftSample[];
}

export interface ReplayMissileSample {
  tMs: number;
  x: number;
  y: number;
  z: number;
}

export interface ReplayMissileStateEvent {
  tMs: number;
  guidance: MissileGuidanceState;
  motorBurning: boolean;
}

export interface ReplayMissileTrack {
  uid: number;
  kind: MissileKind;
  team: Team;
  shooterId: number;
  targetId: number;
  targetIsMissile: boolean;
  launchTimeMs: number;
  endTimeMs: number;
  exploded: boolean;
  explodeScale: number;
  explodeIsKill: boolean;
  samples: ReplayMissileSample[];
  stateEvents: ReplayMissileStateEvent[];
}

export interface ReplayExplosionRecord {
  tMs: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  isKill: boolean;
}

export interface ReplayKillFeedRecord {
  tMs: number;
  victimId: number; // >= 0 for aircraft death, -1 for missile intercept
  killerId: number; // >= 0 for aircraft killer, -1 for SAM / terrain / none
  victimTeam: Team;
  killerTeam: Team | -1;
  killerName: string;
  victimName: string;
  weapon: string;
}

export interface ReplayChaffRecord {
  tMs: number;
  aircraftId: number;
  spawnChaff: boolean;
  spawnFlare: boolean;
}

export interface ReplayDeathMarker {
  tMs: number;
  timeSec: number;
  victimId: number;
  killerId: number; // >= 0 for aircraft killer, -1 for SAM / terrain
  team: Team;
  victimName: string;
  killerName: string;
  weapon: string;
}

export interface ReplayHeader {
  version: number;
  startedAtMs: number;
  durationMs: number;
  result: ReplayResult;
  spectatorMode: boolean;
  teamNames: [string, string];
  teamSizes: [number, number];
  mapId?: string;
  mapSeed?: number;
}

export interface DecodedReplay {
  header: ReplayHeader;
  aircraftTracks: ReplayAircraftTrack[];
  missileTracks: ReplayMissileTrack[];
  explosions: ReplayExplosionRecord[];
  killFeed: ReplayKillFeedRecord[];
  chaffEvents: ReplayChaffRecord[];
  deathMarkers: ReplayDeathMarker[];
}

export interface ReplayIndexEntry {
  id: string;
  fileName: string;
  startedAtMs: number;
  durationMs: number;
  result: ReplayResult;
  teamNames: [string, string];
  teamSizes: [number, number];
  spectatorMode: boolean;
  byteSize: number;
}
