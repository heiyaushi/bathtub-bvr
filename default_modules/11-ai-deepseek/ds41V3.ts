import type { Missile, RadarTrack } from '../../src/core/types';
import type { AiStepContext } from '../../src/mods/types';
import { computeDs41MultiThreatBeamHeading } from './ds41Beam';

const AI_LAUNCH_HALF_CONE_RAD = (13.5 * Math.PI) / 180;
const _ownInbound = new Uint8Array(128);
const _teamInbound = new Uint8Array(128);

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function isWithinLaunchCone(tr: RadarTrack): boolean {
  return (
    Math.abs(tr.azRad) <= AI_LAUNCH_HALF_CONE_RAD &&
    Math.abs(tr.elRad) <= AI_LAUNCH_HALF_CONE_RAD
  );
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
 * Legacy DS41F1214 v3 ("末制导门控多威胁零陷") strategy.
 */
export function stepDs41V3FromContext(ctx: AiStepContext): void {
  const { ac, aircraft, missiles, friendlyField, dt, fireMissile, helpers } = ctx;
  const { getTerrainHeight, cancelRTB, engageRTB, computeBvrDlz } = helpers;

  const isLegacyDs41 = ac.strategy === 'DS41F1214_V3';
  ac.aiTimer += dt;
  if (ac.aiBurstCooldown > 0) ac.aiBurstCooldown = Math.max(0, ac.aiBurstCooldown - dt);
  if (ac.aiNotchCommitTimer > 0) ac.aiNotchCommitTimer = Math.max(0, ac.aiNotchCommitTimer - dt);

  const groundNow = getTerrainHeight(ac.pos.x, ac.pos.z);
  const groundAhead = getTerrainHeight(ac.pos.x + ac.vel.x * 2.5, ac.pos.z + ac.vel.z * 2.5);
  const groundH = Math.max(groundNow, groundAhead);
  const agl = ac.pos.y - groundH;
  const trueAgl = ac.pos.y - groundNow;

  const computeSafeThrottle = (urgentThreat: boolean): number => {
    if (ac.ias < 350 && ac.engineHp > 5) return 0.94;
    if (ac.engineHp >= 99.9) return 1.0;
    if (urgentThreat) return ac.engineHp > 15 ? 0.9 : 0.8;
    if (ac.engineHp < 25 && trueAgl > 850 && ac.ias > 430) return 0.0;
    return 0.88;
  };

  let nearestMslBearing = 0;
  let nearestMslDist = Infinity;
  let hasUrgentThreat = ac.hasMissileWarning || ac.hasSamWarning;
  let hasFrontSearchThreat = false;

  for (let r = 0; r < ac.rwrContacts.length; r++) {
    const c = ac.rwrContacts[r];
    if (c.type === 'MSL' || c.type === 'SAM') {
      hasUrgentThreat = true;
      if (c.dist < nearestMslDist) {
        nearestMslDist = c.dist;
        nearestMslBearing = c.bearingRad;
      }
    } else if (c.type === 'SEARCH' && c.dist < 32000 && Math.abs(c.bearingRad) < 1.35) {
      hasFrontSearchThreat = true;
    }
  }

  const wasInRtb = ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH';
  if (wasInRtb) {
    if (!hasUrgentThreat) {
      return;
    }
    cancelRTB(ac);
    ac.aiPhase = 'NOTCH';
  }

  if (ac.ias < 315 && trueAgl > 140) {
    ac.targetPitch = trueAgl < 260 ? -0.08 : -0.26;
    ac.throttle = ac.engineHp > 5 ? 0.96 : 0.0;
    return;
  }

  const acCount = Math.min(aircraft.length, _ownInbound.length);
  for (let i = 0; i < acCount; i++) {
    _ownInbound[i] = 0;
    _teamInbound[i] = 0;
  }

  let ownDatalinkCount = 0;
  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active || msl.team !== ac.team || msl.targetIsMissile) continue;
    const tid = msl.targetId;
    if (tid < 0 || tid >= acCount) continue;
    const tgt = aircraft[tid];
    if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

    if (msl.guidance !== 'CHAFF_SEDUCED') {
      if (_teamInbound[tid] < 255) _teamInbound[tid]++;
      if (msl.shooterId === ac.id && _ownInbound[tid] < 255) _ownInbound[tid]++;
    }

    if (
      msl.shooterId === ac.id &&
      (msl.guidance === 'DATALINK' || msl.guidance === 'IOG') &&
      !msl.hasTriggeredPitbull
    ) {
      const dToTgt = Math.hypot(
        tgt.pos.x - msl.pos.x,
        tgt.pos.y - msl.pos.y,
        tgt.pos.z - msl.pos.z
      );
      if (dToTgt > 15800) {
        ownDatalinkCount++;
      }
    }
  }

  const damagedBadly = ac.airframeHp < 45 || ac.engineHp < 45;
  const shouldKeepGuiding = ownDatalinkCount > 0 && !hasUrgentThreat && ac.aiNotchCommitTimer <= 0;
  const wantsRTB =
    (ac.missilesLeft === 0 && !shouldKeepGuiding) ||
    ac.engineHp < 44 ||
    (damagedBadly && (!shouldKeepGuiding || ac.airframeHp < 38));

  if (wantsRTB && !hasUrgentThreat && ac.aiNotchCommitTimer <= 0) {
    const fwdZ = friendlyField.center.z * 0.5;
    let forwardThreatened = false;
    for (let j = 0; j < aircraft.length; j++) {
      const e = aircraft[j];
      if (e.team === ac.team || e.lifeState !== 'ALIVE') continue;
      if (Math.hypot(e.pos.x, e.pos.z - fwdZ) < 20000) {
        forwardThreatened = true;
        break;
      }
    }
    engageRTB(ac, damagedBadly || forwardThreatened ? 'MAIN' : 'FORWARD');
    return;
  }

  let fastPrePitbullBearing = 0;
  let fastPrePitbullDist = Infinity;

  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0) continue;
    if (tr.dist < 2600 || tr.dist > 21000 || tr.closingSpeed < 420) continue;

    const enemyMsl = missiles[tr.targetId];
    if (!enemyMsl || !enemyMsl.active) continue;
    if (isMissileAlreadyTargetedByTeam(missiles, ac.team, enemyMsl.id)) continue;

    const mslSpeed = Math.hypot(tr.vx, tr.vy, tr.vz);
    const targetingMe = !enemyMsl.targetIsMissile && enemyMsl.targetId === ac.id;
    if (!targetingMe) continue;

    if (
      ac.missilesLeft >= 3 &&
      ac.fireCooldown <= 0 &&
      isWithinLaunchCone(tr) &&
      (tr.dist <= 15500 || mslSpeed > 780)
    ) {
      ac.selectedTargetId = tr.targetId;
      ac.selectedTargetIsMissile = true;
      if (fireMissile(ac, tr.targetId, true)) {
        continue;
      }
    }

    if (!hasUrgentThreat && mslSpeed > 810 && tr.dist < 20500 && tr.dist < fastPrePitbullDist) {
      fastPrePitbullDist = tr.dist;
      fastPrePitbullBearing = tr.azRad;
    }
  }

  const shouldHardNotch =
    wasInRtb ||
    wantsRTB ||
    ac.aiNotchCommitTimer > 0 ||
    (hasUrgentThreat && nearestMslDist < 15950);

  if (hasUrgentThreat && shouldHardNotch) {
    const threatWorldHeading = wrapAngle(ac.heading + nearestMslBearing);
    const hdgPlus = wrapAngle(threatWorldHeading + Math.PI * 0.5);
    const hdgMinus = wrapAngle(threatWorldHeading - Math.PI * 0.5);
    const errPlus = Math.abs(wrapAngle(hdgPlus - ac.heading));
    const errMinus = Math.abs(wrapAngle(hdgMinus - ac.heading));

    if (ac.aiPhase !== 'NOTCH' || ac.aiNotchCommitTimer <= 0) {
      ac.aiCrankSign = errPlus <= errMinus ? 1 : -1;
      ac.aiPhase = 'NOTCH';
    } else {
      const curErr = ac.aiCrankSign >= 0 ? errPlus : errMinus;
      const altErrSide = ac.aiCrankSign >= 0 ? errMinus : errPlus;
      if (altErrSide + 0.22 < curErr) {
        ac.aiCrankSign = -ac.aiCrankSign;
      }
    }

    const escapeHoldSec = clamp((0.26 * nearestMslDist) / Math.max(270, ac.speed), 1.9, 4.9);
    ac.aiNotchCommitTimer = Math.max(ac.aiNotchCommitTimer, escapeHoldSec);
    let notchHeading = ac.aiCrankSign >= 0 ? hdgPlus : hdgMinus;
    if (isLegacyDs41) {
      const beamHeading = computeDs41MultiThreatBeamHeading(ac, missiles);
      if (beamHeading !== null) {
        notchHeading = beamHeading;
        ac.aiCrankSign = wrapAngle(beamHeading - threatWorldHeading) >= 0 ? 1 : -1;
      }
    }
    ac.targetHeading = notchHeading;
    const headingErr = Math.abs(wrapAngle(ac.targetHeading - ac.heading));

    if (agl < 320) {
      ac.targetPitch = 0.24;
    } else if (agl < 850) {
      ac.targetPitch = 0.08;
    } else if (headingErr > 0.28) {
      ac.targetPitch = -0.18;
    } else {
      ac.targetPitch = -0.04;
    }

    ac.throttle = computeSafeThrottle(true);
    return;
  }

  if (!hasUrgentThreat && ac.aiNotchCommitTimer > 0) {
    ac.throttle = computeSafeThrottle(true);
    if (agl < 360) {
      ac.targetPitch = 0.24;
    } else if (ac.pos.y > 4800) {
      ac.targetPitch = -0.1;
    } else {
      ac.targetPitch = 0.08;
    }
    return;
  }

  const enemyFieldZ = -friendlyField.center.z;
  const distToEnemyField = Math.hypot(ac.pos.x, ac.pos.z - enemyFieldZ);
  if (distToEnemyField < 10500) {
    ac.targetHeading = Math.atan2(
      friendlyField.center.x - ac.pos.x,
      -(friendlyField.center.z - ac.pos.z)
    );
    ac.targetPitch = agl < 400 ? 0.22 : 0.06;
    ac.throttle = computeSafeThrottle(false);
    return;
  }

  let bestSteerTrack: RadarTrack | null = null;
  let bestSteerScore = Infinity;
  let bestSteerDlz = 21500;
  let bestSteerClosing = 600;

  let bestConeTrack: RadarTrack | null = null;
  let bestConeScore = Infinity;

  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (tr.isMissile) continue;

    const tid = tr.targetId;
    const tgt = tid >= 0 && tid < aircraft.length ? aircraft[tid] : null;
    if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

    const dlz = computeBvrDlz(ac, tr, tgt);
    const ownIn = tid < acCount ? _ownInbound[tid] : 0;
    const teamIn = tid < acCount ? _teamInbound[tid] : 0;

    const invD = 1 / Math.max(1, tr.dist);
    const vRadial = Math.abs(
      (tr.vx * (tr.x - ac.pos.x) + tr.vy * (tr.y - ac.pos.y) + tr.vz * (tr.z - ac.pos.z)) * invD
    );

    const isCurrentSelection = !ac.selectedTargetIsMissile && ac.selectedTargetId === tid;
    const isLandingOrSlow =
      tgt.rtbState === 'ROLLOUT' || tgt.rtbState === 'APPROACH' || tgt.speed < 250;

    const score =
      tr.dist +
      Math.abs(tr.azRad) * 16500 +
      (tr.memoryTimer > 0 ? 14000 : 0) +
      ownIn * 18000 +
      Math.min(2, Math.max(0, teamIn - ownIn)) * 5500 -
      clamp(vRadial, 0, 500) * 7.0 -
      (isCurrentSelection ? 6000 : 0) -
      (isLandingOrSlow ? 6500 : 0);

    if (score < bestSteerScore) {
      bestSteerScore = score;
      bestSteerTrack = tr;
      bestSteerDlz = dlz;
      bestSteerClosing = tr.closingSpeed;
    }

    if (
      tr.memoryTimer === 0 &&
      tr.dist >= 2400 &&
      tr.dist <= dlz &&
      isWithinLaunchCone(tr)
    ) {
      const allowShot =
        (ownIn === 0 && teamIn < 3) ||
        (ownIn === 1 && tr.dist < 14000 && teamIn < 2);
      if (allowShot && score < bestConeScore) {
        bestConeScore = score;
        bestConeTrack = tr;
      }
    }
  }

  let targetWorldHeading = ac.team === 0 ? 0 : Math.PI;
  let targetDist = 65000;
  let targetAlt = 6600;
  let targetHorizDist = 65000;

  if (bestSteerTrack) {
    ac.selectedTargetId = bestSteerTrack.targetId;
    ac.selectedTargetIsMissile = false;
    const dx = bestSteerTrack.x - ac.pos.x;
    const dz = bestSteerTrack.z - ac.pos.z;
    targetWorldHeading = Math.atan2(dx, -dz);
    targetDist = bestSteerTrack.dist;
    targetAlt = bestSteerTrack.y;
    targetHorizDist = Math.max(1, Math.hypot(dx, dz));
  } else {
    let minD = Infinity;
    for (let j = 0; j < aircraft.length; j++) {
      const e = aircraft[j];
      if (e.team === ac.team || e.lifeState !== 'ALIVE' || e.rtbState === 'REARMING') continue;
      const dx = e.pos.x - ac.pos.x;
      const dz = e.pos.z - ac.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < minD) {
        minD = d;
        targetWorldHeading = Math.atan2(dx, -dz);
        targetDist = d;
        targetAlt = e.pos.y;
        targetHorizDist = Math.max(1, d);
      }
    }
  }

  if (
    bestConeTrack &&
    ac.missilesLeft > 0 &&
    ac.fireCooldown <= 0 &&
    ac.aiBurstCooldown <= 0
  ) {
    ac.selectedTargetId = bestConeTrack.targetId;
    ac.selectedTargetIsMissile = false;
    if (fireMissile(ac, bestConeTrack.targetId, false)) {
      ac.aiFiredTargets.add(bestConeTrack.targetId);
      ac.aiVolleyLeft -= 1;

      const enemyCanReturnFire = bestConeTrack.closingSpeed > 240 || hasFrontSearchThreat;

      if (!enemyCanReturnFire) {
        ac.aiVolleyLeft = 1;
        ac.aiBurstCooldown = 1.4;
        ac.aiPhase = 'CLIMB_BVR';
        ac.aiTimer = 0;
      } else {
        ac.aiVolleyLeft = 1;
        ac.aiBurstCooldown = bestConeTrack.dist < 15000 ? 4.2 : 6.2;
        ac.aiPhase = 'CRANK';
        ac.aiTimer = 0;
      }
    }
  }

  ac.throttle = computeSafeThrottle(false);

  if (fastPrePitbullDist < 20500) {
    const preWorldHdg = wrapAngle(ac.heading + fastPrePitbullBearing);
    ac.aiCrankSign = fastPrePitbullBearing >= 0 ? -1 : 1;
    ac.targetHeading = wrapAngle(preWorldHdg + ac.aiCrankSign * 1.38);
    const preAlt = Math.max(groundH + 480, 5400);
    ac.targetPitch = clamp((preAlt - ac.pos.y) / 2600, -0.25, 0.22);
    if (agl < 320) ac.targetPitch = Math.max(ac.targetPitch, 0.24);
    return;
  }

  const targetNearNose = bestSteerTrack !== null && Math.abs(bestSteerTrack.azRad) < 0.32;
  if (ac.ias < 500 && !hasUrgentThreat && !targetNearNose) {
    ac.targetHeading = ac.heading;
    ac.targetPitch = agl < 450 ? 0.18 : agl > 950 ? -0.16 : 0.02;
    return;
  }

  let desiredAlt = 6200;
  let headingOffset = 0;
  let directAimPitch = false;

  const enemySectorHot = bestSteerClosing > 240 || hasFrontSearchThreat;

  if (
    ((ac.aiPhase === 'CRANK' && ac.aiTimer < 5.0) || (ownDatalinkCount > 0 && ac.missilesLeft === 0)) &&
    enemySectorHot
  ) {
    headingOffset = ac.aiCrankSign * 1.05;
    desiredAlt = 5500;
  } else if (targetDist > 30000) {
    desiredAlt = 6300;
    let flankSign = Math.abs(ac.pos.x) > 1600 ? Math.sign(ac.pos.x) : ac.aiCrankSign;
    if (Math.abs(ac.pos.x) > 23000) {
      flankSign = -Math.sign(ac.pos.x);
    }
    ac.aiCrankSign = flankSign || 1;
    const blend = clamp((targetDist - 25000) / 11000, 0, 1);
    headingOffset = ac.aiCrankSign * 0.52 * blend;
  } else {
    headingOffset = 0;
    desiredAlt = clamp(targetAlt + 350, groundH + 480, 7400);
    if (bestSteerTrack && ac.missilesLeft > 0 && targetDist <= bestSteerDlz + 2800) {
      directAimPitch = true;
    }
  }

  if (targetDist < 16000 && !hasUrgentThreat && ac.missilesLeft > 0) {
    headingOffset *= 0.3;
    desiredAlt = clamp(targetAlt + 250, groundH + 420, 8000);
  }

  if ((ac.aiPhase === 'CRANK' || ac.aiPhase === 'NOTCH') && ac.aiTimer >= 5.2) {
    ac.aiPhase = 'CLIMB_BVR';
  }

  desiredAlt = Math.max(groundH + 380, desiredAlt);
  ac.targetHeading = wrapAngle(targetWorldHeading + headingOffset);

  if (directAimPitch && bestSteerTrack) {
    const worldEl = Math.atan2(bestSteerTrack.y - ac.pos.y, targetHorizDist);
    ac.targetPitch = clamp(worldEl, -0.44, 0.4);
    if (agl < 420 && ac.targetPitch < 0.08) {
      ac.targetPitch = 0.14;
    }
  } else {
    const altErr = desiredAlt - ac.pos.y;
    ac.targetPitch = clamp(altErr / 3000, -0.4, 0.38);
  }

  if (agl < 300 && ac.pitch < 0.12) {
    ac.targetPitch = Math.max(ac.targetPitch, ac.ias < 340 ? 0.12 : 0.3);
  }
}
