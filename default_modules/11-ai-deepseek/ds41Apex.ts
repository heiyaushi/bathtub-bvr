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
let RADAR_NOTCH_CHAFF_BONUS = 52;
let RADAR_NOTCH_SPEED_DOWN = 48;
let RADAR_NOTCH_SPEED_UP = 22;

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
  RADAR_NOTCH_CHAFF_BONUS = h.aircraftConfig.radar.notchChaffBonus;
  RADAR_NOTCH_SPEED_DOWN = h.aircraftConfig.radar.notchSpeedDown;
  RADAR_NOTCH_SPEED_UP = h.aircraftConfig.radar.notchSpeedUp;
  getTerrainHeight = h.getTerrainHeight;
  airDensity = h.airDensity;
  cancelRTB = h.cancelRTB;
  engageRTB = h.engageRTB;
}

export function stepDs41ApexFromContext(ctx: AiStepContext): void {
  syncHelpers(ctx.helpers);
  stepDs41ApexAI(ctx.ac, ctx.aircraft, ctx.missiles, ctx.friendlyField, ctx.dt, ctx.fireMissile);
}

const LAUNCH_HALF_CONE_RAD = (13.5 * Math.PI) / 180;
const MAX_THREATS = 16;
const MAX_AIRCRAFT = 128;
const MAX_MISSILES = 1024;
const MAX_SEARCH_EMITTERS = 3;
const CRANK_ANGLE = 1.12;
const CRANK_TIME = 3.0;

// Scratch buffers. The AI is called for a slice of aircraft every physics tick; avoiding
// per-call array allocation keeps the 7.5 Hz per-jet decision loop cheap.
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

function isWithinLaunchCone(tr: RadarTrack): boolean {
  return (
    Math.abs(tr.azRad) <= LAUNCH_HALF_CONE_RAD &&
    Math.abs(tr.elRad) <= LAUNCH_HALF_CONE_RAD
  );
}

/**
 * Normalized seeker-gate reward. It is strictly zero once radial Doppler reaches the
 * seeker gate, so an incompatible multi-threat compromise never scores as if it were a
 * valid notch. Inside the gate, deeper notches get a small robustness bonus.
 */
function notchGateScore(absVrad: number, gate: number): number {
  const ratio = absVrad / Math.max(12, gate);
  if (ratio >= 0.97) return 0;
  if (ratio <= 0.72) return 1 + 0.22 * (1 - ratio / 0.72);
  const t = (0.97 - ratio) / 0.25;
  return t * t;
}

/**
 * Command a heading while capping the lateral G the airframe actually pulls. The flight
 * controller converts heading error to yaw rate with a 2.6 gain, so converting a desired
 * G into a heading-error cap gives an energy-aware turn instead of full 11.5 G every tick.
 */
function limitHeadingToG(ac: Aircraft, desiredHeading: number, maxTurnG: number, aeroMaxG: number): void {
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
 * Pitch-up is the expensive direction in this flight model; pitch-down unloads the wing.
 * Cap upward commands by G while leaving urgent terrain pull-outs uncapped.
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
  const maxRate = (pullG * GRAVITY) / Math.max(100, ac.speed) / 2.4;
  const error = desiredPitch - ac.pitch;
  ac.targetPitch = error <= maxRate ? desiredPitch : ac.pitch + maxRate;
}

/**
 * DS41 Apex launch envelope: high-energy shots extend farther than the older controller's
 * motor-burn estimate, while cold/RTB targets are only extended by a small finishing bonus.
 */
function computeApexDlz(ac: Aircraft, tr: RadarTrack, tgt: Aircraft): number {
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

  return clamp(base + altBonus * 0.55 + speedBonus * 0.55 + vulnerableBonus, 14500, 29500);
}

/**
 * Solve the terminal Doppler notch in 3D.
 *
 * The objective is a gate-satisfaction score rather than the old weighted squared radial
 * energy. It rewards putting each enemy seeker inside its real Doppler gate (chaff-aware)
 * and gives zero to headings that leave a seeker above the gate, which prevents a
 * multi-missile "average" from being chosen when no common null exists. Active missiles
 * dominate the score; launch-platform radar emitters are included at low weight so the
 * parent datalink can be broken together with the seeker.
 */
function solveDs41ApexNotch(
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

    // Hysteresis: do not flip hard to the opposite beam for a marginal gate improvement.
    const previousDelta = Math.abs(wrapAngle(heading - ac.targetHeading));
    if (previousDelta < 0.32) {
      score +=
        primaryUrgency * (primaryInGate ? 0.16 : 0.08) * (1 - previousDelta / 0.32);
    }
    if (primaryInGate && turnAngle > 1.35) {
      score -= primaryUrgency * 0.28;
    }

    // Keep the primary beam on the side already selected; this prevents left/right flapping
    // while the seeker gate is being broken.
    const desiredSide = wrapAngle(_thHorizAz[primaryIdx] + ac.aiCrankSign * (Math.PI * 0.5));
    if (Math.abs(wrapAngle(heading - desiredSide)) < 0.45) {
      score += primaryUrgency * 0.045;
    }

    // Prefer a heading that opens the fight toward friendly airspace.
    score += primaryUrgency * 0.025 * Math.cos(wrapAngle(heading - friendlyDir));

    // Do not choose a beam that drags the jet into the map wall during the escape hold.
    const wallLimit = MAP_HALF_SIZE - 8500;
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
    const score = scoreCandidate(wrapAngle(heading));
    if (score > bestScore) {
      bestScore = score;
      bestHeading = wrapAngle(heading);
    }
  };

  // Previous commanded heading gets a candidate so the controller can settle instead of
  // chasing a marginal numerical improvement.
  consider(ac.targetHeading);

  // Exact 3D zero-Doppler candidates for each threat, plus small safety offsets.
  for (let i = 0; i < threatCount; i++) {
    const uh = Math.hypot(_thUx[i], _thUz[i]);
    const vhuh = horizontalSpeed * uh;
    if (vhuh < 1) continue;
    const cosArgument = clamp((verticalSpeed * _thUy[i]) / vhuh, -0.95, 0.95);
    const offset = Math.acos(cosArgument);
    consider(_thHorizAz[i] + offset);
    consider(_thHorizAz[i] - offset);
    consider(_thHorizAz[i] + offset + 0.075);
    consider(_thHorizAz[i] - offset - 0.075);
  }

  // Coarse global scan for multi-threat compromises, then local refinement to resolve the
  // narrow seeker gate. 2° scan + 0.25° refinement around the winner is enough for a
  // 40 m/s gate even at Mach 2.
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
 * DS41F1214 Apex — high-energy, high-tempo multi-threat fighter controller.
 *
 * The v3 DS41 lost fights because it solved the notch well in isolation but left the rest of
 * the aircraft in its original low-tempo BVR state: full-G turns bled energy, one-missile
 * bursts arrived every several seconds, and AESA-only threat modeling could miss off-axis
 * launch radars. Apex keeps the original MT-DNO idea but rebuilds the whole kill chain:
 *
 * 1. G-limited yaw/pitch and high-altitude supersonic cruise preserve energy for missile
 *    launch and re-engagement.
 * 2. 3D gate-satisfaction notch with active RWR + AESA fusion and low-weight shooter-radar
 *    emitters; chaff-aware gates and turn-time hysteresis avoid fatal dead zones.
 * 3. High-tempo 2-missile bursts against hot/close targets, live-inbound deconfliction, and
 *    "denied" CHAFF_SEDUCED shots are not counted as coverage.
 * 4. Proactive nose-on anti-missile defense at extended radar-missile range.
 */
export function stepDs41ApexAI(
  ac: Aircraft,
  aircraft: Aircraft[],
  missiles: Missile[],
  friendlyField: Airfield,
  dt: number,
  fireMissile: (shooter: Aircraft, targetId: number, targetIsMissile?: boolean) => boolean
): void {
  ac.aiTimer += dt;
  if (ac.aiBurstCooldown > 0) ac.aiBurstCooldown = Math.max(0, ac.aiBurstCooldown - dt);
  if (ac.aiNotchCommitTimer > 0) {
    ac.aiNotchCommitTimer = Math.max(0, ac.aiNotchCommitTimer - dt);
  }

  const groundH = getTerrainHeight(ac.pos.x, ac.pos.z);
  const groundAhead = getTerrainHeight(ac.pos.x + ac.vel.x * 2.5, ac.pos.z + ac.vel.z * 2.5);
  const agl = ac.pos.y - Math.max(groundH, groundAhead);
  const trueAgl = ac.pos.y - groundH;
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
    if (ac.ias < 350 && ac.engineHp > 5) return 0.94;
    if (ac.engineHp >= 99.9) return 1.0;
    if (urgentThreat) return ac.engineHp > 15 ? 0.90 : 0.80;
    if (ac.engineHp < 25 && trueAgl > 850 && ac.ias > 430) return 0.0;
    return 0.88;
  };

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

  // 1. Link-16 census. CHAFF_SEDUCED rounds are deliberately not counted as useful
  // coverage: re-engaging a target whose missiles were decoyed is free offense.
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
      if (msl.guidance !== 'CHAFF_SEDUCED') {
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

  // 2. Last-ditch nose-on missile defense. One interceptor per tick is enough because the
  // launch cooldown is 0.55 s and the AI itself only updates at ~7.5 Hz.
  let interceptTrack: RadarTrack | null = null;
  let interceptDist = Infinity;
  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    const msl = missiles[tr.targetId];
    if (!msl || !msl.active || msl.targetIsMissile || msl.targetId !== ac.id) continue;
    const mslSpeed = Math.hypot(tr.vx, tr.vy, tr.vz);
    const limit = mslSpeed > 760 ? 22000 : 16500;
    if (
      ac.missilesLeft >= 2 &&
      ac.fireCooldown <= 0 &&
      isWithinLaunchCone(tr) &&
      tr.dist >= 2200 &&
      tr.dist <= limit &&
      (tr.targetId >= MAX_MISSILES || _teamInterceptMsl[tr.targetId] === 0)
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
      if (interceptTrack.targetId >= 0 && interceptTrack.targetId < MAX_MISSILES) {
        _teamInterceptMsl[interceptTrack.targetId] = 1;
      }
    }
  }

  // 3. Threat construction: active seekers from RWR and AESA, fused by missile id. Launch
  // platform radars are added only when their aircraft owns an active missile aimed at us;
  // this is the datalink emitter that must be notched together with the seeker.
  let threatCount = 0;
  let activeThreats = 0;
  let nearestMslDist = Infinity;
  let hasActiveRwrMsl = ac.hasMissileWarning || ac.hasSamWarning;
  let hasFrontSearch = false;

  const addMissileThreat = (
    msl: Missile,
    x: number,
    y: number,
    z: number
  ): boolean => {
    if (threatCount >= MAX_THREATS) return false;
    if (
      !msl.active ||
      msl.guidance !== 'ACTIVE' ||
      msl.team === ac.team ||
      msl.targetIsMissile ||
      msl.targetId !== ac.id
    ) {
      return false;
    }
    for (let i = 0; i < threatCount; i++) {
      if (_usedMissileIds[i] === msl.id) return false;
    }

    const bx = ac.pos.x - x;
    const by = ac.pos.y - y;
    const bz = ac.pos.z - z;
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
    // Keep the urgency ordering distance-based (the empirically tuned convention): time-to-go
    // still feeds the solver's turn-feasibility penalty, while close threats dominate the gate
    // trade-off just as they do in the proven v3 controller.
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
    if (msl.shooterId >= 0 && msl.shooterId < acCount) {
      _activeShooters[msl.shooterId] = 1;
    }
    return true;
  };

  // AESA active seekers get precise 3D state even when the target is in the forward scan.
  for (let t = 0; t < ac.tracks.length && threatCount < MAX_THREATS; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    const msl = missiles[tr.targetId];
    if (!msl || msl.guidance !== 'ACTIVE') continue;
    addMissileThreat(msl, msl.pos.x, msl.pos.y, msl.pos.z);
  }

  // RWR active contacts give 360° coverage and also catch any AESA miss.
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
    if (mslId < 0) continue;
    const msl = missiles[mslId];
    if (!msl || msl.guidance !== 'ACTIVE') continue;
    addMissileThreat(msl, msl.pos.x, msl.pos.y, msl.pos.z);
  }

  // Shooter radar emitters: a live datalink is the reason a seeker that just lost lock can
  // still guide. Only active shooters still illuminating us are added, at low weight.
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
  }

  // 4. RTB monitoring. A warning overrides landing immediately.
  const wasInRtb = ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH';
  if (wasInRtb) {
    if (!hasActiveRwrMsl) return;
    cancelRTB(ac);
    ac.aiPhase = 'NOTCH';
  }

  // 5. Stall safety.
  if (ac.ias < 295 && trueAgl > 180) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = -0.26;
    ac.throttle = ac.engineHp > 5 ? 0.94 : 0.0;
    return;
  }

  // 6. RTB decision. Apex stays in the fight longer than v3; it only leaves when really
  // out of offensive weapons or badly damaged.
  const wantsRTB =
    (ac.missilesLeft === 0 && ownGuidedTargetId === -1) ||
    ac.engineHp < 44 ||
    (ac.airframeHp < 34 && ac.missilesLeft <= 3);
  if (wantsRTB && !hasActiveRwrMsl && ac.aiNotchCommitTimer <= 0.1) {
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
    ac.throttle = computeSafeThrottle(false);
    return;
  }

  // 7. Terminal multi-threat notch.
  if (hasActiveRwrMsl && activeThreats > 0) {
    ac.aiPhase = 'NOTCH';
    ac.aiTimer = 0;
    const escapeHoldSec = clamp(
      (0.255 * Math.min(nearestMslDist, 18500)) / Math.max(290, speed),
      1.85,
      4.55
    );
    ac.aiNotchCommitTimer = Math.max(ac.aiNotchCommitTimer, escapeHoldSec);

    let notchPitch = -0.06;
    if (ac.ias < 460 && agl > 900) notchPitch = -0.14;
    else if (agl < 650) notchPitch = 0.08;
    else if (ac.pos.y > 9200) notchPitch = -0.10;

    const solution = solveDs41ApexNotch(ac, threatCount, notchPitch, maxYawRate);
    const entryG = nearestMslDist <= 5000 ? 7.0 : 5.1;
    limitHeadingToG(ac, solution.heading, solution.primaryInGate ? 1.6 : entryG, aeroMaxG);
    const safePitch = agl < 350 ? Math.max(notchPitch, ac.ias < 340 ? 0.12 : 0.26) : notchPitch;
    limitPitchToG(ac, safePitch, 2.4, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(true);
    return;
  }

  // 7b. Unloaded post-notch hold.
  if (ac.aiNotchCommitTimer > 0) {
    ac.aiPhase = 'NOTCH';
    const wallLimit = MAP_HALF_SIZE - 8000;
    const nearWall = Math.abs(ac.pos.x) > wallLimit || Math.abs(ac.pos.z) > wallLimit;
    limitHeadingToG(
      ac,
      nearWall ? Math.atan2(-ac.pos.x, ac.pos.z) : ac.heading,
      1.6,
      aeroMaxG
    );
    const desiredAlt = clamp(ac.pos.y, Math.max(groundH + 650, 4800), 8800);
    let pitch =
      ac.ias < 540 && agl > 950
        ? -0.10
        : clamp((desiredAlt - ac.pos.y) / 3600, -0.16, 0.18);
    if (agl < 380) pitch = Math.max(pitch, ac.ias < 340 ? 0.12 : 0.28);
    limitPitchToG(ac, pitch, 2.0, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(false);
    return;
  }

  // 8. Target selection and high-tempo fire control.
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
      const dlz = computeApexDlz(ac, tr, tgt);
      const ownCap = (tr.dist < 22000 && tr.closingSpeed > 500) || tr.dist < 13500 || vulnerable ? 2 : 1;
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

  // 9. Weapons release. Fast 2-shot pressure against hot/close targets; the 0.55 s launch
  // cooldown then becomes the limiting cadence instead of the old 4–6 s burst timer.
  if (bestFireTrack && ac.aiBurstCooldown <= 0 && ac.fireCooldown <= 0) {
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

  // 10. Tactical flight geometry. Apex separates "turn while cruising" from "turn to shoot":
  // low-G cruise keeps Mach high, and the short F-Pole crank returns to the target quickly.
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
  let desiredAlt = 8400;
  let headingOffset = 0;
  let turnGLimit = 1.8;

  const targetNearNose = bestSteerTrack !== null && Math.abs(bestSteerTrack.azRad) < 0.36;
  if (ac.ias < 510 && targetDist > 16500 && !targetNearNose) {
    limitHeadingToG(ac, ac.heading, 1.4, aeroMaxG);
    limitPitchToG(ac, agl > 950 ? -0.12 : 0.06, 1.8, agl, aeroMaxG);
    ac.throttle = computeSafeThrottle(false);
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
    desiredAlt = clamp(Math.max(targetAlt + 400, 7600), 5800, 9600);
    turnGLimit =
      Math.abs(wrapAngle(ac.heading - targetWorldHeading)) < 0.85 ? 4.2 : 1.8;
  } else {
    if (ac.aiPhase === 'CRANK' && (!guidingHotTarget || ac.aiTimer >= CRANK_TIME)) {
      ac.aiPhase = 'CLIMB_BVR';
    }

    if (targetDist > 32000) {
      headingOffset = slotSide * 0.34;
      desiredAlt = 8400 + (ac.id % 3) * 350;
      turnGLimit = 1.8;
    } else if (targetDist > 22500) {
      const isCold = targetClosing < 220 && !hasFrontSearch;
      headingOffset = isCold ? 0 : slotSide * 0.14;
      desiredAlt = clamp(Math.max(targetAlt + 650, 7600), 6000, 9400);
      turnGLimit = 2.6;
    } else {
      headingOffset = 0;
      desiredAlt = clamp(Math.max(targetAlt + 350, groundH + 450), 4800, 9000);
      directAimPitch = bestSteerTrack !== null && ac.missilesLeft > 0;
      turnGLimit =
        Math.abs(wrapAngle(targetWorldHeading - ac.heading)) > 0.16 ? 4.5 : 3.3;
    }
  }

  if (targetDist < 14500 && ac.missilesLeft > 0 && ac.aiPhase !== 'CRANK') {
    headingOffset *= 0.25;
    turnGLimit = 5.5;
  }

  // Map-edge safety: turn back toward the center with enough authority to avoid the hard
  // flight-model boundary push-back.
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

  desiredAlt = Math.max(groundH + 400, desiredAlt);
  limitHeadingToG(ac, wrapAngle(targetWorldHeading + headingOffset), turnGLimit, aeroMaxG);

  let desiredPitch: number;
  if (directAimPitch && bestSteerTrack) {
    desiredPitch = clamp(
      Math.atan2(bestSteerTrack.y - ac.pos.y, targetHorizDist),
      -0.44,
      0.40
    );
    if (agl < 450 && desiredPitch < 0.08) desiredPitch = 0.14;
  } else {
    desiredPitch = clamp((desiredAlt - ac.pos.y) / 3000, -0.36, 0.36);
  }

  if (agl < 320 && ac.pitch < 0.12) {
    desiredPitch = Math.max(desiredPitch, ac.ias < 340 ? 0.12 : 0.30);
  }

  limitPitchToG(ac, desiredPitch, directAimPitch ? 3.2 : 2.1, agl, aeroMaxG);
  ac.throttle = computeSafeThrottle(false);
}
