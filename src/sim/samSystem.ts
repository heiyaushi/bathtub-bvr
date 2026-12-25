import { copyVec3 } from '../core/math';
import type { Aircraft, Missile, RadarTrack, SamTurret } from '../core/types';
import { getActiveSamMissileConfig, getActiveSamTurretConfig } from '../mods/registry';

export interface SamLaunchFn {
  (
    sam: SamTurret,
    targetId: number,
    targetIsMissile: boolean,
    targetPos: { x: number; y: number; z: number },
    targetVel: { x: number; y: number; z: number }
  ): Missile | null;
}

/**
 * Look up a live (non-memory) radar track on a SAM launcher turret for pure DL guidance.
 */
export function getSamLiveTrack(
  sam: SamTurret,
  targetId: number,
  isMissile = false
): RadarTrack | null {
  for (let i = 0; i < sam.tracks.length; i++) {
    const tr = sam.tracks[i];
    if (tr.targetId === targetId && tr.isMissile === isMissile && tr.memoryTimer === 0) {
      return tr;
    }
  }
  return null;
}

function upsertSamTrack(
  sam: SamTurret,
  targetId: number,
  isMissile: boolean,
  pos: { x: number; y: number; z: number },
  vel: { x: number; y: number; z: number },
  dist: number,
  simTime: number
): void {
  const dx = pos.x - sam.pos.x;
  const dy = pos.y - sam.pos.y;
  const dz = pos.z - sam.pos.z;
  const horiz = Math.hypot(dx, dz);
  const azRad = Math.atan2(dx, -dz);
  const elRad = Math.atan2(dy, horiz);
  const closingSpeed =
    dist > 1 ? -(vel.x * dx + vel.y * dy + vel.z * dz) / dist : 0;

  let tr: RadarTrack | null = null;
  for (let i = 0; i < sam.tracks.length; i++) {
    const cand = sam.tracks[i];
    if (cand.targetId === targetId && cand.isMissile === isMissile) {
      tr = cand;
      break;
    }
  }

  if (!tr) {
    sam.tracks.push({
      targetId,
      isMissile,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      vx: vel.x,
      vy: vel.y,
      vz: vel.z,
      dist,
      closingSpeed,
      azRad,
      elRad,
      notchTimer: 0,
      memoryTimer: 0,
      lastSeenTime: simTime,
    });
  } else {
    tr.x = pos.x;
    tr.y = pos.y;
    tr.z = pos.z;
    tr.vx = vel.x;
    tr.vy = vel.y;
    tr.vz = vel.z;
    tr.dist = dist;
    tr.closingSpeed = closingSpeed;
    tr.azRad = azRad;
    tr.elRad = elRad;
    tr.notchTimer = 0;
    tr.memoryTimer = 0;
    tr.lastSeenTime = simTime;
  }
}

/**
 * Update all 6 airfield SAM turrets (3 per runway).
 * Each turret radar tracks 360° out to 12km to supply pure datalink (DL) guidance to its launched SAMs,
 * but only triggers launch when a live track enters 8km.
 * 4 ready rounds, 2.5s shot cooldown, 20s reload when empty, missile interception priority.
 */
export function updateSamTurrets(
  turrets: SamTurret[],
  aircraft: Aircraft[],
  missiles: Missile[],
  simTime: number,
  dt: number,
  launchSam: SamLaunchFn
): void {
  const turretCfg = getActiveSamTurretConfig();
  const radarRangeSq = turretCfg.radarRange * turretCfg.radarRange;

  const consumeAmmo = (sam: SamTurret): void => {
    sam.ammo = Math.max(0, sam.ammo - 1);
    if (sam.ammo === 0) {
      sam.reloadTimer = turretCfg.reloadTime;
      sam.cooldown = 0;
    } else {
      sam.cooldown = turretCfg.cooldown;
    }
  };

  for (let s = 0; s < turrets.length; s++) {
    const sam = turrets[s];

    // 1. Always update launcher 360° radar (12 km) even while reloading/on cooldown,
    //    so in-flight SAMs continue receiving pure DL updates.
    const tracks = sam.tracks;
    for (let t = tracks.length - 1; t >= 0; t--) {
      tracks[t].memoryTimer += dt;
    }

    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.team === sam.team || msl.kind === 'SAM') continue;
      const dx = msl.pos.x - sam.pos.x;
      const dy = msl.pos.y - sam.pos.y;
      const dz = msl.pos.z - sam.pos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq <= radarRangeSq) {
        upsertSamTrack(sam, msl.id, true, msl.pos, msl.vel, Math.sqrt(dSq), simTime);
      }
    }

    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      if (ac.team === sam.team || ac.lifeState !== 'ALIVE' || ac.rtbState === 'REARMING') continue;
      const dx = ac.pos.x - sam.pos.x;
      const dy = ac.pos.y - sam.pos.y;
      const dz = ac.pos.z - sam.pos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq <= radarRangeSq) {
        upsertSamTrack(sam, ac.id, false, ac.pos, ac.vel, Math.sqrt(dSq), simTime);
      }
    }

    // Extrapolate memory tracks and prune expired / dead targets
    for (let t = tracks.length - 1; t >= 0; t--) {
      const tr = tracks[t];
      if (tr.isMissile) {
        const tgtMsl = missiles[tr.targetId];
        if (!tgtMsl || !tgtMsl.active || tr.memoryTimer > turretCfg.missileTrackMemory) {
          tracks.splice(t, 1);
          continue;
        }
      } else {
        const tgtAc = aircraft[tr.targetId];
        if (
          !tgtAc ||
          tgtAc.lifeState !== 'ALIVE' ||
          tgtAc.rtbState === 'REARMING' ||
          tr.memoryTimer > turretCfg.aircraftTrackMemory
        ) {
          tracks.splice(t, 1);
          continue;
        }
      }

      if (tr.memoryTimer > 0) {
        tr.x += tr.vx * dt;
        tr.y += tr.vy * dt;
        tr.z += tr.vz * dt;
        const dx = tr.x - sam.pos.x;
        const dy = tr.y - sam.pos.y;
        const dz = tr.z - sam.pos.z;
        tr.dist = Math.hypot(dx, dy, dz);
        tr.azRad = Math.atan2(dx, -dz);
        tr.elRad = Math.atan2(dy, Math.hypot(dx, dz));
      }
    }

    // 2. Magazine reload / fire cooldown
    if (sam.reloadTimer > 0) {
      sam.reloadTimer = Math.max(0, sam.reloadTimer - dt);
      if (sam.reloadTimer === 0) {
        sam.ammo = turretCfg.ammoCapacity;
      } else {
        continue;
      }
    }
    if (sam.ammo <= 0) continue;

    if (sam.cooldown > 0) {
      sam.cooldown = Math.max(0, sam.cooldown - dt);
    }
    if (sam.cooldown > 0) continue;

    // 3. Fire trigger (only live tracks within fireRange!)
    // Priority 1: Intercept incoming enemy missiles
    let bestMissileTrack: RadarTrack | null = null;
    let bestMissileDist = turretCfg.fireRange;

    for (let t = 0; t < tracks.length; t++) {
      const tr = tracks[t];
      if (!tr.isMissile || tr.memoryTimer !== 0) continue;
      if (tr.dist <= bestMissileDist) {
        bestMissileDist = tr.dist;
        bestMissileTrack = tr;
      }
    }

    if (bestMissileTrack) {
      const launched = launchSam(
        sam,
        bestMissileTrack.targetId,
        true,
        { x: bestMissileTrack.x, y: bestMissileTrack.y, z: bestMissileTrack.z },
        { x: bestMissileTrack.vx, y: bestMissileTrack.vy, z: bestMissileTrack.vz }
      );
      if (launched) {
        consumeAmmo(sam);
        continue;
      }
    }

    // Priority 2: Engage enemy aircraft within fireRange
    let bestAcTrack: RadarTrack | null = null;
    let bestAcDist = turretCfg.fireRange;

    for (let t = 0; t < tracks.length; t++) {
      const tr = tracks[t];
      if (tr.isMissile || tr.memoryTimer !== 0) continue;
      if (tr.dist <= bestAcDist) {
        bestAcDist = tr.dist;
        bestAcTrack = tr;
      }
    }

    if (bestAcTrack) {
      const launched = launchSam(
        sam,
        bestAcTrack.targetId,
        false,
        { x: bestAcTrack.x, y: bestAcTrack.y, z: bestAcTrack.z },
        { x: bestAcTrack.vx, y: bestAcTrack.vy, z: bestAcTrack.vz }
      );
      if (launched) {
        consumeAmmo(sam);
      }
    }
  }
}

/**
 * Initialize a pooled missile slot as a pure datalink-guided high-G airfield SAM interceptor.
 */
export function initSamMissile(
  slot: Missile,
  sam: SamTurret,
  targetId: number,
  targetIsMissile: boolean,
  targetPos: { x: number; y: number; z: number },
  targetVel: { x: number; y: number; z: number }
): void {
  const samMslCfg = getActiveSamMissileConfig();
  const turretCfg = getActiveSamTurretConfig();

  slot.active = true;
  slot.kind = 'SAM';
  slot.team = sam.team;
  slot.shooterId = -100 - sam.id;
  slot.targetId = targetId;
  slot.targetIsMissile = targetIsMissile;

  slot.pos.x = sam.pos.x;
  slot.pos.y = sam.pos.y + turretCfg.launchHeightOffset;
  slot.pos.z = sam.pos.z;
  copyVec3(slot.prevPos, slot.pos);

  // Fixed vertical launch direction (straight up)
  slot.vel.x = 0;
  slot.vel.y = samMslCfg.speedInit;
  slot.vel.z = 0;
  slot.speed = samMslCfg.speedInit;

  slot.age = 0;
  slot.mass = samMslCfg.massInit;
  slot.motorBurning = true;
  slot.guidance = 'DATALINK';
  copyVec3(slot.lastKnownPos, targetPos);
  copyVec3(slot.lastKnownVel, targetVel);
  slot.timeSinceUpdate = 0;
  slot.seducedTimer = 0;
  slot.notchHoldTimer = 0;
  slot.loftBias = 0;
  slot.threatenedTargetId = targetIsMissile ? -1 : targetId;
  slot.hasTriggeredPitbull = false;
  slot.prevAimVel.x = 0;
  slot.prevAimVel.y = 0;
  slot.prevAimVel.z = 0;
  slot.estTargetAccel.x = 0;
  slot.estTargetAccel.y = 0;
  slot.estTargetAccel.z = 0;
  slot.hasPrevAimVel = false;
}
