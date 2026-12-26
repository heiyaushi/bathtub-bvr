import { clamp, wrapAngle } from '../core/math';
import type { Aircraft, MechanicalRadarMode, Missile, RadarTrack } from '../core/types';
import {
  getActiveAiStrategies,
  getAircraftConfigById,
  getActiveIrs1mConfig,
} from '../mods/registry';

export const MECH_RADAR_AZ_SLEW_RATE = (65 * Math.PI) / 180; // 65 deg/s
export const MECH_RADAR_EL_SLEW_RATE = (45 * Math.PI) / 180; // 45 deg/s
export const STT_NOTCH_GATE_MULT = 0.70;     // 30% tighter Doppler notch gate in STT
export const STT_NOTCH_BREAK_MULT = 1.50;    // 50% longer notch hold before breaking STT lock

export interface MechanicalRadarLimits {
  isMechanical: boolean;
  halfAzRad: number;
  halfElRad: number;
  gimbalHalfAzRad: number;
  gimbalHalfElRad: number;
  maxScanAzRad: number;
  maxScanElRad: number;
}

export function getRadarScanLimits(ac: Pick<Aircraft, 'aircraftType'>): MechanicalRadarLimits {
  const rCfg = getAircraftConfigById(ac.aircraftType).radar;
  const isMechanical = rCfg.type === 'MECHANICAL';
  const halfAzRad = (rCfg.halfAzDeg * Math.PI) / 180;
  const halfElRad = (rCfg.halfElDeg * Math.PI) / 180;
  const gimbalHalfAzRad = ((rCfg.gimbalHalfAzDeg ?? rCfg.halfAzDeg) * Math.PI) / 180;
  const gimbalHalfElRad = ((rCfg.gimbalHalfElDeg ?? rCfg.halfElDeg) * Math.PI) / 180;
  return {
    isMechanical,
    halfAzRad,
    halfElRad,
    gimbalHalfAzRad,
    gimbalHalfElRad,
    maxScanAzRad: isMechanical ? Math.max(0, gimbalHalfAzRad - halfAzRad) : 0,
    maxScanElRad: isMechanical ? Math.max(0, gimbalHalfElRad - halfElRad) : 0,
  };
}

/**
 * Clamp and optionally slew an aircraft's mechanical radar antenna center.
 * For AESA radars, forces scan offsets to 0.
 */
export function slewMechanicalRadar(
  ac: Aircraft,
  deltaAzRad = 0,
  deltaElRad = 0
): void {
  const lim = getRadarScanLimits(ac);
  if (!lim.isMechanical) {
    ac.radarScanAzRad = 0;
    ac.radarScanElRad = 0;
    return;
  }
  ac.radarScanAzRad = clamp((ac.radarScanAzRad || 0) + deltaAzRad, -lim.maxScanAzRad, lim.maxScanAzRad);
  ac.radarScanElRad = clamp((ac.radarScanElRad || 0) + deltaElRad, -lim.maxScanElRad, lim.maxScanElRad);
}

export interface RadarDetectionResult {
  detected: boolean;
  dist: number;
  azRad: number;
  elRad: number;
  closingSpeed: number;
  notched: boolean;
}

export function getMechanicalRadarMode(
  ac: Pick<Aircraft, 'aircraftType' | 'radarMode'>
): MechanicalRadarMode {
  if (getAircraftConfigById(ac.aircraftType).radar.type !== 'MECHANICAL') {
    return 'MANUAL';
  }
  return ac.radarMode ?? 'MANUAL';
}

export function setMechanicalRadarMode(
  ac: Aircraft,
  mode: MechanicalRadarMode
): MechanicalRadarMode {
  const lim = getRadarScanLimits(ac);
  if (!lim.isMechanical) {
    ac.radarMode = 'MANUAL';
    return 'MANUAL';
  }
  if (mode === 'STT') {
    const hasSelectedTrack = ac.tracks.some(
      (tr) => tr.targetId === ac.selectedTargetId && tr.isMissile === ac.selectedTargetIsMissile
    );
    if (!hasSelectedTrack) {
      ac.radarMode = 'TWS_AUTO';
      return 'TWS_AUTO';
    }
  }
  ac.radarMode = mode;
  return mode;
}

/**
 * Cycle mechanical radar mode: MANUAL -> TWS_AUTO -> STT (if target locked) -> MANUAL.
 */
export function cycleMechanicalRadarMode(ac: Aircraft): MechanicalRadarMode {
  const lim = getRadarScanLimits(ac);
  if (!lim.isMechanical) {
    ac.radarMode = 'MANUAL';
    return 'MANUAL';
  }
  const cur = ac.radarMode ?? 'MANUAL';
  if (cur === 'MANUAL') {
    return setMechanicalRadarMode(ac, 'TWS_AUTO');
  }
  if (cur === 'TWS_AUTO') {
    const hasSelectedTrack = ac.tracks.some(
      (tr) => tr.targetId === ac.selectedTargetId && tr.isMissile === ac.selectedTargetIsMissile
    );
    return setMechanicalRadarMode(ac, hasSelectedTrack ? 'STT' : 'MANUAL');
  }
  return setMechanicalRadarMode(ac, 'MANUAL');
}

/**
 * Slew a mechanical radar antenna toward a target relative (azRad, elRad) at finite dish slew speed.
 */
export function slewMechanicalRadarToward(
  ac: Aircraft,
  desiredAzRad: number,
  desiredElRad: number,
  dt: number
): void {
  const lim = getRadarScanLimits(ac);
  if (!lim.isMechanical) {
    ac.radarScanAzRad = 0;
    ac.radarScanElRad = 0;
    return;
  }
  const tgtAz = clamp(desiredAzRad, -lim.maxScanAzRad, lim.maxScanAzRad);
  const tgtEl = clamp(desiredElRad, -lim.maxScanElRad, lim.maxScanElRad);
  const curAz = ac.radarScanAzRad || 0;
  const curEl = ac.radarScanElRad || 0;
  const maxStepAz = MECH_RADAR_AZ_SLEW_RATE * Math.max(0.016, dt);
  const maxStepEl = MECH_RADAR_EL_SLEW_RATE * Math.max(0.016, dt);
  ac.radarScanAzRad = clamp(curAz + clamp(tgtAz - curAz, -maxStepAz, maxStepAz), -lim.maxScanAzRad, lim.maxScanAzRad);
  ac.radarScanElRad = clamp(curEl + clamp(tgtEl - curEl, -maxStepEl, maxStepEl), -lim.maxScanElRad, lim.maxScanElRad);
}

/**
 * Evaluate whether `observer`'s AESA or Mechanical Pulse-Doppler radar can detect `target`.
 */
export function evaluateRadarDetection(
  observer: Aircraft,
  target: Aircraft,
  isSttLock = false
): RadarDetectionResult {
  const rCfg = getAircraftConfigById(observer.aircraftType).radar;
  const halfAzRad = (rCfg.halfAzDeg * Math.PI) / 180;
  const halfElRad = (rCfg.halfElDeg * Math.PI) / 180;
  const scanAz = rCfg.type === 'MECHANICAL' ? observer.radarScanAzRad || 0 : 0;
  const scanEl = rCfg.type === 'MECHANICAL' ? observer.radarScanElRad || 0 : 0;

  const dx = target.pos.x - observer.pos.x;
  const dy = target.pos.y - observer.pos.y;
  const dz = target.pos.z - observer.pos.z;
  const distSq = dx * dx + dy * dy + dz * dz;

  if (distSq < 1) {
    return { detected: false, dist: 0, azRad: 0, elRad: 0, closingSpeed: 0, notched: false };
  }

  const dist = Math.sqrt(distSq);
  if (dist > rCfg.maxRange) {
    return { detected: false, dist, azRad: 0, elRad: 0, closingSpeed: 0, notched: false };
  }

  // Horizon-stabilized relative azimuth & elevation from observer's nose
  const horizDist = Math.sqrt(dx * dx + dz * dz);
  const worldAz = Math.atan2(dx, -dz);
  const worldEl = Math.atan2(dy, horizDist);

  const azRad = wrapAngle(worldAz - observer.heading);
  const elRad = worldEl - observer.pitch;

  // Check radar scan cone centered on (scanAz, scanEl)
  if (Math.abs(wrapAngle(azRad - scanAz)) > halfAzRad || Math.abs(elRad - scanEl) > halfElRad) {
    return { detected: false, dist, azRad, elRad, closingSpeed: 0, notched: false };
  }

  // Unit LOS vector from observer to target
  const invDist = 1 / dist;
  const ux = dx * invDist;
  const uy = dy * invDist;
  const uz = dz * invDist;

  // Closing speed (positive = approaching)
  const rvx = observer.vel.x - target.vel.x;
  const rvy = observer.vel.y - target.vel.y;
  const rvz = observer.vel.z - target.vel.z;
  const closingSpeed = rvx * ux + rvy * uy + rvz * uz;

  // Aspect-dependent max range (hot targets vs cold tail targets)
  const targetRadialGroundVel = target.vel.x * ux + target.vel.y * uy + target.vel.z * uz;
  const aspectFactor = clamp(-targetRadialGroundVel / Math.max(100, target.speed), -1, 1); // +1 hot, -1 cold
  const effectiveMaxRange =
    rCfg.coldRange + (rCfg.maxRange - rCfg.coldRange) * ((aspectFactor + 1) * 0.5);

  if (dist > effectiveMaxRange) {
    return { detected: false, dist, azRad, elRad, closingSpeed, notched: false };
  }

  // Pulse-Doppler Notch check
  const lookUpBlend = clamp((worldEl - 0.05) / 0.22, 0, 1);
  let notchGate =
    rCfg.notchSpeedDown * (1 - lookUpBlend) + rCfg.notchSpeedUp * lookUpBlend;

  if (target.chaffActiveTimer > 0) {
    notchGate += rCfg.notchChaffBonus;
  }
  if (isSttLock) {
    notchGate *= STT_NOTCH_GATE_MULT;
  }

  // Runway rollout targets within GMTI range remain trackable
  const isRunwayTarget = target.rtbState === 'ROLLOUT' && dist < rCfg.runwayGmtiRange;
  const notched = !isRunwayTarget && Math.abs(targetRadialGroundVel) < notchGate;

  if (notched) {
    return { detected: false, dist, azRad, elRad, closingSpeed, notched: true };
  }

  return { detected: true, dist, azRad, elRad, closingSpeed, notched: false };
}

/**
 * Evaluate whether `observer`'s AESA radar can detect an incoming enemy missile (small RCS).
 */
export function evaluateMissileRadarDetection(
  observer: Aircraft,
  msl: Missile,
  isSttLock = false
): RadarDetectionResult {
  const rCfg = getAircraftConfigById(observer.aircraftType).radar;
  const halfAzRad = (rCfg.halfAzDeg * Math.PI) / 180;
  const halfElRad = (rCfg.halfElDeg * Math.PI) / 180;
  const scanAz = rCfg.type === 'MECHANICAL' ? observer.radarScanAzRad || 0 : 0;
  const scanEl = rCfg.type === 'MECHANICAL' ? observer.radarScanElRad || 0 : 0;

  const dx = msl.pos.x - observer.pos.x;
  const dy = msl.pos.y - observer.pos.y;
  const dz = msl.pos.z - observer.pos.z;
  const distSq = dx * dx + dy * dy + dz * dz;

  if (distSq < 1) {
    return { detected: false, dist: 0, azRad: 0, elRad: 0, closingSpeed: 0, notched: false };
  }

  const dist = Math.sqrt(distSq);
  if (dist > rCfg.missileMaxRange) {
    return { detected: false, dist, azRad: 0, elRad: 0, closingSpeed: 0, notched: false };
  }

  const horizDist = Math.sqrt(dx * dx + dz * dz);
  const worldAz = Math.atan2(dx, -dz);
  const worldEl = Math.atan2(dy, horizDist);

  const azRad = wrapAngle(worldAz - observer.heading);
  const elRad = worldEl - observer.pitch;

  if (Math.abs(wrapAngle(azRad - scanAz)) > halfAzRad || Math.abs(elRad - scanEl) > halfElRad) {
    return { detected: false, dist, azRad, elRad, closingSpeed: 0, notched: false };
  }

  const invDist = 1 / dist;
  const ux = dx * invDist;
  const uy = dy * invDist;
  const uz = dz * invDist;

  const rvx = observer.vel.x - msl.vel.x;
  const rvy = observer.vel.y - msl.vel.y;
  const rvz = observer.vel.z - msl.vel.z;
  const closingSpeed = rvx * ux + rvy * uy + rvz * uz;

  const targetRadialGroundVel = msl.vel.x * ux + msl.vel.y * uy + msl.vel.z * uz;
  const aspectFactor = clamp(-targetRadialGroundVel / Math.max(120, msl.speed), -1, 1);
  const effectiveMaxRange =
    rCfg.missileColdRange +
    (rCfg.missileMaxRange - rCfg.missileColdRange) * ((aspectFactor + 1) * 0.5);

  if (dist > effectiveMaxRange) {
    return { detected: false, dist, azRad, elRad, closingSpeed, notched: false };
  }

  const lookUpBlend = clamp((worldEl - 0.05) / 0.22, 0, 1);
  let notchGate =
    rCfg.notchSpeedDown * (1 - lookUpBlend) + rCfg.notchSpeedUp * lookUpBlend;
  if (isSttLock) {
    notchGate *= STT_NOTCH_GATE_MULT;
  }
  const notched = Math.abs(targetRadialGroundVel) < notchGate;

  if (notched) {
    return { detected: false, dist, azRad, elRad, closingSpeed, notched: true };
  }

  return { detected: true, dist, azRad, elRad, closingSpeed, notched: false };
}

/**
 * Update AESA TWS tracks for all living aircraft (plus enemy missiles when enabled),
 * aggregate RWR contacts, and trigger Auto-Chaff.
 */
export function updateRadarsAndRWR(
  aircraft: Aircraft[],
  missiles: Missile[],
  simTime: number,
  dt: number,
  spawnChaff: (ac: Aircraft, spawnChaffRound?: boolean, spawnFlareRound?: boolean) => void,
  playerTrackMissiles = false
): void {
  const irs1mCfg = getActiveIrs1mConfig();
  const activeStrategies = getActiveAiStrategies();
  const count = aircraft.length;

  // Clear previous tick's RWR contacts
  for (let i = 0; i < count; i++) {
    const ac = aircraft[i];
    ac.rwrContacts.length = 0;
    ac.hasMissileWarning = false;
    ac.hasSamWarning = false;
  }

  // 1. Airborne radar TWS scan for each alive aircraft (AESA continuous or Mechanical 0.75s discrete)
  for (let i = 0; i < count; i++) {
    const obs = aircraft[i];
    if (obs.lifeState !== 'ALIVE' || obs.rtbState === 'REARMING') {
      obs.tracks.length = 0;
      obs.selectedTargetId = -1;
      obs.selectedTargetIsMissile = false;
      continue;
    }

    const obsJetCfg = getAircraftConfigById(obs.aircraftType);
    const rCfg = obsJetCfg.radar;
    const isMech = rCfg.type === 'MECHANICAL';
    const updateInterval = rCfg.updateInterval ?? 0;

    let radarMode: MechanicalRadarMode = isMech ? (obs.radarMode ?? 'MANUAL') : 'MANUAL';
    const tracks = obs.tracks;

    // Validate STT lock target exists; drop back to TWS_AUTO immediately if lost
    let sttTrack: RadarTrack | null = null;
    if (isMech && radarMode === 'STT') {
      for (let t = 0; t < tracks.length; t++) {
        if (
          tracks[t].targetId === obs.selectedTargetId &&
          tracks[t].isMissile === obs.selectedTargetIsMissile
        ) {
          sttTrack = tracks[t];
          break;
        }
      }
      if (!sttTrack) {
        radarMode = 'TWS_AUTO';
        obs.radarMode = 'TWS_AUTO';
      }
    }

    // Auto-slave mechanical dish toward selected primary target in TWS_AUTO / STT modes
    if (isMech && (radarMode === 'TWS_AUTO' || radarMode === 'STT')) {
      let followTrack = sttTrack;
      if (!followTrack && obs.selectedTargetId >= 0) {
        for (let t = 0; t < tracks.length; t++) {
          if (
            tracks[t].targetId === obs.selectedTargetId &&
            tracks[t].isMissile === obs.selectedTargetIsMissile
          ) {
            followTrack = tracks[t];
            break;
          }
        }
      }
      if (followTrack) {
        slewMechanicalRadarToward(obs, followTrack.azRad, followTrack.elRad, dt);
      }
    }

    const moddedStrat = activeStrategies.get(obs.strategy);
    const shouldScanMissiles = obs.isPlayer
      ? playerTrackMissiles
      : moddedStrat
      ? moddedStrat.scansMissiles
      : obs.strategy === 'MISSILE_INTERCEPTOR';

    const isSttActive = isMech && radarMode === 'STT' && sttTrack !== null;
    let scanDue = true;
    let scanDt = dt;
    if (isSttActive) {
      // Dedicated STT beam tracks continuously every tick with zero 0.75s sweep latency
      scanDue = true;
      scanDt = dt;
      obs.radarUpdateTimer = 0;
    } else if (updateInterval > 0) {
      obs.radarUpdateTimer = (obs.radarUpdateTimer ?? 0) + dt;
      if (obs.radarUpdateTimer >= updateInterval - 1e-6) {
        scanDue = true;
        scanDt = Math.min(obs.radarUpdateTimer, updateInterval * 2);
        obs.radarUpdateTimer = Math.max(0, obs.radarUpdateTimer - updateInterval);
        if (obs.radarUpdateTimer >= updateInterval) {
          obs.radarUpdateTimer %= updateInterval;
        }
      } else {
        scanDue = false;
      }
    } else {
      obs.radarUpdateTimer = 0;
    }

    if (scanDue) {
      for (let t = tracks.length - 1; t >= 0; t--) {
        tracks[t].memoryTimer += scanDt;
      }

      if (isSttActive && sttTrack) {
        // Dedicated STT: ONLY evaluate the single primary locked target (no other targets scanned)
        const tr = sttTrack;
        if (tr.isMissile) {
          const msl = missiles[tr.targetId];
          if (shouldScanMissiles && msl && msl.active && msl.team !== obs.team) {
            const res = evaluateMissileRadarDetection(obs, msl, true);
            if (res.detected) {
              tr.x = msl.pos.x;
              tr.y = msl.pos.y;
              tr.z = msl.pos.z;
              tr.vx = msl.vel.x;
              tr.vy = msl.vel.y;
              tr.vz = msl.vel.z;
              tr.dist = res.dist;
              tr.closingSpeed = res.closingSpeed;
              tr.azRad = res.azRad;
              tr.elRad = res.elRad;
              tr.notchTimer = 0;
              tr.memoryTimer = 0;
              tr.lastSeenTime = simTime;
              tr.sampleAge = 0;
            }
          }
        } else {
          const tgt = aircraft[tr.targetId];
          if (tgt && tgt.team !== obs.team && tgt.lifeState === 'ALIVE' && tgt.rtbState !== 'REARMING') {
            const res = evaluateRadarDetection(obs, tgt, true);
            let trackMaintainedThroughNotch = false;
            if (!res.detected && res.notched && tr.memoryTimer <= scanDt * 1.5) {
              tr.notchTimer += scanDt;
              if (tr.notchTimer < rCfg.notchBreakDuration * STT_NOTCH_BREAK_MULT) {
                trackMaintainedThroughNotch = true;
              }
            }
            if (res.detected || trackMaintainedThroughNotch) {
              tr.x = tgt.pos.x;
              tr.y = tgt.pos.y;
              tr.z = tgt.pos.z;
              tr.vx = tgt.vel.x;
              tr.vy = tgt.vel.y;
              tr.vz = tgt.vel.z;
              tr.dist = res.dist;
              tr.closingSpeed = res.closingSpeed;
              tr.azRad = res.azRad;
              tr.elRad = res.elRad;
              if (res.detected) {
                tr.notchTimer = Math.max(0, tr.notchTimer - scanDt * 2.5);
              }
              tr.memoryTimer = 0;
              tr.lastSeenTime = simTime;
              tr.sampleAge = 0;
            }
          }
        }
      } else {
      // 1a. Scan enemy aircraft
      for (let j = 0; j < count; j++) {
        const tgt = aircraft[j];
        if (tgt.team === obs.team) continue;
        if (tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

        const res = evaluateRadarDetection(obs, tgt);

        let tr: RadarTrack | null = null;
        for (let t = 0; t < tracks.length; t++) {
          if (!tracks[t].isMissile && tracks[t].targetId === tgt.id) {
            tr = tracks[t];
            break;
          }
        }

        let trackMaintainedThroughNotch = false;
        if (!res.detected && res.notched && tr && tr.memoryTimer <= scanDt * 1.5) {
          tr.notchTimer += scanDt;
          if (tr.notchTimer < rCfg.notchBreakDuration) {
            trackMaintainedThroughNotch = true;
          }
        }

        if (res.detected || trackMaintainedThroughNotch) {
          if (!tr) {
            tr = {
              targetId: tgt.id,
              isMissile: false,
              x: tgt.pos.x,
              y: tgt.pos.y,
              z: tgt.pos.z,
              vx: tgt.vel.x,
              vy: tgt.vel.y,
              vz: tgt.vel.z,
              dist: res.dist,
              closingSpeed: res.closingSpeed,
              azRad: res.azRad,
              elRad: res.elRad,
              notchTimer: 0,
              memoryTimer: 0,
              lastSeenTime: simTime,
              sampleAge: 0,
            };
            tracks.push(tr);
          } else {
            tr.x = tgt.pos.x;
            tr.y = tgt.pos.y;
            tr.z = tgt.pos.z;
            tr.vx = tgt.vel.x;
            tr.vy = tgt.vel.y;
            tr.vz = tgt.vel.z;
            tr.dist = res.dist;
            tr.closingSpeed = res.closingSpeed;
            tr.azRad = res.azRad;
            tr.elRad = res.elRad;
            if (res.detected) {
              tr.notchTimer = Math.max(0, tr.notchTimer - scanDt * 2.5);
            }
            tr.memoryTimer = 0;
            tr.lastSeenTime = simTime;
            tr.sampleAge = 0;
          }
        }
      }

      // 1b. Scan enemy missiles when enabled (player setting or MISSILE_INTERCEPTOR AI)
      if (shouldScanMissiles) {
        for (let m = 0; m < missiles.length; m++) {
          const msl = missiles[m];
          if (!msl.active || msl.team === obs.team) continue;

          const res = evaluateMissileRadarDetection(obs, msl);
          if (!res.detected) continue;

          let tr: RadarTrack | null = null;
          for (let t = 0; t < tracks.length; t++) {
            if (tracks[t].isMissile && tracks[t].targetId === msl.id) {
              tr = tracks[t];
              break;
            }
          }
          if (!tr) {
            tracks.push({
              targetId: msl.id,
              isMissile: true,
              x: msl.pos.x,
              y: msl.pos.y,
              z: msl.pos.z,
              vx: msl.vel.x,
              vy: msl.vel.y,
              vz: msl.vel.z,
              dist: res.dist,
              closingSpeed: res.closingSpeed,
              azRad: res.azRad,
              elRad: res.elRad,
              notchTimer: 0,
              memoryTimer: 0,
              lastSeenTime: simTime,
              sampleAge: 0,
            });
          } else {
            tr.x = msl.pos.x;
            tr.y = msl.pos.y;
            tr.z = msl.pos.z;
            tr.vx = msl.vel.x;
            tr.vy = msl.vel.y;
            tr.vz = msl.vel.z;
            tr.dist = res.dist;
            tr.closingSpeed = res.closingSpeed;
            tr.azRad = res.azRad;
            tr.elRad = res.elRad;
            tr.notchTimer = 0;
            tr.memoryTimer = 0;
            tr.lastSeenTime = simTime;
            tr.sampleAge = 0;
          }
        }
      }
      }
    } else {
      // Between discrete mechanical radar sweeps: advance sampleAge on live tracks,
      // and advance memoryTimer only on tracks already coasting in memory.
      for (let t = tracks.length - 1; t >= 0; t--) {
        const tr = tracks[t];
        if (tr.memoryTimer > 0) {
          tr.memoryTimer += dt;
        } else {
          tr.sampleAge = (tr.sampleAge ?? 0) + dt;
          // Refresh ownship-relative angles/range to the held snapshot coordinates
          const dx = tr.x - obs.pos.x;
          const dy = tr.y - obs.pos.y;
          const dz = tr.z - obs.pos.z;
          tr.dist = Math.hypot(dx, dy, dz);
          tr.azRad = wrapAngle(Math.atan2(dx, -dz) - obs.heading);
          tr.elRad = Math.atan2(dy, Math.hypot(dx, dz)) - obs.pitch;
        }
      }
    }

    // Extrapolate memory tracks and prune expired or dead targets
    for (let t = tracks.length - 1; t >= 0; t--) {
      const tr = tracks[t];
      if (tr.isMissile) {
        const tgtMsl = missiles[tr.targetId];
        if (
          !shouldScanMissiles ||
          !tgtMsl ||
          !tgtMsl.active ||
          tr.memoryTimer > rCfg.missileTrackMemory
        ) {
          tracks.splice(t, 1);
          continue;
        }
      } else {
        const tgt = aircraft[tr.targetId];
        if (
          !tgt ||
          tgt.lifeState !== 'ALIVE' ||
          tgt.rtbState === 'REARMING' ||
          tr.memoryTimer > rCfg.trackMemory
        ) {
          tracks.splice(t, 1);
          continue;
        }
      }

      if (tr.memoryTimer > 0) {
        const extrapDt = scanDue ? scanDt : dt;
        tr.x += tr.vx * extrapDt;
        tr.y += tr.vy * extrapDt;
        tr.z += tr.vz * extrapDt;
        const dx = tr.x - obs.pos.x;
        const dy = tr.y - obs.pos.y;
        const dz = tr.z - obs.pos.z;
        tr.dist = Math.hypot(dx, dy, dz);
        tr.azRad = wrapAngle(Math.atan2(dx, -dz) - obs.heading);
        tr.elRad = Math.atan2(dy, Math.hypot(dx, dz)) - obs.pitch;
      }
    }

    // Keep tracks stably sorted by azimuth left-to-right so Q/E cycling feels intuitive
    tracks.sort((a, b) => a.azRad - b.azRad);

    // Maintain or auto-pick selectedTargetId (+ selectedTargetIsMissile)
    let hasSelected = false;
    for (let t = 0; t < tracks.length; t++) {
      if (
        tracks[t].targetId === obs.selectedTargetId &&
        tracks[t].isMissile === obs.selectedTargetIsMissile
      ) {
        hasSelected = true;
        break;
      }
    }
    if (!hasSelected) {
      if (isMech && radarMode === 'STT') {
        // STT target was lost/destroyed/pruned -> drop cleanly back to TWS_AUTO
        radarMode = 'TWS_AUTO';
        obs.radarMode = 'TWS_AUTO';
      }
      if (tracks.length > 0) {
        // Prefer closest aircraft track when auto-selecting; fallback to missile if only missiles tracked
        let bestIdx = 0;
        let bestScore = Infinity;
        for (let t = 0; t < tracks.length; t++) {
          const score = tracks[t].dist + (tracks[t].isMissile ? 200000 : 0);
          if (score < bestScore) {
            bestScore = score;
            bestIdx = t;
          }
        }
        obs.selectedTargetId = tracks[bestIdx].targetId;
        obs.selectedTargetIsMissile = tracks[bestIdx].isMissile;
      } else {
        obs.selectedTargetId = -1;
        obs.selectedTargetIsMissile = false;
      }
    }

    // Emit airborne radar RWR contacts (mark enemy's locked/selected target with isRadarLock = true)
    for (let t = 0; t < tracks.length; t++) {
      const tr = tracks[t];
      if (tr.isMissile || tr.memoryTimer > 0) continue;
      const tgt = aircraft[tr.targetId];
      if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

      const bearingToObs = wrapAngle(
        Math.atan2(obs.pos.x - tgt.pos.x, -(obs.pos.z - tgt.pos.z)) - tgt.heading
      );
      const isRadarLock = !obs.selectedTargetIsMissile && obs.selectedTargetId === tgt.id;
      const isSttLock = isRadarLock && isMech && radarMode === 'STT';
      tgt.rwrContacts.push({
        sourceId: obs.id,
        type: 'SEARCH',
        bearingRad: bearingToObs,
        dist: tr.dist,
        signalStrength: clamp(1 - tr.dist / rCfg.maxRange, 0.15, 1),
        isRadarLock,
        isSttLock: isSttLock || undefined,
      });
    }
  }

  // 2. Active Missile & Pure-DL SAM RWR Threats (passive IR IRS-1M does NOT trigger RWR, only close-range MAW)
  const mawWarningIds = new Set<number>();
  for (let m = 0; m < missiles.length; m++) {
    const msl = missiles[m];
    if (!msl.active || msl.targetIsMissile || msl.targetId < 0) continue;

    if (msl.kind === 'IRS1M') {
      if (msl.guidance !== 'IR_LOCK') continue;
      const tgt = aircraft[msl.targetId];
      if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;
      const dx = msl.pos.x - tgt.pos.x;
      const dy = msl.pos.y - tgt.pos.y;
      const dz = msl.pos.z - tgt.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (msl.motorBurning && dist <= irs1mCfg.mawWarningRange) {
        mawWarningIds.add(tgt.id);
      }
      continue;
    }

    if (msl.kind === 'SAM' ? msl.guidance !== 'DATALINK' : msl.guidance !== 'ACTIVE') continue;

    const tgt = aircraft[msl.targetId];
    if (!tgt || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') continue;

    const dx = msl.pos.x - tgt.pos.x;
    const dy = msl.pos.y - tgt.pos.y;
    const dz = msl.pos.z - tgt.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    const bearingRad = wrapAngle(Math.atan2(dx, -dz) - tgt.heading);

    const threatType = msl.kind === 'SAM' ? 'SAM' : 'MSL';
    if (threatType === 'SAM') tgt.hasSamWarning = true;
    else tgt.hasMissileWarning = true;

    tgt.rwrContacts.push({
      sourceId: 1000 + msl.id,
      type: threatType,
      bearingRad,
      dist,
      signalStrength: clamp(1 - dist / 18000, 0.35, 1),
    });
  }

  // 3. Auto-Countermeasures: simultaneously dispense 1 Chaff + 1 Flare when under MSL/SAM/MAW threat
  for (let i = 0; i < count; i++) {
    const ac = aircraft[i];
    if (ac.lifeState !== 'ALIVE' || ac.rtbState === 'REARMING') continue;
    const hasThreat = ac.hasMissileWarning || ac.hasSamWarning || mawWarningIds.has(ac.id);
    if (hasThreat && (ac.chaffLeft > 0 || ac.flaresLeft > 0) && ac.chaffCooldown <= 0) {
      const fireChaff = ac.chaffLeft > 0;
      const fireFlare = ac.flaresLeft > 0;
      if (fireChaff) ac.chaffLeft -= 1;
      if (fireFlare) ac.flaresLeft -= 1;
      ac.chaffCooldown = getAircraftConfigById(ac.aircraftType).chaffBurstInterval;
      ac.chaffActiveTimer = 1.65;
      spawnChaff(ac, fireChaff, fireFlare);
    }
  }
}

/**
 * Helper to look up a live (non-memory) TWS track for datalink guidance.
 */
export function getLiveTrack(
  shooter: Aircraft,
  targetId: number,
  isMissile = false
): RadarTrack | null {
  if (shooter.lifeState !== 'ALIVE' || shooter.rtbState === 'REARMING') return null;
  for (let i = 0; i < shooter.tracks.length; i++) {
    const tr = shooter.tracks[i];
    if (tr.targetId === targetId && tr.isMissile === isMissile && tr.memoryTimer === 0) {
      return tr;
    }
  }
  return null;
}

/**
 * Cycle selected target previous (-1, Q) or next (+1, E).
 */
export function cycleRadarTarget(ac: Aircraft, dir: -1 | 1): void {
  const n = ac.tracks.length;
  if (n === 0) {
    ac.selectedTargetId = -1;
    ac.selectedTargetIsMissile = false;
    return;
  }
  let idx = -1;
  for (let i = 0; i < n; i++) {
    if (
      ac.tracks[i].targetId === ac.selectedTargetId &&
      ac.tracks[i].isMissile === ac.selectedTargetIsMissile
    ) {
      idx = i;
      break;
    }
  }
  const nextIdx = idx === -1 ? 0 : (idx + dir + n) % n;
  const changed =
    ac.tracks[nextIdx].targetId !== ac.selectedTargetId ||
    ac.tracks[nextIdx].isMissile !== ac.selectedTargetIsMissile;
  ac.selectedTargetId = ac.tracks[nextIdx].targetId;
  ac.selectedTargetIsMissile = ac.tracks[nextIdx].isMissile;
  if (changed && ac.radarMode === 'STT') {
    ac.radarMode = 'TWS_AUTO';
  }
}
