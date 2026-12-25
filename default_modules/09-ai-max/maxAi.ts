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

// Live modded simulation parameters & helpers synced on every stepMaxAI invocation
let ARM1D_MASS_INIT = 161.0;
let GRAVITY = 9.80665;
let JET_CL_MAX = 1.45;
let JET_MASS_EMPTY = 21500;
let JET_MAX_G_STRUCTURAL = 11.5;
let JET_MIN_SPEED = 18;
let JET_WING_AREA = 56;
let MAP_HALF_SIZE = 95000;
let IRS1M_MASS_INIT = 105.0;
let RADAR_HALF_AZ_RAD = (75 * Math.PI) / 180;
let RADAR_NOTCH_CHAFF_BONUS = 52;
let RADAR_NOTCH_SPEED_DOWN = 48;
let RADAR_NOTCH_SPEED_UP = 22;

let getTerrainHeight: (x: number, z: number) => number = () => 0;
let airDensity: (altMeters: number) => number = () => 1.225;
let cancelRTB: (ac: Aircraft) => void = () => {};
let engageRTB: (ac: Aircraft, airfieldKind?: AirfieldKind) => void = () => {};
let canIrs1mSeekerLockTarget: (shooter: Aircraft, target: Aircraft) => boolean = () => false;

function syncHelpers(h: AiStepHelpers): void {
  GRAVITY = h.gravity;
  MAP_HALF_SIZE = h.mapHalfSize;
  ARM1D_MASS_INIT = h.arm1dConfig.massInit;
  IRS1M_MASS_INIT = h.irs1mConfig.massInit;
  JET_CL_MAX = h.aircraftConfig.clMax;
  JET_MASS_EMPTY = h.aircraftConfig.massEmpty;
  JET_MAX_G_STRUCTURAL = h.aircraftConfig.maxGStructural;
  JET_MIN_SPEED = h.aircraftConfig.minSpeed;
  JET_WING_AREA = h.aircraftConfig.wingArea;
  RADAR_HALF_AZ_RAD = (h.aircraftConfig.radar.halfAzDeg * Math.PI) / 180;
  RADAR_NOTCH_CHAFF_BONUS = h.aircraftConfig.radar.notchChaffBonus;
  RADAR_NOTCH_SPEED_DOWN = h.aircraftConfig.radar.notchSpeedDown;
  RADAR_NOTCH_SPEED_UP = h.aircraftConfig.radar.notchSpeedUp;
  getTerrainHeight = h.getTerrainHeight;
  airDensity = h.airDensity;
  cancelRTB = h.cancelRTB;
  engageRTB = h.engageRTB;
  canIrs1mSeekerLockTarget = h.canIrs1mSeekerLockTarget;
}

export function stepMaxFromContext(ctx: AiStepContext): void {
  syncHelpers(ctx.helpers);
  stepMaxAI(ctx.ac, ctx.aircraft, ctx.missiles, ctx.friendlyField, ctx.dt, ctx.fireMissile, ctx.fireIrs1m);
}

const LAUNCH_HALF_CONE_RAD = (13.5 * Math.PI) / 180;
const ACTIVE_SNAP_MAX_RAD = 0.38; // ~21.8°: faster to snap 8° & swat an active Pitbull than turn 75° into notch
const ACTIVE_SNAP_MIN_DIST = 4200;
const ACTIVE_SNAP_MAX_DIST = 16500;
const ACTIVE_SNAP_TURN_G = 7.5;
const BEAM_MICRO_AIM_AZ_RAD = 0.38;
const BEAM_MICRO_AIM_EL_RAD = 0.34;
const MAX_THREATS = 16;
const MAX_AIRCRAFT = 128;
const MAX_MISSILES = 1024;
const MAX_SEARCH_EMITTERS = 4;
const CRANK_ANGLE = 1.12;
const CRANK_TIME = 3.0;
const CRUISE_LOOKUP_ALT = 4200; // Mid-altitude Look-Up Doppler & dense-air turn-authority sweet spot

// Pre-allocated zero-GC scratch buffers shared across 7.5 Hz staggered AI updates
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

export interface MaxFireFn {
  (shooter: Aircraft, targetId: number, targetIsMissile?: boolean): boolean;
}

export interface MaxFireIrs1mFn {
  (shooter: Aircraft, targetId: number): boolean;
}

function isWithinLaunchCone(tr: RadarTrack): boolean {
  return (
    Math.abs(tr.azRad) <= LAUNCH_HALF_CONE_RAD &&
    Math.abs(tr.elRad) <= LAUNCH_HALF_CONE_RAD
  );
}

/**
 * Threshold gate-satisfaction score: strictly zero outside the seeker Doppler gate so
 * incompatible multi-angle threats never pull the jet into a lethal midpoint dead-zone.
 */
function notchGateScore(absVrad: number, gate: number): number {
  const ratio = absVrad / Math.max(12, gate);
  if (ratio >= 0.97) return 0;
  if (ratio <= 0.72) return 1 + 0.22 * (1 - ratio / 0.72);
  const t = (0.97 - ratio) / 0.25;
  return t * t;
}

/**
 * Aerodynamic & energy-preserving G-limited yaw steering (from Gemini-Neon + DS41 Apex).
 * Converts a target G budget into a heading-error cap so routine maneuvers avoid 11.5G drag spikes.
 */
function limitHeadingToG(
  ac: Aircraft,
  desiredHeading: number,
  maxTurnG: number,
  aeroMaxG: number
): void {
  const gLimit = Math.min(Math.max(1.05, maxTurnG), Math.max(1.05, aeroMaxG * 0.94));
  const cosPitch = Math.max(0.25, Math.cos(ac.pitch));
  const lateralG = Math.sqrt(Math.max(0.05, gLimit * gLimit - cosPitch * cosPitch));
  const maxYawRate = (lateralG * GRAVITY) / Math.max(100, ac.speed);
  const maxError = maxYawRate / 2.6;
  const error = wrapAngle(desiredHeading - ac.heading);
  ac.targetHeading =
    Math.abs(error) <= maxError
      ? desiredHeading
      : wrapAngle(ac.heading + Math.sign(error) * maxError);
}

/**
 * Aerodynamic & energy-preserving upward pitch G-limiter (downward unload & low-AGL pullout uncapped).
 */
function limitPitchToG(
  ac: Aircraft,
  desiredPitch: number,
  maxPullG: number,
  agl: number,
  aeroMaxG: number
): void {
  if (desiredPitch <= ac.pitch || agl < 480) {
    ac.targetPitch = desiredPitch;
    return;
  }
  const gLimit = Math.min(Math.max(1.0, maxPullG), Math.max(1.0, aeroMaxG * 0.92));
  const cosPitch = Math.max(0.25, Math.cos(ac.pitch));
  const pullG = Math.sqrt(Math.max(0.08, gLimit * gLimit - cosPitch * cosPitch));
  const maxRate = ((pullG * GRAVITY) / Math.max(100, ac.speed)) / 2.4;
  const error = desiredPitch - ac.pitch;
  ac.targetPitch = error <= maxRate ? desiredPitch : ac.pitch + maxRate;
}

/**
 * MAX Dynamic Launch Zone (DLZ): fuses aspect closing speed, altitude & Mach launch energy,
 * vulnerable/RTB target finishing bonus, and steep look-down multipath discipline vs deck huggers.
 */
export function computeMaxDlz(ac: Aircraft, tr: RadarTrack, tgt: Aircraft): number {
  const closing = tr.closingSpeed;
  const altBonus = clamp((ac.pos.y - tgt.pos.y) * 0.45, -2200, 3300);
  const speedBonus = clamp((ac.speed - 560) * 12, -1800, 2600);

  let base: number;
  if (closing >= 600) {
    base = 23200 + clamp((closing - 600) * 7.6, 0, 4200);
  } else if (closing >= 220) {
    const t = (closing - 220) / 380;
    base = 18000 + t * 5200;
  } else {
    base = 16000 + clamp((closing - 80) * 11, -1600, 2000);
  }

  let vulnerableBonus = 0;
  if (tgt.rtbState === 'ROLLOUT' || tgt.rtbState === 'APPROACH') {
    vulnerableBonus = 2400;
  } else if (tgt.speed < 265 || tgt.airframeHp < 70) {
    vulnerableBonus = 2200;
  }

  let dlz = clamp(base + altBonus * 0.55 + speedBonus * 0.55 + vulnerableBonus, 14500, 29500);

  // Against <68m AGL multipath deck huggers, wait for a steep dive slope so ARM-1D punches through
  if (tgt.rtbState === 'NONE') {
    const tgtAgl = tgt.pos.y - getTerrainHeight(tgt.pos.x, tgt.pos.z);
    if (tgtAgl < 68) {
      const horiz = Math.max(1, Math.hypot(tgt.pos.x - ac.pos.x, tgt.pos.z - ac.pos.z));
      const slope = (ac.pos.y - tgt.pos.y) / horiz;
      if (slope < 0.28) dlz = Math.min(dlz, 17500);
      else if (slope < 0.44) dlz = Math.min(dlz, 22000);
    }
  }

  return dlz;
}

/**
 * High-Resolution 3D Gate-Satisfaction Multi-Threat Doppler-Null Solver.
 *
 * Fuses AESA forward missile tracks, 360° active RWR seekers, and active-shooter parent
 * datalink radars, then searches analytical 3D zero-Doppler candidates + 2° coarse sweep +
 * 0.25° local refinement with turn-time feasibility and heading-continuity hysteresis.
 */
function solveMax3DNotch(
  ac: Aircraft,
  threatCount: number,
  solvePitch: number,
  maxYawRate: number
): { heading: number; primaryInGate: boolean } {
  const speed = Math.max(160, ac.speed);
  const cosPitch = Math.cos(solvePitch);
  const sinPitch = Math.sin(solvePitch);
  const horizontalSpeed = speed * cosPitch;
  const verticalSpeed = speed * sinPitch;

  let primaryIdx = -1;
  let primaryUrgency = -1;
  for (let i = 0; i < threatCount; i++) {
    if (_thActive[i] === 1 && _thUrgency[i] > primaryUrgency) {
      primaryUrgency = _thUrgency[i];
      primaryIdx = i;
    }
  }
  if (primaryIdx < 0) return { heading: ac.heading, primaryInGate: false };

  const primaryGate = _thGate[primaryIdx];
  const primaryTti = clamp(_thTti[primaryIdx], 1.5, 24);
  const currentVrad = Math.abs(
    ac.vel.x * _thUx[primaryIdx] +
      ac.vel.y * _thUy[primaryIdx] +
      ac.vel.z * _thUz[primaryIdx]
  );
  const primaryInGate = currentVrad < primaryGate * 0.78;
  const friendlyDir = ac.team === 0 ? Math.PI : 0;
  const wallLimit = MAP_HALF_SIZE - 8500;

  const scoreCandidate = (heading: number): number => {
    const vx = horizontalSpeed * Math.sin(heading);
    const vz = -horizontalSpeed * Math.cos(heading);

    let score = 0;
    for (let i = 0; i < threatCount; i++) {
      const radial = Math.abs(
        vx * _thUx[i] + verticalSpeed * _thUy[i] + vz * _thUz[i]
      );
      score += _thUrgency[i] * notchGateScore(radial, _thGate[i]);
    }

    const turnAngle = Math.abs(wrapAngle(heading - ac.heading));
    const turnSeconds = turnAngle / Math.max(0.18, maxYawRate);
    const turnWeight = clamp(0.38 / Math.max(0.4, primaryTti * 0.14), 0.12, 0.62);
    score -= (turnSeconds / primaryTti) * primaryUrgency * turnWeight;

    const previousDelta = Math.abs(wrapAngle(heading - ac.targetHeading));
    if (previousDelta < 0.32) {
      score +=
        primaryUrgency * (primaryInGate ? 0.16 : 0.08) * (1 - previousDelta / 0.32);
    }
    if (primaryInGate && turnAngle > 1.35) {
      score -= primaryUrgency * 0.28;
    }

    const desiredSide = wrapAngle(_thHorizAz[primaryIdx] + ac.aiCrankSign * (Math.PI * 0.5));
    if (Math.abs(wrapAngle(heading - desiredSide)) < 0.45) {
      score += primaryUrgency * 0.045;
    }

    score += primaryUrgency * 0.025 * Math.cos(wrapAngle(heading - friendlyDir));

    if (
      Math.abs(ac.pos.x + vx * 6.0) > wallLimit ||
      Math.abs(ac.pos.z + vz * 6.0) > wallLimit
    ) {
      score -= primaryUrgency * 0.33;
    }

    return score;
  };

  let bestHeading = ac.heading;
  let bestScore = scoreCandidate(bestHeading);

  const consider = (heading: number): void => {
    const h = wrapAngle(heading);
    const score = scoreCandidate(h);
    if (score > bestScore) {
      bestScore = score;
      bestHeading = h;
    }
  };

  consider(ac.targetHeading);

  for (let i = 0; i < threatCount; i++) {
    const uh = Math.hypot(_thUx[i], _thUz[i]);
    const vhuh = horizontalSpeed * uh;
    if (vhuh < 1) continue;
    const cosArg = clamp((verticalSpeed * _thUy[i]) / vhuh, -0.95, 0.95);
    const offset = Math.acos(cosArg);
    consider(_thHorizAz[i] + offset);
    consider(_thHorizAz[i] - offset);
    consider(_thHorizAz[i] + offset + 0.075);
    consider(_thHorizAz[i] - offset - 0.075);
  }

  const coarseStep = (Math.PI * 2) / 180;
  for (let i = 0; i < 180; i++) {
    consider(-Math.PI + i * coarseStep);
  }
  const anchor = bestHeading;
  for (let i = -6; i <= 6; i++) {
    if (i !== 0) consider(anchor + i * 0.004363323129985824);
  }

  const relativeToPrimary = wrapAngle(bestHeading - _thHorizAz[primaryIdx]);
  ac.aiCrankSign = relativeToPrimary >= 0 ? 1 : -1;
  return { heading: bestHeading, primaryInGate };
}

/**
 * MAX v2 — Unified Apex BVR Fighter Controller.
 *
 * Builds on MAX's dual-channel G-limited energy control, 3D multi-threat Doppler-null solver,
 * opportunistic Fox-3-on-the-beam release, and active-only snap-intercept with four major upgrades:
 * 1. Mid-Altitude Look-Up Doppler Envelope (4.2 km): exploits clear-sky look-up Doppler asymmetry
 *    (narrowing enemy 3-9 notch gates while widening our own in ground clutter) and denser-air turn
 *    authority / lower induced drag, while retaining automatic high-altitude climb vs deck huggers.
 * 2. Silent Post-Pitbull DATALINK Defense: when an active missile is notched and silently falls back
 *    to launcher datalink (dropping off RWR MSL alerts), notches the illuminating launcher's SEARCH
 *    radar to sever datalink guidance and force blind IOG coasting.
 * 3. IRCCM IRS-1M Mastery: cuts throttle just below WEP (0.90) on MAW/radar-detected close IRS-1Ms
 *    so auto-flares defeat IRCCM with zero airbrake drag, excludes FLARE_SEDUCED decoys from Link-16
 *    census, and fires instant ±75° HOBS IRS-1M shots without ARM-1D burst-cooldown gating.
 * 4. Hardened Predictive Terrain Avoidance & SAM Guidance Handling across Alpine terrain.
 */
export function stepMaxAI(
  ac: Aircraft,
  aircraft: Aircraft[],
  missiles: Missile[],
  friendlyField: Airfield,
  dt: number,
  fireMissile: MaxFireFn,
  fireIrs1m?: MaxFireIrs1mFn
): void {
  ac.aiTimer += dt;
  if (ac.aiBurstCooldown > 0) ac.aiBurstCooldown = Math.max(0, ac.aiBurstCooldown - dt);
  if (ac.aiNotchCommitTimer > 0) {
    ac.aiNotchCommitTimer = Math.max(0, ac.aiNotchCommitTimer - dt);
  }

  // 3-point predictive terrain clearance (handles West Alpine ridges cleanly at 4.2 km envelope)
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
  const maxYawRate = (spareTurnG * GRAVITY) / Math.max(30, speed);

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
  const mslCount = Math.min(missiles.length, MAX_MISSILES);
  for (let i = 0; i < mslCount; i++) {
    _teamInterceptMsl[i] = 0;
  }

  // 1. Link-16 census (CHAFF_SEDUCED & FLARE_SEDUCED excluded so decoyed targets are re-engaged immediately)
  let ownGuidedTargetId = -1;
  let ownGuidedMinDist = Infinity;
  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active || msl.team !== ac.team) continue;
    if (msl.targetIsMissile) {
      if (msl.targetId >= 0 && msl.targetId < MAX_MISSILES) {
        _teamInterceptMsl[msl.targetId] = 1;
      }
      continue;
    }

    const tid = msl.targetId;
    if (tid >= 0 && tid < acCount) {
      if (msl.guidance !== 'CHAFF_SEDUCED' && msl.guidance !== 'FLARE_SEDUCED') {
        _teamInbound[tid]++;
        if (msl.shooterId === ac.id) _ownInbound[tid]++;
      }
      if (msl.shooterId === ac.id) {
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
        }
      }
    }
  }

  // 1b. Close-range IRCCM threat detection (MAW <= 4.5 km burning or AESA-tracked IRS-1M <= 5.5 km)
  let hasCloseIrThreat = false;
  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active || msl.kind !== 'IRS1M' || msl.team === ac.team) continue;
    if (msl.guidance !== 'IR_LOCK' || msl.targetId !== ac.id) continue;
    const d = Math.hypot(msl.pos.x - ac.pos.x, msl.pos.y - ac.pos.y, msl.pos.z - ac.pos.z);
    if (msl.motorBurning && d <= 4500) {
      hasCloseIrThreat = true;
      break;
    }
    if (d <= 5500) {
      for (let t = 0; t < ac.tracks.length; t++) {
        if (ac.tracks[t].isMissile && ac.tracks[t].targetId === msl.id && ac.tracks[t].memoryTimer === 0) {
          hasCloseIrThreat = true;
          break;
        }
      }
      if (hasCloseIrThreat) break;
    }
  }

  // Drop just below afterburner (0.95) to cut thermal signature ~45% with zero airbrake drag so auto-flares work
  const applyIrThrottle = (baseThrottle: number): number =>
    hasCloseIrThreat && ac.flaresLeft > 0 ? Math.min(baseThrottle, 0.90) : baseThrottle;

  // 2. Surgical anti-missile point defense (skips CHAFF_SEDUCED duds, uses last round inside 10 km)
  //    + Active-Only Snap-Intercept candidate detection for Pitbulls within ±22° of nose.
  let interceptTrack: RadarTrack | null = null;
  let interceptDist = Infinity;
  let activeSnapTrack: RadarTrack | null = null;
  let activeSnapScore = Infinity;

  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    const msl = missiles[tr.targetId];
    if (!msl || !msl.active || msl.targetIsMissile || msl.targetId !== ac.id) continue;
    if (msl.guidance === 'CHAFF_SEDUCED' || msl.guidance === 'FLARE_SEDUCED') continue;
    if (tr.targetId < MAX_MISSILES && _teamInterceptMsl[tr.targetId] !== 0) continue;

    const mslSpeed = Math.hypot(tr.vx, tr.vy, tr.vz);
    const limit = mslSpeed > 760 ? 22000 : 16500;
    const minAmmo = tr.dist < 10000 ? 1 : 2;

    if (
      ac.missilesLeft >= minAmmo &&
      ac.fireCooldown <= 0 &&
      isWithinLaunchCone(tr) &&
      tr.dist >= 2200 &&
      tr.dist <= limit
    ) {
      if (tr.dist < interceptDist) {
        interceptDist = tr.dist;
        interceptTrack = tr;
      }
    } else if (
      msl.guidance === 'ACTIVE' &&
      ac.missilesLeft >= (tr.dist < 11000 ? 1 : 2) &&
      ac.fireCooldown <= 0.25 &&
      tr.dist >= ACTIVE_SNAP_MIN_DIST &&
      tr.dist <= ACTIVE_SNAP_MAX_DIST &&
      tr.closingSpeed > 350 &&
      Math.abs(tr.azRad) <= ACTIVE_SNAP_MAX_RAD &&
      Math.abs(tr.elRad) <= ACTIVE_SNAP_MAX_RAD
    ) {
      const s = tr.dist + Math.hypot(tr.azRad, tr.elRad) * 14000;
      if (s < activeSnapScore) {
        activeSnapScore = s;
        activeSnapTrack = tr;
      }
    }
  }
  if (interceptTrack) {
    ac.selectedTargetId = interceptTrack.targetId;
    ac.selectedTargetIsMissile = true;
    if (fireMissile(ac, interceptTrack.targetId, true)) {
      if (interceptTrack.targetId >= 0 && interceptTrack.targetId < MAX_MISSILES) {
        _teamInterceptMsl[interceptTrack.targetId] = 1;
      }
    }
    activeSnapTrack = null;
  }

  // 3. Fused 3D threat construction: AESA + 360° RWR active seekers + active-shooter datalink radars
  let threatCount = 0;
  let activeThreats = 0;
  let nearestMslDist = Infinity;
  let hasActiveRwrMsl = ac.hasMissileWarning || ac.hasSamWarning;
  let hasFrontSearch = false;

  const addMissileThreat = (msl: Missile): boolean => {
    if (threatCount >= MAX_THREATS) return false;
    const isValidGuidance =
      msl.kind === 'SAM' ? msl.guidance === 'DATALINK' : msl.guidance === 'ACTIVE';
    if (
      !msl.active ||
      !isValidGuidance ||
      msl.team === ac.team ||
      msl.targetIsMissile ||
      msl.targetId !== ac.id
    ) {
      return false;
    }
    for (let i = 0; i < threatCount; i++) {
      if (_usedMissileIds[i] === msl.id) return false;
    }

    const bx = ac.pos.x - msl.pos.x;
    const by = ac.pos.y - msl.pos.y;
    const bz = ac.pos.z - msl.pos.z;
    const dist = Math.hypot(bx, by, bz);
    if (dist < 40 || dist > 36000) return false;

    const invDist = 1 / dist;
    const ux = bx * invDist;
    const uy = by * invDist;
    const uz = bz * invDist;
    const lookEl = Math.asin(clamp(uy, -1, 1));
    const lookUp = clamp((lookEl - 0.06) / 0.25, 0, 1);
    let gate = 40 * (1 - lookUp) + 18 * lookUp;
    if (ac.chaffActiveTimer > 0 || ac.chaffLeft > 0) gate += 46;

    const closing = Math.max(
      120,
      (msl.vel.x - ac.vel.x) * ux +
        (msl.vel.y - ac.vel.y) * uy +
        (msl.vel.z - ac.vel.z) * uz
    );
    const tti = dist / closing;
    const typeFactor = msl.kind === 'SAM' ? 1.55 : 1.0;
    const urgency = typeFactor * (16000 / Math.max(1800, dist));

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
      if (Math.abs(contact.bearingRad) < 1.15 && contact.dist < 38000) {
        hasFrontSearch = true;
      }
      continue;
    }
    hasActiveRwrMsl = true;
    if (contact.dist < nearestMslDist) nearestMslDist = contact.dist;
    const mslId = contact.sourceId - 1000;
    if (mslId < 0 || mslId >= missiles.length) continue;
    const msl = missiles[mslId];
    if (!msl) continue;
    if (msl.kind === 'SAM' ? msl.guidance !== 'DATALINK' : msl.guidance !== 'ACTIVE') continue;
    addMissileThreat(msl);
  }

  let searchEmitters = 0;
  if (activeThreats > 0) {
    for (
      let r = 0;
      r < ac.rwrContacts.length && searchEmitters < MAX_SEARCH_EMITTERS;
      r++
    ) {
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
      const invDist = 1 / dist;
      const ux = bx * invDist;
      const uy = by * invDist;
      const uz = bz * invDist;
      const lookEl = Math.asin(clamp(uy, -1, 1));
      const lookUp = clamp((lookEl - 0.05) / 0.22, 0, 1);
      let gate =
        RADAR_NOTCH_SPEED_DOWN * (1 - lookUp) + RADAR_NOTCH_SPEED_UP * lookUp;
      if (ac.chaffActiveTimer > 0 || ac.chaffLeft > 0) gate += RADAR_NOTCH_CHAFF_BONUS;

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
    // Post-Pitbull Silent DATALINK Threat Defense:
    // When we notch an ACTIVE missile, it drops off RWR MSL alerts and silently falls back to launcher DATALINK.
    // If the launcher's SEARCH radar is still painting us on RWR while its post-pitbull missile closes inside 16.5 km,
    // notch the launcher radar to sever datalink and force the missile into blind IOG!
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
      const invDist = 1 / dist;
      const ux = bx * invDist;
      const uy = by * invDist;
      const uz = bz * invDist;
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

  // 4. Airborne RTB monitoring
  const wasInRtb = ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH';
  if (wasInRtb) {
    if (!hasActiveRwrMsl && activeThreats === 0) {
      if (hasCloseIrThreat && ac.flaresLeft > 0) {
        ac.throttle = applyIrThrottle(ac.throttle);
      }
      return;
    }
    cancelRTB(ac);
    ac.aiPhase = 'NOTCH';
  }

  // 5. Aerodynamic stall recovery
  if (ac.ias < 295 && trueAgl > 180) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = -0.26;
    ac.throttle = ac.engineHp > 5 ? 0.94 : 0.0;
    return;
  }

  // 6. Smart RTB decision
  const totalAmmo = ac.missilesLeft + ac.irs1mLeft;
  let hasCloseEnemyForIRS1M = false;
  if (ac.missilesLeft === 0 && ac.irs1mLeft > 0) {
    for (let i = 0; i < acCount; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      if (
        Math.hypot(e.pos.x - ac.pos.x, e.pos.y - ac.pos.y, e.pos.z - ac.pos.z) <= 16000
      ) {
        hasCloseEnemyForIRS1M = true;
        break;
      }
    }
  }
  const wantsRTB =
    (ac.missilesLeft === 0 && !hasCloseEnemyForIRS1M && ownGuidedTargetId === -1) ||
    ac.engineHp < 44 ||
    (ac.airframeHp < 34 && totalAmmo <= 3);
  if (wantsRTB && !hasActiveRwrMsl && activeThreats === 0 && ac.aiNotchCommitTimer <= 0.1) {
    const fwdZ = friendlyField.center.z * 0.5;
    let fwdThreatened = false;
    for (let i = 0; i < aircraft.length; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      if (Math.hypot(e.pos.x, e.pos.z - fwdZ) < 15500) {
        fwdThreatened = true;
        break;
      }
    }
    engageRTB(ac, fwdThreatened ? 'MAIN' : 'FORWARD');
    ac.throttle = applyIrThrottle(computeSafeThrottle(false));
    return;
  }

  // Helper: High-Off-Boresight (±75°) passive IR IRS-1M dogfight shot.
  // Can engage 3-9 notching or deck-hugging enemies even without a live radar track,
  // fires immediately without ARM-1D burst-cooldown gating, and works during NOTCH / CRANK!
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
      const ownCap = dist < 4500 ? 2 : 1;
      if (ownIn >= ownCap || teamIn >= 3) continue;

      // Strongly favor enemies that are close, deck-hugging (immune to radar multipath), or not on live radar (notching!)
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

    if (bestId !== -1 && fireIrs1m(ac, bestId)) {
      _ownInbound[bestId]++;
      _teamInbound[bestId]++;
      ac.aiBurstCooldown = 0.65;
      return true;
    }
    return false;
  };

  // Helper: Zero-cost opportunistic shot during NOTCH / post-notch escape.
  // Tries ±75° HOBS IRS-1M first (no nose turn needed!), then Fox-3 on the beam.
  const tryOpportunisticBeamShot = (): void => {
    if (tryFireIRS1M()) return;
    if (ac.missilesLeft <= 1 || ac.fireCooldown > 0 || ac.aiBurstCooldown > 0) return;
    let bestTr: RadarTrack | null = null;
    let bestScore = Infinity;
    for (let t = 0; t < ac.tracks.length; t++) {
      const tr = ac.tracks[t];
      if (tr.isMissile || tr.memoryTimer > 0 || !isWithinLaunchCone(tr) || tr.dist < 1800) continue;
      const tid = tr.targetId;
      const tgt = tid >= 0 && tid < acCount ? aircraft[tid] : null;
      if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;
      const ownIn = _ownInbound[tid];
      const teamIn = _teamInbound[tid];
      const vulnerable =
        tgt.rtbState !== 'NONE' || tgt.speed < 265 || tgt.airframeHp < 70 || tgt.engineHp < 70;
      const dlz = computeMaxDlz(ac, tr, tgt);
      const ownCap =
        (tr.dist < 22000 && tr.closingSpeed > 500) || tr.dist < 13500 || vulnerable ? 2 : 1;
      if (tr.dist <= dlz && ownIn < ownCap && teamIn < 3) {
        const s =
          tr.dist +
          Math.abs(tr.azRad) * 8000 +
          teamIn * 8000 -
          clamp(tr.closingSpeed, -200, 1300) * 7.5 -
          (vulnerable ? 1800 : 0);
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

  // 6.5. Active-Only Snap-Intercept Nudge:
  // If an ACTIVE Pitbull missile is within ±22° of nose (closer to swatting than a 75° notch turn),
  // snap nose at 7.5G to bring it inside ±13.5° and destroy it while keeping our own datalink alive!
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
    limitHeadingToG(ac, Math.atan2(dx, -dz), ACTIVE_SNAP_TURN_G, aeroMaxG);
    const p = clamp(Math.atan2(dy, horiz), -0.44, 0.40);
    limitPitchToG(ac, agl < 420 ? Math.max(p, 0.14) : p, 3.4, agl, aeroMaxG);
    ac.throttle = applyIrThrottle(computeSafeThrottle(true));
    return;
  }

  // 7. Terminal Multi-Threat 3D Doppler Notch (+ free opportunistic beam shots + post-pitbull DL notch!)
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
    else if (ac.pos.y > CRUISE_LOOKUP_ALT + 900) notchPitch = -0.10;

    const solution = solveMax3DNotch(ac, threatCount, notchPitch, maxYawRate);
    const entryG = nearestMslDist <= 5000 ? 7.0 : 5.1;
    limitHeadingToG(ac, solution.heading, solution.primaryInGate ? 1.6 : entryG, aeroMaxG);
    const safePitch = agl < 650 ? Math.max(notchPitch, ac.ias < 340 ? 0.16 : 0.30) : notchPitch;
    limitPitchToG(ac, safePitch, agl < 750 ? 3.5 : 2.4, agl, aeroMaxG);
    ac.throttle = applyIrThrottle(computeSafeThrottle(true));
    return;
  }

  // 7b. Post-Notch Unloaded Escape + Confirmed-Dead-Threat Early Exit + Low-G Beam Micro-Aim
  if (ac.aiNotchCommitTimer > 0) {
    tryOpportunisticBeamShot();

    // Exit post-notch hold immediately once every missile aimed at us is destroyed, expired,
    // >17.5 km away, or already passed >44° off its seeker nose (cosOff <= 0.72)!
    let threatStillAhead = false;
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.team === ac.team || msl.targetIsMissile) continue;
      if (msl.targetId !== ac.id && msl.threatenedTargetId !== ac.id) continue;
      const dx = ac.pos.x - msl.pos.x;
      const dy = ac.pos.y - msl.pos.y;
      const dz = ac.pos.z - msl.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 17500 || dist < 1) continue;
      const sp = Math.max(1, msl.speed);
      const cosOff = (dx * msl.vel.x + dy * msl.vel.y + dz * msl.vel.z) / (dist * sp);
      if (cosOff > 0.72) {
        threatStillAhead = true;
        break;
      }
    }

    if (!threatStillAhead) {
      ac.aiNotchCommitTimer = 0;
    } else {
      ac.aiPhase = 'NOTCH';
      const wallLimit = MAP_HALF_SIZE - 8000;
      const nearWall = Math.abs(ac.pos.x) > wallLimit || Math.abs(ac.pos.z) > wallLimit;

      let escapeHeading = nearWall ? Math.atan2(-ac.pos.x, ac.pos.z) : ac.heading;
      let escapeG = 1.6;
      let microTr: RadarTrack | null = null;

      // Low-G micro-aim during escape if a shootable enemy is within ±22° of nose!
      if (
        !nearWall &&
        ac.missilesLeft >= 2 &&
        ac.fireCooldown <= 0.15 &&
        ac.aiBurstCooldown <= 0.15
      ) {
        let microBest = Infinity;
        for (let t = 0; t < ac.tracks.length; t++) {
          const tr = ac.tracks[t];
          if (tr.isMissile || tr.memoryTimer > 0 || tr.dist < 1800) continue;
          if (Math.abs(tr.azRad) > BEAM_MICRO_AIM_AZ_RAD || Math.abs(tr.elRad) > BEAM_MICRO_AIM_EL_RAD) {
            continue;
          }
          const tid = tr.targetId;
          const tgt = tid >= 0 && tid < acCount ? aircraft[tid] : null;
          if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;
          const ownIn = _ownInbound[tid];
          const teamIn = _teamInbound[tid];
          const dlz = computeMaxDlz(ac, tr, tgt);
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

      limitHeadingToG(ac, escapeHeading, escapeG, aeroMaxG);
      const desiredAlt = clamp(
        ac.pos.y,
        Math.max(groundH + 650, CRUISE_LOOKUP_ALT - 500),
        CRUISE_LOOKUP_ALT + 500
      );
      let pitch: number;
      if (microTr && agl > 550) {
        const mHoriz = Math.max(100, Math.hypot(microTr.x - ac.pos.x, microTr.z - ac.pos.z));
        pitch = clamp(Math.atan2(microTr.y - ac.pos.y, mHoriz), -0.32, 0.28);
      } else {
        pitch =
          ac.ias < 540 && agl > 950
            ? -0.10
            : clamp((desiredAlt - ac.pos.y) / 3600, -0.16, 0.18);
      }
      if (agl < 680) pitch = Math.max(pitch, ac.ias < 340 ? 0.16 : 0.30);
      limitPitchToG(ac, pitch, agl < 750 ? 3.2 : 2.2, agl, aeroMaxG);
      ac.throttle = applyIrThrottle(computeSafeThrottle(false));
      return;
    }
  }

  // 7c. Enemy Main Airfield SAM Bubble Keepout (8 km SAM turrets cannot be notched!)
  const enemyMainZ = -friendlyField.center.z;
  if (Math.hypot(ac.pos.x, ac.pos.z - enemyMainZ) < 10000) {
    const awayHdg = Math.atan2(ac.pos.x, -(ac.pos.z - enemyMainZ));
    limitHeadingToG(ac, awayHdg, 2.8, aeroMaxG);
    limitPitchToG(
      ac,
      clamp((Math.max(groundH + 600, ac.pos.y) - ac.pos.y) / 2500, -0.2, 0.25),
      2.1,
      agl,
      aeroMaxG
    );
    ac.throttle = applyIrThrottle(computeSafeThrottle(false));
    return;
  }

  // 8. Target Selection & High-Tempo Fire Control
  let bestSteerTrack: RadarTrack | null = null;
  let bestSteerScore = Infinity;
  let bestFireTrack: RadarTrack | null = null;
  let bestFireScore = Infinity;
  let bestDatalinkTrack: RadarTrack | null = null;

  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (tr.isMissile) continue;
    const tid = tr.targetId;
    const tgt = tid >= 0 && tid < acCount ? aircraft[tid] : null;
    if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

    if (tid === ownGuidedTargetId && tr.memoryTimer === 0) bestDatalinkTrack = tr;

    const absAz = Math.abs(tr.azRad);
    const ownIn = _ownInbound[tid];
    const teamIn = _teamInbound[tid];
    const vulnerable =
      tgt.rtbState !== 'NONE' || tgt.speed < 265 || tgt.airframeHp < 70 || tgt.engineHp < 70;

    let steerScore =
      tr.dist +
      absAz * 15000 +
      teamIn * 6500 +
      ownIn * 9000 -
      clamp(tr.closingSpeed, -200, 1300) * 6.5;
    if (vulnerable) steerScore -= 3500;
    if (tid === ac.selectedTargetId && !ac.selectedTargetIsMissile) steerScore -= 6000;
    if (tr.memoryTimer > 0) steerScore += 8500;

    if (steerScore < bestSteerScore) {
      bestSteerScore = steerScore;
      bestSteerTrack = tr;
    }

    if (
      ac.missilesLeft > 0 &&
      ac.fireCooldown <= 0 &&
      tr.memoryTimer === 0 &&
      isWithinLaunchCone(tr) &&
      tr.dist >= 1800
    ) {
      const dlz = computeMaxDlz(ac, tr, tgt);
      const ownCap =
        (tr.dist < 22000 && tr.closingSpeed > 500) || tr.dist < 13500 || vulnerable ? 2 : 1;
      if (tr.dist <= dlz && ownIn < ownCap && teamIn < 3) {
        let fireScore =
          tr.dist +
          absAz * 8000 +
          teamIn * 8000 -
          clamp(tr.closingSpeed, -200, 1300) * 7.5;
        if (vulnerable) fireScore -= 1800;
        if (fireScore < bestFireScore) {
          bestFireScore = fireScore;
          bestFireTrack = tr;
        }
      }
    }
  }

  let fallbackWorldHdg = ac.team === 0 ? 0 : Math.PI;
  let fallbackDist = 55000;
  let fallbackAlt = 8400;
  let hasFallbackEnemy = false;
  if (!bestSteerTrack) {
    let bestEnemyScore = Infinity;
    for (let i = 0; i < aircraft.length; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      const dx = e.pos.x - ac.pos.x;
      const dz = e.pos.z - ac.pos.z;
      const d = Math.hypot(dx, dz);
      const s = d + _teamInbound[e.id] * 5500;
      if (s < bestEnemyScore) {
        bestEnemyScore = s;
        fallbackWorldHdg = Math.atan2(dx, -dz);
        fallbackDist = d;
        fallbackAlt = e.pos.y;
        hasFallbackEnemy = true;
      }
    }
  }

  // 9. Weapons Release (prioritize IRS-1M in close-range dogfight / anti-notch sweet spot)
  if (!tryFireIRS1M() && bestFireTrack && ac.aiBurstCooldown <= 0 && ac.fireCooldown <= 0) {
    const targetId = bestFireTrack.targetId;
    ac.selectedTargetId = targetId;
    ac.selectedTargetIsMissile = false;
    if (fireMissile(ac, targetId, false)) {
      if (targetId >= 0 && targetId < acCount) {
        _ownInbound[targetId]++;
        _teamInbound[targetId]++;
      }
      const hot = bestFireTrack.closingSpeed >= 240;
      if (hot) {
        ac.aiPhase = 'CRANK';
        ac.aiTimer = 0;
        ac.aiBurstCooldown = bestFireTrack.dist < 15000 ? 0.56 : 0.62;
      } else {
        ac.aiPhase = 'CLIMB_BVR';
        ac.aiBurstCooldown = 1.7;
      }
      ownGuidedTargetId = targetId;
      bestDatalinkTrack = bestFireTrack;
    }
  }

  // 10. High-Energy BVR Flight Geometry & Datalink F-Pole Crank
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
  let desiredAlt = CRUISE_LOOKUP_ALT;
  let headingOffset = 0;
  let turnGLimit = 1.8;

  const targetNearNose = bestSteerTrack !== null && Math.abs(bestSteerTrack.azRad) < 0.36;
  if (ac.ias < 510 && targetDist > 16500 && !targetNearNose) {
    limitHeadingToG(ac, ac.heading, 1.4, aeroMaxG);
    limitPitchToG(ac, agl > 950 ? -0.12 : 0.06, 1.8, agl, aeroMaxG);
    ac.throttle = applyIrThrottle(computeSafeThrottle(false));
    return;
  }

  const guidingHotTarget =
    bestDatalinkTrack !== null &&
    bestDatalinkTrack.closingSpeed >= 220 &&
    ownGuidedMinDist > 3200 &&
    ownGuidedMinDist < 26000;

  if (
    ac.aiPhase === 'CRANK' &&
    ac.aiTimer < CRANK_TIME &&
    (guidingHotTarget || hasFrontSearch)
  ) {
    const refTrack = bestDatalinkTrack ?? bestSteerTrack;
    if (refTrack) {
      targetWorldHeading = Math.atan2(refTrack.x - ac.pos.x, -(refTrack.z - ac.pos.z));
      targetDist = refTrack.dist;
      targetAlt = refTrack.y;
      targetClosing = refTrack.closingSpeed;
    }
    const maxSafeCrank = RADAR_HALF_AZ_RAD - 0.14;
    headingOffset = ac.aiCrankSign * clamp(CRANK_ANGLE, 0.35, maxSafeCrank);
    desiredAlt = CRUISE_LOOKUP_ALT;
    turnGLimit =
      Math.abs(wrapAngle(ac.heading - targetWorldHeading)) < 0.85 ? 4.2 : 1.8;
  } else {
    if (ac.aiPhase === 'CRANK' && (!guidingHotTarget || ac.aiTimer >= CRANK_TIME)) {
      ac.aiPhase = 'CLIMB_BVR';
    }

    if (targetDist > 32000) {
      headingOffset = slotSide * 0.34;
      desiredAlt = CRUISE_LOOKUP_ALT + (ac.id % 3) * 350;
      turnGLimit = 1.8;
    } else if (targetDist > 22500) {
      const isCold = targetClosing < 220 && !hasFrontSearch;
      headingOffset = isCold ? 0 : slotSide * 0.14;
      desiredAlt = CRUISE_LOOKUP_ALT;
      turnGLimit = 2.6;
    } else {
      headingOffset = 0;
      const tgtIsDeck =
        bestSteerTrack !== null &&
        targetAlt - getTerrainHeight(bestSteerTrack.x, bestSteerTrack.z) < 90;
      desiredAlt = tgtIsDeck
        ? clamp(Math.max(ac.pos.y, 7200), 6800, 9200)
        : Math.max(groundH + 1100, CRUISE_LOOKUP_ALT);
      directAimPitch =
        bestSteerTrack !== null &&
        (ac.missilesLeft > 0 || (ac.irs1mLeft > 0 && targetDist < 12000));
      turnGLimit =
        Math.abs(wrapAngle(targetWorldHeading - ac.heading)) > 0.16 ? 4.5 : 3.3;
    }
  }

  if (
    targetDist < 14500 &&
    (ac.missilesLeft > 0 || ac.irs1mLeft > 0) &&
    ac.aiPhase !== 'CRANK'
  ) {
    headingOffset *= 0.25;
    turnGLimit = 5.5;
  }

  // Map-edge safety (heading 0 = -Z, so atan2(-x, z) points back to origin)
  const wallLimit = MAP_HALF_SIZE - 9000;
  if (Math.abs(ac.pos.x) > wallLimit || Math.abs(ac.pos.z) > wallLimit) {
    targetWorldHeading = Math.atan2(-ac.pos.x, ac.pos.z);
    headingOffset = 0;
    turnGLimit = 2.4;
  }

  if (!bestSteerTrack && !hasFallbackEnemy) {
    targetWorldHeading = Math.atan2(-ac.pos.x, ac.pos.z);
    headingOffset = 0;
    turnGLimit = 1.8;
  }

  desiredAlt = Math.max(groundH + 950, desiredAlt);
  limitHeadingToG(ac, wrapAngle(targetWorldHeading + headingOffset), turnGLimit, aeroMaxG);

  let desiredPitch: number;
  if (directAimPitch && bestSteerTrack) {
    desiredPitch = clamp(
      Math.atan2(bestSteerTrack.y - ac.pos.y, targetHorizDist),
      -0.44,
      0.40
    );
    if (agl < 700 && desiredPitch < 0.08) desiredPitch = 0.18;
  } else {
    desiredPitch = clamp((desiredAlt - ac.pos.y) / 3000, -0.36, 0.36);
  }

  if (agl < 650 && ac.pitch < 0.16) {
    desiredPitch = Math.max(desiredPitch, ac.ias < 340 ? 0.16 : 0.32);
  }

  limitPitchToG(ac, desiredPitch, directAimPitch ? 3.2 : 2.1, agl, aeroMaxG);
  ac.throttle = applyIrThrottle(computeSafeThrottle(false));
}
