import type { Aircraft, Airfield, AirfieldKind, Missile, RadarTrack } from '../../src/core/types';
import type { AiStepContext, AiStepHelpers } from '../../src/mods/types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

let ARM1D_MASS_INIT = 161.0;
let IRS1M_MASS_INIT = 85.0;
let GRAVITY = 9.80665;
let JET_CL_MAX = 1.45;
let JET_MASS_EMPTY = 19350;
let JET_MAX_G_STRUCTURAL = 11.5;
let JET_TURN_RATE_MULT = 0.85;
let JET_MIN_SPEED = 18;
let JET_WING_AREA = 56;
let MAP_HALF_SIZE = 95000;
let RADAR_IS_MECHANICAL = true;
let RADAR_HALF_AZ_RAD = (25 * Math.PI) / 180;
let RADAR_HALF_EL_RAD = (5 * Math.PI) / 180;
let RADAR_GIMBAL_HALF_AZ_RAD = (75 * Math.PI) / 180;
let RADAR_GIMBAL_HALF_EL_RAD = (75 * Math.PI) / 180;
let RADAR_NOTCH_CHAFF_BONUS = 52;
let RADAR_NOTCH_SPEED_DOWN = 48;
let RADAR_NOTCH_SPEED_UP = 22;

let getTerrainHeight: (x: number, z: number) => number = () => 0;
let airDensity: (altMeters: number) => number = () => 1.225;
let cancelRTB: (ac: Aircraft) => void = () => {};
let engageRTB: (ac: Aircraft, airfieldKind?: AirfieldKind) => void = () => {};
let canIrs1mSeekerLockTarget: (shooter: Aircraft, target: Aircraft) => boolean = () => false;

function syncHelpers(h: AiStepHelpers, ac: Aircraft): void {
  const jetCfg = h.getAircraftConfig ? h.getAircraftConfig(ac.aircraftType) : h.aircraftConfig;
  GRAVITY = h.gravity;
  MAP_HALF_SIZE = h.mapHalfSize;
  ARM1D_MASS_INIT = h.arm1dConfig.massInit;
  IRS1M_MASS_INIT = h.irs1mConfig.massInit;
  JET_CL_MAX = jetCfg.clMax;
  JET_MASS_EMPTY = jetCfg.massEmpty;
  JET_MAX_G_STRUCTURAL = jetCfg.maxGStructural;
  JET_TURN_RATE_MULT = jetCfg.turnRateMult ?? 1.0;
  JET_MIN_SPEED = jetCfg.minSpeed;
  JET_WING_AREA = jetCfg.wingArea;
  RADAR_IS_MECHANICAL = jetCfg.radar.type === 'MECHANICAL';
  RADAR_HALF_AZ_RAD = (jetCfg.radar.halfAzDeg * Math.PI) / 180;
  RADAR_HALF_EL_RAD = (jetCfg.radar.halfElDeg * Math.PI) / 180;
  RADAR_GIMBAL_HALF_AZ_RAD = ((jetCfg.radar.gimbalHalfAzDeg ?? jetCfg.radar.halfAzDeg) * Math.PI) / 180;
  RADAR_GIMBAL_HALF_EL_RAD = ((jetCfg.radar.gimbalHalfElDeg ?? jetCfg.radar.halfElDeg) * Math.PI) / 180;
  RADAR_NOTCH_CHAFF_BONUS = jetCfg.radar.notchChaffBonus;
  RADAR_NOTCH_SPEED_DOWN = jetCfg.radar.notchSpeedDown;
  RADAR_NOTCH_SPEED_UP = jetCfg.radar.notchSpeedUp;
  getTerrainHeight = h.getTerrainHeight;
  airDensity = h.airDensity;
  cancelRTB = h.cancelRTB;
  engageRTB = h.engageRTB;
  canIrs1mSeekerLockTarget = h.canIrs1mSeekerLockTarget;
}

export function stepGeminiNeonF2FromContext(ctx: AiStepContext): void {
  syncHelpers(ctx.helpers, ctx.ac);
  stepGeminiNeonF2AI(
    ctx.ac,
    ctx.aircraft,
    ctx.missiles,
    ctx.friendlyField,
    ctx.dt,
    ctx.fireMissile,
    ctx.fireIrs1m
  );
}

const LAUNCH_HALF_CONE_RAD = (13.5 * Math.PI) / 180;
const ACTIVE_SNAP_MAX_RAD = 0.42; // ~24.0° snap-intercept cone (matches 50° mechanical FOV)
const ACTIVE_SNAP_MIN_DIST = 3600;
const ACTIVE_SNAP_MAX_DIST = 16500;
const ACTIVE_SNAP_TURN_G = 8.0;
const BEAM_MICRO_AIM_AZ_RAD = 0.40;
const BEAM_MICRO_AIM_EL_RAD = 0.34;
const CRUISE_HIGH_ALT = 9000;
const MAX_THREATS = 16;
const MAX_AIRCRAFT = 128;
const MAX_MISSILES = 1024;
const MAX_SEARCH_EMITTERS = 4;
const MECH_SLEW_AZ_RAD_PER_SEC = (65 * Math.PI) / 180;
const MECH_SLEW_EL_RAD_PER_SEC = (45 * Math.PI) / 180;

// Zero-GC module scratch buffers
const _ownInbound = new Uint8Array(MAX_AIRCRAFT);
const _teamInbound = new Uint8Array(MAX_AIRCRAFT);
const _teamInterceptMsl = new Uint8Array(MAX_MISSILES);
const _activeShooters = new Uint8Array(MAX_AIRCRAFT);
const _searchUsed = new Uint8Array(MAX_AIRCRAFT);

const _usedMissileIds = new Int16Array(MAX_THREATS);
const _thUx = new Float64Array(MAX_THREATS);
const _thUy = new Float64Array(MAX_THREATS);
const _thUz = new Float64Array(MAX_THREATS);
const _thHorizAz = new Float64Array(MAX_THREATS);
const _thUrgency = new Float64Array(MAX_THREATS);
const _thGate = new Float64Array(MAX_THREATS);
const _thTti = new Float64Array(MAX_THREATS);
const _thActive = new Uint8Array(MAX_THREATS);

export interface NeonF2FireFn {
  (shooter: Aircraft, targetId: number, targetIsMissile?: boolean): boolean;
}

export interface NeonF2FireIrs1mFn {
  (shooter: Aircraft, targetId: number): boolean;
}

function isWithinLaunchCone(tr: RadarTrack): boolean {
  return (
    Math.abs(tr.azRad) <= LAUNCH_HALF_CONE_RAD &&
    Math.abs(tr.elRad) <= LAUNCH_HALF_CONE_RAD
  );
}

/**
 * Predict a radar track's ownship-relative (azRad, elRad) at the next mechanical sweep
 * using only the track's own last observed kinematics + sampleAge + ownship turn rate.
 */
function predictTrackAnglesForDish(ac: Aircraft, tr: RadarTrack): { az: number; el: number } {
  const lead = clamp(0.75 - (ac.radarUpdateTimer ?? 0), 0.03, 0.14);
  // Memory tracks are already extrapolated every tick by radar.ts; live mechanical tracks hold their snapshot.
  const age = tr.memoryTimer > 0 ? lead : Math.min(0.85, (tr.sampleAge ?? 0) + lead);
  const px = tr.x + tr.vx * age;
  const py = tr.y + tr.vy * age;
  const pz = tr.z + tr.vz * age;

  // Predict ownship position & attitude slightly ahead to cancel turn lag at the sweep instant
  const ox = ac.pos.x + ac.vel.x * lead;
  const oy = ac.pos.y + ac.vel.y * lead;
  const oz = ac.pos.z + ac.vel.z * lead;

  const dx = px - ox;
  const dy = py - oy;
  const dz = pz - oz;
  const horiz = Math.max(10, Math.hypot(dx, dz));
  const worldAz = Math.atan2(dx, -dz);
  const worldEl = Math.atan2(dy, horiz);

  const yawStep = clamp(wrapAngle(ac.targetHeading - ac.heading) * 2.6 * JET_TURN_RATE_MULT, -0.45, 0.45) * lead;
  const pitchStep = clamp((ac.targetPitch - ac.pitch) * 2.4 * JET_TURN_RATE_MULT, -0.35, 0.35) * lead;
  const predHdg = wrapAngle(ac.heading + yawStep);
  const predPitch = ac.pitch + pitchStep;

  return {
    az: wrapAngle(worldAz - predHdg),
    el: worldEl - predPitch,
  };
}

/**
 * Slew mechanical dish toward desired (azRad, elRad) relative to nose,
 * respecting the exact same gimbal limits and finite slew rates as a human player.
 */
function steerMechanicalDish(
  ac: Aircraft,
  desiredAzRad: number,
  desiredElRad: number,
  dt: number
): void {
  if (!RADAR_IS_MECHANICAL) {
    ac.radarScanAzRad = 0;
    ac.radarScanElRad = 0;
    return;
  }
  const maxAz = Math.max(0, RADAR_GIMBAL_HALF_AZ_RAD - RADAR_HALF_AZ_RAD);
  const maxEl = Math.max(0, RADAR_GIMBAL_HALF_EL_RAD - RADAR_HALF_EL_RAD);
  const tgtAz = clamp(desiredAzRad, -maxAz, maxAz);
  const tgtEl = clamp(desiredElRad, -maxEl, maxEl);

  const curAz = ac.radarScanAzRad || 0;
  const curEl = ac.radarScanElRad || 0;
  const maxStepAz = MECH_SLEW_AZ_RAD_PER_SEC * Math.max(0.05, dt);
  const maxStepEl = MECH_SLEW_EL_RAD_PER_SEC * Math.max(0.05, dt);

  ac.radarScanAzRad = clamp(curAz + clamp(tgtAz - curAz, -maxStepAz, maxStepAz), -maxAz, maxAz);
  ac.radarScanElRad = clamp(curEl + clamp(tgtEl - curEl, -maxStepEl, maxStepEl), -maxEl, maxEl);
}

function computeNeonF2Dlz(ac: Aircraft, tr: RadarTrack, tgt: Aircraft): number {
  const closing = tr.closingSpeed;
  const altBonus = clamp((ac.pos.y - tgt.pos.y) * 0.40, -1800, 2600);
  const speedBonus = clamp((ac.speed - 550) * 12.0, -1600, 2400);

  let base: number;
  if (closing >= 600) {
    base = 22200 + clamp((closing - 600) * 6.5, 0, 3400);
  } else if (closing >= 220) {
    const t = (closing - 220) / 380;
    base = 17400 + t * 4800;
  } else {
    base = 15200 + clamp((closing - 80) * 10, -1600, 1800);
  }

  let vulnerableBonus = 0;
  if (tgt.rtbState === 'ROLLOUT' || tgt.rtbState === 'APPROACH') {
    vulnerableBonus = 2400;
  } else if (tgt.speed < 265 || tgt.airframeHp < 70) {
    vulnerableBonus = 2200;
  }

  return clamp(base + altBonus * 0.50 + speedBonus * 0.55 + vulnerableBonus, 14000, 27200);
}

function evalNotchGateScore(absVrad: number, gate: number): number {
  const ratio = absVrad / Math.max(12, gate);
  if (ratio >= 0.97) return 0;
  if (ratio <= 0.72) return 1 + 0.22 * (1 - ratio / 0.72);
  const t = (0.97 - ratio) / 0.25;
  return t * t;
}

function commandHeadingWithGLimit(
  ac: Aircraft,
  desiredHeading: number,
  maxTurnG: number,
  aeroMaxG: number
): void {
  const gLimit = Math.min(Math.max(1.05, maxTurnG), Math.max(1.05, aeroMaxG * 0.94));
  const cosP = Math.max(0.25, Math.cos(ac.pitch));
  const latG = Math.sqrt(Math.max(0.05, gLimit * gLimit - cosP * cosP));
  const effGain = 2.6 * Math.max(0.4, JET_TURN_RATE_MULT);
  const maxErr = ((latG * GRAVITY) / Math.max(100, ac.speed)) / effGain;
  const err = wrapAngle(desiredHeading - ac.heading);
  ac.targetHeading =
    Math.abs(err) <= maxErr
      ? desiredHeading
      : wrapAngle(ac.heading + Math.sign(err) * maxErr);
}

function commandPitchWithGLimit(
  ac: Aircraft,
  desiredPitch: number,
  maxPullUpG: number,
  agl: number,
  aeroMaxG: number
): void {
  if (desiredPitch <= ac.pitch || agl < 480) {
    ac.targetPitch = desiredPitch;
    return;
  }
  const gLimit = Math.min(Math.max(1.0, maxPullUpG), Math.max(1.0, aeroMaxG * 0.92));
  const cosP = Math.max(0.25, Math.cos(ac.pitch));
  const pullG = Math.sqrt(Math.max(0.08, gLimit * gLimit - cosP * cosP));
  const effGain = 2.4 * Math.max(0.4, JET_TURN_RATE_MULT);
  const maxErr = ((pullG * GRAVITY) / Math.max(100, ac.speed)) / effGain;
  const err = desiredPitch - ac.pitch;
  ac.targetPitch = err <= maxErr ? desiredPitch : ac.pitch + maxErr;
}

function solveNeonF23DNotch(
  ac: Aircraft,
  threatCount: number,
  desiredPitch: number,
  maxYawRate: number
): { heading: number; inPrimaryGate: boolean } {
  const speed = Math.max(160, ac.speed);
  const cp = Math.cos(desiredPitch);
  const sp = Math.sin(desiredPitch);
  const vy = speed * sp;
  const vh = speed * cp;

  let primaryIdx = -1;
  let maxUrg = -1;
  for (let k = 0; k < threatCount; k++) {
    if (_thActive[k] === 1 && _thUrgency[k] > maxUrg) {
      maxUrg = _thUrgency[k];
      primaryIdx = k;
    }
  }
  if (primaryIdx < 0) return { heading: ac.heading, inPrimaryGate: false };

  const primaryTti = clamp(_thTti[primaryIdx], 1.5, 24);
  const curVradPrimary = Math.abs(
    ac.vel.x * _thUx[primaryIdx] + ac.vel.y * _thUy[primaryIdx] + ac.vel.z * _thUz[primaryIdx]
  );
  const inPrimaryGate = curVradPrimary < _thGate[primaryIdx] * 0.78;
  const friendlyDir = ac.team === 0 ? Math.PI : 0;
  const wallLimit = MAP_HALF_SIZE - 8500;

  const evalCandidate = (hdg: number): number => {
    const vx = vh * Math.sin(hdg);
    const vz = -vh * Math.cos(hdg);

    let score = 0;
    for (let k = 0; k < threatCount; k++) {
      const vrad = Math.abs(vx * _thUx[k] + vy * _thUy[k] + vz * _thUz[k]);
      score += _thUrgency[k] * evalNotchGateScore(vrad, _thGate[k]);
    }

    const turnAngle = Math.abs(wrapAngle(hdg - ac.heading));
    const turnSec = turnAngle / Math.max(0.16, maxYawRate);
    const turnWeight = clamp(0.40 / Math.max(0.4, primaryTti * 0.14), 0.12, 0.65);
    score -= (turnSec / primaryTti) * maxUrg * turnWeight;

    const prevDelta = Math.abs(wrapAngle(hdg - ac.targetHeading));
    if (prevDelta < 0.32) {
      score += maxUrg * (inPrimaryGate ? 0.16 : 0.08) * (1 - prevDelta / 0.32);
    }
    if (inPrimaryGate && turnAngle > 1.35) {
      score -= maxUrg * 0.28;
    }

    const desiredSide = wrapAngle(_thHorizAz[primaryIdx] + ac.aiCrankSign * (Math.PI * 0.5));
    if (Math.abs(wrapAngle(hdg - desiredSide)) < 0.45) {
      score += maxUrg * 0.045;
    }
    score += maxUrg * 0.025 * Math.cos(wrapAngle(hdg - friendlyDir));

    if (Math.abs(ac.pos.x + vx * 6.0) > wallLimit || Math.abs(ac.pos.z + vz * 6.0) > wallLimit) {
      score -= maxUrg * 0.33;
    }

    return score;
  };

  let bestHdg = ac.heading;
  let bestScore = evalCandidate(ac.heading);

  const consider = (hdg: number): void => {
    const h = wrapAngle(hdg);
    const s = evalCandidate(h);
    if (s > bestScore) {
      bestScore = s;
      bestHdg = h;
    }
  };

  consider(ac.targetHeading);

  for (let k = 0; k < threatCount; k++) {
    const uh = Math.hypot(_thUx[k], _thUz[k]);
    const vhuh = vh * uh;
    if (vhuh < 1) continue;
    const cosArg = clamp((vy * _thUy[k]) / vhuh, -0.95, 0.95);
    const dAng = Math.acos(cosArg);
    consider(_thHorizAz[k] + dAng);
    consider(_thHorizAz[k] - dAng);
    consider(_thHorizAz[k] + dAng + 0.075);
    consider(_thHorizAz[k] - dAng - 0.075);
  }

  const STEP = (Math.PI * 2) / 180;
  for (let i = 0; i < 180; i++) {
    consider(-Math.PI + i * STEP);
  }
  const anchor = bestHdg;
  for (let j = -6; j <= 6; j++) {
    if (j !== 0) consider(anchor + j * 0.004363323129985824);
  }

  const relToPrimary = wrapAngle(bestHdg - _thHorizAz[primaryIdx]);
  ac.aiCrankSign = relToPrimary >= 0 ? 1 : -1;

  return { heading: bestHdg, inPrimaryGate };
}

/**
 * Gemini-Neon F2 — Fighter 2 Specialized Energy & Mechanical-Radar BVR Controller.
 */
export function stepGeminiNeonF2AI(
  ac: Aircraft,
  aircraft: Aircraft[],
  missiles: Missile[],
  friendlyField: Airfield,
  dt: number,
  fireMissile: NeonF2FireFn,
  fireIrs1m?: NeonF2FireIrs1mFn
): void {
  ac.aiTimer += dt;
  if (ac.aiBurstCooldown > 0) ac.aiBurstCooldown = Math.max(0, ac.aiBurstCooldown - dt);
  if (ac.aiNotchCommitTimer > 0) ac.aiNotchCommitTimer = Math.max(0, ac.aiNotchCommitTimer - dt);

  const groundNow = getTerrainHeight(ac.pos.x, ac.pos.z);
  const groundMid = getTerrainHeight(ac.pos.x + ac.vel.x * 1.4, ac.pos.z + ac.vel.z * 1.4);
  const groundFar = getTerrainHeight(ac.pos.x + ac.vel.x * 3.4, ac.pos.z + ac.vel.z * 3.4);
  const groundH = Math.max(groundNow, groundMid, groundFar);
  const agl = ac.pos.y - groundH;
  const trueAgl = ac.pos.y - groundNow;

  const speed = Math.max(JET_MIN_SPEED, ac.speed);
  const rho = airDensity(Math.max(0, ac.pos.y));
  const q = 0.5 * rho * speed * speed;
  const airframeRatio = clamp(ac.airframeHp / 100, 0, 1);
  const liftTurnMult = 0.52 + 0.48 * airframeRatio;
  const mass =
    JET_MASS_EMPTY +
    ac.missilesLeft * ARM1D_MASS_INIT +
    ac.irs1mLeft * IRS1M_MASS_INIT;
  const aeroMaxG = clamp(
    (q * JET_WING_AREA * JET_CL_MAX * liftTurnMult) / (mass * GRAVITY),
    0.15,
    JET_MAX_G_STRUCTURAL
  );
  const requiredLevelG = Math.max(0.15, Math.cos(ac.pitch));
  const spareTurnG =
    aeroMaxG > requiredLevelG
      ? Math.sqrt(Math.max(0, aeroMaxG * aeroMaxG - requiredLevelG * requiredLevelG))
      : 0;
  const maxYawRate = ((spareTurnG * GRAVITY) / Math.max(30, speed)) * JET_TURN_RATE_MULT;

  const computeSafeThrottle = (urgentThreat: boolean): number => {
    if (ac.ias < 350 && ac.engineHp > 5) return 0.94;
    if (ac.engineHp >= 99.9) return 1.0;
    if (urgentThreat) return ac.engineHp > 15 ? 0.90 : 0.80;
    if (ac.engineHp < 25 && trueAgl > 850 && ac.ias > 430) return 0.0;
    return 0.88;
  };

  // Clear zero-GC scratch arrays
  const acCount = Math.min(aircraft.length, MAX_AIRCRAFT);
  for (let i = 0; i < acCount; i++) {
    _ownInbound[i] = 0;
    _teamInbound[i] = 0;
    _activeShooters[i] = 0;
    _searchUsed[i] = 0;
  }
  const mslLimit = Math.min(missiles.length, MAX_MISSILES);
  for (let m = 0; m < mslLimit; m++) {
    _teamInterceptMsl[m] = 0;
  }

  // 1. Single-pass Link-16 friendly missile scan (excludes chaff/flare-seduced duds)
  let ownGuidedTargetId = -1;
  let ownGuidedMinDist = Infinity;
  let ownGuidedDatalinkTargetId = -1;
  let ownGuidedDatalinkDist = Infinity;
  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active || msl.team !== ac.team) continue;
    if (msl.targetIsMissile) {
      if (msl.targetId >= 0 && msl.targetId < MAX_MISSILES) {
        _teamInterceptMsl[msl.targetId] = 1;
      }
      continue;
    }
    if (msl.guidance === 'CHAFF_SEDUCED' || msl.guidance === 'FLARE_SEDUCED') continue;
    const tid = msl.targetId;
    if (tid >= 0 && tid < acCount) {
      _teamInbound[tid]++;
      if (msl.shooterId === ac.id) {
        _ownInbound[tid]++;
        const tgt = aircraft[tid];
        if (tgt && tgt.lifeState === 'ALIVE') {
          const md = Math.hypot(
            tgt.pos.x - msl.pos.x,
            tgt.pos.y - msl.pos.y,
            tgt.pos.z - msl.pos.z
          );
          if (md < ownGuidedMinDist) {
            ownGuidedMinDist = md;
            ownGuidedTargetId = tid;
          }
          if ((msl.guidance === 'DATALINK' || msl.guidance === 'IOG') && md < ownGuidedDatalinkDist) {
            ownGuidedDatalinkDist = md;
            ownGuidedDatalinkTargetId = tid;
          }
        }
      }
    }
  }

  // 2. Surgical self-defense anti-missile intercept + ±22° active snap-intercept candidate
  let interceptTrack: RadarTrack | null = null;
  let interceptDist = Infinity;
  let activeSnapTrack: RadarTrack | null = null;
  let activeSnapDist = Infinity;
  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    const msl = missiles[tr.targetId];
    if (!msl || !msl.active || msl.targetIsMissile || msl.targetId !== ac.id) continue;
    if (msl.guidance === 'CHAFF_SEDUCED') continue;
    if (tr.targetId >= 0 && tr.targetId < MAX_MISSILES && _teamInterceptMsl[tr.targetId] !== 0) {
      continue;
    }
    const mslSpeed = Math.hypot(tr.vx, tr.vy, tr.vz);
    const minAmmo = tr.dist < 13000 ? 1 : 2;
    if (ac.missilesLeft < minAmmo) continue;

    if (
      ac.fireCooldown <= 0 &&
      isWithinLaunchCone(tr) &&
      tr.dist >= 2200 &&
      tr.dist <= (mslSpeed > 760 ? 22500 : 16800)
    ) {
      if (tr.dist < interceptDist) {
        interceptDist = tr.dist;
        interceptTrack = tr;
      }
    } else if (
      msl.guidance === 'ACTIVE' &&
      tr.dist >= ACTIVE_SNAP_MIN_DIST &&
      tr.dist <= ACTIVE_SNAP_MAX_DIST &&
      Math.abs(tr.azRad) <= ACTIVE_SNAP_MAX_RAD &&
      Math.abs(tr.elRad) <= ACTIVE_SNAP_MAX_RAD &&
      tr.dist < activeSnapDist
    ) {
      activeSnapDist = tr.dist;
      activeSnapTrack = tr;
    }
  }
  if (interceptTrack) {
    ac.selectedTargetId = interceptTrack.targetId;
    ac.selectedTargetIsMissile = true;
    if (fireMissile(ac, interceptTrack.targetId, true)) {
      if (interceptTrack.targetId >= 0 && interceptTrack.targetId < MAX_MISSILES) {
        _teamInterceptMsl[interceptTrack.targetId] = 1;
      }
      activeSnapTrack = null;
    }
  }

  // 3. Build 3D multi-threat set (fusing radar tracks, active RWR seekers, and silent post-pitbull DATALINK!)
  let threatCount = 0;
  let activeThreats = 0;
  let nearestMslDist = Infinity;
  let nearestFrontMslBearing = 0;
  let nearestFrontMslEl = 0;
  let nearestFrontMslDist = Infinity;
  let hasFrontMsl = false;
  let nearestFrontSearchBearing = 0;
  let nearestFrontSearchDist = Infinity;
  let hasActiveRwrMsl = ac.hasMissileWarning || ac.hasSamWarning;
  let hasFrontSearch = false;
  const hasChaffAvailable = ac.chaffActiveTimer > 0 || ac.chaffLeft > 0;

  const addMissileThreat = (msl: Missile): boolean => {
    if (!msl.active || msl.team === ac.team || msl.targetIsMissile || msl.targetId !== ac.id) {
      return false;
    }
    if (msl.guidance === 'CHAFF_SEDUCED') return false;
    for (let k = 0; k < threatCount; k++) {
      if (_usedMissileIds[k] === msl.id) return false;
    }
    if (threatCount >= MAX_THREATS) return false;

    const bx = ac.pos.x - msl.pos.x;
    const by = ac.pos.y - msl.pos.y;
    const bz = ac.pos.z - msl.pos.z;
    const dist = Math.hypot(bx, by, bz);
    if (dist < 40) return false;
    const invD = 1 / dist;
    const ux = bx * invD;
    const uy = by * invD;
    const uz = bz * invD;

    const lookEl = Math.asin(clamp(uy, -1, 1));
    const lookUp = clamp((lookEl - 0.06) / 0.25, 0, 1);
    const baseGate = 40 * (1 - lookUp) + 18 * lookUp;
    const gate = hasChaffAvailable ? baseGate + 46 : baseGate;
    const mSp = Math.max(180, msl.speed);
    const tti = dist / mSp;
    const urgency = (msl.kind === 'SAM' ? 1.55 : 1.0) * (16000 / Math.max(1800, dist));

    const slot = threatCount;
    _usedMissileIds[slot] = msl.id;
    _thUx[slot] = ux;
    _thUy[slot] = uy;
    _thUz[slot] = uz;
    _thHorizAz[slot] = Math.atan2(-bx, bz);
    _thUrgency[slot] = urgency;
    _thGate[slot] = gate;
    _thTti[slot] = tti;
    _thActive[slot] = 1;
    threatCount++;
    activeThreats++;
    if (dist < nearestMslDist) nearestMslDist = dist;
    if (msl.shooterId >= 0 && msl.shooterId < acCount) {
      _activeShooters[msl.shooterId] = 1;
    }
    return true;
  };

  for (let t = 0; t < ac.tracks.length && threatCount < MAX_THREATS; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    const msl = missiles[tr.targetId];
    if (!msl || msl.guidance !== 'ACTIVE') continue;
    addMissileThreat(msl);
  }

  for (let r = 0; r < ac.rwrContacts.length && threatCount < MAX_THREATS; r++) {
    const contact = ac.rwrContacts[r];
    if (contact.type === 'SEARCH') {
      if (Math.abs(contact.bearingRad) < 1.15 && contact.dist < 42000) {
        hasFrontSearch = true;
        if (contact.dist < nearestFrontSearchDist) {
          nearestFrontSearchDist = contact.dist;
          nearestFrontSearchBearing = contact.bearingRad;
        }
      }
      continue;
    }
    hasActiveRwrMsl = true;
    if (contact.dist < nearestMslDist) nearestMslDist = contact.dist;
    const mslId = contact.sourceId - 1000;
    if (mslId < 0 || mslId >= missiles.length) continue;
    const msl = missiles[mslId];
    if (!msl) continue;
    if (Math.abs(contact.bearingRad) < 0.78 && contact.dist < 22000 && contact.dist < nearestFrontMslDist) {
      hasFrontMsl = true;
      nearestFrontMslDist = contact.dist;
      nearestFrontMslBearing = contact.bearingRad;
      const mHoriz = Math.max(10, Math.hypot(msl.pos.x - ac.pos.x, msl.pos.z - ac.pos.z));
      nearestFrontMslEl = Math.atan2(msl.pos.y - ac.pos.y, mHoriz) - ac.pitch;
    }
    if (msl.kind === 'SAM' ? msl.guidance !== 'DATALINK' : msl.guidance !== 'ACTIVE') continue;
    addMissileThreat(msl);
  }

  let searchEmitters = 0;
  if (activeThreats > 0) {
    for (let r = 0; r < ac.rwrContacts.length && searchEmitters < MAX_SEARCH_EMITTERS; r++) {
      const contact = ac.rwrContacts[r];
      if (contact.type !== 'SEARCH') continue;
      const shooterId = contact.sourceId;
      if (shooterId < 0 || shooterId >= acCount) continue;
      if (_activeShooters[shooterId] !== 1 || _searchUsed[shooterId] === 1) continue;
      const shooter = aircraft[shooterId];
      if (!shooter || shooter.lifeState !== 'ALIVE' || shooter.rtbState === 'REARMING') continue;

      const bx = ac.pos.x - shooter.pos.x;
      const by = ac.pos.y - shooter.pos.y;
      const bz = ac.pos.z - shooter.pos.z;
      const dist = Math.hypot(bx, by, bz);
      if (dist < 40 || threatCount >= MAX_THREATS) continue;
      const invD = 1 / dist;
      const ux = bx * invD;
      const uy = by * invD;
      const uz = bz * invD;
      const lookEl = Math.asin(clamp(uy, -1, 1));
      const lookUp = clamp((lookEl - 0.05) / 0.22, 0, 1);
      let gate = RADAR_NOTCH_SPEED_DOWN * (1 - lookUp) + RADAR_NOTCH_SPEED_UP * lookUp;
      if (hasChaffAvailable) gate += RADAR_NOTCH_CHAFF_BONUS;

      const slot = threatCount;
      _thUx[slot] = ux;
      _thUy[slot] = uy;
      _thUz[slot] = uz;
      _thHorizAz[slot] = Math.atan2(-bx, bz);
      _thUrgency[slot] = 0.22 * (16000 / Math.max(4000, dist));
      _thGate[slot] = gate;
      _thTti[slot] = dist / 900;
      _thActive[slot] = 0;
      threatCount++;
      searchEmitters++;
      _searchUsed[shooterId] = 1;
    }
  } else {
    // Silent Post-Pitbull DATALINK Defense:
    // Break launcher radar illumination when a notched missile silently falls back to DATALINK!
    for (let m = 0; m < missiles.length && threatCount < MAX_THREATS; m++) {
      const msl = missiles[m];
      if (
        !msl.active ||
        msl.kind !== 'ARM1D' ||
        msl.team === ac.team ||
        msl.targetIsMissile ||
        msl.targetId !== ac.id ||
        msl.guidance !== 'DATALINK' ||
        !msl.hasTriggeredPitbull
      ) {
        continue;
      }
      const mdx = ac.pos.x - msl.pos.x;
      const mdy = ac.pos.y - msl.pos.y;
      const mdz = ac.pos.z - msl.pos.z;
      const mDist = Math.hypot(mdx, mdy, mdz);
      if (mDist < 40 || mDist > 16500) continue;
      const mSp = Math.max(1, msl.speed);
      const cosOff = (mdx * msl.vel.x + mdy * msl.vel.y + mdz * msl.vel.z) / (mDist * mSp);
      if (cosOff < 0.72) continue;

      const shooterId = msl.shooterId;
      if (shooterId < 0 || shooterId >= acCount || _searchUsed[shooterId] === 1) continue;
      const shooter = aircraft[shooterId];
      if (!shooter || shooter.lifeState !== 'ALIVE' || shooter.rtbState === 'REARMING') continue;

      let painting = false;
      for (let r = 0; r < ac.rwrContacts.length; r++) {
        if (ac.rwrContacts[r].type === 'SEARCH' && ac.rwrContacts[r].sourceId === shooterId) {
          painting = true;
          break;
        }
      }
      if (!painting) continue;

      const bx = ac.pos.x - shooter.pos.x;
      const by = ac.pos.y - shooter.pos.y;
      const bz = ac.pos.z - shooter.pos.z;
      const dist = Math.hypot(bx, by, bz);
      if (dist < 40) continue;
      const invD = 1 / dist;
      const ux = bx * invD;
      const uy = by * invD;
      const uz = bz * invD;
      const lookEl = Math.asin(clamp(uy, -1, 1));
      const lookUp = clamp((lookEl - 0.05) / 0.22, 0, 1);
      let gate = RADAR_NOTCH_SPEED_DOWN * (1 - lookUp) + RADAR_NOTCH_SPEED_UP * lookUp;
      if (ac.chaffActiveTimer > 0) gate += RADAR_NOTCH_CHAFF_BONUS;

      const slot = threatCount;
      _thUx[slot] = ux;
      _thUy[slot] = uy;
      _thUz[slot] = uz;
      _thHorizAz[slot] = Math.atan2(-bx, bz);
      _thUrgency[slot] = 16000 / Math.max(1800, mDist);
      _thGate[slot] = gate;
      _thTti[slot] = mDist / Math.max(180, mSp);
      _thActive[slot] = 1;
      threatCount++;
      activeThreats++;
      if (mDist < nearestMslDist) nearestMslDist = mDist;
      _searchUsed[shooterId] = 1;
    }
  }

  // Helper: Passive ±75° HOBS IRS-1M dogfight shot (works even when enemy is outside the 50°×10° mechanical radar!)
  const tryFireIRS1M = (): boolean => {
    if (!fireIrs1m || ac.irs1mLeft <= 0 || ac.fireCooldown > 0) return false;
    let bestId = -1;
    let bestScore = Infinity;
    for (let i = 0; i < acCount; i++) {
      const tgt = aircraft[i];
      if (tgt.team === ac.team || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;
      if (!canIrs1mSeekerLockTarget(ac, tgt)) continue;
      const dx = tgt.pos.x - ac.pos.x;
      const dy = tgt.pos.y - ac.pos.y;
      const dz = tgt.pos.z - ac.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 150) continue;
      const closing =
        ((ac.vel.x - tgt.vel.x) * dx +
          (ac.vel.y - tgt.vel.y) * dy +
          (ac.vel.z - tgt.vel.z) * dz) /
        dist;
      const tgtAgl = tgt.pos.y - getTerrainHeight(tgt.pos.x, tgt.pos.z);
      const vulnerable =
        tgt.rtbState !== 'NONE' || tgt.speed < 265 || tgt.airframeHp < 70 || tgt.engineHp < 70;
      const irs1mDlz =
        clamp(6200 + clamp(closing, -250, 950) * 5.0, 3200, 10800) +
        (vulnerable || tgtAgl < 120 ? 1400 : 0);
      if (dist > irs1mDlz) continue;

      const ownIn = _ownInbound[i];
      const teamIn = _teamInbound[i];
      const ownCap = dist < 6200 ? 2 : 1;
      if (ownIn >= ownCap || teamIn >= 3) continue;

      let hasLiveRadar = false;
      for (let t = 0; t < ac.tracks.length; t++) {
        if (!ac.tracks[t].isMissile && ac.tracks[t].targetId === i && ac.tracks[t].memoryTimer === 0) {
          hasLiveRadar = true;
          break;
        }
      }
      const s =
        dist +
        teamIn * 3200 +
        ownIn * 5000 -
        (hasLiveRadar ? 0 : 2400) -
        (tgtAgl < 120 ? 1800 : 0) -
        (vulnerable ? 1200 : 0);
      if (s < bestScore) {
        bestScore = s;
        bestId = i;
      }
    }
    if (bestId >= 0 && fireIrs1m(ac, bestId)) {
      _ownInbound[bestId]++;
      _teamInbound[bestId]++;
      ac.aiBurstCooldown = 0.65;
      return true;
    }
    return false;
  };

  // Opportunistic Fox-3 on the Beam snapshot during defense/escape!
  const tryOpportunisticBeamShot = (): void => {
    if (tryFireIRS1M()) return;
    if (ac.missilesLeft <= 0 || ac.fireCooldown > 0 || ac.aiBurstCooldown > 0) return;
    let bestTr: RadarTrack | null = null;
    let bestScore = Infinity;
    for (let t = 0; t < ac.tracks.length; t++) {
      const tr = ac.tracks[t];
      if (tr.isMissile || tr.memoryTimer > 0 || !isWithinLaunchCone(tr) || tr.dist < 1800) continue;
      if (ac.missilesLeft === 1 && tr.dist > 16500) continue;
      const tid = tr.targetId;
      const tgt = tid >= 0 && tid < acCount ? aircraft[tid] : null;
      if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;
      const ownIn = _ownInbound[tid];
      const teamIn = _teamInbound[tid];
      const dlz = computeNeonF2Dlz(ac, tr, tgt);
      const ownCap = (tr.dist < 22000 && tr.closingSpeed > 520) || tr.dist < 13500 ? 2 : 1;
      if (tr.dist <= dlz && ownIn < ownCap && teamIn < 3) {
        const s = tr.dist + Math.abs(tr.azRad) * 8000 + teamIn * 8000 - clamp(tr.closingSpeed, -200, 1300) * 7.5;
        if (s < bestScore) {
          bestScore = s;
          bestTr = tr;
        }
      }
    }
    if (bestTr) {
      ac.selectedTargetId = bestTr.targetId;
      ac.selectedTargetIsMissile = false;
      if (fireMissile(ac, bestTr.targetId, false)) {
        if (bestTr.targetId >= 0 && bestTr.targetId < acCount) {
          _ownInbound[bestTr.targetId]++;
          _teamInbound[bestTr.targetId]++;
        }
        ac.aiBurstCooldown = 0.56;
      }
    }
  };

  const updateDishDuringDefense = (): void => {
    if (!RADAR_IS_MECHANICAL) return;
    // Only divert the dish to an active front missile if it is actually inside our snap-intercept cone!
    if (
      hasFrontMsl &&
      nearestFrontMslDist < 13500 &&
      Math.abs(nearestFrontMslBearing) <= ACTIVE_SNAP_MAX_RAD &&
      ac.missilesLeft >= 1
    ) {
      steerMechanicalDish(ac, nearestFrontMslBearing, nearestFrontMslEl, dt);
      return;
    }
    // Otherwise hold datalink on our guided target first so missiles stay off IOG
    if (ownGuidedDatalinkTargetId >= 0) {
      const tr = ac.tracks.find((t) => !t.isMissile && t.targetId === ownGuidedDatalinkTargetId);
      if (tr && Math.abs(tr.azRad) <= RADAR_GIMBAL_HALF_AZ_RAD) {
        const pred = predictTrackAnglesForDish(ac, tr);
        steerMechanicalDish(ac, pred.az, pred.el, dt);
        return;
      }
    }
    if (hasFrontMsl) {
      steerMechanicalDish(ac, nearestFrontMslBearing, nearestFrontMslEl, dt);
    } else if (hasFrontSearch) {
      steerMechanicalDish(ac, nearestFrontSearchBearing, -ac.pitch, dt);
    } else {
      steerMechanicalDish(ac, 0, -ac.pitch, dt);
    }
  };

  // 4. Airborne RTB monitoring
  const wasInRtb = ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH';
  if (wasInRtb) {
    if (!hasActiveRwrMsl && activeThreats === 0) {
      steerMechanicalDish(ac, 0, -ac.pitch, dt);
      return;
    }
    cancelRTB(ac);
    ac.aiPhase = 'NOTCH';
  }

  // 5. Stall-recovery safety override
  if (ac.ias < 295 && trueAgl > 180) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = -0.26;
    ac.throttle = ac.engineHp > 5 ? 0.94 : 0.0;
    steerMechanicalDish(ac, 0, -ac.pitch, dt);
    return;
  }

  // 6. Smart RTB evaluation
  const totalAmmo = ac.missilesLeft + ac.irs1mLeft;
  let hasCloseEnemyForIRS1M = false;
  if (ac.missilesLeft === 0 && ac.irs1mLeft > 0) {
    for (let i = 0; i < acCount; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      if (Math.hypot(e.pos.x - ac.pos.x, e.pos.y - ac.pos.y, e.pos.z - ac.pos.z) <= 15500) {
        hasCloseEnemyForIRS1M = true;
        break;
      }
    }
  }
  const wantsRTB =
    (ac.missilesLeft === 0 && !hasCloseEnemyForIRS1M && ownGuidedTargetId === -1) ||
    ac.engineHp < 44 ||
    (ac.airframeHp < 34 && totalAmmo <= 2);

  if (wantsRTB && !hasActiveRwrMsl && activeThreats === 0 && ac.aiNotchCommitTimer <= 0.1) {
    const fwdZ = friendlyField.center.z * 0.5;
    let fwdThreatened = false;
    for (let i = 0; i < aircraft.length; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      if (Math.hypot(e.pos.x - friendlyField.center.x, e.pos.z - fwdZ) < 15500) {
        fwdThreatened = true;
        break;
      }
    }
    engageRTB(ac, fwdThreatened ? 'MAIN' : 'FORWARD');
    ac.throttle = computeSafeThrottle(false);
    ac.radarMode = 'MANUAL';
    steerMechanicalDish(ac, 0, -ac.pitch, dt);
    return;
  }

  // 6.5. Active-Only ±22° Snap-Intercept Nudge (saves Fighter 2's slower 90° turn & keeps datalink!)
  if (
    activeSnapTrack &&
    hasActiveRwrMsl &&
    nearestMslDist >= ACTIVE_SNAP_MIN_DIST &&
    activeSnapTrack.dist <= nearestMslDist + 3500
  ) {
    const dx = activeSnapTrack.x - ac.pos.x;
    const dy = activeSnapTrack.y - ac.pos.y;
    const dz = activeSnapTrack.z - ac.pos.z;
    const horiz = Math.max(100, Math.hypot(dx, dz));
    commandHeadingWithGLimit(ac, Math.atan2(dx, -dz), ACTIVE_SNAP_TURN_G, aeroMaxG);
    const p = clamp(Math.atan2(dy, horiz), -0.44, 0.40);
    commandPitchWithGLimit(ac, agl < 420 ? Math.max(p, 0.14) : p, 3.4, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(true);
    ac.radarMode = 'TWS_AUTO';
    steerMechanicalDish(ac, activeSnapTrack.azRad, activeSnapTrack.elRad, dt);
    return;
  }

  // 7. Terminal Multi-Threat 3D Doppler Notch (+ free beam shots + silent DATALINK notch!)
  if (activeThreats > 0) {
    tryOpportunisticBeamShot();
    ac.aiPhase = 'NOTCH';
    ac.aiTimer = 0;

    const escapeHoldSec = clamp(
      (0.255 * Math.min(nearestMslDist, 18500)) / Math.max(290, speed),
      1.85,
      4.55
    );
    ac.aiNotchCommitTimer = Math.max(ac.aiNotchCommitTimer, escapeHoldSec);

    let notchPitch = -0.06;
    if (agl < 950) notchPitch = 0.14;
    else if (ac.ias < 460 && agl > 1100) notchPitch = -0.14;
    else if (ac.pos.y > 9600) notchPitch = -0.10;

    const sol = solveNeonF23DNotch(ac, threatCount, notchPitch, maxYawRate);
    // Crisp entry G until inside Doppler gate (offsets Fighter 2's -15% turn rate with -10% induced drag),
    // then immediately unloads to 1.6G once inside the gate!
    const entryG = nearestMslDist <= 9000 ? 9.4 : 7.4;
    commandHeadingWithGLimit(ac, sol.heading, sol.inPrimaryGate ? 1.6 : entryG, aeroMaxG);

    const safePitch = agl < 650 ? Math.max(notchPitch, ac.ias < 340 ? 0.16 : 0.30) : notchPitch;
    commandPitchWithGLimit(ac, safePitch, agl < 750 ? 3.5 : 2.4, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(true);
    ac.radarMode = 'MANUAL';
    updateDishDuringDefense();
    return;
  }

  // 7b. Distance-Scaled Post-Notch 1G Unloaded High-Speed Escape + Low-G Beam Micro-Aim
  if (ac.aiNotchCommitTimer > 0) {
    let incomingStillPointed = false;
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.team === ac.team || msl.targetIsMissile) continue;
      if (msl.targetId !== ac.id && msl.threatenedTargetId !== ac.id) continue;
      if (msl.guidance === 'CHAFF_SEDUCED') continue;
      const dx = ac.pos.x - msl.pos.x;
      const dy = ac.pos.y - msl.pos.y;
      const dz = ac.pos.z - msl.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 17500 || dist < 1) continue;
      const spM = Math.max(1, msl.speed);
      const cosAng = (dx * msl.vel.x + dy * msl.vel.y + dz * msl.vel.z) / (dist * spM);
      if (cosAng > 0.72) {
        incomingStillPointed = true;
        break;
      }
    }
    if (!incomingStillPointed) {
      ac.aiNotchCommitTimer = 0;
    }
  }

  if (ac.aiNotchCommitTimer > 0) {
    tryOpportunisticBeamShot();
    ac.aiPhase = 'NOTCH';
    const wallLimit = MAP_HALF_SIZE - 8000;
    const nearWall = Math.abs(ac.pos.x) > wallLimit || Math.abs(ac.pos.z) > wallLimit;

    let escapeHeading = nearWall ? Math.atan2(-ac.pos.x, -ac.pos.z) : ac.heading;
    let escapeG = 1.6;
    let microTr: RadarTrack | null = null;

    if (!nearWall && ac.missilesLeft >= 1 && ac.fireCooldown <= 0.15 && ac.aiBurstCooldown <= 0.15) {
      let microBest = Infinity;
      for (let t = 0; t < ac.tracks.length; t++) {
        const tr = ac.tracks[t];
        if (tr.isMissile || tr.memoryTimer > 0 || tr.dist < 1800) continue;
        if (ac.missilesLeft === 1 && tr.dist > 16500) continue;
        if (Math.abs(tr.azRad) > BEAM_MICRO_AIM_AZ_RAD || Math.abs(tr.elRad) > BEAM_MICRO_AIM_EL_RAD) {
          continue;
        }
        const tid = tr.targetId;
        const tgt = tid >= 0 && tid < acCount ? aircraft[tid] : null;
        if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;
        const ownIn = _ownInbound[tid];
        const teamIn = _teamInbound[tid];
        const dlz = computeNeonF2Dlz(ac, tr, tgt);
        const ownCap = (tr.dist < 22000 && tr.closingSpeed > 500) || tr.dist < 13500 ? 2 : 1;
        if (tr.dist <= dlz && ownIn < ownCap && teamIn < 3) {
          const s = tr.dist + Math.abs(tr.azRad) * 12000;
          if (s < microBest) {
            microBest = s;
            microTr = tr;
          }
        }
      }
      if (microTr) {
        escapeHeading = Math.atan2(microTr.x - ac.pos.x, -(microTr.z - ac.pos.z));
        escapeG = 2.4;
      }
    }

    commandHeadingWithGLimit(ac, escapeHeading, escapeG, aeroMaxG);
    const desiredAlt = clamp(
      ac.pos.y,
      Math.max(groundH + 650, 5600),
      9600
    );
    let pitch: number;
    if (microTr && agl > 550) {
      const mHoriz = Math.max(100, Math.hypot(microTr.x - ac.pos.x, microTr.z - ac.pos.z));
      pitch = clamp(Math.atan2(microTr.y - ac.pos.y, mHoriz), -0.32, 0.28);
    } else {
      pitch =
        ac.ias < 540 && agl > 1050
          ? -0.10
          : clamp((desiredAlt - ac.pos.y) / 3600, -0.16, 0.18);
    }
    if (agl < 680) {
      pitch = Math.max(pitch, ac.ias < 340 ? 0.16 : 0.30);
    }
    commandPitchWithGLimit(ac, pitch, agl < 750 ? 3.2 : 2.2, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(false);
    if (microTr) {
      ac.selectedTargetId = microTr.targetId;
      ac.selectedTargetIsMissile = false;
      ac.radarMode = 'TWS_AUTO';
      const pred = predictTrackAnglesForDish(ac, microTr);
      steerMechanicalDish(ac, pred.az, pred.el, dt);
    } else {
      ac.radarMode = 'MANUAL';
      updateDishDuringDefense();
    }
    return;
  }

  // Try passive HOBS IRS-1M before BVR targeting if equipped
  tryFireIRS1M();

  // 8. Target Selection (Smooth continuous scoring + strong hysteresis + Link-16 deconfliction)
  let bestSteerTrack: RadarTrack | null = null;
  let bestSteerScore = Infinity;
  let bestFireTrack: RadarTrack | null = null;
  let bestFireScore = Infinity;
  let bestDatalinkTrack: RadarTrack | null = null;

  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (tr.isMissile) continue;
    const tgt = aircraft[tr.targetId];
    if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

    if (
      (tr.targetId === ownGuidedDatalinkTargetId || tr.targetId === ownGuidedTargetId) &&
      tr.memoryTimer <= 2.5
    ) {
      const isBetter =
        !bestDatalinkTrack ||
        (tr.memoryTimer === 0 && bestDatalinkTrack.memoryTimer > 0) ||
        (tr.targetId === ownGuidedDatalinkTargetId &&
          bestDatalinkTrack.targetId !== ownGuidedDatalinkTargetId &&
          tr.memoryTimer <= bestDatalinkTrack.memoryTimer);
      if (isBetter) {
        bestDatalinkTrack = tr;
      }
    }

    const absAz = Math.abs(tr.azRad);
    const ownIn = tr.targetId < acCount ? _ownInbound[tr.targetId] : 0;
    const teamIn = tr.targetId < acCount ? _teamInbound[tr.targetId] : 0;

    let steerScore =
      tr.dist +
      absAz * 15500 +
      teamIn * 6800 +
      ownIn * 11500 -
      clamp(tr.closingSpeed, -200, 1200) * 6.5;

    if (tgt.rtbState !== 'NONE') steerScore -= 5500;
    if (tgt.airframeHp < 70 || tgt.engineHp < 70) steerScore -= 3200;
    if (tr.targetId === ac.selectedTargetId && !ac.selectedTargetIsMissile) {
      steerScore -= 6200;
    }
    if (tr.memoryTimer > 0) steerScore += 8500;

    if (steerScore < bestSteerScore) {
      bestSteerScore = steerScore;
      bestSteerTrack = tr;
    }

    if (
      ac.missilesLeft > 0 &&
      ac.fireCooldown <= 0 &&
      tr.memoryTimer === 0 &&
      isWithinLaunchCone(tr)
    ) {
      const dlz = computeNeonF2Dlz(ac, tr, tgt);
      const vulnerable =
        tgt.rtbState !== 'NONE' || tgt.speed < 265 || tgt.airframeHp < 70 || tgt.engineHp < 70;
      const ownCap =
        (tr.dist < 24000 && tr.closingSpeed > 450) || tr.dist < 15500 || vulnerable ? 2 : 1;
      const teamCap = 3;
      if (tr.dist <= dlz && tr.dist >= 1600 && ownIn < ownCap && teamIn < teamCap) {
        let fireScore =
          tr.dist +
          absAz * 8500 +
          teamIn * 9000 -
          clamp(tr.closingSpeed, -200, 1200) * 7.5;
        if (tgt.rtbState !== 'NONE') fireScore -= 4800;
        if (fireScore < bestFireScore) {
          bestFireScore = fireScore;
          bestFireTrack = tr;
        }
      }
    }
  }

  // Fallback global spatial awareness if mechanical radar hasn't spotted an enemy yet
  let fallbackWorldHdg = ac.team === 0 ? 0 : Math.PI;
  let fallbackDist = 55000;
  let fallbackAlt = 6800;
  let fallbackElRad = 0;
  let hasFallbackEnemy = false;

  if (!bestSteerTrack) {
    let bestEnemyScore = Infinity;
    for (let i = 0; i < aircraft.length; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      const dx = e.pos.x - ac.pos.x;
      const dy = e.pos.y - ac.pos.y;
      const dz = e.pos.z - ac.pos.z;
      const d = Math.hypot(dx, dz);
      const teamIn = e.id < acCount ? _teamInbound[e.id] : 0;
      const s = d + teamIn * 5500;
      if (s < bestEnemyScore) {
        bestEnemyScore = s;
        fallbackWorldHdg = Math.atan2(dx, -dz);
        fallbackDist = Math.hypot(d, dy);
        fallbackAlt = e.pos.y;
        fallbackElRad = Math.atan2(dy, Math.max(100, d)) - ac.pitch;
        hasFallbackEnemy = true;
      }
    }
  }

  // 9. Weapons Release (0.56s hot NEZ double-tap before snapping into Mechanical-Radar F-Pole!)
  if (bestFireTrack && ac.aiBurstCooldown <= 0) {
    ac.selectedTargetId = bestFireTrack.targetId;
    ac.selectedTargetIsMissile = false;
    if (fireMissile(ac, bestFireTrack.targetId, false)) {
      let ownAfter = 1;
      if (bestFireTrack.targetId < acCount) {
        _ownInbound[bestFireTrack.targetId]++;
        _teamInbound[bestFireTrack.targetId]++;
        ownAfter = _ownInbound[bestFireTrack.targetId];
      }
      const wantsDoubleTap =
        ((bestFireTrack.dist < 24000 && bestFireTrack.closingSpeed > 450) ||
          bestFireTrack.dist < 15500) &&
        ac.missilesLeft >= 1 &&
        ownAfter < 2;
      if (bestFireTrack.closingSpeed >= 240) {
        if (!wantsDoubleTap) {
          ac.aiPhase = 'CRANK';
          ac.aiTimer = 0;
        }
        ac.aiBurstCooldown = bestFireTrack.dist < 20000 ? 0.55 : 0.58;
      } else {
        ac.aiPhase = 'CLIMB_BVR';
        ac.aiBurstCooldown = 1.65;
      }
      ownGuidedTargetId = bestFireTrack.targetId;
      ownGuidedDatalinkTargetId = bestFireTrack.targetId;
      bestDatalinkTrack = bestFireTrack;
    }
  }

  // 10. Tactical Flight Geometry: High-Altitude Supersonic Interceptor Envelope
  let targetWorldHeading = fallbackWorldHdg;
  let targetDist = fallbackDist;
  let targetAlt = fallbackAlt;
  let targetHorizDist = fallbackDist;
  let targetClosing = 600;
  let directAimPitch = false;

  if (bestSteerTrack) {
    ac.selectedTargetId = bestSteerTrack.targetId;
    ac.selectedTargetIsMissile = false;
    const dx = bestSteerTrack.x - ac.pos.x;
    const dz = bestSteerTrack.z - ac.pos.z;
    targetHorizDist = Math.max(100, Math.hypot(dx, dz));
    targetWorldHeading = Math.atan2(dx, -dz);
    targetDist = bestSteerTrack.dist;
    targetAlt = bestSteerTrack.y;
    targetClosing = bestSteerTrack.closingSpeed;
  }

  const slotSide = (ac.id & 1) === 0 ? 1 : -1;
  const cruiseAlt = CRUISE_HIGH_ALT + (ac.id % 3) * 320;
  let desiredAlt = cruiseAlt;
  let headingOffset = 0;
  let turnGLimit = 1.8;

  const targetNearNose = bestSteerTrack !== null && Math.abs(bestSteerTrack.azRad) < 0.38;
  if (ac.ias < 500 && targetDist > 16500 && !targetNearNose) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = agl > 950 ? -0.12 : 0.06;
    ac.throttle = computeSafeThrottle(false);
    if (bestSteerTrack) {
      const pred = predictTrackAnglesForDish(ac, bestSteerTrack);
      steerMechanicalDish(ac, pred.az, pred.el, dt);
    } else {
      steerMechanicalDish(ac, 0, -ac.pitch, dt);
    }
    return;
  }

  const enemyFieldZ = -friendlyField.center.z;
  if (Math.hypot(ac.pos.x, ac.pos.z - enemyFieldZ) < 11000) {
    commandHeadingWithGLimit(
      ac,
      Math.atan2(friendlyField.center.x - ac.pos.x, -(friendlyField.center.z - ac.pos.z)),
      4.5,
      aeroMaxG
    );
    commandPitchWithGLimit(ac, 0.04, 2.1, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(false);
    steerMechanicalDish(ac, 0, -ac.pitch, dt);
    return;
  }

  const guidingHotTarget =
    bestDatalinkTrack !== null &&
    bestDatalinkTrack.closingSpeed >= 220 &&
    ownGuidedMinDist > 3500 &&
    ownGuidedMinDist < 29000;

  let smoothCrankPitch = false;
  if (ac.aiPhase === 'CRANK' && ac.aiTimer < 3.2 && (guidingHotTarget || hasFrontSearch)) {
    const refTr = bestDatalinkTrack ?? bestSteerTrack;
    if (refTr) {
      targetWorldHeading = Math.atan2(refTr.x - ac.pos.x, -(refTr.z - ac.pos.z));
      targetDist = refTr.dist;
      targetAlt = refTr.y;
      targetClosing = refTr.closingSpeed;
    }
    // Crank 58° — well inside ±75° gimbal (50° dish + 25° half-beam) and only 32° from a 90° notch!
    const maxSafeCrank = Math.max(0.45, RADAR_GIMBAL_HALF_AZ_RAD - 0.24);
    headingOffset = ac.aiCrankSign * clamp(1.02, 0.35, maxSafeCrank);
    desiredAlt = clamp(ac.pos.y, 7000, 9800);
    smoothCrankPitch = true;
    turnGLimit = Math.abs(wrapAngle(ac.heading - targetWorldHeading)) < 0.85 ? 4.4 : 1.8;
  } else {
    if (ac.aiPhase === 'CRANK' && (!guidingHotTarget || ac.aiTimer >= 3.2)) {
      ac.aiPhase = 'CLIMB_BVR';
    }

    if (targetDist > 32000) {
      headingOffset = slotSide * 0.28;
      desiredAlt = cruiseAlt;
      turnGLimit = 1.8;
    } else if (targetDist > 22500) {
      const isCold = targetClosing < 220 && !hasFrontSearch;
      headingOffset = isCold ? 0 : slotSide * 0.12;
      desiredAlt = clamp(Math.max(targetAlt + 900, 8400), 6800, 9900);
      turnGLimit = 2.6;
    } else {
      headingOffset = 0;
      desiredAlt = clamp(targetAlt + 600, Math.max(groundH + 650, 5200), 9600);
      directAimPitch = bestSteerTrack !== null && ac.missilesLeft > 0;
      turnGLimit = Math.abs(wrapAngle(targetWorldHeading - ac.heading)) > 0.16 ? 5.0 : 3.6;
    }
  }

  if (targetDist < 14500 && ac.missilesLeft > 0 && ac.aiPhase !== 'CRANK') {
    headingOffset *= 0.25;
    turnGLimit = 6.2;
  }

  if (!bestSteerTrack && !hasFallbackEnemy) {
    targetWorldHeading = Math.atan2(-ac.pos.x, -ac.pos.z);
    headingOffset = 0;
    turnGLimit = 1.8;
  }

  desiredAlt = Math.max(groundH + 450, desiredAlt);
  commandHeadingWithGLimit(ac, wrapAngle(targetWorldHeading + headingOffset), turnGLimit, aeroMaxG);

  let desiredPitch: number;
  if (directAimPitch && bestSteerTrack) {
    desiredPitch = clamp(Math.atan2(bestSteerTrack.y - ac.pos.y, targetHorizDist), -0.44, 0.42);
    if (agl < 650 && desiredPitch < 0.12) {
      desiredPitch = 0.18;
    }
  } else if (smoothCrankPitch) {
    desiredPitch = clamp((desiredAlt - ac.pos.y) / 5000, -0.09, 0.09);
  } else {
    desiredPitch = clamp((desiredAlt - ac.pos.y) / 3000, -0.32, 0.32);
  }

  if (agl < 520 && ac.pitch < 0.16) {
    desiredPitch = Math.max(desiredPitch, ac.ias < 340 ? 0.16 : 0.32);
  }

  commandPitchWithGLimit(
    ac,
    desiredPitch,
    agl < 750 ? 3.5 : directAimPitch ? 3.2 : 2.0,
    agl,
    aeroMaxG
  );
  ac.throttle = computeSafeThrottle(false);

  // 11. Active Mechanical Radar Dish Steering (TWS_AUTO + selective STT for datalink/notch/close duels)
  if (RADAR_IS_MECHANICAL) {
    const priorityTrack =
      ownGuidedDatalinkTargetId >= 0 && bestDatalinkTrack
        ? bestDatalinkTrack
        : bestSteerTrack ?? bestDatalinkTrack;

    if (priorityTrack) {
      const isActiveDatalink =
        ownGuidedDatalinkTargetId >= 0 && priorityTrack.targetId === ownGuidedDatalinkTargetId;
      const wantsStt =
        priorityTrack.memoryTimer <= 0.75 &&
        ((isActiveDatalink && (priorityTrack.dist < 30000 || priorityTrack.notchTimer > 0.2)) ||
          (priorityTrack.dist < 18500 && activeThreats === 0 && ac.missilesLeft > 0) ||
          (priorityTrack.notchTimer > 0.25 && priorityTrack.dist < 32000));

      ac.selectedTargetId = priorityTrack.targetId;
      ac.selectedTargetIsMissile = false;
      ac.radarMode = wantsStt ? 'STT' : 'TWS_AUTO';
      const pred = predictTrackAnglesForDish(ac, priorityTrack);
      steerMechanicalDish(ac, pred.az, pred.el, dt);
    } else if (hasFallbackEnemy) {
      ac.radarMode = 'MANUAL';
      const relAz = wrapAngle(fallbackWorldHdg - ac.heading);
      steerMechanicalDish(ac, relAz, fallbackElRad, dt);
    } else if (hasFrontSearch) {
      ac.radarMode = 'MANUAL';
      const barStep = Math.floor(ac.aiTimer / 0.85) % 3;
      const barOffset = (barStep - 1) * 0.075;
      steerMechanicalDish(ac, nearestFrontSearchBearing, -ac.pitch + barOffset, dt);
    } else {
      ac.radarMode = 'MANUAL';
      const azSweep = Math.sin(ac.aiTimer * 0.55 + ac.id) * 0.55;
      const barStep = Math.floor(ac.aiTimer / 0.9) % 3;
      const barOffset = (barStep - 1) * 0.075;
      steerMechanicalDish(ac, azSweep, -ac.pitch + barOffset, dt);
    }
  }
}
