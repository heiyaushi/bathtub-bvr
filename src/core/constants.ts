// Tuned War Thunder Top-Tier Air RB & ARM-1D BVR Simulation Constants
// Modularized parameters are sourced directly from active modules in default_modules / external_modules.

import {
  getActiveArm1dConfig,
  getActiveAircraftConfig,
  getActiveMapModule,
  getActiveIrs1mConfig,
  getActiveSamMissileConfig,
  getActiveSamTurretConfig,
} from '../mods/registry';

const _map = getActiveMapModule().config;
const _arm = getActiveArm1dConfig();
const _jet = getActiveAircraftConfig();
const _samMsl = getActiveSamMissileConfig();
const _samTurret = getActiveSamTurretConfig();
const _irs = getActiveIrs1mConfig();

export const SIM_HZ = 30;
export const SIM_DT = 1 / SIM_HZ;
export const GRAVITY = 9.80665;

// Battlefield & Spawn Layout (Mod 01: 01-map-tactical)
export const TEAM_SIZE = 16;
export const MAX_TEAM_SIZE = 32;
export const TOTAL_AIRCRAFT = TEAM_SIZE * 2;
export const MAX_TOTAL_AIRCRAFT = MAX_TEAM_SIZE * 2;
export const SPAWN_Z_OFFSET = _map.spawnZOffset;
export const SPAWN_X_SPREAD = _map.spawnXSpread;
export const SPAWN_ALT_BASE = _map.spawnAltBase;
export const SPAWN_ALT_JITTER = _map.spawnAltJitter;
export const SPAWN_MACH_BASE = _map.spawnMachBase;
export const SPAWN_MACH_JITTER = _map.spawnMachJitter;
export const MAP_HALF_SIZE = _map.mapHalfSize;

// Airfields (Mod 01 + Mod 03)
export const AIRFIELD_Z_OFFSET = _map.airfieldZOffset;
export const FORWARD_AIRFIELD_Z_OFFSET = _map.forwardAirfieldZOffset;
export const RUNWAY_LENGTH = _map.runwayLength;
export const RUNWAY_WIDTH = _map.runwayWidth;
export const RTB_HOLD_DURATION = 1.5;
export const RTB_CANCEL_HOLD_DURATION = 0.5;
export const AI_CANCEL_HOLD_DURATION = 0.5;
export const RTB_APPROACH_DIST = _jet.rtbApproachDist;
export const RTB_REARM_DURATION = _jet.rtbRearmDuration;
export const RTB_RESPAWN_ALT = _jet.rtbRespawnAlt;
export const RTB_RESPAWN_MACH = _jet.rtbRespawnMach;

// Airfield SAM Defense (Mod 06: SAM Missile + Mod 08: SAM Turret & Radar)
export const SAM_PER_AIRFIELD = _samTurret.perAirfield;
export const SAM_RADAR_RANGE = _samTurret.radarRange;
export const SAM_RANGE = _samTurret.fireRange;
export const SAM_COOLDOWN = _samTurret.cooldown;
export const SAM_AMMO_CAPACITY = _samTurret.ammoCapacity;
export const SAM_RELOAD_TIME = _samTurret.reloadTime;
export const SAM_SPEED_INIT = _samMsl.speedInit;
export const SAM_THRUST = _samMsl.thrust;
export const SAM_BURN_TIME = _samMsl.burnTime;
export const SAM_MASS_INIT = _samMsl.massInit;
export const SAM_MASS_END = _samMsl.massEnd;
export const SAM_MAX_G = _samMsl.maxG;
export const SAM_PROX_RADIUS = _samMsl.proxRadius;
export const SAM_LIFETIME = _samMsl.lifetime;

// Aircraft Aerodynamics (Mod 03: 03-default-aircraft-config)
export const JET_MASS_EMPTY = _jet.massEmpty;
export const JET_MAX_THRUST_SL = _jet.maxThrustSL;
export const JET_WING_AREA = _jet.wingArea;
export const JET_CD0_SUBSONIC = _jet.cd0Subsonic;
export const JET_CD0_TRANSONIC_PEAK = _jet.cd0TransonicPeak;
export const JET_CD0_SUPERSONIC = _jet.cd0Supersonic;
export const JET_INDUCED_K = _jet.inducedK;
export const JET_CL_MAX = _jet.clMax;
export const JET_MAX_G_STRUCTURAL = _jet.maxGStructural;
export const JET_ROLL_RATE_RAD = (_jet.rollRateDeg * Math.PI) / 180;
export const JET_MIN_SPEED = _jet.minSpeed;
export const JET_MAX_ALT = _jet.maxAlt;
export const JET_MISSILE_CAPACITY = _jet.missileCapacity;
export const JET_CHAFF_CAPACITY = _jet.chaffCapacity;
export const JET_FLARE_CAPACITY = _jet.flareCapacity;
export const JET_FIRE_COOLDOWN = _jet.fireCooldown;

// Damaged Engine Thermal Drain (Mod 03)
export const ENGINE_DMG_DRAIN_PER_SEC = _jet.engineDmgDrainPerSec;
export const ENGINE_DMG_WEP_MULTIPLIER = _jet.engineDmgWepMultiplier;
export const ENGINE_WEP_THRESHOLD = _jet.engineWepThreshold;
export const ENGINE_OFF_THRESHOLD = _jet.engineOffThreshold;

// AESA TWS Radar (Mod 03)
export const RADAR_HALF_AZ_RAD = (_jet.radar.halfAzDeg * Math.PI) / 180;
export const RADAR_HALF_EL_RAD = (_jet.radar.halfElDeg * Math.PI) / 180;
export const RADAR_MAX_RANGE = _jet.radar.maxRange;
export const RADAR_COLD_RANGE = _jet.radar.coldRange;
export const RADAR_MISSILE_MAX_RANGE = _jet.radar.missileMaxRange;
export const RADAR_MISSILE_COLD_RANGE = _jet.radar.missileColdRange;
export const RADAR_TRACK_MEMORY = _jet.radar.trackMemory;
export const RADAR_NOTCH_SPEED_DOWN = _jet.radar.notchSpeedDown;
export const RADAR_NOTCH_SPEED_UP = _jet.radar.notchSpeedUp;
export const RADAR_NOTCH_CHAFF_BONUS = _jet.radar.notchChaffBonus;
export const NOTCH_BREAK_DURATION = _jet.radar.notchBreakDuration;
export const VISUAL_SPOT_RANGE = _jet.radar.visualSpotRange;

// ARM-1D (Mod 02: 02-arm1d-config)
export const MISSILE_POOL_SIZE = 740;
export const ARM1D_MASS_INIT = _arm.massInit;
export const ARM1D_MASS_END = _arm.massEnd;
export const ARM1D_THRUST = _arm.thrust;
export const ARM1D_BURN_TIME = _arm.burnTime;
export const ARM1D_REF_AREA = _arm.refArea;
export const ARM1D_CD0_BASE = _arm.cd0Base;
export const ARM1D_CD0_TRANSONIC = _arm.cd0Transonic;
export const ARM1D_INDUCED_DRAG_K = _arm.inducedDragK;
export const ARM1D_MAX_G = _arm.maxG;
export const ARM1D_PN_GAIN = _arm.pnGain;
export const ARM1D_PITBULL_RANGE = _arm.pitbullRange;
export const ARM1D_SEEKER_GIMBAL_RAD = (_arm.seekerGimbalDeg * Math.PI) / 180;
export const ARM1D_SEEKER_FOV_RAD = (_arm.seekerFovDeg * Math.PI) / 180;
export const ARM1D_ARM_TIME = _arm.armTime;
export const ARM1D_PROX_RADIUS = _arm.proxRadius;
export const ARM1D_INTERCEPT_PROX_RADIUS = _arm.interceptProxRadius;
export const ARM1D_BLAST_MAX_DIST = _arm.blastMaxDist;
export const MISSILE_DAMAGE_MULTIPLIER = _arm.damageMultiplier;
export const ARM1D_MAX_LIFETIME = _arm.maxLifetime;
export const ARM1D_MIN_SPEED = _arm.minSpeed;
export const ARM1D_MULTIPATH_ALT = _arm.multipathAlt;
export const ARM1D_LOFT_MIN_RANGE = _arm.loftMinRange;

// IRS-1M (Mod 14: 14-irs1m-config)
export const IRS1M_MASS_INIT = _irs.massInit;
export const IRS1M_MASS_END = _irs.massEnd;
export const IRS1M_THRUST = _irs.thrust;
export const IRS1M_BURN_TIME = _irs.burnTime;
export const IRS1M_REF_AREA = _irs.refArea;
export const IRS1M_MAX_G = _irs.maxG;
export const IRS1M_TVC_MIN_G = _irs.tvcMinG;
export const IRS1M_PN_GAIN = _irs.pnGain;
export const IRS1M_SEEKER_GIMBAL_RAD = (_irs.seekerGimbalDeg * Math.PI) / 180;
export const IRS1M_IRCCM_FOV_RAD = (_irs.irccmFovDeg * Math.PI) / 180;
export const IRS1M_LOCK_RANGE_FRONT = _irs.lockRangeFront;
export const IRS1M_LOCK_RANGE_REAR = _irs.lockRangeRear;
export const IRS1M_WEP_RANGE_MULT = _irs.wepRangeMult;
export const IRS1M_ARM_TIME = _irs.armTime;
export const IRS1M_PROX_RADIUS = _irs.proxRadius;
export const IRS1M_MAX_LIFETIME = _irs.maxLifetime;
export const IRS1M_MIN_SPEED = _irs.minSpeed;
export const IRS1M_FLARE_DETECT_DIST = _irs.flareDetectDist;
export const IRS1M_MAW_WARNING_RANGE = _irs.mawWarningRange;

// Auto-Countermeasures (Mod 03)
export const CHAFF_POOL_SIZE = 960;
export const CHAFF_BURST_INTERVAL = _jet.chaffBurstInterval;
export const CHAFF_LIFETIME = _jet.chaffLifetime;
export const FLARE_LIFETIME = _jet.flareLifetime;

// Death Wreck & Spectator
export const DEATH_CAM_DURATION = 4.0;
export const TAKEOVER_HOLD_DURATION = 0.9;

// Scoring (War Thunder Air RB style)
export const SCORE_KILL = 500;
export const SCORE_ASSIST = 220;
export const SCORE_SEVERE_HIT = 120;
export const SCORE_EVADE_MISSILE = 65;
export const SCORE_RTB_REARM = 150;
export const SCORE_SAM_INTERCEPT = 80;
export const SCORE_MISSILE_INTERCEPT = 180;
