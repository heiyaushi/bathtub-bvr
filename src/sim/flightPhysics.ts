import { DEATH_CAM_DURATION, GRAVITY, SCORE_RTB_REARM } from '../core/constants';
import {
  anglesFromVector,
  clamp,
  copyVec3,
  forwardFromAngles,
  getTerrainHeight,
  lerp,
  lerpAngle,
  vec3,
  wrapAngle,
} from '../core/math';
import type { Aircraft, Airfield, AirfieldKind } from '../core/types';
import {
  getActiveArm1dConfig,
  getAircraftConfigById,
  getActiveMapModule,
  getActiveIrs1mConfig,
} from '../mods/registry';
import type { AircraftConfig } from '../mods/types';
import { airDensity, machToTas, SEA_LEVEL_RHO, tasToIasKmh, tasToMach } from './atmosphere';

// Scratch vectors to avoid per-tick GC allocations
const _fwd = vec3();

export interface FlightCallbacks {
  onTerrainCrash: (ac: Aircraft) => void;
  onWreckGroundHit: (ac: Aircraft) => void;
  onRearmComplete: (ac: Aircraft) => void;
  onAirfieldStopped?: (ac: Aircraft) => void;
}

/**
 * Smooth transonic drag coefficient curve for jet fighter.
 */
function jetCd0(mach: number, jet: AircraftConfig): number {
  if (mach < 0.85) return jet.cd0Subsonic;
  if (mach < 1.15) {
    const t = (mach - 0.85) / 0.3;
    const bell = Math.sin(t * Math.PI * 0.5);
    return jet.cd0Subsonic + jet.cd0TransonicPeak * bell;
  }
  if (mach < 1.65) {
    const t = (mach - 1.15) / 0.5;
    return lerp(jet.cd0Subsonic + jet.cd0TransonicPeak, jet.cd0Supersonic, t);
  }
  return jet.cd0Supersonic;
}

/**
 * Check if (x, z) is on a friendly runway deck.
 */
export function isOnRunway(x: number, z: number, airfield: Airfield): boolean {
  const mapCfg = getActiveMapModule().config;
  const dx = Math.abs(x - airfield.center.x);
  const dz = Math.abs(z - airfield.center.z);
  return dx <= mapCfg.runwayWidth * 0.75 && dz <= mapCfg.runwayLength * 0.55;
}

/**
 * Engage RTB autopilot for an aircraft (defaults to Forward Airfield per hold-J rule).
 */
export function engageRTB(ac: Aircraft, airfieldKind: AirfieldKind = 'FORWARD'): void {
  if (ac.lifeState !== 'ALIVE') return;
  if (ac.rtbState !== 'NONE') return;
  ac.rtbState = 'EN_ROUTE';
  ac.rtbAirfield = airfieldKind;
  ac.rtbTimer = 0;
  ac.rtbProgress = 0;
}

/**
 * Toggle RTB target between Forward Airfield (unprotected, half distance) and Main Airfield (SAM protected).
 */
export function toggleRTBAirfield(ac: Aircraft): AirfieldKind | null {
  if (ac.rtbState !== 'EN_ROUTE' && ac.rtbState !== 'APPROACH') return null;
  ac.rtbAirfield = ac.rtbAirfield === 'FORWARD' ? 'MAIN' : 'FORWARD';
  ac.rtbState = 'EN_ROUTE';
  ac.rtbProgress = 0;
  return ac.rtbAirfield;
}

export function cancelRTB(ac: Aircraft): void {
  if (ac.rtbState === 'EN_ROUTE' || ac.rtbState === 'APPROACH') {
    ac.rtbState = 'NONE';
    ac.rtbProgress = 0;
  }
}

/**
 * Step a single aircraft's flight dynamics, modular damage penalties, RTB landing, or death wreck tumble.
 */
export function stepAircraftFlight(
  ac: Aircraft,
  airfield: Airfield,
  dt: number,
  callbacks: FlightCallbacks,
  friendlyAirfields?: readonly Airfield[]
): void {
  // Save previous state for render interpolation
  copyVec3(ac.prevPos, ac.pos);
  ac.prevHeading = ac.heading;
  ac.prevPitch = ac.pitch;
  ac.prevRoll = ac.roll;

  // Cooldowns
  if (ac.fireCooldown > 0) ac.fireCooldown = Math.max(0, ac.fireCooldown - dt);
  if (ac.chaffCooldown > 0) ac.chaffCooldown = Math.max(0, ac.chaffCooldown - dt);
  if (ac.chaffActiveTimer > 0) ac.chaffActiveTimer = Math.max(0, ac.chaffActiveTimer - dt);

  if (ac.lifeState === 'DEAD') return;

  if (ac.lifeState === 'DYING') {
    stepDyingWreck(ac, dt, callbacks);
    return;
  }

  // Handle RTB Rearming (stopped on runway, waiting 10s to respawn at 1000m Mach 1.0)
  if (ac.rtbState === 'REARMING') {
    ac.speed = 0;
    ac.vel.x = 0;
    ac.vel.y = 0;
    ac.vel.z = 0;
    ac.mach = 0;
    ac.ias = 0;
    ac.currentG = 1;
    ac.rtbTimer -= dt;
    if (ac.rtbTimer <= 0) {
      respawnAtAirfield(ac, airfield);
      callbacks.onRearmComplete(ac);
    }
    return;
  }

  // Handle RTB Runway Rollout (vulnerable until speed reaches 0!)
  if (ac.rtbState === 'ROLLOUT') {
    stepRunwayRollout(ac, airfield, dt, callbacks);
    return;
  }

  // Handle RTB Hardcoded Smooth Landing Glidepath
  if (ac.rtbState === 'APPROACH') {
    stepLandingApproach(ac, airfield, dt);
    return;
  }

  const jet = getAircraftConfigById(ac.aircraftType);
  const mapCfg = getActiveMapModule().config;
  const armCfg = getActiveArm1dConfig();
  const irs1mCfg = getActiveIrs1mConfig();

  // Handle RTB En-Route navigation toward friendly airfield
  // Keeps full cruise speed until within rtbApproachDist, then starts decelerating & landing!
  if (ac.rtbState === 'EN_ROUTE') {
    const entryZ = airfield.center.z + airfield.approachDirZ * 5400;
    const dx = airfield.center.x - ac.pos.x;
    const distToField = Math.hypot(airfield.center.x - ac.pos.x, airfield.center.z - ac.pos.z);

    if (distToField <= jet.rtbApproachDist) {
      ac.rtbState = 'APPROACH';
      ac.rtbProgress = 0;
      copyVec3(ac.rtbStartPos, ac.pos);
      return;
    }

    // Descend smoothly toward ~900m approach altitude as we close in, without cutting speed before approach
    const targetCruiseAlt = clamp((distToField - jet.rtbApproachDist) * 0.12 + 750, 750, 4200);
    const dy = targetCruiseAlt - ac.pos.y;
    const dz = entryZ - ac.pos.z;

    const desired = anglesFromVector(dx, dy, dz);
    ac.targetHeading = desired.heading;
    ac.targetPitch = clamp(desired.pitch, -0.45, 0.35);
    // Avoid cooking a damaged engine with WEP during RTB; healthy jets fly full WEP until approach!
    ac.throttle = ac.engineHp < 100 ? (ac.engineHp < 20 && ac.speed > 165 ? 0.0 : 0.85) : 1.0;
  }

  // Damaged engine thermal wear
  if (ac.engineHp > 0 && ac.engineHp < 100 && ac.throttle > jet.engineOffThreshold) {
    const drainMult = ac.throttle >= jet.engineWepThreshold ? jet.engineDmgWepMultiplier : 1.0;
    ac.engineHp = Math.max(0, ac.engineHp - jet.engineDmgDrainPerSec * drainMult * dt);
  }

  // Standard Aerodynamic Flight Model with Modular Damage
  const airframeRatio = clamp(ac.airframeHp / 100, 0, 1);
  const engineRatio = clamp(ac.engineHp / 100, 0, 1);

  const dragDamageMult = 1 + (1 - airframeRatio) * 1.25;
  const liftTurnMult = 0.52 + 0.48 * airframeRatio;
  const thrustDamageMult = engineRatio > 0.01 ? 0.22 + 0.78 * engineRatio : 0;

  const alt = Math.max(0, ac.pos.y);
  const rho = airDensity(alt);
  const speed = Math.max(jet.minSpeed, ac.speed);
  const mach = tasToMach(speed, alt);
  const q = 0.5 * rho * speed * speed; // Dynamic pressure (Pa)
  const mass =
    jet.massEmpty +
    ac.missilesLeft * armCfg.massInit +
    ac.irs1mLeft * irs1mCfg.massInit;
  const weight = mass * GRAVITY;

  // Soft map boundary push-back so nobody flies to infinity
  // Note: heading=0 points along -Z (forwardFromAngles: x=sin(h), z=-cos(h)),
  // so heading toward origin (-pos.x, -pos.z) is atan2(-pos.x, +pos.z).
  if (
    Math.abs(ac.pos.x) > mapCfg.mapHalfSize - 4000 ||
    Math.abs(ac.pos.z) > mapCfg.mapHalfSize - 4000
  ) {
    const toCenter = Math.atan2(-ac.pos.x, ac.pos.z);
    ac.targetHeading = lerpAngle(ac.targetHeading, toCenter, clamp(dt * 1.5, 0, 1));
  }

  // Ceiling soft pitch-down
  if (alt > jet.maxAlt && ac.targetPitch > 0) {
    ac.targetPitch = Math.max(-0.2, ac.targetPitch - dt * 0.6);
  }

  const maxLiftForce = q * jet.wingArea * jet.clMax * liftTurnMult;
  const aeroMaxG = clamp(maxLiftForce / weight, 0.05, jet.maxGStructural);

  // Steering toward targetHeading & targetPitch
  const headingErr = wrapAngle(ac.targetHeading - ac.heading);
  const pitchErr = clamp(ac.targetPitch, -1.32, 1.32) - ac.pitch;

  // Control authority drops smoothly as speed approaches stall (no turning on a dime at 150 IAS!)
  const requiredLevelG = Math.max(0.15, Math.cos(ac.pitch));
  const stallDeficit = Math.max(0, requiredLevelG - aeroMaxG);
  const isStalling = stallDeficit > 0.01;

  // Horizontal turn requires lifting spare G beyond 1G gravity compensation: sqrt(n_max^2 - cos^2(pitch))
  const turnMult = jet.turnRateMult ?? 1.0;
  const spareTurnG = aeroMaxG > requiredLevelG
    ? Math.sqrt(Math.max(0, aeroMaxG * aeroMaxG - requiredLevelG * requiredLevelG))
    : 0;
  const maxYawRate = ((spareTurnG * GRAVITY) / Math.max(30, speed)) * turnMult;
  const maxPitchRate = ((Math.max(0.12, aeroMaxG * 0.85) * GRAVITY) / Math.max(30, speed)) * turnMult;

  const desiredYawRate = clamp(headingErr * 2.6 * turnMult, -maxYawRate, maxYawRate);
  let desiredPitchRate = clamp(pitchErr * 2.4 * turnMult, -maxPitchRate, maxPitchRate);

  // Real aerodynamic stall: by Newton's 2nd law d(gamma)/dt = (L - W*cos(gamma)) / (m*v).
  // While L_max < W*cos(pitch), upward flight-path pitch rate is physically impossible (<= 0),
  // and gravity pulls the nose & flight path decisively downward into a stall drop!
  if (isStalling) {
    if (desiredPitchRate > 0) desiredPitchRate = 0;
    const stallDropRate = (stallDeficit * GRAVITY) / Math.max(32, speed);
    desiredPitchRate -= stallDropRate * 1.5;
  }

  // Smoothly apply heading & pitch
  ac.heading = wrapAngle(ac.heading + desiredYawRate * dt);
  ac.pitch = clamp(ac.pitch + desiredPitchRate * dt, -1.42, 1.35);

  // Align airframe roll with the lateral/normal G-load vector (lift direction in wing plane).
  // In YXZ order (R_y(-hdg) * R_x(pitch) * R_z(roll)), positive roll tilts local up toward local left.
  const stallBuffet = isStalling ? Math.sin(ac.pos.y * 0.15 + ac.id) * 0.25 * stallDeficit : 0;
  const liftPitchRate = isStalling ? 0 : desiredPitchRate;
  const loadRight = speed * desiredYawRate * Math.cos(ac.pitch);
  const loadUp = speed * liftPitchRate + GRAVITY * Math.cos(ac.pitch);
  const loadMag = Math.hypot(loadRight, loadUp);
  const targetRoll = loadMag > 0.5
    ? wrapAngle(Math.atan2(-loadRight, loadUp) + stallBuffet)
    : ac.roll;
  const rollRateRad = (jet.rollRateDeg * Math.PI) / 180;
  const rollErr = wrapAngle(targetRoll - ac.roll);
  // Hold bank angle for 0.75s before rolling back toward wings-level at 2/3 speed (60°/s)
  const isLeveling = Math.abs(targetRoll) < Math.abs(ac.roll) && rollErr * ac.roll < 0;
  if (isLeveling) {
    const hold = ac.rollLevelHoldTimer ?? 0;
    if (hold > 0) {
      const nextHold = hold - dt;
      ac.rollLevelHoldTimer = nextHold > 1e-6 ? nextHold : 0;
    } else {
      const maxRollStep = ((rollRateRad * 2) / 3) * liftTurnMult * dt;
      ac.roll = wrapAngle(ac.roll + clamp(rollErr, -maxRollStep, maxRollStep));
    }
  } else {
    ac.rollLevelHoldTimer = 0.75;
    const maxRollStep = rollRateRad * liftTurnMult * dt;
    ac.roll = wrapAngle(ac.roll + clamp(rollErr, -maxRollStep, maxRollStep));
  }

  // Total G-load magnitude from the exact specific-force vector (capped at actual aeroMaxG!)
  const commandedG = loadMag / GRAVITY;
  const actualG = Math.min(commandedG, aeroMaxG);
  ac.currentG = lerp(ac.currentG, actualG, clamp(dt * 10, 0, 1));

  // Forces along flight path: Thrust - Drag - Gravity*sin(pitch)
  const densityFactor = Math.pow(rho / SEA_LEVEL_RHO, 0.72);
  const ramRecovery = 1 + 0.35 * clamp(mach, 0, 2.25);
  const thrust = jet.maxThrustSL * densityFactor * ramRecovery * ac.throttle * thrustDamageMult;

  const cd0 = jetCd0(mach, jet);
  // Real lift coefficient CL (capped near CL_max + separated post-stall drag if stalling)
  const rawCl = (weight * Math.max(0.25, ac.currentG)) / Math.max(400, q * jet.wingArea);
  const cl = Math.min(rawCl, jet.clMax * 1.15);
  const cdi = jet.inducedK * cl * cl;
  const stallExtraCd = isStalling ? 0.22 * stallDeficit : 0;
  // Airbrake / windmilling drag when throttle < 0.25
  const airbrakeCd = ac.throttle < 0.25 ? (0.25 - ac.throttle) * 0.14 : 0;
  const totalDrag = q * jet.wingArea * (cd0 + cdi + stallExtraCd + airbrakeCd) * dragDamageMult;

  const accel = (thrust - totalDrag) / mass - GRAVITY * Math.sin(ac.pitch);
  ac.speed = clamp(speed + accel * dt, jet.minSpeed, jet.maxSpeed);

  // Update velocity & position
  forwardFromAngles(ac.heading, ac.pitch, _fwd);
  ac.vel.x = _fwd.x * ac.speed;
  ac.vel.y = _fwd.y * ac.speed;
  ac.vel.z = _fwd.z * ac.speed;

  ac.pos.x += ac.vel.x * dt;
  ac.pos.y += ac.vel.y * dt;
  ac.pos.z += ac.vel.z * dt;

  ac.mach = tasToMach(ac.speed, ac.pos.y);
  ac.ias = tasToIasKmh(ac.speed, ac.pos.y);

  // Terrain impact check (destroyed if touching ground outside any friendly runway)
  const groundH = getTerrainHeight(ac.pos.x, ac.pos.z);
  if (ac.pos.y <= groundH + 3.0) {
    const runways = friendlyAirfields ?? [airfield];
    let landedField: Airfield | null = null;
    if (ac.speed < 140 && Math.abs(ac.pitch) < 0.25) {
      for (let i = 0; i < runways.length; i++) {
        if (isOnRunway(ac.pos.x, ac.pos.z, runways[i])) {
          landedField = runways[i];
          break;
        }
      }
    }
    if (landedField) {
      // Emergency belly/manual landing on runway transitions to rollout!
      ac.pos.y = 2.5;
      ac.pitch = 0;
      ac.roll = 0;
      ac.rtbAirfield = landedField.kind;
      ac.rtbState = 'ROLLOUT';
    } else {
      ac.pos.y = groundH + 2.0;
      callbacks.onTerrainCrash(ac);
    }
  }
}

/**
 * Hardcoded smooth landing glidepath once aircraft is within RTB_APPROACH_DIST of its airfield.
 */
function stepLandingApproach(ac: Aircraft, airfield: Airfield, dt: number): void {
  const rwLen = getActiveMapModule().config.runwayLength;
  const rwFwdX = Math.sin(airfield.runwayHeading);
  const rwFwdZ = -Math.cos(airfield.runwayHeading);
  const touchdownX = airfield.center.x - rwFwdX * (rwLen * 0.35);
  const touchdownZ = airfield.center.z - rwFwdZ * (rwLen * 0.35);
  const start = ac.rtbStartPos;
  const totalDist = Math.max(
    1500,
    Math.hypot(touchdownX - start.x, touchdownZ - start.z, start.y)
  );

  // Smooth deceleration ONLY inside the final 6 km approach (from current speed down to 95 m/s at touchdown)
  const entrySpeed = clamp(ac.speed, 140, 420);
  const approachSpeed = lerp(entrySpeed, 95, Math.pow(ac.rtbProgress, 0.8));
  ac.rtbProgress = clamp(ac.rtbProgress + (approachSpeed * dt) / totalDist, 0, 1);

  const t = ac.rtbProgress;
  // Align smoothly onto the rotated runway approach axis before touchdown
  const lineUpDist = 1400 * (1 - t);
  const targetX = touchdownX - rwFwdX * lineUpDist;
  const targetZ = touchdownZ - rwFwdZ * lineUpDist;
  const nextX = lerp(start.x, targetX, t);
  const nextZ = lerp(start.z, targetZ, t);
  // Gentle glideslope flare near touchdown
  const altCurve = Math.pow(1 - t, 1.35);
  const nextY = Math.max(2.5, start.y * altCurve + 2.5);

  const vx = (nextX - ac.pos.x) / dt;
  const vy = (nextY - ac.pos.y) / dt;
  const vz = (nextZ - ac.pos.z) / dt;

  ac.pos.x = nextX;
  ac.pos.y = nextY;
  ac.pos.z = nextZ;
  ac.vel.x = vx;
  ac.vel.y = vy;
  ac.vel.z = vz;
  ac.speed = Math.hypot(vx, vy, vz);
  ac.mach = tasToMach(ac.speed, ac.pos.y);
  ac.ias = tasToIasKmh(ac.speed, ac.pos.y);

  const ang = anglesFromVector(vx, vy, vz);
  ac.heading = lerpAngle(ac.heading, ang.heading, clamp(dt * 4, 0, 1));
  ac.pitch = lerp(ac.pitch, clamp(ang.pitch, -0.28, 0.1), clamp(dt * 4, 0, 1));
  ac.roll = lerpAngle(ac.roll, 0, clamp(dt * 4, 0, 1));
  ac.targetHeading = ac.heading;
  ac.targetPitch = ac.pitch;
  ac.throttle = 0.25;
  ac.currentG = 1.0;

  if (ac.rtbProgress >= 1.0) {
    ac.rtbState = 'ROLLOUT';
    ac.pos.y = 2.5;
    ac.pitch = 0;
    ac.roll = 0;
    ac.heading = airfield.runwayHeading;
    ac.speed = Math.min(ac.speed, 100);
  }
}

/**
 * Runway deceleration rollout. Aircraft remains ALIVE and vulnerable until speed reaches 0!
 */
function stepRunwayRollout(
  ac: Aircraft,
  airfield: Airfield,
  dt: number,
  callbacks?: FlightCallbacks
): void {
  const decel = 13.5; // m/s^2 wheel brakes + drag chute (~7.5s from 100 m/s to 0)
  ac.speed = Math.max(0, ac.speed - decel * dt);
  ac.heading = airfield.runwayHeading;
  ac.pitch = 0;
  ac.roll = 0;
  ac.throttle = 0;
  ac.currentG = 1.0;

  forwardFromAngles(ac.heading, 0, _fwd);
  ac.vel.x = _fwd.x * ac.speed;
  ac.vel.y = 0;
  ac.vel.z = _fwd.z * ac.speed;

  // Move along rotated runway heading and gently snap cross-track drift back onto centerline
  ac.pos.x += ac.vel.x * dt;
  ac.pos.z += ac.vel.z * dt;
  const rightX = Math.cos(ac.heading);
  const rightZ = Math.sin(ac.heading);
  const relX = ac.pos.x - airfield.center.x;
  const relZ = ac.pos.z - airfield.center.z;
  const crossTrack = relX * rightX + relZ * rightZ;
  const corr = crossTrack * clamp(dt * 3, 0, 1);
  ac.pos.x -= rightX * corr;
  ac.pos.z -= rightZ * corr;
  ac.pos.y = 2.5;
  ac.mach = tasToMach(ac.speed, 0);
  ac.ias = tasToIasKmh(ac.speed, 0);

  if (ac.speed <= 0.1) {
    ac.speed = 0;
    ac.vel.x = 0;
    ac.vel.y = 0;
    ac.vel.z = 0;
    ac.rtbState = 'REARMING';
    ac.rtbTimer = getAircraftConfigById(ac.aircraftType).rtbRearmDuration;
    callbacks?.onAirfieldStopped?.(ac);
  }
}

/**
 * Respawn fully repaired & rearmed at respawn altitude above friendly runway.
 */
export function respawnAtAirfield(ac: Aircraft, airfield: Airfield): void {
  const jet = getAircraftConfigById(ac.aircraftType);
  const headingToBattle = ac.team === 0 ? 0 : Math.PI; // Blue faces -Z (0), Red faces +Z (PI)
  const respawnTas = machToTas(jet.rtbRespawnMach, jet.rtbRespawnAlt);

  ac.pos.x = airfield.center.x + (Math.random() - 0.5) * 180;
  ac.pos.y = jet.rtbRespawnAlt;
  ac.pos.z = airfield.center.z;
  copyVec3(ac.prevPos, ac.pos);

  ac.heading = headingToBattle;
  ac.pitch = 0.08;
  ac.roll = 0;
  ac.prevHeading = ac.heading;
  ac.prevPitch = ac.pitch;
  ac.prevRoll = 0;
  ac.rollLevelHoldTimer = 0;
  ac.targetHeading = headingToBattle;
  ac.targetPitch = 0.15;
  ac.throttle = 1.0;

  ac.speed = respawnTas;
  forwardFromAngles(ac.heading, ac.pitch, _fwd);
  ac.vel.x = _fwd.x * respawnTas;
  ac.vel.y = _fwd.y * respawnTas;
  ac.vel.z = _fwd.z * respawnTas;
  ac.mach = jet.rtbRespawnMach;
  ac.ias = tasToIasKmh(respawnTas, jet.rtbRespawnAlt);

  if (!ac.isPlayer && ac.strategy === 'MAX' && !ac.loadoutLocked) {
    const useIrLoadout = Math.random() < 0.5;
    ac.maxArm1d = useIrLoadout ? Math.max(0, jet.missileCapacity - 2) : jet.missileCapacity;
    ac.maxIrs1m = useIrLoadout ? 2 : 0;
  }
  ac.missilesLeft = ac.maxArm1d;
  ac.irs1mLeft = ac.maxIrs1m;
  ac.chaffLeft = jet.chaffCapacity;
  ac.flaresLeft = jet.flareCapacity;
  ac.radarScanAzRad = 0;
  ac.radarScanElRad = 0;
  ac.radarUpdateTimer = jet.radar.updateInterval ?? 0;
  ac.radarMode = jet.radar.type === 'MECHANICAL' && !ac.isPlayer ? 'TWS_AUTO' : 'MANUAL';
  ac.aiFiredTargets.clear();
  ac.aiPhase = 'CLIMB_BVR';
  ac.aiNotchCommitTimer = 0;
  ac.airframeHp = 100;
  ac.engineHp = 100;
  ac.damagedBySet.clear();
  ac.lastDamagedBy = -1;
  ac.rtbState = 'NONE';
  ac.rtbTimer = 0;
  ac.rtbProgress = 0;
  ac.rearms += 1;
  ac.score += SCORE_RTB_REARM;
}

/**
 * Ballistic tumbling wreck simulation for ~4 seconds after destruction.
 */
function stepDyingWreck(ac: Aircraft, dt: number, callbacks: FlightCallbacks): void {
  ac.deathTimer += dt;
  const alt = Math.max(0, ac.pos.y);
  const rho = airDensity(alt);
  const speed = Math.hypot(ac.vel.x, ac.vel.y, ac.vel.z);

  // High tumbling aerodynamic drag + gravity
  const dragDecel = (0.000085 * rho * speed * speed);
  if (speed > 1) {
    const scale = Math.max(0, 1 - (dragDecel * dt) / speed);
    ac.vel.x *= scale;
    ac.vel.y *= scale;
    ac.vel.z *= scale;
  }
  ac.vel.y -= GRAVITY * dt;

  ac.pos.x += ac.vel.x * dt;
  ac.pos.y += ac.vel.y * dt;
  ac.pos.z += ac.vel.z * dt;
  ac.speed = Math.hypot(ac.vel.x, ac.vel.y, ac.vel.z);

  // Dramatic wreck tumble
  ac.heading = wrapAngle(ac.heading + ac.wreckSpin.y * dt);
  ac.pitch = wrapAngle(ac.pitch + ac.wreckSpin.x * dt);
  ac.roll = wrapAngle(ac.roll + ac.wreckSpin.z * dt);

  const groundH = getTerrainHeight(ac.pos.x, ac.pos.z);
  if (ac.pos.y <= groundH + 2.0) {
    ac.pos.y = groundH + 2.0;
    ac.vel.x *= 0.2;
    ac.vel.y = 0;
    ac.vel.z *= 0.2;
    if (ac.deathTimer < DEATH_CAM_DURATION - 0.8) {
      callbacks.onWreckGroundHit(ac);
      ac.deathTimer = Math.max(ac.deathTimer, DEATH_CAM_DURATION - 1.0);
    }
  }

  if (ac.deathTimer >= DEATH_CAM_DURATION) {
    ac.lifeState = 'DEAD';
  }
}
