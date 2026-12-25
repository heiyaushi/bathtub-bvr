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
let GRAVITY = 9.80665;
let JET_CL_MAX = 1.45;
let JET_MASS_EMPTY = 21500;
let JET_MAX_G_STRUCTURAL = 11.5;
let JET_MIN_SPEED = 18;
let JET_WING_AREA = 56;
let MAP_HALF_SIZE = 95000;
let RADAR_HALF_AZ_RAD = (75 * Math.PI) / 180;

let getTerrainHeight: (x: number, z: number) => number = () => 0;
let airDensity: (altMeters: number) => number = () => 1.225;
let cancelRTB: (ac: Aircraft) => void = () => {};
let engageRTB: (ac: Aircraft, airfieldKind?: AirfieldKind) => void = () => {};

function syncHelpers(h: AiStepHelpers): void {
  GRAVITY = h.gravity;
  MAP_HALF_SIZE = h.mapHalfSize;
  ARM1D_MASS_INIT = h.arm1dConfig.massInit;
  JET_CL_MAX = h.aircraftConfig.clMax;
  JET_MASS_EMPTY = h.aircraftConfig.massEmpty;
  JET_MAX_G_STRUCTURAL = h.aircraftConfig.maxGStructural;
  JET_MIN_SPEED = h.aircraftConfig.minSpeed;
  JET_WING_AREA = h.aircraftConfig.wingArea;
  RADAR_HALF_AZ_RAD = (h.aircraftConfig.radar.halfAzDeg * Math.PI) / 180;
  getTerrainHeight = h.getTerrainHeight;
  airDensity = h.airDensity;
  cancelRTB = h.cancelRTB;
  engageRTB = h.engageRTB;
}

export function stepGeminiNeonFromContext(ctx: AiStepContext): void {
  syncHelpers(ctx.helpers);
  stepGeminiNeonAI(ctx.ac, ctx.aircraft, ctx.missiles, ctx.friendlyField, ctx.dt, ctx.fireMissile);
}

const LAUNCH_HALF_CONE_RAD = (13.5 * Math.PI) / 180;
const MAX_THREATS = 16;

// Zero-GC module scratch buffers
const _ownInbound = new Uint8Array(128);
const _teamInbound = new Uint8Array(128);
const _teamInterceptMsl = new Uint8Array(1024);

// Scratch threat geometry arrays (3D unit LOS vector from threat -> aircraft)
const _thUx = new Float64Array(MAX_THREATS);
const _thUy = new Float64Array(MAX_THREATS);
const _thUz = new Float64Array(MAX_THREATS);
const _thHorizAz = new Float64Array(MAX_THREATS); // world azimuth from aircraft -> threat
const _thDist = new Float64Array(MAX_THREATS);
const _thUrgency = new Float64Array(MAX_THREATS);
const _thGate = new Float64Array(MAX_THREATS);
const _thIsSearch = new Uint8Array(MAX_THREATS);

export interface NeonFireFn {
  (shooter: Aircraft, targetId: number, targetIsMissile?: boolean): boolean;
}

function isWithinLaunchCone(tr: RadarTrack): boolean {
  return (
    Math.abs(tr.azRad) <= LAUNCH_HALF_CONE_RAD &&
    Math.abs(tr.elRad) <= LAUNCH_HALF_CONE_RAD
  );
}

/**
 * Aspect- and energy-adaptive ARM-1D motor-burn DLZ for Gemini-Neon.
 * Accounts for target aspect (closing speed), altitude differential, and shooter Mach/speed advantage.
 */
export function computeGeminiNeonDlz(
  ac: Aircraft,
  tr: RadarTrack,
  targetAlt: number
): number {
  const closing = tr.closingSpeed;
  const altDiff = ac.pos.y - targetAlt;
  const speedBonus = clamp((ac.speed - 540) * 14, -1800, 2600);
  const altBonus = clamp(altDiff * 0.48, -2200, 3200);

  if (closing >= 600) {
    // Hot head-on aspect: crisp motor-burn + APN/loft NEZ
    const base = 23200 + clamp((closing - 600) * 7.8, 0, 4200);
    return clamp(base + altBonus + speedBonus * 0.65, 21000, 28000);
  }
  if (closing >= 220) {
    // Flanking / beaming aspect
    const t = (closing - 220) / 380;
    const base = 18000 + t * 5200;
    return clamp(base + altBonus * 0.7 + speedBonus * 0.5, 16800, 24400);
  }
  // Cold / tail-chase aspect: conserve ammo and close rapidly at 0° crank
  const coldBase = 16000 + clamp((closing - 80) * 12, -1600, 2000);
  return clamp(coldBase + altBonus * 0.4 + speedBonus * 0.4, 14400, 18200);
}

/**
 * Smooth threshold gate-satisfaction score for radial speed `absVrad` against notch gate `gate`.
 * Strictly zero outside the gate so multi-threat optimization NEVER picks a fatal dead-zone midpoint!
 */
function evalNotchGateScore(absVrad: number, gate: number): number {
  const r = absVrad / Math.max(15, gate);
  if (r >= 0.94) return 0;
  if (r <= 0.70) {
    return 1.0 + 0.14 * (1 - r / 0.70);
  }
  const u = (0.94 - r) / 0.24;
  return u * u;
}

/**
 * Energy-preserving G-limited yaw steering.
 * Because flightPhysics.ts applies `desiredYawRate = clamp(headingErr * 2.6)`, even a 5° heading
 * offset commands full 11.5G structural load (~130x induced drag!). Capping commanded turn G
 * according to tactical phase preserves Mach 2.1–2.4 supersonic energy throughout the battle.
 */
function commandHeadingWithGLimit(
  ac: Aircraft,
  desiredHeading: number,
  maxTurnG: number
): void {
  if (maxTurnG >= JET_MAX_G_STRUCTURAL - 0.5) {
    ac.targetHeading = desiredHeading;
    return;
  }
  const err = wrapAngle(desiredHeading - ac.heading);
  const speed = Math.max(120, ac.speed);
  const cosP = Math.max(0.25, Math.cos(ac.pitch));
  const latG = Math.sqrt(Math.max(0.18, maxTurnG * maxTurnG - cosP * cosP));
  const maxErr = ((latG * GRAVITY) / speed) / 2.6;
  if (Math.abs(err) <= maxErr) {
    ac.targetHeading = desiredHeading;
  } else {
    ac.targetHeading = wrapAngle(ac.heading + Math.sign(err) * maxErr);
  }
}

/**
 * Energy-preserving upward pitch G-limiter.
 * Pitching down unloads the wing (0G drag), whereas unthrottled pitch-up (`pitchErr * 2.4`)
 * induces up to 11.5G drag spikes during routine climbs and nose pointing. Terrain emergencies
 * (< 480m AGL) bypass this cap unconditionally.
 */
function commandPitchWithGLimit(
  ac: Aircraft,
  desiredPitch: number,
  maxPullUpG: number,
  agl: number
): void {
  if (desiredPitch <= ac.pitch || agl < 480) {
    ac.targetPitch = desiredPitch;
    return;
  }
  const speed = Math.max(120, ac.speed);
  const cosP = Math.max(0.25, Math.cos(ac.pitch));
  const pullG = Math.sqrt(Math.max(0.12, maxPullUpG * maxPullUpG - cosP * cosP));
  const maxErr = ((pullG * GRAVITY) / speed) / 2.4;
  const err = desiredPitch - ac.pitch;
  ac.targetPitch = err <= maxErr ? desiredPitch : ac.pitch + maxErr;
}

/**
 * 3D Multi-Threat Gate-Satisfaction Doppler Notch Optimizer for Gemini-Neon.
 *
 * - Solves exact 3D zero-Doppler `v(heading, pitch) · u_k = 0` including vertical dive/climb `vy * uy`.
 * - Uses threshold gate-satisfaction scoring so overlapping threats (within ~20° mod 180°) are broken
 *   simultaneously while incompatible multi-angle threats never pull into a fatal dead-zone midpoint.
 * - Applies angular-continuity hysteresis to prevent high-G left-right oscillation under missile swarms.
 */
function solveNeon3DNotch(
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

  let primaryIdx = 0;
  let maxUrg = -1;
  for (let k = 0; k < threatCount; k++) {
    if (_thIsSearch[k] === 0 && _thUrgency[k] > maxUrg) {
      maxUrg = _thUrgency[k];
      primaryIdx = k;
    }
  }
  const primaryTti = clamp(_thDist[primaryIdx] / 900, 1.5, 22);
  const curVradPrimary = Math.abs(
    ac.vel.x * _thUx[primaryIdx] + ac.vel.y * _thUy[primaryIdx] + ac.vel.z * _thUz[primaryIdx]
  );
  const inPrimaryGate = curVradPrimary < _thGate[primaryIdx] * 0.78;
  const friendlyDir = ac.team === 0 ? Math.PI : 0;

  const evalCandidate = (hdg: number): number => {
    const vx = vh * Math.sin(hdg);
    const vz = -vh * Math.cos(hdg);

    let score = 0;
    for (let k = 0; k < threatCount; k++) {
      const vrad = Math.abs(vx * _thUx[k] + vy * _thUy[k] + vz * _thUz[k]);
      score += _thUrgency[k] * evalNotchGateScore(vrad, _thGate[k]);
    }

    // Turn-time feasibility penalty scaled by urgency
    const turnAngle = Math.abs(wrapAngle(hdg - ac.heading));
    const turnSec = turnAngle / Math.max(0.18, maxYawRate);
    const turnWeight = clamp(0.42 / Math.max(0.35, primaryTti * 0.14), 0.14, 0.72);
    score -= (turnSec / primaryTti) * maxUrg * turnWeight;

    // Heading-continuity hysteresis prevents suicidal oscillation under large salvos
    if (turnAngle < 0.35) {
      score += maxUrg * 0.14 * (inPrimaryGate ? 1.5 : 0.7) * (1 - turnAngle / 0.35);
    } else if (inPrimaryGate && turnAngle > 1.35) {
      score -= maxUrg * 0.28;
    }

    // Side consistency & friendly escape bias
    const desiredSide = wrapAngle(_thHorizAz[primaryIdx] + ac.aiCrankSign * (Math.PI * 0.5));
    if (Math.abs(wrapAngle(hdg - desiredSide)) < 0.45) {
      score += maxUrg * 0.045;
    }
    score += maxUrg * 0.03 * Math.cos(wrapAngle(hdg - friendlyDir));

    // Map boundary safety margin
    const wallLimit = MAP_HALF_SIZE - 8500;
    if (Math.abs(ac.pos.x + vx * 6.0) > wallLimit || Math.abs(ac.pos.z + vz * 6.0) > wallLimit) {
      score -= maxUrg * 0.35;
    }

    return score;
  };

  let bestHdg = ac.heading;
  let bestScore = evalCandidate(ac.heading);

  // 1. Exact analytical 3D zero-Doppler left/right + cold-edge candidates for every threat
  for (let k = 0; k < threatCount; k++) {
    const uh = Math.hypot(_thUx[k], _thUz[k]);
    const azT = _thHorizAz[k];
    const cosArg = uh > 0.05 ? clamp((vy * _thUy[k]) / (vh * uh), -0.92, 0.92) : 0;
    const dAng = Math.acos(cosArg);

    const c1 = wrapAngle(azT + dAng);
    const c2 = wrapAngle(azT - dAng);
    const c3 = wrapAngle(azT + dAng + 0.085);
    const c4 = wrapAngle(azT - dAng - 0.085);

    const s1 = evalCandidate(c1);
    if (s1 > bestScore) { bestScore = s1; bestHdg = c1; }
    const s2 = evalCandidate(c2);
    if (s2 > bestScore) { bestScore = s2; bestHdg = c2; }
    const s3 = evalCandidate(c3);
    if (s3 > bestScore) { bestScore = s3; bestHdg = c3; }
    const s4 = evalCandidate(c4);
    if (s4 > bestScore) { bestScore = s4; bestHdg = c4; }
  }

  // 2. Multi-threat 72-sector scan + 1.25° local refinement to hit exact overlapping notch gates
  if (threatCount >= 2) {
    const STEP = (Math.PI * 2) / 72;
    for (let i = 0; i < 72; i++) {
      const hdg = wrapAngle(-Math.PI + i * STEP);
      const s = evalCandidate(hdg);
      if (s > bestScore) {
        bestScore = s;
        bestHdg = hdg;
      }
    }
    const anchor = bestHdg;
    for (let j = -3; j <= 3; j++) {
      if (j === 0) continue;
      const hdg = wrapAngle(anchor + j * 0.0218);
      const s = evalCandidate(hdg);
      if (s > bestScore) {
        bestScore = s;
        bestHdg = hdg;
      }
    }
  }

  const relToPrimary = wrapAngle(bestHdg - _thHorizAz[primaryIdx]);
  ac.aiCrankSign = relToPrimary >= 0 ? 1 : -1;

  return { heading: bestHdg, inPrimaryGate };
}

/**
 * Gemini-Neon — First-Principles Optimal Energy & 3D Doppler BVR Controller.
 *
 * Pillars:
 * 1. Supersonic Energy Management: G-limited yaw & upward-pitch steering eliminates parasitic
 *    induced-drag bleed (`cdi ∝ G²`), sustaining Mach 2.1–2.4 launch and escape energy.
 * 2. 3D Gate-Satisfaction Multi-Threat Doppler Notch: breaks overlapping active missiles &
 *    co-aligned SEARCH datalink emitters simultaneously at low-bleed 5.0G/1.6G (7.0G < 5 km),
 *    then executes distance-scaled 1G unloaded escape to clear the ±16° seeker reacquire FOV.
 * 3. High-Tempo Datalink-Backed F-Pole & Staggered NEZ Saturation: aspect/speed-adaptive DLZ
 *    with fast 3.0s 64° F-Pole cranking, 0.70s burst cadence, and 2-shot hot NEZ pressure.
 * 4. Surgical Self-Defense Anti-Missile Point Defense: swats nose-on missiles targeting self
 *    inside 21.5 km (fast) / 16.2 km (slow) without turning nose into off-axis threats.
 */
export function stepGeminiNeonAI(
  ac: Aircraft,
  aircraft: Aircraft[],
  missiles: Missile[],
  _friendlyField: Airfield,
  dt: number,
  fireMissile: NeonFireFn
): void {
  ac.aiTimer += dt;
  if (ac.aiBurstCooldown > 0) ac.aiBurstCooldown -= dt;
  if (ac.aiNotchCommitTimer > 0) ac.aiNotchCommitTimer = Math.max(0, ac.aiNotchCommitTimer - dt);

  const groundH = getTerrainHeight(ac.pos.x, ac.pos.z);
  const agl = ac.pos.y - groundH;
  const speed = Math.max(JET_MIN_SPEED, ac.speed);
  const rho = airDensity(Math.max(0, ac.pos.y));
  const q = 0.5 * rho * speed * speed;
  const airframeRatio = clamp(ac.airframeHp / 100, 0, 1);
  const liftTurnMult = 0.52 + 0.48 * airframeRatio;
  const mass = JET_MASS_EMPTY + ac.missilesLeft * ARM1D_MASS_INIT;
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
    if (ac.ias < 350 && ac.engineHp > 5) return 0.92;
    if (ac.engineHp >= 99.9) return 1.0;
    if (urgentThreat) return ac.engineHp > 14 ? 0.90 : 0.80;
    if (ac.engineHp < 28 && agl > 800 && ac.ias > 430) return 0.0;
    return 0.88;
  };

  // Clear zero-GC scratch arrays
  const acCount = Math.min(aircraft.length, 128);
  for (let i = 0; i < acCount; i++) {
    _ownInbound[i] = 0;
    _teamInbound[i] = 0;
  }
  const mslLimit = Math.min(missiles.length, 1024);
  for (let m = 0; m < mslLimit; m++) {
    _teamInterceptMsl[m] = 0;
  }

  // 1. Single-pass Link-16 friendly missile scan (target deconfliction + Datalink F-Pole tracking)
  let ownGuidedTargetId = -1;
  let ownGuidedMinDist = Infinity;
  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active || msl.team !== ac.team) continue;
    if (msl.targetIsMissile) {
      if (msl.targetId >= 0 && msl.targetId < 1024) {
        _teamInterceptMsl[msl.targetId] = 1;
      }
      continue;
    }
    const tid = msl.targetId;
    if (tid >= 0 && tid < 128) {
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
        }
      }
    }
  }

  // 2. Surgical self-defense anti-missile intercept (only missiles targeting ME inside 27° nose cone!)
  let interceptTrack: RadarTrack | null = null;
  let interceptDist = Infinity;
  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    const msl = missiles[tr.targetId];
    if (!msl || !msl.active || msl.targetIsMissile || msl.targetId !== ac.id) continue;
    const mslSpeed = Math.hypot(tr.vx, tr.vy, tr.vz);

    if (
      ac.missilesLeft >= 2 &&
      ac.fireCooldown <= 0 &&
      isWithinLaunchCone(tr) &&
      tr.dist >= 2200 &&
      tr.dist <= (mslSpeed > 760 ? 21500 : 16200) &&
      (tr.targetId >= 1024 || _teamInterceptMsl[tr.targetId] === 0)
    ) {
      if (tr.dist < interceptDist) {
        interceptDist = tr.dist;
        interceptTrack = tr;
      }
    }
  }
  if (interceptTrack) {
    ac.selectedTargetId = interceptTrack.targetId;
    ac.selectedTargetIsMissile = true;
    if (fireMissile(ac, interceptTrack.targetId, true)) {
      if (interceptTrack.targetId >= 0 && interceptTrack.targetId < 1024) {
        _teamInterceptMsl[interceptTrack.targetId] = 1;
      }
    }
  }

  // 3. Analyze active RWR threats (100% fair-play sensors; enriched with exact 3D AESA tracks when in cone)
  let threatCount = 0;
  let nearestMslDist = Infinity;
  let hasActiveRwrMsl = ac.hasMissileWarning || ac.hasSamWarning;
  let hasFrontSearch = false;
  let searchCount = 0;
  const hasChaffAvailable = ac.chaffActiveTimer > 0 || ac.chaffLeft > 0;

  for (let r = 0; r < ac.rwrContacts.length; r++) {
    const c = ac.rwrContacts[r];
    if (c.type === 'SEARCH') {
      if (Math.abs(c.bearingRad) < 1.15 && c.dist < 38000) {
        hasFrontSearch = true;
      }
      continue;
    }
    hasActiveRwrMsl = true;
    if (c.dist < nearestMslDist) {
      nearestMslDist = c.dist;
    }

    const mslId = c.sourceId - 1000;
    const worldAzToThreat = wrapAngle(ac.heading + c.bearingRad);

    let matchedTr: RadarTrack | null = null;
    for (let t = 0; t < ac.tracks.length; t++) {
      const tr = ac.tracks[t];
      if (tr.isMissile && tr.targetId === mslId && tr.memoryTimer === 0) {
        matchedTr = tr;
        break;
      }
    }

    let ux: number;
    let uy: number;
    let uz: number;
    let dist = c.dist;

    if (matchedTr && matchedTr.dist > 50) {
      const invD = 1 / matchedTr.dist;
      ux = (ac.pos.x - matchedTr.x) * invD;
      uy = (ac.pos.y - matchedTr.y) * invD;
      uz = (ac.pos.z - matchedTr.z) * invD;
      dist = matchedTr.dist;
    } else {
      const estEl = dist > 5500 && dist < 16500 ? -0.14 : -0.05;
      const ce = Math.cos(estEl);
      ux = -Math.sin(worldAzToThreat) * ce;
      uy = Math.sin(estEl);
      uz = Math.cos(worldAzToThreat) * ce;
    }

    const lookEl = Math.asin(clamp(uy, -1, 1));
    const lookUpBlend = clamp((lookEl - 0.06) / 0.25, 0, 1);
    const baseGate = 40 * (1 - lookUpBlend) + 18 * lookUpBlend;
    const gate = hasChaffAvailable ? baseGate + 46 : baseGate;
    const urgency = (c.type === 'SAM' ? 1.55 : 1.0) * (16000 / Math.max(1800, dist));

    let slot = threatCount;
    if (slot >= MAX_THREATS) {
      let minIdx = -1;
      let minU = urgency;
      for (let k = 0; k < MAX_THREATS; k++) {
        if (_thUrgency[k] < minU) {
          minU = _thUrgency[k];
          minIdx = k;
        }
      }
      if (minIdx === -1) continue;
      slot = minIdx;
    } else {
      threatCount++;
    }

    _thUx[slot] = ux;
    _thUy[slot] = uy;
    _thUz[slot] = uz;
    _thHorizAz[slot] = worldAzToThreat;
    _thDist[slot] = dist;
    _thUrgency[slot] = urgency;
    _thGate[slot] = gate;
    _thIsSearch[slot] = 0;
  }

  // Co-align close SEARCH radars at modest weight while defending so overlapping notches break parent datalink too!
  if (hasActiveRwrMsl && threatCount < MAX_THREATS) {
    for (let r = 0; r < ac.rwrContacts.length && threatCount < MAX_THREATS && searchCount < 3; r++) {
      const c = ac.rwrContacts[r];
      if (c.type !== 'SEARCH' || c.dist > 34000) continue;
      const worldAz = wrapAngle(ac.heading + c.bearingRad);
      _thUx[threatCount] = -Math.sin(worldAz);
      _thUy[threatCount] = 0;
      _thUz[threatCount] = Math.cos(worldAz);
      _thHorizAz[threatCount] = worldAz;
      _thDist[threatCount] = c.dist;
      _thUrgency[threatCount] = 0.22 * (16000 / Math.max(6000, c.dist));
      _thGate[threatCount] = hasChaffAvailable ? 92 : 44;
      _thIsSearch[threatCount] = 1;
      threatCount++;
      searchCount++;
    }
  }

  // 4. Airborne RTB monitoring: abort RTB immediately if any active missile locks on
  const wasInRtb = ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH';
  if (wasInRtb) {
    if (!hasActiveRwrMsl) {
      return;
    }
    cancelRTB(ac);
    ac.aiPhase = 'NOTCH';
  }

  // 5. Aerodynamic stall-recovery safety override
  if (ac.ias < 295 && agl > 180) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = -0.28;
    ac.throttle = ac.engineHp > 5 ? 0.94 : 0.0;
    return;
  }

  // 6. Smart RTB evaluation (zero ammo after guiding, damaged engine/airframe)
  const wantsRTB =
    (ac.missilesLeft === 0 && ownGuidedTargetId === -1) ||
    ac.engineHp < 44 ||
    (ac.airframeHp < 34 && ac.missilesLeft <= 3);

  if (wantsRTB && !hasActiveRwrMsl && ac.aiNotchCommitTimer <= 0.1) {
    const fwdZ = ac.team === 0 ? 29000 : -29000;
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
    ac.throttle = computeSafeThrottle(false);
    return;
  }

  // 7. Active Pitbull Multi-Threat 3D Doppler Notch (low-bleed 5.0G/1.6G, 7.0G inside 5 km!)
  if (hasActiveRwrMsl && threatCount > 0) {
    ac.aiPhase = 'NOTCH';
    ac.aiTimer = 0;

    const escapeHoldSec = clamp(
      (0.255 * Math.min(nearestMslDist, 18500)) / Math.max(290, speed),
      1.85,
      4.55
    );
    ac.aiNotchCommitTimer = Math.max(ac.aiNotchCommitTimer, escapeHoldSec);

    let notchPitch = -0.06;
    if (ac.ias < 460 && agl > 900) {
      notchPitch = -0.14;
    } else if (agl < 650) {
      notchPitch = 0.08;
    } else if (ac.pos.y > 9200) {
      notchPitch = -0.10;
    }

    const sol = solveNeon3DNotch(ac, threatCount, notchPitch, maxYawRate);
    const entryG = nearestMslDist <= 5000 ? 7.0 : 5.0;
    commandHeadingWithGLimit(ac, sol.heading, sol.inPrimaryGate ? 1.6 : entryG);

    const safePitch = agl < 350 ? Math.max(notchPitch, ac.ias < 340 ? 0.12 : 0.26) : notchPitch;
    commandPitchWithGLimit(ac, safePitch, 2.4, agl);
    ac.throttle = computeSafeThrottle(true);
    return;
  }

  // 7b. Distance-Scaled Post-Notch 1G Unloaded High-Speed Escape (exits ±16° seeker FOV cleanly!)
  if (ac.aiNotchCommitTimer > 0) {
    ac.aiPhase = 'NOTCH';
    const wallLimit = MAP_HALF_SIZE - 8000;
    if (Math.abs(ac.pos.x) > wallLimit || Math.abs(ac.pos.z) > wallLimit) {
      commandHeadingWithGLimit(ac, Math.atan2(-ac.pos.x, -ac.pos.z), 2.5);
    } else {
      ac.targetHeading = ac.heading;
    }
    const desiredAlt = clamp(ac.pos.y, Math.max(groundH + 650, 4800), 8800);
    let pitch =
      ac.ias < 540 && agl > 950
        ? -0.10
        : clamp((desiredAlt - ac.pos.y) / 3600, -0.16, 0.18);
    if (agl < 380) {
      pitch = Math.max(pitch, ac.ias < 340 ? 0.12 : 0.28);
    }
    commandPitchWithGLimit(ac, pitch, 2.0, agl);
    ac.throttle = computeSafeThrottle(false);
    return;
  }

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

    if (tr.targetId === ownGuidedTargetId && tr.memoryTimer === 0) {
      bestDatalinkTrack = tr;
    }

    const absAz = Math.abs(tr.azRad);
    const ownIn = tr.targetId < 128 ? _ownInbound[tr.targetId] : 0;
    const teamIn = tr.targetId < 128 ? _teamInbound[tr.targetId] : 0;

    let steerScore =
      tr.dist +
      absAz * 16500 +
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
      const dlz = computeGeminiNeonDlz(ac, tr, tgt.pos.y);
      const ownCap = (tr.dist < 22000 && tr.closingSpeed > 520) || tr.dist < 13500 ? 2 : 1;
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

  // Fallback global spatial awareness if AESA radar sees nothing
  let fallbackWorldHdg = ac.team === 0 ? 0 : Math.PI;
  let fallbackDist = 55000;
  let fallbackAlt = 7600;
  let hasFallbackEnemy = false;

  if (!bestSteerTrack) {
    let bestEnemyScore = Infinity;
    for (let i = 0; i < aircraft.length; i++) {
      const e = aircraft[i];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      const dx = e.pos.x - ac.pos.x;
      const dz = e.pos.z - ac.pos.z;
      const d = Math.hypot(dx, dz);
      const teamIn = e.id < 128 ? _teamInbound[e.id] : 0;
      const s = d + teamIn * 5500;
      if (s < bestEnemyScore) {
        bestEnemyScore = s;
        fallbackWorldHdg = Math.atan2(dx, -dz);
        fallbackDist = d;
        fallbackAlt = e.pos.y;
        hasFallbackEnemy = true;
      }
    }
  }

  // 9. Weapons Release (High-tempo staggered NEZ pressure + Datalink F-Pole)
  if (bestFireTrack && ac.aiBurstCooldown <= 0) {
    ac.selectedTargetId = bestFireTrack.targetId;
    ac.selectedTargetIsMissile = false;
    if (fireMissile(ac, bestFireTrack.targetId, false)) {
      if (bestFireTrack.targetId < 128) {
        _ownInbound[bestFireTrack.targetId]++;
        _teamInbound[bestFireTrack.targetId]++;
      }
      if (bestFireTrack.closingSpeed >= 240) {
        ac.aiPhase = 'CRANK';
        ac.aiTimer = 0;
        ac.aiBurstCooldown = bestFireTrack.dist < 15000 ? 0.65 : 0.70;
      } else {
        ac.aiPhase = 'CLIMB_BVR';
        ac.aiBurstCooldown = 1.85;
      }
      ownGuidedTargetId = bestFireTrack.targetId;
      bestDatalinkTrack = bestFireTrack;
    }
  }

  // 10. Tactical Flight Geometry & Supersonic Energy Management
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
  let desiredAlt = 7800;
  let headingOffset = 0;
  let turnGLimit = 1.8;

  // Low-IAS unloaded energy recovery when safe
  const targetNearNose = bestSteerTrack !== null && Math.abs(bestSteerTrack.azRad) < 0.38;
  if (ac.ias < 510 && targetDist > 16500 && !targetNearNose) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = agl > 950 ? -0.12 : 0.06;
    ac.throttle = computeSafeThrottle(false);
    return;
  }

  // High-Tempo Datalink-Backed F-Pole Crank (3.0s at 64° strictly inside ±75° AESA gimbal)
  const guidingHotTarget =
    bestDatalinkTrack !== null &&
    bestDatalinkTrack.closingSpeed >= 220 &&
    ownGuidedMinDist > 3500 &&
    ownGuidedMinDist < 26000;

  if (ac.aiPhase === 'CRANK' && ac.aiTimer < 3.0 && (guidingHotTarget || hasFrontSearch)) {
    const refTr = bestDatalinkTrack ?? bestSteerTrack;
    if (refTr) {
      targetWorldHeading = Math.atan2(refTr.x - ac.pos.x, -(refTr.z - ac.pos.z));
      targetDist = refTr.dist;
      targetAlt = refTr.y;
      targetClosing = refTr.closingSpeed;
    }
    const maxSafeCrank = RADAR_HALF_AZ_RAD - 0.14;
    headingOffset = ac.aiCrankSign * clamp(1.12, 0.35, maxSafeCrank);
    desiredAlt = clamp(Math.max(targetAlt + 400, 7400), 5800, 9600);
    turnGLimit = Math.abs(wrapAngle(ac.heading - targetWorldHeading)) < 0.85 ? 4.2 : 1.8;
  } else {
    if (ac.aiPhase === 'CRANK' && (!guidingHotTarget || ac.aiTimer >= 3.0)) {
      ac.aiPhase = 'CLIMB_BVR';
    }

    if (targetDist > 32000) {
      // High-altitude supersonic flanking cut at 1.8G (Mach 2.2+ launch setup!)
      headingOffset = slotSide * 0.34;
      desiredAlt = 8400 + (ac.id % 3) * 350;
      turnGLimit = 1.8;
    } else if (targetDist > 22500) {
      // Mid-BVR approach: 0° relentless chase against cold targets, subtle flank against hot
      const isCold = targetClosing < 220 && !hasFrontSearch;
      headingOffset = isCold ? 0 : slotSide * 0.14;
      desiredAlt = clamp(Math.max(targetAlt + 650, 7600), 6000, 9400);
      turnGLimit = 2.6;
    } else {
      // Inside 22.5 km Kill-Zone: crisp 4.5G energy-preserving nose alignment into 27° launch cone
      headingOffset = 0;
      desiredAlt = clamp(targetAlt + 300, Math.max(groundH + 450, 4200), 8800);
      directAimPitch = bestSteerTrack !== null && ac.missilesLeft > 0;
      turnGLimit = Math.abs(wrapAngle(targetWorldHeading - ac.heading)) > 0.16 ? 4.5 : 3.5;
    }
  }

  // Close-range WVR merge (< 14.5 km): high-energy corner turn
  if (targetDist < 14500 && ac.missilesLeft > 0 && ac.aiPhase !== 'CRANK') {
    headingOffset *= 0.25;
    turnGLimit = 5.5;
  }

  if (!bestSteerTrack && !hasFallbackEnemy) {
    targetWorldHeading = Math.atan2(-ac.pos.x, -ac.pos.z);
    headingOffset = 0;
    turnGLimit = 1.8;
  }

  desiredAlt = Math.max(groundH + 400, desiredAlt);
  commandHeadingWithGLimit(ac, wrapAngle(targetWorldHeading + headingOffset), turnGLimit);

  let desiredPitch: number;
  if (directAimPitch && bestSteerTrack) {
    desiredPitch = clamp(Math.atan2(bestSteerTrack.y - ac.pos.y, targetHorizDist), -0.44, 0.40);
    if (agl < 450 && desiredPitch < 0.08) {
      desiredPitch = 0.14;
    }
  } else {
    desiredPitch = clamp((desiredAlt - ac.pos.y) / 3000, -0.36, 0.36);
  }

  // Hard predictive terrain pull-up safety (stall-safe, bypasses pitch G-cap below 480m AGL!)
  if (agl < 320 && ac.pitch < 0.12) {
    desiredPitch = Math.max(desiredPitch, ac.ias < 340 ? 0.12 : 0.30);
  }

  commandPitchWithGLimit(ac, desiredPitch, directAimPitch ? 3.2 : 2.1, agl);
  ac.throttle = computeSafeThrottle(false);
}
