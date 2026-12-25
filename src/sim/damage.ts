import {
  SCORE_ASSIST,
  SCORE_EVADE_MISSILE,
  SCORE_KILL,
  SCORE_MISSILE_INTERCEPT,
  SCORE_SEVERE_HIT,
} from '../core/constants';
import type { Aircraft, ExplosionEvent, KillFeedEntry, Missile, Team, Vec3 } from '../core/types';
import { getActiveArm1dConfig } from '../mods/registry';

export interface DamageContext {
  aircraft: Aircraft[];
  explosions: ExplosionEvent[];
  killFeed: KillFeedEntry[];
  simTime: number;
  teamNames?: readonly [string, string];
  onExplosionSound?: (pos: Vec3, isKill: boolean, scale?: number) => void;
  onPlayerHit?: (airframeDmg: number, engineDmg: number) => void;
  onAircraftDamaged?: (
    victim: Aircraft,
    shooterId: number,
    weaponName: string,
    airframeDmg: number,
    engineDmg: number,
    killed: boolean,
    pos: Vec3
  ) => void;
  onAircraftHit?: (
    shooter: Aircraft,
    victim: Aircraft,
    weaponName: string,
    airframeDmg: number,
    engineDmg: number,
    points: number
  ) => void;
  onAircraftKilled?: (killer: Aircraft | null, victim: Aircraft, weaponName: string) => void;
  onMissileIntercepted?: (shooter: Aircraft, victimTeam: Team) => void;
  onMissileEnded?: (
    msl: Missile,
    pos: Vec3,
    exploded: boolean,
    scale: number,
    isKill: boolean
  ) => void;
}

export interface BlastResult {
  airframeDmg: number;
  engineDmg: number;
  killed: boolean;
}

/**
 * Compute modular damage from proximity detonation distance (meters).
 * Close detonations (<= 5m) are almost always lethal; glancing proxy hits (10-20m)
 * damage airframe/engine with realistic falloff.
 */
export function computeBlastDamage(
  distMeters: number,
  maxRadius = getActiveArm1dConfig().blastMaxDist,
  rng: () => number = Math.random
): { airframeDmg: number; engineDmg: number } {
  if (distMeters >= maxRadius) return { airframeDmg: 0, engineDmg: 0 };

  const dmgMult = getActiveArm1dConfig().damageMultiplier;

  if (distMeters <= 5.0) {
    return {
      airframeDmg: (105 + rng() * 35) * dmgMult,
      engineDmg: (90 + rng() * 35) * dmgMult,
    };
  }

  const norm = Math.max(0, 1 - (distMeters - 4.5) / (maxRadius - 4.5));
  const base = 115 * dmgMult * Math.pow(norm, 1.35);

  // Randomize shrapnel split between airframe and engine
  const afFactor = 0.65 + rng() * 0.45;
  const engFactor = 0.45 + rng() * 0.55;
  return {
    airframeDmg: base * afFactor,
    engineDmg: base * engFactor,
  };
}

export function spawnExplosion(
  ctx: DamageContext,
  pos: Vec3,
  scale: number,
  isKill: boolean
): void {
  ctx.explosions.push({
    pos: { x: pos.x, y: pos.y, z: pos.z },
    scale,
    isKill,
    age: 0,
    maxAge: isKill ? 1.8 : 0.9,
  });
  ctx.onExplosionSound?.(pos, isKill, scale);
}

/**
 * Apply proximity warhead blast damage to an aircraft.
 */
export function applyBlastDamage(
  ctx: DamageContext,
  victim: Aircraft,
  shooterId: number,
  weaponName: string,
  detonationDist: number,
  detonationPos: Vec3
): BlastResult {
  if (victim.lifeState !== 'ALIVE' || victim.rtbState === 'REARMING') {
    return { airframeDmg: 0, engineDmg: 0, killed: false };
  }

  const { airframeDmg, engineDmg } = computeBlastDamage(detonationDist);
  if (airframeDmg <= 0 && engineDmg <= 0) {
    return { airframeDmg: 0, engineDmg: 0, killed: false };
  }

  victim.airframeHp = Math.max(0, victim.airframeHp - airframeDmg);
  victim.engineHp = Math.max(0, victim.engineHp - engineDmg);

  let hitShooter: Aircraft | null = null;
  let hitPoints = 0;
  if (shooterId >= 0 && shooterId < ctx.aircraft.length && shooterId !== victim.id) {
    const shooter = ctx.aircraft[shooterId];
    if (shooter.team !== victim.team) {
      hitShooter = shooter;
      victim.lastDamagedBy = shooterId;
      victim.damagedBySet.add(shooterId);
      shooter.damageDealt += Math.round(airframeDmg + engineDmg);
      if (airframeDmg >= 25 || engineDmg >= 30) {
        shooter.score += SCORE_SEVERE_HIT;
        hitPoints = SCORE_SEVERE_HIT;
      }
    }
  }

  if (victim.isPlayer) {
    ctx.onPlayerHit?.(airframeDmg, engineDmg);
  }

  if (victim.airframeHp <= 0) {
    destroyAircraft(ctx, victim, shooterId, weaponName, detonationPos, airframeDmg, engineDmg);
    return { airframeDmg, engineDmg, killed: true };
  } else {
    spawnExplosion(ctx, detonationPos, 28, false);
    ctx.onAircraftDamaged?.(victim, shooterId, weaponName, airframeDmg, engineDmg, false, detonationPos);
    if (hitShooter) {
      ctx.onAircraftHit?.(hitShooter, victim, weaponName, airframeDmg, engineDmg, hitPoints);
    }
    return { airframeDmg, engineDmg, killed: false };
  }
}

/**
 * Transition an aircraft into the ballistic tumbling DYING state, attribute kill & assists, and push killfeed.
 */
export function destroyAircraft(
  ctx: DamageContext,
  victim: Aircraft,
  killerId: number,
  weaponName: string,
  explosionPos?: Vec3,
  airframeDmg = 100,
  engineDmg = 100
): void {
  if (victim.lifeState !== 'ALIVE') return;

  victim.lifeState = 'DYING';
  victim.airframeHp = 0;
  victim.deathTimer = 0;
  victim.rtbState = 'NONE';
  victim.tracks.length = 0;
  victim.rwrContacts.length = 0;
  victim.hasMissileWarning = false;
  victim.hasSamWarning = false;

  // Give the tumbling wreck dramatic angular velocity
  victim.wreckSpin.x = (Math.random() - 0.5) * 2.4;
  victim.wreckSpin.y = (Math.random() - 0.5) * 1.8;
  victim.wreckSpin.z = (Math.random() < 0.5 ? -1 : 1) * (1.8 + Math.random() * 2.5);

  spawnExplosion(ctx, explosionPos ?? victim.pos, 55, true);

  // Attribute kill: if crash/terrain, credit lastDamagedBy if any
  const effectiveKillerId = killerId >= 0 ? killerId : victim.lastDamagedBy;
  let killerName = weaponName === 'SAM' ? 'AIRFIELD SAM' : 'TERRAIN';
  let killerTeam: Team | -1 = -1;

  let killerAircraft: Aircraft | null = null;
  if (killerId <= -100) {
    const samTeam: Team = victim.team === 0 ? 1 : 0;
    const samTeamName = ctx.teamNames?.[samTeam] ?? (samTeam === 0 ? 'BLUE' : 'RED');
    killerName = `${samTeamName} SAM`;
    killerTeam = samTeam;
  } else if (effectiveKillerId >= 0 && effectiveKillerId < ctx.aircraft.length) {
    const killer = ctx.aircraft[effectiveKillerId];
    killerAircraft = killer;
    killerName = `${killer.callsign} #${killer.tailNumber}`;
    killerTeam = killer.team;
    if (killer.team !== victim.team) {
      killer.kills += 1;
      killer.score += SCORE_KILL;
    }
  }

  // Attribute assists to other teammates who damaged victim
  victim.damagedBySet.forEach((assisterId) => {
    if (assisterId !== effectiveKillerId && assisterId >= 0 && assisterId < ctx.aircraft.length) {
      const assister = ctx.aircraft[assisterId];
      if (assister.team !== victim.team) {
        assister.assists += 1;
        assister.score += SCORE_ASSIST;
      }
    }
  });

  const entry: KillFeedEntry = {
    time: ctx.simTime,
    killerName,
    killerTeam,
    victimName: `${victim.callsign} #${victim.tailNumber}`,
    victimTeam: victim.team,
    weapon: weaponName,
  };
  ctx.killFeed.unshift(entry);
  if (ctx.killFeed.length > 7) {
    ctx.killFeed.length = 7;
  }

  ctx.onAircraftDamaged?.(
    victim,
    killerId,
    weaponName,
    airframeDmg,
    engineDmg,
    true,
    explosionPos ?? victim.pos
  );
  ctx.onAircraftKilled?.(killerAircraft, victim, weaponName);
}

export function creditMissileEvasion(aircraft: Aircraft[], targetId: number): void {
  if (targetId < 0 || targetId >= aircraft.length) return;
  const ac = aircraft[targetId];
  if (ac.lifeState === 'ALIVE') {
    ac.missilesEvaded += 1;
    ac.score += SCORE_EVADE_MISSILE;
  }
}

export function creditMissileIntercept(
  ctx: DamageContext,
  shooterId: number,
  victimTeam: Team
): void {
  if (shooterId < 0 || shooterId >= ctx.aircraft.length) return;
  const shooter = ctx.aircraft[shooterId];
  shooter.score += SCORE_MISSILE_INTERCEPT;

  ctx.killFeed.unshift({
    time: ctx.simTime,
    killerName: `${shooter.callsign} #${shooter.tailNumber}`,
    killerTeam: shooter.team,
    victimName: '主动-1D [拦截]',
    victimTeam,
    weapon: 'INTERCEPT',
  });
  if (ctx.killFeed.length > 7) {
    ctx.killFeed.length = 7;
  }

  ctx.onMissileIntercepted?.(shooter, victimTeam);
}
