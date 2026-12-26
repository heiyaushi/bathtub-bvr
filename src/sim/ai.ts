import { GRAVITY } from '../core/constants';
import { clamp, getTerrainHeight, wrapAngle } from '../core/math';
import { DEFAULT_AI_STRATEGY_ORDER } from '../core/settingsStorage';
import type { Aircraft, Airfield, AIStrategy, Missile, RadarTrack } from '../core/types';
import {
  getActiveAiStrategies,
  getActiveArm1dConfig,
  getActiveAircraftConfig,
  getAircraftConfigById,
  getActiveMapModule,
  getActiveIrs1mConfig,
} from '../mods/registry';
import type { AiStepHelpers } from '../mods/types';
import { airDensity } from './atmosphere';
import { computeBvrDlz } from './bvrMath';
import { cancelRTB, engageRTB } from './flightPhysics';
import { canIrs1mSeekerLockTarget } from './missilePhysics';
import { slewMechanicalRadarToward } from './radar';

/** All AI missile launches require the target within a 27° × 27° (±13.5° Az & El) nose cone. */
export const AI_LAUNCH_HALF_CONE_RAD = (13.5 * Math.PI) / 180;

function isWithinLaunchCone(tr: RadarTrack): boolean {
  return (
    Math.abs(tr.azRad) <= AI_LAUNCH_HALF_CONE_RAD &&
    Math.abs(tr.elRad) <= AI_LAUNCH_HALF_CONE_RAD
  );
}

export const AI_STRATEGY_ORDER: AIStrategy[] = [...DEFAULT_AI_STRATEGY_ORDER];

export const AI_STRATEGY_LABELS: Record<AIStrategy, string> = {
  MAX: 'MAX (终极融合 · 双核能量零陷与防空快反)',
  DS41F1214: 'DS41F1214 (高能猎杀)',
  DS41F1214_V3: 'DS41F1214 v3 (旧版对比)',
  GEMINI_NEON: 'Gemini-Neon (全域能量与多普勒最优控制)',
  GEMINI_NEON_F2: 'Gemini-Neon F2 (战机二特化 · 机械雷达能量猎杀)',
  BVR_SNIPER: '满仓抽卡流 (BVR_SNIPER)',
  MISSILE_INTERCEPTOR: '对弹者 (INTERCEPTOR)',
  DEFENSIVE_NOTCHER: '三九老油条 (NOTCHER)',
  DECK_HUGGER: '贴地多径流 (DECK_HUGGER)',
  FLANKER: '侧翼绕后流 (FLANKER)',
  RTB_OPPORTUNIST: '稳健返航流 (RTB)',
  TARGET_DRONE: '靶机 (TARGET_DRONE)',
};

export interface AIFireFn {
  (shooter: Aircraft, targetId: number, targetIsMissile?: boolean): boolean;
}

export interface AIFireIrs1mFn {
  (shooter: Aircraft, targetId: number): boolean;
}

/**
 * Staggered AI brain update. Runs for a slice of aircraft each physics tick (~7.5 Hz per jet).
 * When `playerAiControl` is true, also pilots the player's own aircraft with its active strategy!
 */
export function updateAI(
  aircraft: Aircraft[],
  missiles: Missile[],
  airfields: [Airfield, Airfield],
  tickIndex: number,
  effectiveDt: number,
  fireMissile: AIFireFn,
  playerAiControl = false,
  fireIrs1m?: AIFireIrs1mFn
): void {
  // Scale staggered AI stride smoothly for 32v32 (64 jets) so CPU cost stays flat on laptops!
  const STRIDE = aircraft.length > 32 ? 8 : 4;
  const offset = tickIndex % STRIDE;
  const stepDt = (effectiveDt / 4) * STRIDE;

  const activeStrategies = getActiveAiStrategies();
  const helpers: AiStepHelpers = {
    gravity: GRAVITY,
    mapHalfSize: getActiveMapModule().config.mapHalfSize,
    aircraftConfig: getActiveAircraftConfig(),
    getAircraftConfig: getAircraftConfigById,
    arm1dConfig: getActiveArm1dConfig(),
    irs1mConfig: getActiveIrs1mConfig(),
    getTerrainHeight,
    airDensity,
    engageRTB,
    cancelRTB,
    canIrs1mSeekerLockTarget,
    computeBvrDlz,
  };

  for (let i = offset; i < aircraft.length; i += STRIDE) {
    const ac = aircraft[i];
    // Still monitor airborne RTB jets (EN_ROUTE / APPROACH) so they can abort landing & evade if RWR sounds!
    if (
      (ac.isPlayer && !playerAiControl) ||
      ac.lifeState !== 'ALIVE' ||
      ac.rtbState === 'ROLLOUT' ||
      ac.rtbState === 'REARMING'
    ) {
      continue;
    }

    if (ac.strategy === 'TARGET_DRONE') {
      stepTargetDroneAI(ac, airfields[ac.team]);
      continue;
    }

    const moddedStrategy = activeStrategies.get(ac.strategy);
    if (moddedStrategy) {
      moddedStrategy.step({
        ac,
        aircraft,
        missiles,
        friendlyField: airfields[ac.team],
        dt: stepDt,
        fireMissile,
        fireIrs1m,
        helpers,
      });
    } else {
      stepSingleAI(ac, aircraft, missiles, airfields[ac.team], stepDt, fireMissile);
    }

    // Basic fallback auto-follow/search for non-GEMINI_NEON_F2 built-in AIs flying mechanical-radar jets
    const isBuiltinFallbackStrat =
      ac.strategy !== 'GEMINI_NEON_F2' &&
      (!moddedStrategy ||
        ac.strategy === 'MAX' ||
        ac.strategy === 'GEMINI_NEON' ||
        ac.strategy === 'DS41F1214' ||
        ac.strategy === 'DS41F1214_V3');
    if (
      isBuiltinFallbackStrat &&
      getAircraftConfigById(ac.aircraftType).radar.type === 'MECHANICAL'
    ) {
      if (ac.tracks.length > 0 && ac.selectedTargetId >= 0) {
        if (ac.radarMode !== 'STT') {
          ac.radarMode = 'TWS_AUTO';
        }
      } else {
        ac.radarMode = 'MANUAL';
        const sweepAz = Math.sin(tickIndex * 0.06 + ac.id * 1.3) * 0.52;
        slewMechanicalRadarToward(ac, sweepAz, -ac.pitch, stepDt);
      }
    }
  }
}

function isMissileAlreadyTargetedByTeam(
  missiles: Missile[],
  team: 0 | 1,
  enemyMissileId: number
): boolean {
  for (let i = 0; i < missiles.length; i++) {
    const m = missiles[i];
    if (m.active && m.team === team && m.targetIsMissile && m.targetId === enemyMissileId) {
      return true;
    }
  }
  return false;
}

/**
 * Kinematic Terrain-Following Radar (TFR) pitch controller for DECK_HUGGER ("贴地多径流").
 *
 * Uses exact aircraft aerodynamic pitch authority to:
 * 1. Sample terrain ahead along both current heading and commanded turn heading (no blind CFIT into ridges).
 * 2. Account for discrete AI stride lag and curved G-limited pull-out altitude loss:
 *    Δy = v·sin(θ)·lag + (v/ω)·(1 - cos(θ))
 * 3. Smoothly flare into the < 62m multipath deck (44-52m AGL) without porpoising or overshooting into ground.
 */
function computeDeckHuggerPitch(
  ac: Aircraft,
  targetHeading: number,
  strideDt: number
): number {
  const jetCfg = getAircraftConfigById(ac.aircraftType);
  const armCfg = getActiveArm1dConfig();
  const alt = Math.max(0, ac.pos.y);
  const speed = Math.max(jetCfg.minSpeed, ac.speed);
  const rho = airDensity(alt);
  const q = 0.5 * rho * speed * speed;
  const airframeRatio = clamp(ac.airframeHp / 100, 0, 1);
  const liftTurnMult = 0.52 + 0.48 * airframeRatio;
  const mass = jetCfg.massEmpty + ac.missilesLeft * armCfg.massInit;
  const aeroMaxG = clamp(
    (q * jetCfg.wingArea * jetCfg.clMax * liftTurnMult) / (mass * GRAVITY),
    0.15,
    jetCfg.maxGStructural
  );
  // Match flightPhysics.ts pitch-rate formula, using 70% authority for safety margin against
  // proportional pitch-error taper, banking, and discrete sampling.
  const maxPitchRate = (Math.max(0.12, aeroMaxG * 0.85) * GRAVITY) / Math.max(30, speed);
  const safePitchRate = Math.max(0.03, maxPitchRate * 0.70);
  const lagSec = Math.max(0.18, strideDt) + 0.12;

  // Target multipath deck altitude (deep inside ARM1D_MULTIPATH_ALT = 62m so bounce pull-down
  // exceeds the 14.5m proximity radius, while leaving >30m margin above the 3m terrain crash floor).
  // Give a slight extra cushion when slow or heavily damaged.
  const targetAgl =
    ac.ias < 360 || ac.airframeHp < 45 ? armCfg.multipathAlt - 18 : armCfg.multipathAlt - 24;
  const hardFloorAgl = 24;

  const groundNow = getTerrainHeight(ac.pos.x, ac.pos.z);
  const trueAgl = ac.pos.y - groundNow;

  // Current pull-out altitude loss and horizontal distance from downward pitch
  const curDive = Math.max(0, -ac.pitch);
  const pullOutLoss =
    speed * Math.sin(curDive) * lagSec + (speed / safePitchRate) * (1 - Math.cos(curDive));
  const pullOutDist =
    speed * Math.cos(curDive) * lagSec + (speed / safePitchRate) * Math.sin(curDive);

  const hdgX = Math.sin(ac.heading);
  const hdgZ = -Math.cos(ac.heading);
  const cmdX = Math.sin(targetHeading);
  const cmdZ = -Math.cos(targetHeading);

  // Sample terrain along current velocity vector + commanded turn vector
  const curTimes = [0.35, 0.8, 1.4, 2.2, 3.2, 4.5, 6.2, 8.2];
  const cmdTimes = [1.2, 2.6, 4.4];

  let maxNearGround = groundNow;
  let requiredClimbPitch = -0.5;
  let mustPullUp = false;
  let bestAheadTargetAlt = groundNow + targetAgl;
  let aheadGroundSum = 0;

  const evalSample = (dist: number, g: number, isNear: boolean): void => {
    if (isNear && g > maxNearGround) {
      maxNearGround = g;
    }
    // Lead distance accounts for nose rotation response time so jet starts climbing before reaching the slope
    const dEff = Math.max(90, dist - speed * 0.40);
    const reqP = Math.atan2(g + targetAgl - ac.pos.y, dEff);
    if (reqP > requiredClimbPitch) {
      requiredClimbPitch = reqP;
    }
    // Check if our current nose-down trajectory would fail to clear this sample after pulling out
    const sampleFloor = g + hardFloorAgl;
    if (dist <= pullOutDist + speed * 0.8) {
      if (ac.pos.y - pullOutLoss * 1.12 <= sampleFloor) {
        mustPullUp = true;
      }
    }
    // Also check if current linear flight path clips this sample before we could pitch up
    if (dist > 60 && ac.pitch < reqP) {
      const turnUpTime = (reqP - ac.pitch) / safePitchRate;
      const altAtSample = ac.pos.y + Math.sin(ac.pitch) * dist;
      if (turnUpTime > (dist / speed) * 0.65 && altAtSample < sampleFloor + 12) {
        mustPullUp = true;
      }
    }
  };

  for (let i = 0; i < curTimes.length; i++) {
    const t = curTimes[i];
    const dist = speed * t;
    const g = getTerrainHeight(ac.pos.x + hdgX * dist, ac.pos.z + hdgZ * dist);
    evalSample(dist, g, t <= 2.4);
    if (i >= 1 && i <= 3) aheadGroundSum += g;
  }

  // Probe the exact pull-out bottom point along current heading
  if (pullOutDist > 80) {
    const gPull = getTerrainHeight(ac.pos.x + hdgX * pullOutDist, ac.pos.z + hdgZ * pullOutDist);
    evalSample(pullOutDist, gPull, true);
  }

  // Probe commanded turn heading so banking doesn't carry the jet blindly into a ridge
  if (Math.abs(wrapAngle(targetHeading - ac.heading)) > 0.12) {
    for (let i = 0; i < cmdTimes.length; i++) {
      const t = cmdTimes[i];
      const dist = speed * t;
      const g = getTerrainHeight(ac.pos.x + cmdX * dist, ac.pos.z + cmdZ * dist);
      evalSample(dist, g, t <= 2.6);
    }
  }

  const avgAheadGround = aheadGroundSum / 3;
  bestAheadTargetAlt = Math.max(groundNow, avgAheadGround, maxNearGround) + targetAgl;

  // Height margin above highest relevant terrain for computing max safe dive angle
  const hAbove = ac.pos.y - bestAheadTargetAlt;

  // Solve 0.5*(v/ω)*θ^2 + v*lag*θ <= max(0, hAbove)*0.78 for max safe dive angle θ
  const quadA = 0.5 * (speed / safePitchRate);
  const quadB = speed * lagSec;
  const quadC = Math.max(0, hAbove) * 0.78;
  const maxSafeDive = Math.min(
    0.42,
    (-quadB + Math.sqrt(quadB * quadB + 4 * quadA * quadC)) / (2 * quadA)
  );

  // Hard pull-up if current altitude/sink violates terrain clearance envelope
  if (trueAgl < hardFloorAgl || mustPullUp) {
    return clamp(Math.max(requiredClimbPitch + 0.12, 0.28), 0.22, 0.52);
  }

  // Desired cruise pitch: smoothly converge onto the multipath deck (38-44m AGL)
  let desiredPitch: number;
  if (hAbove > 180) {
    // High above deck: dive briskly within the exact kinematic pull-out envelope
    desiredPitch = -maxSafeDive;
  } else {
    // Near the deck: blend smooth PD altitude-hold with forward terrain slope following
    const vy = ac.vel.y;
    const altErr = bestAheadTargetAlt - ac.pos.y;
    const pdPitch = clamp(altErr / 260 - vy * 0.0022, -0.14, 0.28);
    // Slightly favor requiredClimbPitch whenever rising terrain lies ahead so jet clears crests cleanly
    desiredPitch = Math.max(pdPitch, requiredClimbPitch);
  }

  // Always clamp final pitch inside [−maxSafeDive, +0.48] and never below requiredClimbPitch
  const floorPitch = Math.max(-maxSafeDive, requiredClimbPitch);
  return clamp(Math.max(desiredPitch, floorPitch), -maxSafeDive, 0.48);
}

function stepTargetDroneAI(ac: Aircraft, friendlyField: Airfield): void {
  // Never attack, evade, crank, or RTB: fly straight between own spawn and enemy spawn width.
  if (!ac.droneHomePos || !ac.droneAwayPos) {
    const enemyZ =
      Math.abs(friendlyField.center.z) > 100
        ? -Math.sign(friendlyField.center.z) * Math.max(10000, Math.abs(ac.pos.z))
        : (ac.team === 0 ? -1 : 1) * Math.max(10000, Math.abs(ac.pos.z));
    ac.droneHomePos = { x: ac.pos.x, y: ac.pos.y, z: ac.pos.z };
    ac.droneAwayPos = { x: ac.pos.x, y: ac.pos.y, z: enemyZ };
    ac.droneHeadingToAway = true;
    const dx = ac.droneAwayPos.x - ac.droneHomePos.x;
    const dz = ac.droneAwayPos.z - ac.droneHomePos.z;
    const len = Math.hypot(dx, dz);
    ac.droneLegDirX = len > 1 ? dx / len : Math.sin(ac.heading);
    ac.droneLegDirZ = len > 1 ? dz / len : -Math.cos(ac.heading);
  }

  let headingToAway = ac.droneHeadingToAway !== false;
  let target = headingToAway ? ac.droneAwayPos : ac.droneHomePos;
  let legX = ac.droneLegDirX ?? Math.sin(ac.heading);
  let legZ = ac.droneLegDirZ ?? -Math.cos(ac.heading);

  // Flip direction once the active target spawn point lies behind the drone along the current leg.
  const pastDot = (ac.pos.x - target.x) * legX + (ac.pos.z - target.z) * legZ;
  if (pastDot > 0) {
    headingToAway = !headingToAway;
    ac.droneHeadingToAway = headingToAway;
    target = headingToAway ? ac.droneAwayPos : ac.droneHomePos;
    const ndx = target.x - ac.pos.x;
    const ndz = target.z - ac.pos.z;
    const nlen = Math.hypot(ndx, ndz);
    if (nlen > 1) {
      legX = ndx / nlen;
      legZ = ndz / nlen;
    } else {
      legX = -legX;
      legZ = -legZ;
    }
    ac.droneLegDirX = legX;
    ac.droneLegDirZ = legZ;
  }

  const toX = target.x - ac.pos.x;
  const toZ = target.z - ac.pos.z;
  if (Math.hypot(toX, toZ) > 1) {
    ac.targetHeading = Math.atan2(toX, -toZ);
  }

  const groundH = getTerrainHeight(ac.pos.x, ac.pos.z);
  const cruiseAlt = Math.max(groundH + 200, ac.droneHomePos.y);
  if (ac.ias < 290 && ac.engineHp > 5) {
    ac.targetPitch = -0.15;
    ac.throttle = 1.0;
  } else {
    const altErr = cruiseAlt - ac.pos.y;
    ac.targetPitch = clamp(altErr / 2500, -0.35, 0.35);
    ac.throttle = ac.engineHp >= 99.9 ? 1.0 : 0.85;
  }
}

function stepSingleAI(
  ac: Aircraft,
  aircraft: Aircraft[],
  missiles: Missile[],
  friendlyField: Airfield,
  dt: number,
  fireMissile: AIFireFn
): void {
  if (ac.strategy === 'TARGET_DRONE') {
    stepTargetDroneAI(ac, friendlyField);
    return;
  }
  ac.aiTimer += dt;
  if (ac.aiBurstCooldown > 0) ac.aiBurstCooldown -= dt;
  if (ac.aiNotchCommitTimer > 0) ac.aiNotchCommitTimer = Math.max(0, ac.aiNotchCommitTimer - dt);

  const groundH = getTerrainHeight(ac.pos.x, ac.pos.z);
  const agl = ac.pos.y - groundH;

  // Smart throttle helper respecting both damaged-engine thermal drain AND stall safety:
  const computeSafeThrottle = (urgentThreat: boolean): number => {
    if (ac.ias < 340 && ac.engineHp > 5) return 0.90; // Prevent stall!
    if (ac.engineHp >= 99.9) return 1.0;
    if (urgentThreat) return ac.engineHp > 15 ? 0.88 : 0.80;
    if (ac.engineHp < 25 && agl > 800 && ac.ias > 420) return 0.0;
    return 0.85;
  };

  // 1. Analyze highest-priority RWR missile / SAM threat FIRST (even while RTB / landing!)
  let nearestMslBearing = 0;
  let nearestMslDist = Infinity;
  let hasUrgentThreat = ac.hasMissileWarning || ac.hasSamWarning;

  for (let r = 0; r < ac.rwrContacts.length; r++) {
    const c = ac.rwrContacts[r];
    if (c.type === 'MSL' || c.type === 'SAM') {
      if (c.dist < nearestMslDist) {
        nearestMslDist = c.dist;
        nearestMslBearing = c.bearingRad;
        hasUrgentThreat = true;
      }
    }
  }

  // If already in airborne RTB (EN_ROUTE or APPROACH):
  // - Quiet RWR -> keep flying landing autopilot smoothly.
  // - RWR alarm -> ABORT RTB immediately and prioritize evading the missile!
  const wasInRtb = ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH';
  if (wasInRtb) {
    if (!hasUrgentThreat) {
      return;
    }
    cancelRTB(ac);
    ac.aiPhase = 'NOTCH';
  }

  // Stall recovery override for AI: pitch nose down to regain airspeed if IAS drops near stall!
  if (ac.ias < 290 && agl > 160) {
    ac.targetPitch = -0.26;
    ac.throttle = ac.engineHp > 5 ? 0.92 : 0.0;
    return;
  }

  // Check if BVR_SNIPER ("满仓抽卡流") still has in-flight datalink/IOG missiles needing radar guidance
  let sniperGuidingMissiles = false;
  let guidedTargetSumX = 0;
  let guidedTargetSumZ = 0;
  let guidedTargetCount = 0;
  if (ac.strategy === 'BVR_SNIPER' && ac.missilesLeft === 0) {
    if (hasUrgentThreat) {
      // RWR sounded after salvo -> mark disengagement committed (evade missile first, then RTB!)
      ac.aiPhase = 'NOTCH';
    }
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (
        msl.active &&
        msl.shooterId === ac.id &&
        (msl.guidance === 'DATALINK' || msl.guidance === 'IOG')
      ) {
        sniperGuidingMissiles = true;
        if (!msl.targetIsMissile && msl.targetId >= 0) {
          const tgt = aircraft[msl.targetId];
          if (tgt && tgt.lifeState === 'ALIVE') {
            guidedTargetSumX += tgt.pos.x;
            guidedTargetSumZ += tgt.pos.z;
            guidedTargetCount++;
          }
        }
      }
    }
  }

  // 2. Check RTB trigger (out of missiles, heavily damaged airframe, or critically draining engine)
  // ALL AIs prioritize evading active RWR threats BEFORE entering/resuming RTB!
  const damagedBadly = ac.airframeHp < 40 || ac.engineHp < 40;
  const sniperShouldKeepGuiding =
    ac.strategy === 'BVR_SNIPER' &&
    sniperGuidingMissiles &&
    !hasUrgentThreat &&
    ac.aiPhase !== 'NOTCH';

  const wantsRTB =
    (ac.missilesLeft === 0 && !sniperShouldKeepGuiding) ||
    (ac.engineHp < 28 && ac.engineHp > 0) ||
    (damagedBadly && ac.strategy === 'RTB_OPPORTUNIST');

  if (wantsRTB && !hasUrgentThreat && ac.aiNotchCommitTimer <= 0) {
    // AI picks Forward Airfield for quick rearm unless badly damaged or enemies are close to the forward strip
    const fwdZ = friendlyField.center.z * 0.5;
    let forwardThreatened = false;
    for (let j = 0; j < aircraft.length; j++) {
      const e = aircraft[j];
      if (e.team === ac.team || e.lifeState !== 'ALIVE') continue;
      if (Math.hypot(e.pos.x, e.pos.z - fwdZ) < 18000) {
        forwardThreatened = true;
        break;
      }
    }
    const useMain = damagedBadly || forwardThreatened;
    engageRTB(ac, useMain ? 'MAIN' : 'FORWARD');
    return;
  }

  // 2.5. MISSILE_INTERCEPTOR ("对弹者"): Proactively intercept enemy missiles (especially ones locking itself!)
  if (ac.strategy === 'MISSILE_INTERCEPTOR' && ac.missilesLeft > 0 && ac.fireCooldown <= 0) {
    let bestThreatMsl: RadarTrack | null = null;
    let bestPriority = Infinity;

    for (let t = 0; t < ac.tracks.length; t++) {
      const tr = ac.tracks[t];
      if (!tr.isMissile || tr.memoryTimer > 0) continue;
      if (tr.dist > 36000 || tr.dist < 2200 || !isWithinLaunchCone(tr)) continue;
      if (tr.closingSpeed < 300) continue; // Only intercept incoming missiles!

      const enemyMsl = missiles[tr.targetId];
      if (!enemyMsl || !enemyMsl.active) continue;
      if (isMissileAlreadyTargetedByTeam(missiles, ac.team, enemyMsl.id)) continue;

      const targetingMe = !enemyMsl.targetIsMissile && enemyMsl.targetId === ac.id;
      // Strongly prioritize missiles targeting self; also intercept nearby missiles (< 26 km)
      if (!targetingMe && tr.dist > 26000) continue;

      const prio = tr.dist - (targetingMe ? 30000 : 0);
      if (prio < bestPriority) {
        bestPriority = prio;
        bestThreatMsl = tr;
      }
    }

    if (bestThreatMsl) {
      ac.selectedTargetId = bestThreatMsl.targetId;
      ac.selectedTargetIsMissile = true;
      const fired = fireMissile(ac, bestThreatMsl.targetId, true);
      if (fired) {
        ac.aiBurstCooldown = 1.8;
        ac.aiPhase = 'CRANK';
        ac.aiTimer = 0;
      }
    }
  }

  // 3. Defensive Reaction to Pitbull Missile / SAM Warning
  // Because 3-9 notching requires ~1.0s sustained hold to break lock, AI commits steadily
  // to its notch heading for at least 2.4s instead of wobbling or pulling out prematurely!
  // Jets aborting/delaying RTB immediately notch ANY active RWR lock.
  if (hasUrgentThreat) {
    const threatWorldHeading = wrapAngle(ac.heading + nearestMslBearing);
    const shouldHardNotch =
      wasInRtb ||
      wantsRTB ||
      ac.aiNotchCommitTimer > 0 ||
      (ac.strategy === 'DEFENSIVE_NOTCHER'
        ? nearestMslDist < 15800
        : ac.strategy === 'DECK_HUGGER'
        ? nearestMslDist < 10500
        : nearestMslDist < 14200);

    if (ac.strategy === 'DECK_HUGGER' && !wasInRtb) {
      // Combine multipath deck hugging (< 62m AGL) with 3-9 Doppler beam & chaff defense.
      // Always route pitch through the kinematic TFR controller so low-altitude diving never causes CFIT!
      const beamAngle = nearestMslDist < 10500 ? Math.PI * 0.5 : 1.15;
      if (nearestMslDist < 10500 && ac.aiNotchCommitTimer <= 0) {
        ac.aiCrankSign = nearestMslBearing >= 0 ? -1 : 1;
        ac.aiNotchCommitTimer = 2.4;
      }
      ac.targetHeading = wrapAngle(threatWorldHeading + ac.aiCrankSign * beamAngle);
      ac.targetPitch = computeDeckHuggerPitch(ac, ac.targetHeading, dt);
      ac.throttle = computeSafeThrottle(true);
      // Avoid diving at runaway Mach 2.4 into rolling hills near the deck
      if (ac.pos.y - groundH < 1800 && ac.pitch < -0.15 && ac.speed > 560 && ac.ias > 420) {
        ac.throttle = Math.min(ac.throttle, 0.50);
      }
      return;
    }

    if (shouldHardNotch) {
      if (ac.aiNotchCommitTimer <= 0) {
        // Pick the closer 3-9 beam side so aircraft gets into the 1.0s notch window as fast as possible!
        ac.aiCrankSign = nearestMslBearing >= 0 ? -1 : 1;
        ac.aiNotchCommitTimer = 2.4;
      }
      const notchAngle = ac.aiCrankSign * (Math.PI * 0.5);
      ac.targetHeading = wrapAngle(threatWorldHeading + notchAngle);
      const desiredAlt = agl > 900 ? ac.pos.y - 550 : Math.max(groundH + 260, ac.pos.y + 280);
      ac.targetPitch = clamp((desiredAlt - ac.pos.y) / 2200, -0.32, 0.25);
      if (agl < 160) {
        // Go-around terrain clearance safety when breaking off low-altitude RTB approach!
        ac.targetPitch = Math.max(ac.targetPitch, 0.22);
      }
      ac.throttle = computeSafeThrottle(true);
      return;
    }
  } else if (wantsRTB && ac.aiNotchCommitTimer > 0) {
    // Finish committed post-evasion notch turn briefly before turning back toward airfield
    ac.throttle = computeSafeThrottle(true);
    if (agl < 160) ac.targetPitch = Math.max(ac.targetPitch, 0.2);
    return;
  }

  // 4. Pick best aircraft radar track (or fallback to nearest alive enemy direction if no tracks)
  let bestTrack: RadarTrack | null = null;
  let bestScore = Infinity;
  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (tr.isMissile) continue; // Aircraft tracks for normal BVR targeting
    const score = tr.dist + Math.abs(tr.azRad) * 14000 + (tr.memoryTimer > 0 ? 12000 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestTrack = tr;
    }
  }

  // Find general battle heading if nothing on TWS yet
  let targetWorldHeading = ac.team === 0 ? 0 : Math.PI;
  let targetDist = 65000;
  let targetAlt = 6600;

  if (bestTrack) {
    ac.selectedTargetId = bestTrack.targetId;
    ac.selectedTargetIsMissile = false;
    targetWorldHeading = Math.atan2(bestTrack.x - ac.pos.x, -(bestTrack.z - ac.pos.z));
    targetDist = bestTrack.dist;
    targetAlt = bestTrack.y;
  } else {
    // Steer toward closest living enemy so late-game planes find each other cleanly
    let minD = Infinity;
    for (let j = 0; j < aircraft.length; j++) {
      const e = aircraft[j];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      const d = Math.hypot(e.pos.x - ac.pos.x, e.pos.z - ac.pos.z);
      if (d < minD) {
        minD = d;
        targetWorldHeading = Math.atan2(e.pos.x - ac.pos.x, -(e.pos.z - ac.pos.z));
        targetDist = d;
        targetAlt = e.pos.y;
      }
    }
  }

  // Avoid wandering into enemy airfield SAM 8km bubble unless chasing closely
  const enemyFieldZ = -friendlyField.center.z;
  const distToEnemyField = Math.hypot(ac.pos.x, ac.pos.z - enemyFieldZ);
  if (distToEnemyField < 10500) {
    ac.targetHeading = Math.atan2(friendlyField.center.x - ac.pos.x, -(friendlyField.center.z - ac.pos.z));
    ac.targetPitch =
      ac.strategy === 'DECK_HUGGER'
        ? computeDeckHuggerPitch(ac, ac.targetHeading, dt)
        : 0.05;
    ac.throttle = computeSafeThrottle(false);
    return;
  }

  // 5. Offensive Missile Launch Logic:
  // - BVR_SNIPER ("满仓抽卡流"): stays at ~6600m (no climb), rapidly dumps ALL 10 missiles at DIFFERENT targets up to 50 km!
  // - MISSILE_INTERCEPTOR ("对弹者"): 32 km aircraft range, 2-missile salvos + cranking + missile interception
  // - DEFENSIVE_NOTCHER ("三九老油条"): holds fire until 20 km!
  // - Other non-lottery strategies (DECK_HUGGER, FLANKER, RTB): hold fire until 28 km!
  const isSniperLottery = ac.strategy === 'BVR_SNIPER';
  const isLotteryStrategy = isSniperLottery || ac.strategy === 'MISSILE_INTERCEPTOR';
  const launchRange =
    ac.strategy === 'BVR_SNIPER'
      ? 50000
      : ac.strategy === 'MISSILE_INTERCEPTOR'
      ? 32000
      : ac.strategy === 'DEFENSIVE_NOTCHER'
      ? 20000
      : 28000;

  if (
    isSniperLottery &&
    ac.missilesLeft > 0 &&
    ac.fireCooldown <= 0 &&
    ac.aiBurstCooldown <= 0
  ) {
    // Collect all live enemy aircraft tracks in range & firing cone, preferring targets not yet shot!
    const candidates: RadarTrack[] = [];
    for (let t = 0; t < ac.tracks.length; t++) {
      const tr = ac.tracks[t];
      if (
        !tr.isMissile &&
        tr.memoryTimer === 0 &&
        tr.dist <= launchRange &&
        tr.dist >= 3200 &&
        isWithinLaunchCone(tr)
      ) {
        candidates.push(tr);
      }
    }

    if (candidates.length > 0) {
      let unshot = candidates.filter((tr) => !ac.aiFiredTargets.has(tr.targetId));
      if (unshot.length === 0) {
        // Every visible enemy already received a missile -> reset cycle for remaining salvo
        ac.aiFiredTargets.clear();
        unshot = candidates;
      }
      // Pick closest unshot enemy (or spread cleanly across formation)
      unshot.sort((a, b) => a.dist - b.dist);
      const chosen = unshot[0];
      ac.selectedTargetId = chosen.targetId;
      ac.selectedTargetIsMissile = false;

      const fired = fireMissile(ac, chosen.targetId, false);
      if (fired) {
        ac.aiFiredTargets.add(chosen.targetId);
        // Rapid consecutive salvo across all 10 missiles (only minimal 0.65s spacing, no crank pause!)
        ac.aiBurstCooldown = 0.65;
        ac.aiPhase = 'CLIMB_BVR';
        ac.aiTimer = 0;
      }
    }
  } else if (
    !isSniperLottery &&
    bestTrack &&
    bestTrack.memoryTimer === 0 &&
    ac.missilesLeft > 0 &&
    ac.fireCooldown <= 0 &&
    ac.aiBurstCooldown <= 0 &&
    bestTrack.dist <= launchRange &&
    bestTrack.dist >= 3200 &&
    isWithinLaunchCone(bestTrack)
  ) {
    const fired = fireMissile(ac, bestTrack.targetId, false);
    if (fired) {
      ac.aiVolleyLeft -= 1;
      if (ac.aiVolleyLeft <= 0) {
        // After firing a volley (1-2 missiles), crank / guide before next salvo!
        ac.aiVolleyLeft = isLotteryStrategy ? 2 : 1;
        ac.aiBurstCooldown = isLotteryStrategy
          ? 5.5 + Math.random() * 3.5
          : 7.5 + Math.random() * 4.5;
        ac.aiPhase = ac.strategy === 'DEFENSIVE_NOTCHER' ? 'NOTCH' : 'CRANK';
        ac.aiTimer = 0;
      } else {
        ac.aiBurstCooldown = 1.6 + Math.random() * 1.0;
      }
    }
  }

  // 6. Strategy-Specific Navigation & Energy Management
  ac.throttle = computeSafeThrottle(false);

  let desiredAlt = 6600;
  let headingOffset = 0;

  if (ac.strategy === 'DECK_HUGGER') {
    desiredAlt = groundH + 50; // Hug the 50m multipath deck!
    if (ac.aiPhase === 'CRANK' && ac.aiTimer < 8) {
      headingOffset = ac.aiCrankSign * 0.95; // ~55° crank
    }
  } else if (ac.strategy === 'FLANKER') {
    desiredAlt = 7400;
    if (targetDist > 36000) {
      headingOffset = ac.aiCrankSign * 0.68; // Wide flank approach
    } else if (ac.aiPhase === 'CRANK' && ac.aiTimer < 9) {
      headingOffset = ac.aiCrankSign * 1.12; // ~64° crank keeping AESA ±75° lock!
    }
  } else if (ac.strategy === 'BVR_SNIPER') {
    // True lottery spammer: stays around spawn altitude (~6600m, no climb).
    // Keeps nose on enemy formation (within 27°x27° launch cone) while dumping all 10 missiles,
    // then cranks ~50° (well inside ±75° AESA) to guide them until RWR goes off!
    desiredAlt = 6600;
    if (sniperShouldKeepGuiding) {
      if (guidedTargetCount > 0) {
        const avgX = guidedTargetSumX / guidedTargetCount;
        const avgZ = guidedTargetSumZ / guidedTargetCount;
        targetWorldHeading = Math.atan2(avgX - ac.pos.x, -(avgZ - ac.pos.z));
      }
      headingOffset = ac.aiCrankSign * 0.87; // ~50° crank keeping all salvo targets inside ±75° AESA!
    } else {
      headingOffset = 0;
    }
  } else if (ac.strategy === 'MISSILE_INTERCEPTOR') {
    desiredAlt = 7800;
    if (ac.aiPhase === 'CRANK' && ac.aiTimer < 11) {
      headingOffset = ac.aiCrankSign * 1.13;
    }
  } else if (ac.strategy === 'DEFENSIVE_NOTCHER') {
    desiredAlt = 6200;
    if (ac.aiPhase === 'NOTCH' && ac.aiTimer < 8) {
      headingOffset = ac.aiCrankSign * 1.48; // ~85° aggressive defensive turn
      desiredAlt = 5000;
    }
  } else {
    // RTB_OPPORTUNIST
    desiredAlt = 6600;
    if (ac.aiPhase === 'CRANK' && ac.aiTimer < 9) {
      headingOffset = ac.aiCrankSign * 1.05;
    }
  }

  // Reset crank/notch phase once timer expires
  if ((ac.aiPhase === 'CRANK' || ac.aiPhase === 'NOTCH') && ac.aiTimer >= 11) {
    ac.aiPhase = 'CLIMB_BVR';
    if (Math.random() < 0.45) ac.aiCrankSign *= -1;
  }

  // Close-range dogfight / re-engagement pull toward target (never pull unarmed guiding sniper nose-on)
  if (targetDist < 16000 && !hasUrgentThreat && ac.missilesLeft > 0) {
    headingOffset *= 0.35;
    if (ac.strategy !== 'DECK_HUGGER') {
      desiredAlt = clamp(targetAlt, groundH + 350, 11000);
    }
  }

  // Terrain avoidance floor
  const minSafeAlt = ac.strategy === 'DECK_HUGGER' ? groundH + 38 : groundH + 300;
  desiredAlt = Math.max(minSafeAlt, desiredAlt);

  ac.targetHeading = wrapAngle(targetWorldHeading + headingOffset);

  if (ac.strategy === 'DECK_HUGGER') {
    // Hug the multipath deck (< 62m AGL) with kinematic terrain-following so enemy Fox-3s bounce into ground
    ac.targetPitch = computeDeckHuggerPitch(ac, ac.targetHeading, dt);
    if (ac.pos.y - groundH < 1800 && ac.pitch < -0.15 && ac.speed > 560 && ac.ias > 420) {
      ac.throttle = Math.min(ac.throttle, 0.50);
    }
  } else {
    const altErr = desiredAlt - ac.pos.y;
    ac.targetPitch = clamp(altErr / 3200, -0.42, 0.38);

    // Urgent ground pull-up safety
    if (agl < 180 && ac.pitch < 0.05) {
      ac.targetPitch = 0.32;
    }
  }
}
