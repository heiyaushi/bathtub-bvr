import { SIM_DT } from '../src/core/constants';
import type { Aircraft, Missile } from '../src/core/types';
import { SimulationWorld } from '../src/sim/world';

const TARGET_STRATEGY =
  process.env.DS41_SYNTH_STRATEGY === 'DS41F1214_V3' ? 'DS41F1214_V3' : 'DS41F1214';

type Arm = 'overall' | 'evade';
type Group = 'single' | 'wide' | 'forward-2' | 'forward-3' | 'forward-4';
type Scenario = {
  group: Group;
  arm: Arm;
  bearings: number[];
  ranges: number[];
  alts: number[];
  seed: number;
  useChaff: boolean;
  counterAmmo: number;
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setupTarget(world: SimulationWorld, arm: Arm): Aircraft {
  for (const ac of world.aircraft) {
    ac.lifeState = 'DEAD';
    ac.tracks.length = 0;
    ac.rwrContacts.length = 0;
  }
  const target = world.aircraft[1];
  target.lifeState = 'ALIVE';
  target.isPlayer = false;
  target.strategy = TARGET_STRATEGY;
  target.rtbState = 'NONE';
  target.pos = { x: 0, y: 6500, z: 0 };
  target.prevPos = { ...target.pos };
  target.heading = 0;
  target.targetHeading = 0;
  target.pitch = 0;
  target.targetPitch = 0;
  target.roll = 0;
  target.speed = 600;
  target.ias = 650;
  target.vel = { x: 0, y: 0, z: -600 };
  target.airframeHp = 100;
  target.engineHp = 100;
  target.missilesLeft = arm === 'overall' ? 10 : 2;
  target.chaffLeft = arm === 'overall' ? 240 : 0;
  target.chaffCooldown = 0;
  target.chaffActiveTimer = 0;
  target.aiPhase = 'CLIMB_BVR';
  target.aiNotchCommitTimer = 0;
  target.aiCrankSign = 1;
  target.aiBurstCooldown = 0;
  target.hasMissileWarning = false;
  target.hasSamWarning = false;
  return target;
}

function addMissile(
  world: SimulationWorld,
  target: Aircraft,
  bearingRad: number,
  range: number,
  alt: number,
  speed: number
): Missile {
  const msl = world.allocMissileSlot()!;
  const x = Math.sin(bearingRad) * range;
  const z = -Math.cos(bearingRad) * range;
  const y = alt;
  const dx = target.pos.x - x;
  const dy = target.pos.y - y;
  const dz = target.pos.z - z;
  const dist = Math.hypot(dx, dy, dz);
  msl.active = true;
  msl.kind = 'ARM1D';
  msl.team = 1;
  msl.shooterId = -1;
  msl.targetId = target.id;
  msl.targetIsMissile = false;
  msl.guidance = 'ACTIVE';
  msl.pos = { x, y, z };
  msl.prevPos = { ...msl.pos };
  msl.vel = { x: (dx / dist) * speed, y: (dy / dist) * speed, z: (dz / dist) * speed };
  msl.speed = speed;
  msl.age = 0.8;
  msl.mass = 140;
  msl.motorBurning = true;
  msl.lastKnownPos = { ...target.pos };
  msl.lastKnownVel = { ...target.vel };
  msl.timeSinceUpdate = 0;
  msl.notchHoldTimer = 0;
  msl.loftBias = 0;
  msl.threatenedTargetId = target.id;
  msl.hasTriggeredPitbull = true;
  return msl;
}

const geometries: Array<{
  group: Group;
  bearings: number[];
  ranges: number[];
  alts: number[];
  seed: number;
}> = [];
let nextSeed = 100_001;

function addForwardGeometries(): void {
  for (const n of [2, 3, 4] as const) {
    for (let g = 0; g < 30; g++) {
      const seed = nextSeed++;
      const rng = mulberry32(seed);
      const center = (rng() * 2 - 1) * 50;
      const spread = 8 + rng() * 42;
      const bearings: number[] = [];
      const ranges: number[] = [];
      const alts: number[] = [];
      for (let k = 0; k < n; k++) {
        const f = k / (n - 1);
        bearings.push(((center + (f * 2 - 1) * spread) * Math.PI) / 180);
        ranges.push(6500 + rng() * 8000);
        alts.push(6500 + (rng() * 2 - 1) * 1600);
      }
      geometries.push({ group: `forward-${n}`, bearings, ranges, alts, seed });
    }
  }
}

function addWideGeometries(): void {
  for (let g = 0; g < 20; g++) {
    const seed = nextSeed++;
    const rng = mulberry32(seed);
    const b1 = (rng() * 2 - 1) * 80;
    let b2 = (rng() * 2 - 1) * 80;
    // Every other case pushes one threat well outside the ±75° AESA scan cone.
    if (g % 2 === 1) b2 = b2 >= 0 ? 100 + rng() * 55 : -100 - rng() * 55;
    const center = (rng() * 2 - 1) * 180;
    geometries.push({
      group: 'wide',
      bearings: [
        ((center + b1) * Math.PI) / 180,
        ((center + b2) * Math.PI) / 180,
      ],
      ranges: [6500 + rng() * 8000, 6500 + rng() * 8000],
      alts: [6500 + (rng() * 2 - 1) * 1600, 6500 + (rng() * 2 - 1) * 1600],
      seed,
    });
  }
}

function addSingleGeometries(): void {
  for (let g = 0; g < 10; g++) {
    const seed = nextSeed++;
    const rng = mulberry32(seed);
    geometries.push({
      group: 'single',
      bearings: [((rng() * 2 - 1) * 180 * Math.PI) / 180],
      ranges: [6500 + rng() * 8000],
      alts: [6500 + (rng() * 2 - 1) * 1600],
      seed,
    });
  }
}

addForwardGeometries();
addWideGeometries();
addSingleGeometries();

const scenarios: Scenario[] = [];
for (const geo of geometries) {
  for (const arm of ['overall', 'evade'] as const) {
    scenarios.push({
      ...geo,
      arm,
      useChaff: arm === 'overall',
      counterAmmo: arm === 'overall' ? 10 : 2,
    });
  }
}

interface Stats {
  survived: number;
  total: number;
  hpSum: number;
  timeSum: number;
  hits: number;
  counterLaunches: number;
  threatFrames: number;
  aesa2Frames: number;
  rwr2Frames: number;
  rwrOnlyFrames: number;
  deathSeeds: string[];
}

const stats = new Map<string, Stats>();

for (const sc of scenarios) {
  const savedRandom = Math.random;
  Math.random = mulberry32(sc.seed ^ 0x9e3779b9);
  const world = new SimulationWorld();
  const target = setupTarget(world, sc.arm);
  target.missilesLeft = sc.counterAmmo;
  target.chaffLeft = sc.useChaff ? 240 : 0;

  const threats: Missile[] = [];
  for (let i = 0; i < sc.bearings.length; i++) {
    const rng = mulberry32(sc.seed + i * 97);
    const speed = 780 + rng() * 260;
    threats.push(addMissile(world, target, sc.bearings[i], sc.ranges[i], sc.alts[i], speed));
  }

  let deadAt = -1;
  let hitEvents = 0;
  const seenCounterMissiles = new Set<number>();
  let counterLaunches = 0;
  let aesa2Frames = 0;
  let rwr2Frames = 0;
  let rwrOnlyFrames = 0;
  let threatFrames = 0;
  const HORIZON = 60;

  for (let t = 0; t < HORIZON / SIM_DT; t++) {
    const hpBefore = target.airframeHp;
    world.step(SIM_DT);
    if (target.airframeHp < hpBefore) hitEvents++;

    for (const m of world.missiles) {
      if (
        m.active &&
        m.team === target.team &&
        m.shooterId === target.id &&
        m.targetIsMissile &&
        !seenCounterMissiles.has(m.id)
      ) {
        seenCounterMissiles.add(m.id);
        counterLaunches++;
      }
    }

    // Sensor opportunity counts at 30 Hz (the AI itself solves at ~7.5 Hz).
    let aesaThreats = 0;
    for (const tr of target.tracks) {
      if (!tr.isMissile || tr.memoryTimer > 0) continue;
      const m = world.missiles[tr.targetId];
      if (m && m.active && m.team !== target.team && !m.targetIsMissile && m.targetId === target.id) {
        aesaThreats++;
      }
    }
    let rwrThreats = 0;
    for (const c of target.rwrContacts) {
      if (c.type === 'MSL' || c.type === 'SAM') rwrThreats++;
    }
    if (aesaThreats >= 2) aesa2Frames++;
    if (rwrThreats >= 2) rwr2Frames++;
    if (rwrThreats >= 2 && aesaThreats < 2) rwrOnlyFrames++;
    if (aesaThreats > 0 || rwrThreats > 0) threatFrames++;

    if (target.lifeState !== 'ALIVE') {
      deadAt = world.simTime;
      break;
    }
  }

  const survived = deadAt < 0;
  const key = `${sc.group}|${sc.arm}`;
  let st = stats.get(key);
  if (!st) {
    st = {
      survived: 0,
      total: 0,
      hpSum: 0,
      timeSum: 0,
      hits: 0,
      counterLaunches: 0,
      threatFrames: 0,
      aesa2Frames: 0,
      rwr2Frames: 0,
      rwrOnlyFrames: 0,
      deathSeeds: [],
    };
    stats.set(key, st);
  }
  st.survived += survived ? 1 : 0;
  st.total += 1;
  st.hpSum += target.airframeHp;
  st.timeSum += survived ? HORIZON : deadAt;
  st.hits += hitEvents;
  st.counterLaunches += counterLaunches;
  st.threatFrames += threatFrames;
  st.aesa2Frames += aesa2Frames;
  st.rwr2Frames += rwr2Frames;
  st.rwrOnlyFrames += rwrOnlyFrames;
  if (!survived) {
    st.deathSeeds.push(
      `${sc.seed}:${deadAt.toFixed(1)}s:${sc.bearings.map((b) => (b * 180 / Math.PI).toFixed(0)).join('/')}`
    );
  }
  Math.random = savedRandom;
}

const groups: Group[] = ['single', 'wide', 'forward-2', 'forward-3', 'forward-4'];
const arms: Arm[] = ['overall', 'evade'];
for (const arm of arms) {
  console.log(`\n=== ${arm.toUpperCase()} (${arm === 'overall' ? 'chaff + counter-missile defense + 10 ammo' : 'no chaff + no counter-missile defense + 2 ammo'}) ===`);
  let totalSurv = 0;
  let totalCases = 0;
  for (const group of groups) {
    const st = stats.get(`${group}|${arm}`);
    if (!st) continue;
    totalSurv += st.survived;
    totalCases += st.total;
    console.log(
      `${group.padEnd(10)} survived ${String(st.survived).padStart(2)}/${st.total}  avgHP=${(st.hpSum / st.total).toFixed(1)}  avgTime=${(st.timeSum / st.total).toFixed(1)}  hitEvents=${st.hits}  counterLaunches=${st.counterLaunches}  aesa>=2:${st.aesa2Frames}  rwrOnly>=2:${st.rwrOnlyFrames}`
    );
  }
  console.log(`TOTAL      survived ${totalSurv}/${totalCases} (${((100 * totalSurv) / totalCases).toFixed(1)}%)`);
}

console.log('\nDeaths:');
for (const arm of arms) {
  for (const group of groups) {
    const st = stats.get(`${group}|${arm}`);
    if (st && st.deathSeeds.length) {
      console.log(`${arm}/${group}: ${st.deathSeeds.join(', ')}`);
    }
  }
}
