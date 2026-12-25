import { GRAVITY, SCORE_SAM_INTERCEPT } from '../core/constants';
import {
  clamp,
  copyVec3,
  distSqVec3,
  forwardFromAngles,
  getTerrainHeight,
  lerp,
  sweptClosestDistSq,
  vec3,
} from '../core/math';
import type { Aircraft, ChaffCloud, Missile, SamTurret, Vec3 } from '../core/types';
import {
  getActiveArm1dConfig,
  getAircraftConfigById,
  getActiveIrs1mConfig,
  getActiveSamMissileConfig,
} from '../mods/registry';
import { airDensity, tasToMach } from './atmosphere';
import {
  applyBlastDamage,
  creditMissileEvasion,
  creditMissileIntercept,
  type DamageContext,
  spawnExplosion,
} from './damage';
import { getLiveTrack } from './radar';
import { getSamLiveTrack } from './samSystem';

const _hitPos = vec3();
const _aimPos = vec3();
const _aimVel = vec3();
const _tmpFwd = vec3();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Compute IRS-1M all-aspect IR lock range (m) against `target` from `observerPos`,
 * accounting for target aspect (rear exhaust vs front intake) and throttle/WEP heat signature.
 */
export function computeIrs1mLockRange(observerPos: Vec3, target: Aircraft): number {
  const irs = getActiveIrs1mConfig();
  const jet = getAircraftConfigById(target.aircraftType);
  const dx = observerPos.x - target.pos.x;
  const dy = observerPos.y - target.pos.y;
  const dz = observerPos.z - target.pos.z;
  const dist = Math.max(1, Math.hypot(dx, dy, dz));
  forwardFromAngles(target.heading, target.pitch, _tmpFwd);
  // +1 = observer directly in front of target nose (front aspect), -1 = behind tailpipe (rear aspect)
  const cosAspect = (dx * _tmpFwd.x + dy * _tmpFwd.y + dz * _tmpFwd.z) / dist;
  const rearFactor = clamp((1 - cosAspect) * 0.5, 0, 1);
  const baseRange =
    irs.lockRangeFront + (irs.lockRangeRear - irs.lockRangeFront) * rearFactor;

  let heatMult = 0.6 + 0.4 * clamp(target.throttle, 0, 1);
  if (target.throttle <= jet.engineOffThreshold) {
    heatMult = irs.idleHeatMult;
  } else if (target.throttle >= jet.engineWepThreshold) {
    heatMult = irs.wepRangeMult;
  }
  return baseRange * heatMult;
}

/**
 * True if `shooter`'s IRS-1M seeker can acquire `target` right now
 * (within aspect-dependent IR lock range and ±75° HOBS aircraft gimbal; immune to 3-9 notch!).
 */
export function canIrs1mSeekerLockTarget(shooter: Aircraft, target: Aircraft): boolean {
  if (target.lifeState !== 'ALIVE' || target.rtbState === 'REARMING') return false;
  if (target.id === shooter.id) return false;

  const irs = getActiveIrs1mConfig();
  const dx = target.pos.x - shooter.pos.x;
  const dy = target.pos.y - shooter.pos.y;
  const dz = target.pos.z - shooter.pos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 40) return false;
  if (dist > computeIrs1mLockRange(shooter.pos, target)) return false;

  forwardFromAngles(shooter.heading, shooter.pitch, _tmpFwd);
  const cosOff = (dx * _tmpFwd.x + dy * _tmpFwd.y + dz * _tmpFwd.z) / dist;
  const gimbalRad = (irs.seekerGimbalDeg * Math.PI) / 180;
  return Math.acos(clamp(cosOff, -1, 1)) <= gimbalRad;
}

/**
 * Initialize a pooled missile slot as a player IRS-1M TVC IRCCM dogfight launch.
 */
export function initIRS1MLaunch(
  slot: Missile,
  shooter: Aircraft,
  targetId: number,
  aircraft: Aircraft[]
): void {
  const irs = getActiveIrs1mConfig();
  slot.active = true;
  slot.kind = 'IRS1M';
  slot.team = shooter.team;
  slot.shooterId = shooter.id;
  slot.targetId = targetId;
  slot.targetIsMissile = false;

  const side = shooter.irs1mLeft % 2 === 0 ? -5.2 : 5.2;
  const rx = Math.cos(shooter.heading) * side;
  const rz = Math.sin(shooter.heading) * side;
  slot.pos.x = shooter.pos.x + rx;
  slot.pos.y = shooter.pos.y - 1.4;
  slot.pos.z = shooter.pos.z + rz;
  copyVec3(slot.prevPos, slot.pos);

  const kick = irs.railKick;
  const sp = Math.max(1, shooter.speed);
  slot.vel.x = shooter.vel.x + (shooter.vel.x / sp) * kick;
  slot.vel.y = shooter.vel.y + (shooter.vel.y / sp) * kick - 1.0;
  slot.vel.z = shooter.vel.z + (shooter.vel.z / sp) * kick;
  slot.speed = Math.hypot(slot.vel.x, slot.vel.y, slot.vel.z);

  slot.age = 0;
  slot.mass = irs.massInit;
  slot.motorBurning = true;
  slot.timeSinceUpdate = 0;
  slot.seducedTimer = 0;
  slot.notchHoldTimer = 0;
  slot.loftBias = 0;
  slot.threatenedTargetId = targetId;
  slot.hasTriggeredPitbull = true;
  slot.guidance = 'IR_LOCK';
  slot.prevAimVel.x = 0;
  slot.prevAimVel.y = 0;
  slot.prevAimVel.z = 0;
  slot.estTargetAccel.x = 0;
  slot.estTargetAccel.y = 0;
  slot.estTargetAccel.z = 0;
  slot.hasPrevAimVel = false;

  if (targetId >= 0 && targetId < aircraft.length) {
    const tgt = aircraft[targetId];
    copyVec3(slot.lastKnownPos, tgt.pos);
    copyVec3(slot.lastKnownVel, tgt.vel);
  } else {
    slot.lastKnownPos.x = slot.pos.x + (slot.vel.x / sp) * 6000;
    slot.lastKnownPos.y = slot.pos.y + (slot.vel.y / sp) * 6000;
    slot.lastKnownPos.z = slot.pos.z + (slot.vel.z / sp) * 6000;
    slot.lastKnownVel.x = 0;
    slot.lastKnownVel.y = 0;
    slot.lastKnownVel.z = 0;
    slot.guidance = 'IOG';
  }
}

/**
 * Supersonic missile drag coefficient curve (Mach-dependent).
 */
function missileCd0(mach: number): number {
  const arm = getActiveArm1dConfig();
  if (mach < 0.85) return arm.cd0Subsonic;
  if (mach < 1.25) {
    const t = (mach - 0.85) / 0.4;
    return arm.cd0Subsonic + arm.cd0Transonic * Math.sin(t * Math.PI * 0.5);
  }
  return arm.cd0Base * 0.82 + 0.28 / (1 + (mach - 1.25) * 1.45);
}

/**
 * Initialize a pooled missile slot as a player/AI ARM-1D launch.
 */
export function initArm1dLaunch(
  slot: Missile,
  shooter: Aircraft,
  targetId: number,
  aircraft: Aircraft[],
  targetIsMissile = false,
  missiles?: Missile[]
): void {
  const arm = getActiveArm1dConfig();
  slot.active = true;
  slot.kind = 'ARM1D';
  slot.team = shooter.team;
  slot.shooterId = shooter.id;
  slot.targetId = targetId;
  slot.targetIsMissile = targetIsMissile;

  // Offset slightly beneath aircraft wing/belly
  const side = shooter.missilesLeft % 2 === 0 ? -3.5 : 3.5;
  const rx = Math.cos(shooter.heading) * side;
  const rz = Math.sin(shooter.heading) * side;
  slot.pos.x = shooter.pos.x + rx;
  slot.pos.y = shooter.pos.y - 2.0;
  slot.pos.z = shooter.pos.z + rz;
  copyVec3(slot.prevPos, slot.pos);

  // Inherit aircraft velocity + small rail ejection kick
  const kick = arm.railKick;
  const sp = Math.max(1, shooter.speed);
  slot.vel.x = shooter.vel.x + (shooter.vel.x / sp) * kick;
  slot.vel.y = shooter.vel.y + (shooter.vel.y / sp) * kick - 2.0;
  slot.vel.z = shooter.vel.z + (shooter.vel.z / sp) * kick;
  slot.speed = Math.hypot(slot.vel.x, slot.vel.y, slot.vel.z);

  slot.age = 0;
  slot.mass = arm.massInit;
  slot.motorBurning = true;
  slot.timeSinceUpdate = 0;
  slot.seducedTimer = 0;
  slot.notchHoldTimer = 0;
  slot.threatenedTargetId = targetIsMissile ? -1 : targetId;
  slot.hasTriggeredPitbull = false;
  slot.prevAimVel.x = 0;
  slot.prevAimVel.y = 0;
  slot.prevAimVel.z = 0;
  slot.estTargetAccel.x = 0;
  slot.estTargetAccel.y = 0;
  slot.estTargetAccel.z = 0;
  slot.hasPrevAimVel = false;

  const liveTr = getLiveTrack(shooter, targetId, targetIsMissile);
  if (liveTr) {
    slot.lastKnownPos.x = liveTr.x;
    slot.lastKnownPos.y = liveTr.y;
    slot.lastKnownPos.z = liveTr.z;
    slot.lastKnownVel.x = liveTr.vx;
    slot.lastKnownVel.y = liveTr.vy;
    slot.lastKnownVel.z = liveTr.vz;
    slot.guidance = liveTr.dist <= arm.pitbullRange ? 'ACTIVE' : 'DATALINK';
    if (slot.guidance === 'ACTIVE') slot.hasTriggeredPitbull = true;
    // Direct flat intercept trajectory against missiles; high loft against distant aircraft
    slot.loftBias =
      !targetIsMissile && liveTr.dist > arm.loftMinRange
        ? clamp((liveTr.dist - arm.loftMinRange) / 42000, 0.22, 0.44)
        : 0;
  } else if (targetIsMissile && missiles && targetId >= 0 && targetId < missiles.length) {
    const tgtMsl = missiles[targetId];
    copyVec3(slot.lastKnownPos, tgtMsl.pos);
    copyVec3(slot.lastKnownVel, tgtMsl.vel);
    slot.guidance = 'IOG';
    slot.loftBias = 0;
  } else if (!targetIsMissile && targetId >= 0 && targetId < aircraft.length) {
    const tgt = aircraft[targetId];
    copyVec3(slot.lastKnownPos, tgt.pos);
    copyVec3(slot.lastKnownVel, tgt.vel);
    slot.guidance = 'IOG';
    slot.loftBias = 0.25;
  } else {
    slot.lastKnownPos.x = slot.pos.x + (slot.vel.x / sp) * 25000;
    slot.lastKnownPos.y = slot.pos.y + (slot.vel.y / sp) * 25000;
    slot.lastKnownPos.z = slot.pos.z + (slot.vel.z / sp) * 25000;
    slot.lastKnownVel.x = 0;
    slot.lastKnownVel.y = 0;
    slot.lastKnownVel.z = 0;
    slot.guidance = 'IOG';
    slot.loftBias = 0.15;
  }
}

/**
 * Evaluate whether an active ARH seeker maintains Doppler lock on `target`,
 * or loses lock to 3-9 notching / chaff seduction.
 */
function checkSeekerTrack(
  msl: Missile,
  tgt: Aircraft,
  chaffPool: ChaffCloud[]
): { locked: boolean; inNotch: boolean; seducedChaff: ChaffCloud | null } {
  if (tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') {
    return { locked: false, inNotch: false, seducedChaff: null };
  }

  const arm = getActiveArm1dConfig();
  const dx = tgt.pos.x - msl.pos.x;
  const dy = tgt.pos.y - msl.pos.y;
  const dz = tgt.pos.z - msl.pos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq > arm.pitbullRange * arm.pitbullRange || distSq < 1) {
    return { locked: false, inNotch: false, seducedChaff: null };
  }

  const dist = Math.sqrt(distSq);
  const invD = 1 / dist;
  const ux = dx * invD;
  const uy = dy * invD;
  const uz = dz * invD;

  // Missile velocity direction (nose)
  const sp = Math.max(1, msl.speed);
  const vxN = msl.vel.x / sp;
  const vyN = msl.vel.y / sp;
  const vzN = msl.vel.z / sp;

  const cosOffBoresight = ux * vxN + uy * vyN + uz * vzN;
  const offBoresight = Math.acos(clamp(cosOffBoresight, -1, 1));
  const seekerGimbalRad = (arm.seekerGimbalDeg * Math.PI) / 180;
  if (offBoresight > seekerGimbalRad) {
    return { locked: false, inNotch: false, seducedChaff: null };
  }

  // Runway rollout targets are trackable at close range
  if (tgt.rtbState === 'ROLLOUT') {
    return { locked: true, inNotch: false, seducedChaff: null };
  }

  // Seeker Pulse-Doppler Notch check
  const lookEl = Math.asin(clamp(uy, -1, 1));
  const lookUpBlend = clamp((lookEl - 0.06) / 0.25, 0, 1);
  const baseNotchGate =
    arm.seekerNotchSpeedDown * (1 - lookUpBlend) + arm.seekerNotchSpeedUp * lookUpBlend;

  const targetRadialGroundVel = Math.abs(tgt.vel.x * ux + tgt.vel.y * uy + tgt.vel.z * uz);

  // Check if any chaff cloud is near the target inside seeker cone
  let bestChaff: ChaffCloud | null = null;
  let bestChaffDistSq = arm.seekerChaffDetectDist * arm.seekerChaffDetectDist;
  for (let c = 0; c < chaffPool.length; c++) {
    const ch = chaffPool[c];
    if (!ch.active || ch.kind !== 'CHAFF') continue;
    const cdSq = distSqVec3(ch.pos, tgt.pos);
    if (cdSq < bestChaffDistSq) {
      bestChaffDistSq = cdSq;
      bestChaff = ch;
    }
  }

  const effectiveGate =
    bestChaff || tgt.chaffActiveTimer > 0
      ? baseNotchGate + arm.seekerChaffNotchBonus
      : baseNotchGate;

  if (targetRadialGroundVel < effectiveGate) {
    // Target is in the Doppler notch!
    if (bestChaff && tgt.chaffActiveTimer > 0) {
      return { locked: false, inNotch: true, seducedChaff: bestChaff };
    }
    return { locked: false, inNotch: true, seducedChaff: null };
  }

  return { locked: true, inNotch: false, seducedChaff: null };
}

/**
 * Scan active seeker FOV cone to reacquire original target or pick up a new valid target.
 */
function attemptSeekerReacquire(
  msl: Missile,
  aircraft: Aircraft[],
  chaffPool: ChaffCloud[],
  friendlyPitbull: boolean
): number {
  const arm = getActiveArm1dConfig();
  const sp = Math.max(1, msl.speed);
  const vxN = msl.vel.x / sp;
  const vyN = msl.vel.y / sp;
  const vzN = msl.vel.z / sp;
  const minCosFov = Math.cos((arm.seekerFovDeg * Math.PI) / 180);

  // First prefer original target if it exited the notch inside seeker FOV
  if (msl.targetId >= 0 && msl.targetId < aircraft.length) {
    const orig = aircraft[msl.targetId];
    if (orig.lifeState === 'ALIVE' && orig.rtbState !== 'REARMING') {
      const dx = orig.pos.x - msl.pos.x;
      const dy = orig.pos.y - msl.pos.y;
      const dz = orig.pos.z - msl.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 1 && dist <= arm.pitbullRange) {
        const cosAng = (dx * vxN + dy * vyN + dz * vzN) / dist;
        if (cosAng >= minCosFov) {
          const check = checkSeekerTrack(msl, orig, chaffPool);
          if (check.locked) return orig.id;
        }
      }
    }
  }

  // Otherwise search for closest valid target inside seeker FOV cone
  let bestId = -1;
  let bestScore = Infinity;

  for (let i = 0; i < aircraft.length; i++) {
    const cand = aircraft[i];
    if (cand.lifeState !== 'ALIVE' || cand.rtbState === 'REARMING') continue;
    if (cand.id === msl.shooterId) continue;
    if (!friendlyPitbull && cand.team === msl.team) continue;

    const dx = cand.pos.x - msl.pos.x;
    const dy = cand.pos.y - msl.pos.y;
    const dz = cand.pos.z - msl.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 50 || dist > arm.pitbullRange) continue;

    const cosAng = (dx * vxN + dy * vyN + dz * vzN) / dist;
    if (cosAng < minCosFov) continue;

    const check = checkSeekerTrack(msl, cand, chaffPool);
    if (check.locked && dist < bestScore) {
      bestScore = dist;
      bestId = cand.id;
    }
  }

  return bestId;
}

/**
 * Step all active missiles (ARM-1Ds, IRS-1Ms, and Airfield SAMs).
 */
export function stepAllMissiles(
  missiles: Missile[],
  aircraft: Aircraft[],
  chaffPool: ChaffCloud[],
  dmgCtx: DamageContext,
  dt: number,
  friendlyPitbull: boolean,
  samTurrets: SamTurret[] = []
): void {
  const arm = getActiveArm1dConfig();
  const irs = getActiveIrs1mConfig();
  const sam = getActiveSamMissileConfig();

  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active) continue;

    copyVec3(msl.prevPos, msl.pos);
    msl.age += dt;

    const isSam = msl.kind === 'SAM';
    const isIrs1m = msl.kind === 'IRS1M';
    const maxLifetime = isSam ? sam.lifetime : isIrs1m ? irs.maxLifetime : arm.maxLifetime;
    const burnTime = isSam ? sam.burnTime : isIrs1m ? irs.burnTime : arm.burnTime;
    const minSpeed = isSam ? sam.minSpeed : isIrs1m ? irs.minSpeed : arm.minSpeed;

    // Expiration or kinematic defeat check
    if (
      msl.age > maxLifetime ||
      (!msl.motorBurning && msl.speed < minSpeed)
    ) {
      dmgCtx.onMissileEnded?.(msl, msl.pos, false, 0, false);
      deactivateMissile(msl, aircraft, true);
      continue;
    }

    // 1. Guidance State Update -> populates _aimPos & _aimVel
    let hasAim = false;

    if (isSam) {
      hasAim = updateSamGuidance(msl, samTurrets, dt);
    } else if (isIrs1m) {
      hasAim = updateIRS1MGuidance(msl, aircraft, chaffPool, dt, friendlyPitbull);
    } else {
      hasAim = updateArm1dGuidance(msl, aircraft, missiles, chaffPool, dt, friendlyPitbull);
    }

    // 2. Propulsion & Aerodynamic Acceleration
    msl.motorBurning = msl.age < burnTime;
    const massInit = isSam ? sam.massInit : isIrs1m ? irs.massInit : arm.massInit;
    const massEnd = isSam ? sam.massEnd : isIrs1m ? irs.massEnd : arm.massEnd;
    msl.mass = msl.motorBurning
      ? massInit - ((massInit - massEnd) * msl.age) / burnTime
      : massEnd;

    const alt = Math.max(0, msl.pos.y);
    const rho = airDensity(alt);
    const sp = Math.max(10, msl.speed);
    const mach = tasToMach(sp, alt);
    const q = 0.5 * rho * sp * sp;

    // Compute lateral guidance acceleration
    // - ARM-1D uses upgraded Option B guidance: adaptive N(t_go) + APN + t_go regularization
    //   + smooth off-boresight pursuit + continuous energy-aware loft + mid-course terrain clearance.
    // - SAM and IRS-1M retain the original PN guidance law unchanged.
    let latAx = 0;
    let latAy = 0;
    let latAz = 0;
    let gPulled = 1.0;

    if (hasAim) {
      const rx = _aimPos.x - msl.pos.x;
      const ry = _aimPos.y - msl.pos.y;
      const rz = _aimPos.z - msl.pos.z;
      const rSq = Math.max(1, rx * rx + ry * ry + rz * rz);
      const r = Math.sqrt(rSq);

      const vrx = _aimVel.x - msl.vel.x;
      const vry = _aimVel.y - msl.vel.y;
      const vrz = _aimVel.z - msl.vel.z;

      const vc = Math.max(120, -(rx * vrx + ry * vry + rz * vrz) / r);

      const invSp = 1 / sp;
      const vxN = msl.vel.x * invSp;
      const vyN = msl.vel.y * invSp;
      const vzN = msl.vel.z * invSp;

      const isArm1d = !isSam && !isIrs1m;
      const losDotVel = (rx * vxN + ry * vyN + rz * vzN) / r;

      if (isArm1d) {
        // 1) t_go-regularized LOS angular rate (prevents 30 Hz endgame spike inside ~0.15s)
        const tGo = Math.max(0.15, r / vc);
        const minEffR = vc * 0.15;
        const rEffSq = Math.max(rSq, minEffR * minEffR);
        const ox = (ry * vrz - rz * vry) / rEffSq;
        const oy = (rz * vrx - rx * vrz) / rEffSq;
        const oz = (rx * vry - ry * vrx) / rEffSq;

        // 2) Adaptive PN gain: lower mid-course for minimum-drag energy retention, higher terminal
        const termBlend = 1 - smoothstep(4.0, 8.0, tGo);
        const effN = arm.pnGain * lerp(0.72, 1.2, termBlend);

        // 3) Low-pass filtered target acceleration estimate (live tracks only) for APN feedforward
        const isLiveTrack = msl.guidance === 'ACTIVE' || msl.guidance === 'DATALINK';
        if (isLiveTrack && dt > 1e-4) {
          if (msl.hasPrevAimVel) {
            let tax = (_aimVel.x - msl.prevAimVel.x) / dt;
            let tay = (_aimVel.y - msl.prevAimVel.y) / dt;
            let taz = (_aimVel.z - msl.prevAimVel.z) / dt;
            const maxEstAccel = 12 * GRAVITY;
            const taMag = Math.hypot(tax, tay, taz);
            if (taMag > maxEstAccel) {
              const s = maxEstAccel / taMag;
              tax *= s;
              tay *= s;
              taz *= s;
            }
            const alpha = clamp(dt * 8.0, 0, 1);
            msl.estTargetAccel.x = lerp(msl.estTargetAccel.x, tax, alpha);
            msl.estTargetAccel.y = lerp(msl.estTargetAccel.y, tay, alpha);
            msl.estTargetAccel.z = lerp(msl.estTargetAccel.z, taz, alpha);
          } else {
            msl.estTargetAccel.x = 0;
            msl.estTargetAccel.y = 0;
            msl.estTargetAccel.z = 0;
          }
          copyVec3(msl.prevAimVel, _aimVel);
          msl.hasPrevAimVel = true;
        } else {
          const decay = Math.max(0, 1 - dt * 5.0);
          msl.estTargetAccel.x *= decay;
          msl.estTargetAccel.y *= decay;
          msl.estTargetAccel.z *= decay;
          msl.hasPrevAimVel = false;
        }

        // Augmented Proportional Navigation (PN + (N/2) * targetAccel + gravity compensation)
        latAx = effN * vc * (oy * vzN - oz * vyN) + 0.5 * effN * msl.estTargetAccel.x;
        latAy = effN * vc * (oz * vxN - ox * vzN) + 0.5 * effN * msl.estTargetAccel.y + GRAVITY;
        latAz = effN * vc * (ox * vyN - oy * vxN) + 0.5 * effN * msl.estTargetAccel.z;

        // 4) Smooth off-boresight pursuit assist (no bang-bang step; fades once on valid PN lead)
        const omegaMag = Math.hypot(ox, oy, oz);
        const offAxisRamp = 1 - smoothstep(0.84, 0.96, losDotVel);
        const pursuitFade =
          msl.guidance === 'CHAFF_SEDUCED'
            ? 1.0
            : Math.max(1 - smoothstep(0.6, 2.2, msl.age), smoothstep(0.02, 0.12, omegaMag));
        const pull = 280 * offAxisRamp * pursuitFade;
        if (pull > 0.5) {
          latAx += (rx / r - vxN) * pull;
          latAy += (ry / r - vyN) * pull;
          latAz += (rz / r - vzN) * pull;
        }

        // 5) Continuous energy-aware mid-course loft
        if (msl.guidance !== 'ACTIVE' && msl.guidance !== 'CHAFF_SEDUCED' && msl.loftBias > 0) {
          const rangeRamp = smoothstep(arm.loftMinRange - 3000, arm.loftMinRange + 11000, r);
          const ageRamp = smoothstep(0.25, 1.0, msl.age);
          const altTaper = 1 - smoothstep(12500, 15000, msl.pos.y);
          const energyFactor = smoothstep(320, 600, msl.speed);
          const desiredClimbSin = clamp(
            msl.loftBias * rangeRamp * ageRamp * altTaper * energyFactor,
            0,
            0.45
          );
          if (desiredClimbSin > 0.005) {
            const climbErr = desiredClimbSin - vyN;
            latAy += climbErr * 220;
          }
        }

        // 6) Mid-course terrain clearance protection (disabled inside 3 km & ACTIVE so multipath holds)
        if ((msl.guidance === 'DATALINK' || msl.guidance === 'IOG') && r > 3000) {
          const lookAhead = clamp(sp * 1.6, 800, 2200);
          const laX = msl.pos.x + vxN * lookAhead;
          const laZ = msl.pos.z + vzN * lookAhead;
          const clearanceAlt =
            Math.max(getTerrainHeight(msl.pos.x, msl.pos.z), getTerrainHeight(laX, laZ)) + 180;
          if (msl.pos.y < clearanceAlt) {
            latAy += clamp((clearanceAlt - msl.pos.y) * 0.9, 0, 180);
          }
        }
      } else {
        // Original PN guidance law retained for SAM and IRS-1M
        const ox = (ry * vrz - rz * vry) / rSq;
        const oy = (rz * vrx - rx * vrz) / rSq;
        const oz = (rx * vry - ry * vrx) / rSq;

        const pnGain = isSam ? sam.pnGain : irs.pnGain;
        latAx = pnGain * vc * (oy * vzN - oz * vyN);
        latAy = pnGain * vc * (oz * vxN - ox * vzN) + GRAVITY;
        latAz = pnGain * vc * (ox * vyN - oy * vxN);

        if (losDotVel < (isIrs1m ? irs.hobsPursuitDot : 0.94)) {
          const pull = isIrs1m ? irs.hobsPursuitPull : 280;
          latAx += (rx / r - vxN) * pull;
          latAy += (ry / r - vyN) * pull;
          latAz += (rz / r - vzN) * pull;
        }
      }

      const latDotV = latAx * vxN + latAy * vyN + latAz * vzN;
      latAx -= latDotV * vxN;
      latAy -= latDotV * vyN;
      latAz -= latDotV * vzN;

      const refArea = isIrs1m ? irs.refArea : arm.refArea;
      const maxStructuralG = isSam ? sam.maxG : isIrs1m ? irs.maxG : arm.maxG;
      const mslClMax = isSam ? sam.clMax : isIrs1m ? irs.clMax : arm.clMax;
      const mslWeight = msl.mass * GRAVITY;
      const minG = isIrs1m && msl.motorBurning ? irs.tvcMinG : 0.15;
      const aeroG = clamp((q * refArea * mslClMax) / mslWeight, minG, maxStructuralG);
      const maxLatAccel = aeroG * GRAVITY;
      const latMag = Math.hypot(latAx, latAy, latAz);
      if (latMag > maxLatAccel && latMag > 1e-4) {
        const sc = maxLatAccel / latMag;
        latAx *= sc;
        latAy *= sc;
        latAz *= sc;
        gPulled = aeroG;
      } else {
        gPulled = latMag / GRAVITY;
      }
    }

    const refArea = isIrs1m ? irs.refArea : arm.refArea;
    const thrust = msl.motorBurning ? (isSam ? sam.thrust : isIrs1m ? irs.thrust : arm.thrust) : 0;
    const cd0 = missileCd0(mach) * (isIrs1m ? irs.cd0Multiplier : 1.0);
    const liftN = msl.mass * GRAVITY * gPulled;
    const mslCl = Math.min(
      liftN / Math.max(120, q * refArea),
      isSam ? sam.clMax : isIrs1m ? irs.clMax : arm.clMax
    );
    const inducedK = isSam ? sam.inducedK : isIrs1m ? irs.inducedK : arm.aeroInducedK;
    const inducedDragCoeff = inducedK * mslCl * mslCl;
    const drag = q * refArea * (cd0 + inducedDragCoeff);

    const invSp = 1 / sp;
    const vxN = msl.vel.x * invSp;
    const vyN = msl.vel.y * invSp;
    const vzN = msl.vel.z * invSp;

    const axialAccel = (thrust - drag) / msl.mass;

    msl.vel.x += (vxN * axialAccel + latAx) * dt;
    msl.vel.y += (vyN * axialAccel + latAy - GRAVITY) * dt;
    msl.vel.z += (vzN * axialAccel + latAz) * dt;
    msl.speed = Math.hypot(msl.vel.x, msl.vel.y, msl.vel.z);

    msl.pos.x += msl.vel.x * dt;
    msl.pos.y += msl.vel.y * dt;
    msl.pos.z += msl.vel.z * dt;

    // 3. Terrain impact check
    const groundH = getTerrainHeight(msl.pos.x, msl.pos.z);
    if (msl.pos.y <= groundH + 1.5) {
      msl.pos.y = groundH + 1.5;
      spawnExplosion(dmgCtx, msl.pos, 18, false);
      dmgCtx.onMissileEnded?.(msl, msl.pos, true, 18, false);
      deactivateMissile(msl, aircraft, true);
      continue;
    }

    // 4. Swept-Segment Proximity Fuse Check
    const armTime = isSam ? sam.armTime : isIrs1m ? irs.armTime : arm.armTime;
    if (msl.age >= armTime) {
      if (msl.targetIsMissile) {
        const tgtMsl = missiles[msl.targetId];
        if (tgtMsl && tgtMsl.active) {
          const interceptRadius = isSam ? sam.proxRadius : arm.interceptProxRadius;
          const swept = sweptClosestDistSq(
            msl.prevPos,
            msl.pos,
            tgtMsl.prevPos,
            tgtMsl.pos,
            _hitPos
          );
          if (swept.distSq <= interceptRadius * interceptRadius) {
            spawnExplosion(dmgCtx, _hitPos, 28, false);
            if (!isSam) {
              creditMissileIntercept(dmgCtx, msl.shooterId, tgtMsl.team);
            }
            dmgCtx.onMissileEnded?.(tgtMsl, _hitPos, false, 0, false);
            dmgCtx.onMissileEnded?.(msl, _hitPos, true, 28, false);
            deactivateMissile(tgtMsl, aircraft, false);
            deactivateMissile(msl, aircraft, false);
            void SCORE_SAM_INTERCEPT;
            continue;
          }
        }
      } else {
        const proxR = isSam ? sam.proxRadius : isIrs1m ? irs.proxRadius : arm.proxRadius;
        const proxRSq = proxR * proxR;
        let detonated = false;

        for (let i = 0; i < aircraft.length; i++) {
          const ac = aircraft[i];
          if (ac.lifeState !== 'ALIVE' || ac.rtbState === 'REARMING') continue;
          if (ac.id === msl.shooterId && msl.age < 4.0) continue;
          if (!friendlyPitbull && ac.team === msl.team) continue;

          // Quick bounding box rejection before swept test
          const approxDx = ac.pos.x - msl.pos.x;
          const approxDy = ac.pos.y - msl.pos.y;
          const approxDz = ac.pos.z - msl.pos.z;
          if (approxDx * approxDx + approxDy * approxDy + approxDz * approxDz > 260 * 260) {
            continue;
          }

          const swept = sweptClosestDistSq(msl.prevPos, msl.pos, ac.prevPos, ac.pos, _hitPos);
          if (swept.distSq <= proxRSq) {
            const distM = Math.sqrt(swept.distSq);
            const blast = applyBlastDamage(
              dmgCtx,
              ac,
              msl.shooterId,
              isSam ? 'SAM' : isIrs1m ? 'IRS-1M' : 'ARM-1D',
              distM,
              _hitPos
            );
            dmgCtx.onMissileEnded?.(
              msl,
              _hitPos,
              true,
              blast.killed ? 55 : 28,
              blast.killed
            );
            deactivateMissile(msl, aircraft, false);
            detonated = true;
            break;
          }
        }
        if (detonated) continue;
      }
    }
  }
}

function updateSamGuidance(
  msl: Missile,
  samTurrets: SamTurret[],
  dt: number
): boolean {
  const turretId = -100 - msl.shooterId;
  const sam =
    turretId >= 0 && turretId < samTurrets.length ? samTurrets[turretId] : null;
  const liveTr = sam
    ? getSamLiveTrack(sam, msl.targetId, msl.targetIsMissile)
    : null;

  if (liveTr) {
    msl.guidance = 'DATALINK';
    msl.lastKnownPos.x = liveTr.x;
    msl.lastKnownPos.y = liveTr.y;
    msl.lastKnownPos.z = liveTr.z;
    msl.lastKnownVel.x = liveTr.vx;
    msl.lastKnownVel.y = liveTr.vy;
    msl.lastKnownVel.z = liveTr.vz;
    msl.timeSinceUpdate = 0;
    copyVec3(_aimPos, msl.lastKnownPos);
    copyVec3(_aimVel, msl.lastKnownVel);
    return true;
  }

  // No live launcher radar track (target left 12 km radar dome, dead, or rearming) -> IOG coast
  msl.guidance = 'IOG';
  msl.timeSinceUpdate += dt;
  _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
  _aimPos.y = Math.max(
    40,
    msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate
  );
  _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
  copyVec3(_aimVel, msl.lastKnownVel);
  return true;
}

/**
 * Populate _aimPos/_aimVel for an active ARH seeker lock, applying low-altitude multipath (< 62m AGL).
 */
function setActiveSeekerAim(msl: Missile, tgt: Aircraft): void {
  msl.hasTriggeredPitbull = true;
  msl.threatenedTargetId = tgt.id;
  copyVec3(msl.lastKnownPos, tgt.pos);
  copyVec3(msl.lastKnownVel, tgt.vel);
  msl.timeSinceUpdate = 0;

  copyVec3(_aimPos, tgt.pos);
  copyVec3(_aimVel, tgt.vel);

  // Low-altitude Multipathing distortion
  const multipathAlt = getActiveArm1dConfig().multipathAlt;
  const groundH = getTerrainHeight(tgt.pos.x, tgt.pos.z);
  const agl = tgt.pos.y - groundH;
  if (agl < multipathAlt) {
    const dy = msl.pos.y - tgt.pos.y;
    const horiz = Math.max(1, Math.hypot(msl.pos.x - tgt.pos.x, msl.pos.z - tgt.pos.z));
    const diveAngle = Math.atan2(dy, horiz);
    const shallowFactor = clamp(1 - diveAngle / 0.85, 0.12, 1.0);
    const pullDown = (multipathAlt - agl) * 1.35 * shallowFactor;
    _aimPos.y = tgt.pos.y - pullDown;
  }
}

function updateArm1dGuidance(
  msl: Missile,
  aircraft: Aircraft[],
  missiles: Missile[],
  chaffPool: ChaffCloud[],
  dt: number,
  friendlyPitbull: boolean
): boolean {
  const arm = getActiveArm1dConfig();
  const shooter =
    msl.shooterId >= 0 && msl.shooterId < aircraft.length ? aircraft[msl.shooterId] : null;

  // Special branch: ARM-1D intercepting an enemy missile (对弹)!
  if (msl.targetIsMissile) {
    const tgtMsl = msl.targetId >= 0 && msl.targetId < missiles.length ? missiles[msl.targetId] : null;
    if (!tgtMsl || !tgtMsl.active) {
      // Target missile already gone -> try to reacquire another enemy aircraft inside seeker cone, or coast IOG
      const altAcId = attemptSeekerReacquire(msl, aircraft, chaffPool, friendlyPitbull);
      if (altAcId !== -1) {
        msl.targetIsMissile = false;
        msl.targetId = altAcId;
        msl.guidance = 'ACTIVE';
        msl.notchHoldTimer = 0;
        msl.hasPrevAimVel = false;
        msl.estTargetAccel.x = 0;
        msl.estTargetAccel.y = 0;
        msl.estTargetAccel.z = 0;
        setActiveSeekerAim(msl, aircraft[altAcId]);
        return true;
      }
      msl.guidance = 'IOG';
      msl.timeSinceUpdate += dt;
      _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
      _aimPos.y = Math.max(40, msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate);
      _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
      copyVec3(_aimVel, msl.lastKnownVel);
      return true;
    }

    const dx = tgtMsl.pos.x - msl.pos.x;
    const dy = tgtMsl.pos.y - msl.pos.y;
    const dz = tgtMsl.pos.z - msl.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    const sp = Math.max(1, msl.speed);
    const cosOff = dist > 1 ? (dx * msl.vel.x + dy * msl.vel.y + dz * msl.vel.z) / (dist * sp) : 1;
    const inGimbal = Math.acos(clamp(cosOff, -1, 1)) <= (arm.seekerGimbalDeg * Math.PI) / 180;

    if (dist <= arm.pitbullRange && inGimbal) {
      msl.guidance = 'ACTIVE';
      msl.hasTriggeredPitbull = true;
      copyVec3(msl.lastKnownPos, tgtMsl.pos);
      copyVec3(msl.lastKnownVel, tgtMsl.vel);
      msl.timeSinceUpdate = 0;
      copyVec3(_aimPos, tgtMsl.pos);
      copyVec3(_aimVel, tgtMsl.vel);
      return true;
    }

    // Mid-course datalink (or fallback when ACT loses gimbal/range) from launcher's AESA missile track
    if (shooter) {
      const liveTr = getLiveTrack(shooter, msl.targetId, true);
      if (liveTr) {
        msl.guidance = 'DATALINK';
        msl.lastKnownPos.x = liveTr.x;
        msl.lastKnownPos.y = liveTr.y;
        msl.lastKnownPos.z = liveTr.z;
        msl.lastKnownVel.x = liveTr.vx;
        msl.lastKnownVel.y = liveTr.vy;
        msl.lastKnownVel.z = liveTr.vz;
        msl.timeSinceUpdate = liveTr.sampleAge ?? 0;
        _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
        _aimPos.y = Math.max(40, msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate);
        _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
        copyVec3(_aimVel, msl.lastKnownVel);
        return true;
      }
    }

    msl.guidance = 'IOG';
    msl.timeSinceUpdate += dt;
    _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
    _aimPos.y = Math.max(40, msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate);
    _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
    copyVec3(_aimVel, msl.lastKnownVel);
    return true;
  }

  // 1. Check whether launching aircraft's AESA radar still has an unjammed live TWS track on target.
  // Used for mid-course guidance (> 16 km), and as fallback ONLY when the missile's ACT seeker loses lock!
  const liveDatalink =
    shooter && msl.targetId >= 0 ? getLiveTrack(shooter, msl.targetId, false) : null;

  // 2. Handle CHAFF_SEDUCED state (only persists while parent radar datalink is NOT available!)
  if (msl.guidance === 'CHAFF_SEDUCED') {
    if (liveDatalink) {
      // Parent radar is unjammed -> break off chaff seduction and resume datalink fallback
      msl.seducedTimer = 0;
      msl.guidance = 'DATALINK';
      msl.lastKnownPos.x = liveDatalink.x;
      msl.lastKnownPos.y = liveDatalink.y;
      msl.lastKnownPos.z = liveDatalink.z;
      msl.lastKnownVel.x = liveDatalink.vx;
      msl.lastKnownVel.y = liveDatalink.vy;
      msl.lastKnownVel.z = liveDatalink.vz;
      msl.timeSinceUpdate = liveDatalink.sampleAge ?? 0;
    } else {
      msl.seducedTimer -= dt;
      copyVec3(_aimPos, msl.seducedPos);
      _aimVel.x = 0;
      _aimVel.y = -4;
      _aimVel.z = 0;
      if (msl.seducedTimer <= 0) {
        // Chaff clears -> drop to IOG and attempt reacquisition next tick
        msl.guidance = 'IOG';
        msl.timeSinceUpdate += dt;
      }
      return true;
    }
  }

  // 3. Refresh extrapolated position with live launcher datalink whenever not locked ACTIVE
  let hasDatalink = false;
  if (liveDatalink && msl.guidance !== 'ACTIVE') {
    msl.lastKnownPos.x = liveDatalink.x;
    msl.lastKnownPos.y = liveDatalink.y;
    msl.lastKnownPos.z = liveDatalink.z;
    msl.lastKnownVel.x = liveDatalink.vx;
    msl.lastKnownVel.y = liveDatalink.vy;
    msl.lastKnownVel.z = liveDatalink.vz;
    msl.timeSinceUpdate = liveDatalink.sampleAge ?? 0;
    hasDatalink = true;
    msl.guidance = 'DATALINK';
  }

  const predX = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
  const predY = msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate;
  const predZ = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
  const distToPred = Math.hypot(predX - msl.pos.x, predY - msl.pos.y, predZ - msl.pos.z);

  // 4. Upon reaching Pitbull range (<= 16 km), default immediately to ACTIVE (ACT) mode!
  // Only fall back to DATALINK (DL) if ACTIVE actually loses lock (脱锁).
  if (!msl.hasTriggeredPitbull && distToPred <= arm.pitbullRange) {
    msl.guidance = 'ACTIVE';
    msl.hasTriggeredPitbull = true;
    msl.notchHoldTimer = 0;
    hasDatalink = false;
  }

  if (msl.guidance === 'ACTIVE' || distToPred <= arm.pitbullRange || msl.hasTriggeredPitbull) {
    if (msl.guidance === 'ACTIVE' && msl.targetId >= 0 && msl.targetId < aircraft.length) {
      const tgt = aircraft[msl.targetId];
      const check = checkSeekerTrack(msl, tgt, chaffPool);

      // 3-9 Notch persistence: target must sustain notch for notchBreakDuration before seeker drops lock!
      let heldThroughNotch = false;
      if (check.locked) {
        msl.notchHoldTimer = Math.max(0, msl.notchHoldTimer - dt * 3.0);
      } else if (check.inNotch) {
        msl.notchHoldTimer += dt;
        if (msl.notchHoldTimer < arm.notchBreakDuration) {
          heldThroughNotch = true;
        }
      } else {
        msl.notchHoldTimer = 0;
      }

      if (check.locked || heldThroughNotch) {
        setActiveSeekerAim(msl, tgt);
        return true;
      }

      // ACT lost lock (脱锁)! Only now attempt falling back to parent radar DATALINK.
      msl.notchHoldTimer = 0;
      if (liveDatalink) {
        msl.guidance = 'DATALINK';
        msl.lastKnownPos.x = liveDatalink.x;
        msl.lastKnownPos.y = liveDatalink.y;
        msl.lastKnownPos.z = liveDatalink.z;
        msl.lastKnownVel.x = liveDatalink.vx;
        msl.lastKnownVel.y = liveDatalink.vy;
        msl.lastKnownVel.z = liveDatalink.vz;
        msl.timeSinceUpdate = liveDatalink.sampleAge ?? 0;
        _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
        _aimPos.y = Math.max(40, msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate);
        _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
        copyVec3(_aimVel, msl.lastKnownVel);
        return true;
      } else if (check.seducedChaff) {
        // Both missile seeker AND parent radar lost lock -> seduced onto chaff cloud (halved duration)
        msl.guidance = 'CHAFF_SEDUCED';
        msl.seducedTimer = (1.65 + Math.random() * 0.7) * 0.5;
        copyVec3(msl.seducedPos, check.seducedChaff.pos);
        copyVec3(_aimPos, msl.seducedPos);
        _aimVel.x = 0;
        _aimVel.y = -4;
        _aimVel.z = 0;
        return true;
      } else {
        // Lost lock with no parent datalink -> drop to IOG inertial coast
        msl.guidance = 'IOG';
      }
    }

    // Reacquisition after ACT lost lock:
    if (hasDatalink && msl.targetId >= 0 && msl.targetId < aircraft.length) {
      // In post-pitbull DL fallback: parent radar cues the ±60° gimbal toward the original target;
      // switch back to ACTIVE as soon as the active seeker regains Doppler lock on it.
      const origTgt = aircraft[msl.targetId];
      const recheck = checkSeekerTrack(msl, origTgt, chaffPool);
      if (recheck.locked) {
        msl.guidance = 'ACTIVE';
        msl.notchHoldTimer = 0;
        setActiveSeekerAim(msl, origTgt);
        return true;
      }
    } else {
      // No parent datalink (IOG) -> autonomous ±16° FOV scan to reacquire original or new target
      const acquiredId = attemptSeekerReacquire(msl, aircraft, chaffPool, friendlyPitbull);
      if (acquiredId !== -1) {
        if (acquiredId !== msl.targetId) {
          msl.hasPrevAimVel = false;
          msl.estTargetAccel.x = 0;
          msl.estTargetAccel.y = 0;
          msl.estTargetAccel.z = 0;
        }
        msl.targetId = acquiredId;
        msl.guidance = 'ACTIVE';
        msl.notchHoldTimer = 0;
        setActiveSeekerAim(msl, aircraft[acquiredId]);
        return true;
      }
    }
  }

  // 5. DATALINK (mid-course or post-ACT-break fallback) or IOG Inertial Extrapolation
  if (hasDatalink) {
    msl.guidance = 'DATALINK';
  } else {
    msl.guidance = 'IOG';
    msl.timeSinceUpdate += dt;
  }

  _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
  _aimPos.y = Math.max(
    40,
    msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate
  );
  _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
  copyVec3(_aimVel, msl.lastKnownVel);

  return true;
}

/**
 * War Thunder-style IRS-1M all-aspect IRCCM guidance:
 * - Immune to 3-9 Doppler notch & low-altitude radar multipath
 * - ±75° HOBS gimbal
 * - Gatewidth-shrink IRCCM (~1.15° rear/side, ~2.1° head-on) rejects flares outside the narrow cone
 */
function updateIRS1MGuidance(
  msl: Missile,
  aircraft: Aircraft[],
  chaffPool: ChaffCloud[],
  dt: number,
  friendlyPitbull: boolean
): boolean {
  const irs = getActiveIrs1mConfig();
  const jet = getAircraftConfigById(
    msl.targetId >= 0 && msl.targetId < aircraft.length
      ? aircraft[msl.targetId].aircraftType
      : undefined
  );
  const irs1mGimbalRad = (irs.seekerGimbalDeg * Math.PI) / 180;
  const irs1mIrccmFovRad = (irs.irccmFovDeg * Math.PI) / 180;
  const sp = Math.max(1, msl.speed);
  const vxN = msl.vel.x / sp;
  const vyN = msl.vel.y / sp;
  const vzN = msl.vel.z / sp;

  // 1. Currently seduced by a flare decoy
  if (msl.guidance === 'FLARE_SEDUCED') {
    msl.seducedTimer -= dt;
    copyVec3(_aimPos, msl.seducedPos);
    _aimVel.x = 0;
    _aimVel.y = -5;
    _aimVel.z = 0;
    if (msl.seducedTimer <= 0) {
      msl.guidance = 'IOG';
      msl.timeSinceUpdate += dt;
    }
    return true;
  }

  // 2. Active IR track on current target
  if (msl.targetId >= 0 && msl.targetId < aircraft.length) {
    const tgt = aircraft[msl.targetId];
    if (tgt.lifeState === 'ALIVE' && tgt.rtbState !== 'REARMING') {
      const dx = tgt.pos.x - msl.pos.x;
      const dy = tgt.pos.y - msl.pos.y;
      const dz = tgt.pos.z - msl.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      const maxLockDist = computeIrs1mLockRange(msl.pos, tgt) * 1.15;

      if (dist > 1 && dist <= maxLockDist) {
        const ux = dx / dist;
        const uy = dy / dist;
        const uz = dz / dist;
        const cosOff = ux * vxN + uy * vyN + uz * vzN;
        const offBoresight = Math.acos(clamp(cosOff, -1, 1));

        if (offBoresight <= irs1mGimbalRad) {
          // Compute target IR signature & aspect for IRCCM flare resistance
          forwardFromAngles(tgt.heading, tgt.pitch, _tmpFwd);
          // -ux,-uy,-uz is vector from target toward missile
          const cosAspect = -ux * _tmpFwd.x - uy * _tmpFwd.y - uz * _tmpFwd.z;
          const rearFactor = clamp((1 - cosAspect) * 0.5, 0, 1);
          const irccmFov = irs1mIrccmFovRad * (1.85 - 0.85 * rearFactor);
          const minCosGate = Math.cos(irccmFov);

          const tgtHeat =
            (0.45 + 0.95 * rearFactor) *
            (tgt.throttle <= jet.engineOffThreshold
              ? 0.25
              : tgt.throttle >= jet.engineWepThreshold
              ? 1.75
              : 0.65 + 0.35 * tgt.throttle);

          // Check active FLAREs inside the shrunk IRCCM cone
          let seducingFlare: ChaffCloud | null = null;
          let bestFlareScore = 0;
          const maxFlareDistSq = irs.flareDetectDist * irs.flareDetectDist;

          for (let c = 0; c < chaffPool.length; c++) {
            const fl = chaffPool[c];
            if (!fl.active || fl.kind !== 'FLARE') continue;
            if (distSqVec3(fl.pos, tgt.pos) > maxFlareDistSq) continue;

            const fdx = fl.pos.x - msl.pos.x;
            const fdy = fl.pos.y - msl.pos.y;
            const fdz = fl.pos.z - msl.pos.z;
            const fDist = Math.hypot(fdx, fdy, fdz);
            if (fDist < 1) continue;

            const cosSep = (fdx * ux + fdy * uy + fdz * uz) / fDist;
            if (cosSep < minCosGate) continue;

            // Fresh bright flares inside the narrow IRCCM gate compete with target heat
            const flareBrightness = clamp(1.35 - fl.age * 0.42, 0.15, 1.35);
            if (flareBrightness > bestFlareScore) {
              bestFlareScore = flareBrightness;
              seducingFlare = fl;
            }
          }

          if (seducingFlare && bestFlareScore > tgtHeat * 0.92) {
            // Probabilistic per-tick flare bite scaled by heat ratio (halved & frame-rate independent vs 30 Hz baseline)
            const baseBiteProb30 = clamp(
              (bestFlareScore / Math.max(0.15, tgtHeat) - 0.85) * 0.175,
              0.02,
              0.225
            );
            const biteProb = 1 - Math.pow(1 - baseBiteProb30, dt * 30);
            if (Math.random() < biteProb) {
              msl.guidance = 'FLARE_SEDUCED';
              msl.seducedTimer = (0.95 + Math.random() * 0.35) * 0.5;
              copyVec3(msl.seducedPos, seducingFlare.pos);
              copyVec3(_aimPos, msl.seducedPos);
              _aimVel.x = 0;
              _aimVel.y = -5;
              _aimVel.z = 0;
              return true;
            }
          }

          // Clean IR lock straight onto target (no notch, no multipath!)
          msl.guidance = 'IR_LOCK';
          msl.threatenedTargetId = tgt.id;
          copyVec3(msl.lastKnownPos, tgt.pos);
          copyVec3(msl.lastKnownVel, tgt.vel);
          msl.timeSinceUpdate = 0;
          copyVec3(_aimPos, tgt.pos);
          copyVec3(_aimVel, tgt.vel);
          return true;
        }
      }
    }
  }

  // 3. Lost IR lock -> scan narrow forward ±20° cone to reacquire an aircraft
  const minCosReacq = Math.cos((20 * Math.PI) / 180);
  let bestId = -1;
  let bestDist = Infinity;
  for (let i = 0; i < aircraft.length; i++) {
    const cand = aircraft[i];
    if (cand.lifeState !== 'ALIVE' || cand.rtbState === 'REARMING') continue;
    if (cand.id === msl.shooterId) continue;
    if (!friendlyPitbull && cand.team === msl.team) continue;

    const dx = cand.pos.x - msl.pos.x;
    const dy = cand.pos.y - msl.pos.y;
    const dz = cand.pos.z - msl.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 40 || dist > computeIrs1mLockRange(msl.pos, cand)) continue;
    const cosAng = (dx * vxN + dy * vyN + dz * vzN) / dist;
    if (cosAng >= minCosReacq && dist < bestDist) {
      bestDist = dist;
      bestId = cand.id;
    }
  }

  if (bestId !== -1) {
    const tgt = aircraft[bestId];
    msl.targetId = bestId;
    msl.guidance = 'IR_LOCK';
    msl.threatenedTargetId = bestId;
    copyVec3(msl.lastKnownPos, tgt.pos);
    copyVec3(msl.lastKnownVel, tgt.vel);
    msl.timeSinceUpdate = 0;
    copyVec3(_aimPos, tgt.pos);
    copyVec3(_aimVel, tgt.vel);
    return true;
  }

  // 4. Inertial coast
  msl.guidance = 'IOG';
  msl.timeSinceUpdate += dt;
  _aimPos.x = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
  _aimPos.y = Math.max(40, msl.lastKnownPos.y + msl.lastKnownVel.y * msl.timeSinceUpdate);
  _aimPos.z = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
  copyVec3(_aimVel, msl.lastKnownVel);
  return true;
}

function deactivateMissile(msl: Missile, aircraft: Aircraft[], creditEvade: boolean): void {
  if (creditEvade && msl.hasTriggeredPitbull && msl.threatenedTargetId >= 0) {
    creditMissileEvasion(aircraft, msl.threatenedTargetId);
  }
  msl.active = false;
}
