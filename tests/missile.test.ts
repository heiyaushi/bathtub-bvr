import { describe, expect, it } from 'vitest';
import { ARM1D_BURN_TIME, ARM1D_PITBULL_RANGE, SIM_DT } from '../src/core/constants';
import { getActiveArm1dConfig } from '../src/mods/registry';
import { canIrs1mSeekerLockTarget } from '../src/sim/missilePhysics';
import { SimulationWorld } from '../src/sim/world';

describe('ARM-1D Guidance, Datalink, IOG, Pitbull, Notch & Multipath', () => {
  it('burns for 7.75s, lofts at 50km, uses DATALINK -> IOG when launcher turns away, and reconnects', () => {
    const world = new SimulationWorld();
    // Isolate just aircraft 0 vs aircraft 16
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const shooter = world.aircraft[0];
    const target = world.aircraft[16];
    shooter.pos = { x: 0, y: 6600, z: 25000 };
    shooter.heading = 0;
    shooter.targetHeading = 0;
    shooter.vel = { x: 0, y: 0, z: -565 };
    shooter.speed = 565;

    target.pos = { x: 0, y: 6600, z: -25000 };
    target.heading = Math.PI;
    target.targetHeading = Math.PI;
    target.vel = { x: 0, y: 0, z: 565 };
    target.speed = 565;
    target.isPlayer = true; // Disable AI interference on target

    // Step once to acquire TWS track
    world.step(SIM_DT);
    expect(shooter.tracks.length).toBe(1);

    // Fire ARM-1D at 50km!
    expect(world.fireArm1d(shooter, target.id)).toBe(true);
    const msl = world.missiles.find((m) => m.active)!;
    expect(msl.guidance).toBe('DATALINK');

    // Simulate 4s -> motor still burning, lofting upward!
    for (let i = 0; i < 120; i++) world.step(SIM_DT);
    expect(msl.motorBurning).toBe(true);
    expect(msl.pos.y).toBeGreaterThan(7000);
    expect(msl.speed).toBeGreaterThan(850);

    // Turn shooter 100° away (breaks ±75° AESA cone) -> missile drops to IOG!
    shooter.heading = (100 * Math.PI) / 180;
    shooter.targetHeading = shooter.heading;
    for (let i = 0; i < 90; i++) world.step(SIM_DT);
    expect(msl.guidance).toBe('IOG');

    // Turn shooter back to nose-on -> datalink reconnects!
    shooter.heading = 0;
    shooter.targetHeading = 0;
    world.step(SIM_DT);
    world.step(SIM_DT);
    expect(msl.guidance).toBe('DATALINK');

    // Advance past 7.75s burn time
    while (msl.age < ARM1D_BURN_TIME + 0.5) world.step(SIM_DT);
    expect(msl.motorBurning).toBe(false);
  });

  it('transitions to ACTIVE (Pitbull) inside 16 km and triggers target RWR MSL + Auto-Chaff', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const shooter = world.aircraft[0];
    const target = world.aircraft[16];
    shooter.pos = { x: 0, y: 6600, z: 12000 };
    shooter.heading = 0;
    shooter.targetHeading = 0;
    shooter.vel = { x: 0, y: 0, z: -565 };
    shooter.speed = 565;

    target.pos = { x: 0, y: 6600, z: -12000 }; // 24 km apart
    target.heading = Math.PI;
    target.targetHeading = Math.PI;
    target.vel = { x: 0, y: 0, z: 565 };
    target.speed = 565;
    target.isPlayer = true;

    world.step(SIM_DT);
    world.fireArm1d(shooter, target.id);
    const msl = world.missiles.find((m) => m.active)!;

    let sawPitbull = false;
    let sawChaff = false;
    const initChaff = target.chaffLeft;

    for (let i = 0; i < 450 && msl.active; i++) {
      world.step(SIM_DT);
      const dist = Math.hypot(
        target.pos.x - msl.pos.x,
        target.pos.y - msl.pos.y,
        target.pos.z - msl.pos.z
      );
      if (msl.guidance === 'ACTIVE' && dist <= ARM1D_PITBULL_RANGE + 500) {
        sawPitbull = true;
      }
      if (target.hasMissileWarning && target.chaffLeft < initChaff) {
        sawChaff = true;
      }
    }

    expect(sawPitbull).toBe(true);
    expect(sawChaff).toBe(true);
    // Straight-flying non-evading target should be hit / destroyed!
    expect(target.airframeHp).toBeLessThan(100);
  });

  it('loses aerodynamic G authority and bleeds speed rapidly when slow and pulling hard after burnout', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const target = world.aircraft[16];
    target.isPlayer = true;
    target.pos = { x: 4000, y: 6600, z: 0 }; // 90 deg off-axis so missile tries to pull max G
    target.vel = { x: 0, y: 0, z: 300 };

    const msl = world.allocMissileSlot()!;
    msl.active = true;
    msl.kind = 'ARM1D';
    msl.team = 0;
    msl.shooterId = 0;
    msl.targetId = 16;
    msl.targetIsMissile = false;
    msl.pos = { x: 0, y: 6600, z: 0 };
    msl.prevPos = { x: 0, y: 6600, z: 0 };
    msl.vel = { x: 0, y: 0, z: -260 }; // Low energy after burnout
    msl.speed = 260;
    msl.age = 12.0; // Motor already burned out
    msl.motorBurning = false;
    msl.mass = 108.5;
    msl.guidance = 'ACTIVE';
    msl.hasTriggeredPitbull = true;

    for (let i = 0; i < 60 && msl.active; i++) {
      world.step(SIM_DT);
    }

    // Pulling hard at low dynamic pressure should heavily bleed speed (or kinetically defeat below 185 m/s)
    expect(!msl.active || msl.speed < 225).toBe(true);
  });

  it('continues steering via parent radar DATALINK even when missile own seeker is notched & chaff-jammed', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const shooter = world.aircraft[0];
    const target = world.aircraft[16];
    target.isPlayer = true;

    // Geometry: target flies straight East (+X, heading +PI/2) at Z = 0.
    // - Missile approaches from South (+Z = +10000) -> target is 90° perpendicular to missile (perfect 3-9 notch!)
    // - Shooter is to the West (-X = -25000, Z = 0) looking East -> target is flying cold away at 500 m/s (NOT notched for shooter's radar!)
    target.pos = { x: 0, y: 6600, z: 0 };
    target.heading = Math.PI / 2;
    target.targetHeading = Math.PI / 2;
    target.vel = { x: 500, y: 0, z: 0 };
    target.speed = 500;
    target.chaffActiveTimer = 2.0;
    world.spawnChaff(target);

    shooter.pos = { x: -25000, y: 6600, z: 0 };
    shooter.heading = Math.PI / 2;
    shooter.targetHeading = Math.PI / 2;
    shooter.vel = { x: 500, y: 0, z: 0 };
    shooter.speed = 500;

    // Active Pitbull missile 10 km south of target
    const msl = world.allocMissileSlot()!;
    msl.active = true;
    msl.kind = 'ARM1D';
    msl.team = 0;
    msl.shooterId = shooter.id;
    msl.targetId = target.id;
    msl.targetIsMissile = false;
    msl.pos = { x: 0, y: 6600, z: 10000 };
    msl.prevPos = { ...msl.pos };
    msl.vel = { x: 0, y: 0, z: -900 };
    msl.speed = 900;
    msl.age = 5.0;
    msl.motorBurning = true;
    msl.guidance = 'ACTIVE';
    msl.hasTriggeredPitbull = true;
    msl.notchHoldTimer = 1.1; // Already sustained notch past 1.0s break threshold!

    // Step 0.5s (15 ticks): shooter's AESA radar still tracks target cleanly -> missile falls back to DATALINK & turns East (+X) toward target!
    for (let i = 0; i < 15; i++) {
      target.chaffActiveTimer = 2.0;
      world.step(SIM_DT);
    }

    expect(shooter.tracks.some((t) => t.targetId === target.id && t.memoryTimer === 0)).toBe(true);
    expect(msl.guidance).toBe('DATALINK'); // Fell back to parent radar datalink instead of CHAFF_SEDUCED / IOG!
    expect(msl.vel.x).toBeGreaterThan(60); // Steering East (+X) smoothly under Option B mid-course N (~3.0)
    expect(msl.timeSinceUpdate).toBe(0);   // Continuously refreshed by shooter's unjammed radar!
  });

  it('defaults to ACTIVE upon reaching pitbull range (even at 30° PN lead) and only falls back to DATALINK after ACT loses lock', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const shooter = world.aircraft[0];
    const target = world.aircraft[16];
    target.isPlayer = true;

    // Shooter tracks target continuously from the West (-X) so liveDatalink is always available
    shooter.pos = { x: -24000, y: 6600, z: 0 };
    shooter.heading = Math.PI / 2;
    shooter.targetHeading = Math.PI / 2;
    shooter.vel = { x: 500, y: 0, z: 0 };
    shooter.speed = 500;

    // Target flies South-East at 60° off missile LOS (NOT notched), creating ~30° off-boresight lead (>16° FOV, <60° gimbal)
    target.pos = { x: 0, y: 6600, z: 0 };
    target.heading = Math.PI * 0.75;
    target.targetHeading = target.heading;
    target.vel = { x: 380, y: 0, z: 380 };
    target.speed = Math.hypot(380, 380);

    // Populate shooter's live TWS track first
    world.step(SIM_DT);
    expect(shooter.tracks.some((t) => t.targetId === target.id)).toBe(true);

    // Spawn a mid-course DATALINK missile just crossing into 16 km (15.5 km) with nose angled 30° off-boresight
    const msl = world.allocMissileSlot()!;
    msl.active = true;
    msl.kind = 'ARM1D';
    msl.team = 0;
    msl.shooterId = shooter.id;
    msl.targetId = target.id;
    msl.targetIsMissile = false;
    msl.pos = { x: 0, y: 6600, z: 15500 };
    msl.prevPos = { ...msl.pos };
    const ang30 = (30 * Math.PI) / 180;
    msl.vel = { x: Math.sin(ang30) * 900, y: 0, z: -Math.cos(ang30) * 900 };
    msl.speed = 900;
    msl.age = 4.0;
    msl.motorBurning = true;
    msl.guidance = 'DATALINK';
    msl.hasTriggeredPitbull = false;
    msl.lastKnownPos = { ...target.pos };
    msl.lastKnownVel = { ...target.vel };
    msl.timeSinceUpdate = 0;

    // 1) First step inside 16 km: MUST default immediately to ACTIVE even though target is 30° off-boresight!
    world.step(SIM_DT);
    expect(msl.hasTriggeredPitbull).toBe(true);
    expect(msl.guidance).toBe('ACTIVE');

    // 2) Now target turns into a perpendicular 3-9 notch relative to missile (while shooter to the West still tracks it!)
    //    During the first < 1.0s of notching, missile stays ACTIVE; only AFTER ACT breaks lock does it fall back to DATALINK!
    msl.pos = { x: 0, y: 6600, z: 10000 };
    msl.prevPos = { ...msl.pos };
    msl.vel = { x: 0, y: 0, z: -900 };
    msl.speed = 900;
    target.pos = { x: 0, y: 6600, z: 0 };
    target.heading = Math.PI / 2;
    target.targetHeading = Math.PI / 2;
    target.vel = { x: 500, y: 0, z: 0 };
    target.speed = 500;
    target.chaffActiveTimer = 2.0;
    world.spawnChaff(target);

    // After 0.5s (15 ticks < 1.0s notch break), ACT is still holding lock -> NOT back to DL yet!
    for (let i = 0; i < 15; i++) {
      target.chaffActiveTimer = 2.0;
      world.step(SIM_DT);
    }
    expect(msl.guidance).toBe('ACTIVE');

    // After another 0.7s (total > 1.0s notch break), ACT loses lock -> falls back to parent radar DATALINK!
    for (let i = 0; i < 21; i++) {
      target.chaffActiveTimer = 2.0;
      world.step(SIM_DT);
    }
    expect(msl.guidance).toBe('DATALINK');

    // 3) Once target exits the notch (turns hot toward missile), post-pitbull DL cues seeker back to ACTIVE!
    target.heading = Math.PI;
    target.targetHeading = Math.PI;
    target.vel = { x: 0, y: 0, z: 500 };
    target.chaffActiveTimer = 0;
    world.step(SIM_DT);
    expect(msl.guidance).toBe('ACTIVE');
  });

  it('IRS-1M locks a 3-9 notching target at close range, stays passive on RWR, and auto-dispenses chaff+flare pair simultaneously', () => {
    const world = new SimulationWorld();
    world.settings.playerLoadout = '8xARM1D_2xIRS1M';
    world.resetMatch(4);
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 4) world.aircraft[i].lifeState = 'DEAD';
    }

    const shooter = world.aircraft[0];
    const target = world.aircraft[4];

    // Target flies perpendicular 3-9 notch 3.5 km ahead of shooter
    shooter.pos = { x: 0, y: 5000, z: 3500 };
    shooter.heading = 0;
    shooter.targetHeading = 0;
    shooter.vel = { x: 0, y: 0, z: -320 };
    shooter.speed = 320;

    target.pos = { x: 0, y: 5000, z: 0 };
    target.heading = Math.PI / 2;
    target.targetHeading = Math.PI / 2;
    target.vel = { x: 300, y: 0, z: 0 };
    target.speed = 300;
    target.throttle = 1.0;

    expect(canIrs1mSeekerLockTarget(shooter, target)).toBe(true);
    expect(shooter.irs1mLeft).toBe(2);

    const fired = world.fireIRS1M(shooter, target.id);
    expect(fired).toBe(true);
    expect(shooter.irs1mLeft).toBe(1);

    const msl = world.missiles.find((m) => m.active && m.kind === 'IRS1M')!;
    expect(msl).toBeDefined();
    expect(msl.guidance).toBe('IR_LOCK');

    const initChaff = target.chaffLeft;
    const initFlares = target.flaresLeft;
    expect(initChaff).toBe(240);
    expect(initFlares).toBe(120);

    // Step a couple ticks: IRS-1M is passive (no RWR missile warning), while close-range MAW triggers simultaneous 1 chaff + 1 flare
    world.step(SIM_DT);
    expect(target.hasMissileWarning).toBe(false);
    expect(target.chaffLeft).toBe(initChaff - 1);
    expect(target.flaresLeft).toBe(initFlares - 1);
    expect(world.chaffPool.some((c) => c.active && c.kind === 'CHAFF')).toBe(true);
    expect(world.chaffPool.some((c) => c.active && c.kind === 'FLARE')).toBe(true);
  });

  it('halves countermeasure interference effects on ARM-1D (chaff) and IRS-1M (flare)', () => {
    // 1) ARM-1D chaff notch bonus halved from 46 m/s -> 23 m/s
    expect(getActiveArm1dConfig().seekerChaffNotchBonus).toBe(23);

    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const shooter = world.aircraft[0];
    const target = world.aircraft[16];
    target.isPlayer = true;
    // Turn shooter away so there is NO parent datalink rescue
    shooter.pos = { x: 0, y: 6600, z: 30000 };
    shooter.heading = Math.PI;
    shooter.targetHeading = Math.PI;

    target.pos = { x: 0, y: 6600, z: 0 };
    target.heading = Math.PI / 2;
    target.targetHeading = Math.PI / 2;
    target.vel = { x: 500, y: 0, z: 0 };
    target.speed = 500;
    target.chaffActiveTimer = 2.0;
    world.spawnChaff(target, true, false);

    const arm = world.allocMissileSlot()!;
    arm.active = true;
    arm.kind = 'ARM1D';
    arm.team = 0;
    arm.shooterId = shooter.id;
    arm.targetId = target.id;
    arm.targetIsMissile = false;
    arm.pos = { x: 0, y: 6600, z: 10000 };
    arm.prevPos = { ...arm.pos };
    arm.vel = { x: 0, y: 0, z: -900 };
    arm.speed = 900;
    arm.age = 5.0;
    arm.motorBurning = true;
    arm.guidance = 'ACTIVE';
    arm.hasTriggeredPitbull = true;
    arm.notchHoldTimer = 1.1;

    world.step(SIM_DT);
    expect(arm.guidance).toBe('CHAFF_SEDUCED');
    // Halved from [1.65, 2.35] -> [0.825, 1.175]
    expect(arm.seducedTimer).toBeGreaterThanOrEqual(0.825);
    expect(arm.seducedTimer).toBeLessThanOrEqual(1.175);

    // 2) IRS-1M flare seduction duration halved from [0.95, 1.3] -> [0.475, 0.65]
    target.pos = { x: 0, y: 6600, z: 0 };
    target.heading = Math.PI;
    target.targetHeading = Math.PI;
    target.vel = { x: 0, y: 0, z: 300 };
    target.throttle = 0.0; // Low heat so flare strongly beats target heat
    const flare = world.chaffPool[world.chaffPool.findIndex((c) => !c.active)]!;
    flare.active = true;
    flare.kind = 'FLARE';
    flare.team = target.team;
    flare.ownerId = target.id;
    flare.pos = { x: 0, y: 6600, z: 10 }; // Directly inside IRCCM cone
    flare.vel = { ...target.vel };
    flare.age = 0;

    const irs = world.allocMissileSlot()!;
    irs.active = true;
    irs.kind = 'IRS1M';
    irs.team = 0;
    irs.shooterId = shooter.id;
    irs.targetId = target.id;
    irs.targetIsMissile = false;
    irs.pos = { x: 0, y: 6600, z: 2500 };
    irs.prevPos = { ...irs.pos };
    irs.vel = { x: 0, y: 0, z: -700 };
    irs.speed = 700;
    irs.age = 1.0;
    irs.motorBurning = true;
    irs.guidance = 'IR_LOCK';

    // Step until flare seduces the IRS-1M (max biteProb ~0.225/tick -> ~99.9% within 30 ticks)
    let seduced = false;
    for (let i = 0; i < 60; i++) {
      world.step(SIM_DT);
      if ((irs.guidance as string) === 'FLARE_SEDUCED') {
        seduced = true;
        break;
      }
    }
    expect(seduced).toBe(true);
    expect(irs.seducedTimer).toBeGreaterThanOrEqual(0.475);
    expect(irs.seducedTimer).toBeLessThanOrEqual(0.65);
  });

  it('applies Option B APN + target accel tracking only to ARM-1D (leaving IRS-1M/SAM on original PN)', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const shooter = world.aircraft[0];
    const target = world.aircraft[16];
    target.isPlayer = true;
    target.pos = { x: 0, y: 6600, z: 0 };
    target.heading = 0;
    target.targetHeading = 0;
    target.vel = { x: 0, y: 0, z: -500 };
    target.speed = 500;

    const arm = world.allocMissileSlot()!;
    arm.active = true;
    arm.kind = 'ARM1D';
    arm.team = 0;
    arm.shooterId = shooter.id;
    arm.targetId = target.id;
    arm.targetIsMissile = false;
    arm.pos = { x: 0, y: 6600, z: 12000 };
    arm.prevPos = { ...arm.pos };
    arm.vel = { x: 0, y: 0, z: -900 };
    arm.speed = 900;
    arm.age = 3.0;
    arm.motorBurning = true;
    arm.guidance = 'ACTIVE';
    arm.hasTriggeredPitbull = true;
    arm.hasPrevAimVel = false;
    arm.estTargetAccel = { x: 0, y: 0, z: 0 };

    const irs = world.allocMissileSlot()!;
    irs.active = true;
    irs.kind = 'IRS1M';
    irs.team = 0;
    irs.shooterId = shooter.id;
    irs.targetId = target.id;
    irs.targetIsMissile = false;
    irs.pos = { x: 0, y: 6600, z: 2500 };
    irs.prevPos = { ...irs.pos };
    irs.vel = { x: 0, y: 0, z: -700 };
    irs.speed = 700;
    irs.age = 1.0;
    irs.motorBurning = true;
    irs.guidance = 'IR_LOCK';
    irs.hasPrevAimVel = false;
    irs.estTargetAccel = { x: 0, y: 0, z: 0 };

    // Target executes a hard right (+X / East) break turn across ticks so flight physics generates real lateral accel
    target.targetHeading = Math.PI / 2;
    for (let i = 0; i < 12; i++) {
      world.step(SIM_DT);
    }

    // ARM-1D estimates positive +X target acceleration for APN
    expect(arm.hasPrevAimVel).toBe(true);
    expect(arm.estTargetAccel.x).toBeGreaterThan(15);
    // IRS-1M stays on original PN (never runs APN acceleration estimator)
    expect(irs.hasPrevAimVel).toBe(false);
    expect(irs.estTargetAccel.x).toBe(0);
  });
});
