import { describe, expect, it } from 'vitest';
import npcNamesJson from '../public/npc-names.json';
import { ARM1D_MULTIPATH_ALT, JET_ROLL_RATE_RAD, SIM_DT } from '../src/core/constants';
import { getTerrainHeight, wrapAngle } from '../src/core/math';
import { parseCallsignPool, pickUniqueCallsigns, setCallsignPool } from '../src/core/names';
import type { Aircraft, AIStrategy, Missile } from '../src/core/types';

function setFighter1Strategy(ac: Aircraft, strategy: AIStrategy): void {
  ac.strategy = strategy;
  ac.aircraftType = 'FIGHTER_1';
  ac.missilesLeft = 10;
  ac.maxArm1d = 10;
  ac.irs1mLeft = 0;
  ac.maxIrs1m = 0;
  ac.radarScanAzRad = 0;
  ac.radarScanElRad = 0;
  ac.radarUpdateTimer = 0;
}
import {
  createDefaultSettings,
  DEFAULT_AI_STRATEGY_ORDER,
  loadSavedSettings,
  sanitizeAiStrategyOrder,
  sanitizeTeamName,
  saveSettings,
} from '../src/core/settingsStorage';
import { AI_STRATEGY_LABELS, AI_STRATEGY_ORDER } from '../src/sim/ai';
import { computeDs41MultiThreatBeamHeading } from '../src/sim/ds41Beam';
import { engageRTB, stepAircraftFlight } from '../src/sim/flightPhysics';
import { createDefaultCustomMatchConfig, RANDOM_STRATEGIES, SimulationWorld } from '../src/sim/world';
import * as THREE from 'three';
import { getAiLogoBrand } from '../src/render/aircraftMesh';
import { CameraController } from '../src/render/cameraController';
import { findTrackNearScreenPoint, isEnemySpottedByFriendly } from '../src/ui/hudOverlay';

function addDs41TestThreat(
  world: SimulationWorld,
  hunter: Aircraft,
  bearingRad: number,
  options: {
    range?: number;
    guidance?: Missile['guidance'];
    withTrack?: boolean;
    withRwr?: boolean;
  } = {}
): Missile {
  const range = options.range ?? 10000;
  const msl = world.allocMissileSlot()!;
  const x = Math.sin(bearingRad) * range;
  const z = -Math.cos(bearingRad) * range;
  const dx = hunter.pos.x - x;
  const dz = hunter.pos.z - z;
  const dist = Math.hypot(dx, dz);
  msl.active = true;
  msl.kind = 'ARM1D';
  msl.team = hunter.team === 0 ? 1 : 0;
  msl.shooterId = -1;
  msl.targetId = hunter.id;
  msl.targetIsMissile = false;
  msl.guidance = options.guidance ?? 'ACTIVE';
  msl.pos = { x, y: hunter.pos.y, z };
  msl.prevPos = { ...msl.pos };
  msl.vel = { x: (dx / dist) * 900, y: 0, z: (dz / dist) * 900 };
  msl.speed = 900;
  msl.age = 0;
  msl.mass = 140;
  msl.motorBurning = true;
  msl.lastKnownPos = { ...hunter.pos };
  msl.lastKnownVel = { ...hunter.vel };
  msl.hasTriggeredPitbull = msl.guidance === 'ACTIVE';
  msl.threatenedTargetId = hunter.id;

  if (options.withTrack !== false) {
    hunter.tracks.push({
      targetId: msl.id,
      isMissile: true,
      x,
      y: hunter.pos.y,
      z,
      vx: msl.vel.x,
      vy: 0,
      vz: msl.vel.z,
      dist,
      closingSpeed: 900,
      azRad: bearingRad,
      elRad: 0,
      notchTimer: 0,
      memoryTimer: 0,
      lastSeenTime: world.simTime,
    });
  }
  if (options.withRwr) {
    hunter.rwrContacts.push({
      sourceId: 1000 + msl.id,
      type: 'MSL',
      bearingRad,
      dist,
      signalStrength: 1,
    });
  }
  return msl;
}

describe('Reticle Target Selection, IRS-1M Loadout, Player AI Takeover & New AI Strategies', () => {
  it('picks the closest HUD radar track inside the center white reticle radius for right-click lock', () => {
    const tracks = [
      { targetId: 10, isMissile: false, sx: 500, sy: 400 },
      { targetId: 11, isMissile: false, sx: 525, sy: 410 },
      { targetId: 12, isMissile: true, sx: 640, sy: 395 },
    ];

    expect(findTrackNearScreenPoint(tracks, 500, 400, 46)).toEqual({
      targetId: 10,
      isMissile: false,
    });
    expect(findTrackNearScreenPoint(tracks, 530, 412, 46)).toEqual({
      targetId: 11,
      isMissile: false,
    });
    expect(findTrackNearScreenPoint(tracks, 800, 400, 46)).toBeNull();
  });

  it('applies player loadout choice (2x IRS-1M + 8x ARM-1D vs 10x ARM-1D) while non-MAX NPCs stay 10x ARM-1D and MAX NPCs randomize on spawn/respawn', () => {
    const world = new SimulationWorld();
    world.settings.playerLoadout = '8xARM1D_2xIRS1M';
    world.resetMatch(16);
    const player = world.getPlayer();

    expect(player.missilesLeft).toBe(8);
    expect(player.maxArm1d).toBe(8);
    expect(player.irs1mLeft).toBe(2);
    expect(player.maxIrs1m).toBe(2);
    expect(player.chaffLeft).toBe(240);
    expect(player.flaresLeft).toBe(120);

    for (let i = 1; i < world.aircraft.length; i++) {
      const npc = world.aircraft[i];
      expect(npc.chaffLeft).toBe(240);
      expect(npc.flaresLeft).toBe(120);
      if (npc.strategy === 'MAX') {
        expect(npc.aircraftType).toBe('FIGHTER_1');
        expect(npc.missilesLeft + npc.irs1mLeft).toBe(10);
        expect(npc.irs1mLeft === 0 || npc.irs1mLeft === 2).toBe(true);
      } else if (npc.strategy === 'GEMINI_NEON_F2') {
        expect(npc.aircraftType).toBe('FIGHTER_2');
        expect(npc.missilesLeft + npc.irs1mLeft).toBe(7);
        expect(npc.irs1mLeft === 0 || npc.irs1mLeft === 2).toBe(true);
      } else {
        expect(npc.aircraftType).toBe('FIGHTER_1');
        expect(npc.missilesLeft).toBe(10);
        expect(npc.irs1mLeft).toBe(0);
      }
    }

    world.settings.playerLoadout = '10xARM1D';
    world.resetMatch(4);
    expect(world.getPlayer().missilesLeft).toBe(10);
    expect(world.getPlayer().irs1mLeft).toBe(0);
  });

  it('MAX AI fires HOBS IRS-1M at a close-range 3-9 notching enemy even without a live radar track', () => {
    const world = new SimulationWorld();
    world.resetMatch(4);
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 4) world.aircraft[i].lifeState = 'DEAD';
    }

    const hunter = world.aircraft[1];
    const target = world.aircraft[4];
    hunter.isPlayer = false;
    hunter.strategy = 'MAX';
    hunter.maxArm1d = 8;
    hunter.missilesLeft = 8;
    hunter.maxIrs1m = 2;
    hunter.irs1mLeft = 2;
    hunter.fireCooldown = 0;
    hunter.aiBurstCooldown = 0;
    hunter.pos = { x: 0, y: 5000, z: 3200 };
    hunter.heading = 0;
    hunter.targetHeading = 0;
    hunter.vel = { x: 0, y: 0, z: -340 };
    hunter.speed = 340;
    hunter.tracks = []; // Simulate radar lost lock during target's 3-9 notch

    // Target 3.2 km ahead and ~35° off-boresight, flying perpendicular 3-9 notch on WEP
    target.pos = { x: 1800, y: 5000, z: 500 };
    target.heading = Math.PI / 2;
    target.targetHeading = Math.PI / 2;
    target.vel = { x: 320, y: 0, z: 0 };
    target.speed = 320;
    target.throttle = 1.0;

    for (let k = 0; k < 8; k++) {
      world.step(SIM_DT);
    }

    const irs1m = world.missiles.find((m) => m.active && m.kind === 'IRS1M' && m.shooterId === hunter.id);
    expect(irs1m).toBeDefined();
    expect(hunter.irs1mLeft).toBeLessThan(2);
  });

  it('cycles player AI takeover across all 10 strategies starting with MAX and back to manual', () => {
    const world = new SimulationWorld();
    expect(world.playerAiControl).toBe(false);
    expect(AI_STRATEGY_ORDER[0]).toBe('MAX');
    expect(AI_STRATEGY_LABELS.MAX).toContain('MAX');
    expect(AI_STRATEGY_LABELS.DS41F1214).toContain('DS41F1214');
    expect(AI_STRATEGY_LABELS.DS41F1214_V3).toContain('旧版');
    expect(AI_STRATEGY_ORDER).toContain('DS41F1214_V3');
    expect(AI_STRATEGY_LABELS.GEMINI_NEON).toContain('Gemini-Neon');
    expect(AI_STRATEGY_ORDER).toContain('GEMINI_NEON');
    expect(AI_STRATEGY_ORDER).toContain('MISSILE_INTERCEPTOR');

    for (let i = 0; i < AI_STRATEGY_ORDER.length; i++) {
      const res = world.cyclePlayerAiMode();
      expect(res.active).toBe(true);
      expect(res.strategy).toBe(AI_STRATEGY_ORDER[i]);
      expect(world.playerAiControl).toBe(true);
      expect(world.getPlayer().strategy).toBe(AI_STRATEGY_ORDER[i]);
    }

    // Wrapping past the final strategy loops back to the first enabled strategy (hold [I] cancels to manual)
    const wrapped = world.cyclePlayerAiMode();
    expect(wrapped.active).toBe(true);
    expect(wrapped.strategy).toBe(AI_STRATEGY_ORDER[0]);
    expect(world.playerAiControl).toBe(true);

    // Direct cancel (0.5s hold I) immediately exits AI from any strategy
    world.cyclePlayerAiMode();
    expect(world.playerAiControl).toBe(true);
    expect(world.cancelPlayerAiMode()).toBe(true);
    expect(world.playerAiControl).toBe(false);
    expect(world.playerAiWarmupTimer).toBe(0);
  });

  it('waits 1.5s warmup after switching AI strategy before AI actively takes over player jet', () => {
    const world = new SimulationWorld();
    while (world.cyclePlayerAiMode().strategy !== 'DECK_HUGGER') {
      // cycling
    }
    const p = world.getPlayer();
    expect(world.playerAiWarmupTimer).toBeCloseTo(1.5, 2);
    expect(world.isPlayerAiEngaged()).toBe(false);

    // During first 1.0s (30 ticks), AI must NOT engage or override player's pitch!
    for (let i = 0; i < 30; i++) {
      world.step(SIM_DT);
    }
    expect(world.isPlayerAiEngaged()).toBe(false);
    expect(p.targetPitch).toBeCloseTo(0, 3);

    // After another 2.5s (past 1.5s warmup), DECK_HUGGER AI engages and dives!
    const altBeforeDive = p.pos.y;
    for (let i = 0; i < 75; i++) {
      world.step(SIM_DT);
    }
    expect(world.isPlayerAiEngaged()).toBe(true);
    expect(p.targetPitch).toBeLessThan(-0.15);
    expect(p.pos.y).toBeLessThan(altBeforeDive - 120);
  });

  it('BVR_SNIPER stays around 6600m without climbing and rapidly dumps missiles at distinct enemy targets', () => {
    const world = new SimulationWorld();
    // Keep 1 blue sniper (#1) vs 6 red targets (#16..#21) at ~44km
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && (i < 16 || i > 21)) world.aircraft[i].lifeState = 'DEAD';
    }
    const sniper = world.aircraft[1];
    setFighter1Strategy(sniper, 'BVR_SNIPER');
    sniper.aiBurstCooldown = 0;
    sniper.pos = { x: 0, y: 6600, z: 22000 };
    sniper.heading = 0;
    sniper.targetHeading = 0;
    sniper.targetPitch = 0;

    for (let j = 16; j <= 21; j++) {
      const e = world.aircraft[j];
      e.isPlayer = true; // Keep enemies straight & non-firing
      e.pos = { x: (j - 18.5) * 1400, y: 6600, z: -22000 };
      e.heading = Math.PI;
      e.vel = { x: 0, y: 0, z: 560 };
    }

    // Simulate ~5 seconds (150 ticks) -> sniper should dump ~5-7 missiles at DIFFERENT targets without climbing!
    for (let i = 0; i < 150; i++) {
      world.step(SIM_DT);
    }

    const firedBySniper = world.missiles.filter((m) => m.active && m.shooterId === sniper.id);
    const distinctTargets = new Set(firedBySniper.map((m) => m.targetId));

    expect(firedBySniper.length).toBeGreaterThanOrEqual(4);
    expect(distinctTargets.size).toBeGreaterThanOrEqual(4); // Fired at DIFFERENT enemy targets!
    expect(sniper.pos.y).toBeLessThan(6900);                 // Did NOT climb toward 7800m!
  });

  it('BVR_SNIPER keeps crank-guiding after dumping all 10 missiles and only RTBs once RWR alerts', () => {
    const world = new SimulationWorld();
    // 1 blue sniper (#1) vs 10 red targets (#16..#25) at ~50km so missiles stay in DATALINK after all 10 launch
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && (i < 16 || i > 25)) world.aircraft[i].lifeState = 'DEAD';
    }
    const sniper = world.aircraft[1];
    setFighter1Strategy(sniper, 'BVR_SNIPER');
    sniper.aiBurstCooldown = 0;
    sniper.aiCrankSign = 1;
    sniper.pos = { x: 0, y: 6600, z: 25000 };
    sniper.heading = 0;
    sniper.targetHeading = 0;
    sniper.targetPitch = 0;

    for (let j = 16; j <= 25; j++) {
      const e = world.aircraft[j];
      e.isPlayer = true; // Straight & non-firing
      e.pos = { x: (j - 20.5) * 900, y: 6600, z: -25000 };
      e.heading = Math.PI;
      e.vel = { x: 0, y: 0, z: 450 };
    }

    // Step until all 10 missiles have been launched (should take ~7-8s)
    let ticks = 0;
    while (sniper.missilesLeft > 0 && ticks < 360) {
      world.step(SIM_DT);
      ticks++;
    }
    expect(sniper.missilesLeft).toBe(0);

    // Run 1 more second (30 ticks) with silent RWR: must NOT RTB yet, must crank-guide at an angle!
    for (let i = 0; i < 30; i++) {
      world.step(SIM_DT);
    }
    expect(sniper.rtbState).toBe('NONE');
    expect(Math.abs(sniper.targetHeading)).toBeGreaterThan(0.55); // ~50° crank guidance angle
    expect(Math.abs(sniper.targetHeading)).toBeLessThan(1.25);    // Still within ±75° AESA cone!

    // Now spawn an active Pitbull enemy missile locking the sniper -> RWR goes off!
    const threat = world.allocMissileSlot()!;
    threat.active = true;
    threat.kind = 'ARM1D';
    threat.team = 1;
    threat.shooterId = 16;
    threat.targetId = sniper.id;
    threat.targetIsMissile = false;
    threat.guidance = 'ACTIVE';
    threat.pos = { x: sniper.pos.x, y: sniper.pos.y, z: sniper.pos.z - 14000 };
    threat.prevPos = { ...threat.pos };
    threat.vel = { x: 0, y: 0, z: 900 };
    threat.speed = 900;

    // Step ~0.5s (15 ticks) -> RWR warning sounds: sniper MUST prioritize evading missile FIRST!
    for (let i = 0; i < 15; i++) {
      world.step(SIM_DT);
    }
    expect(sniper.hasMissileWarning).toBe(true);
    expect(sniper.rtbState).toBe('NONE');
    expect(sniper.aiNotchCommitTimer).toBeGreaterThan(0);

    // Once the threat is defeated/gone & notch completes -> sniper formally enters RTB!
    threat.active = false;
    for (let i = 0; i < 90; i++) {
      world.step(SIM_DT);
    }
    expect(sniper.rtbState).toBe('EN_ROUTE');
  });

  it('aborts airborne AI RTB landing to evade when RWR alerts, then resumes RTB once safe', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const aiJet = world.aircraft[1];
    aiJet.strategy = 'RTB_OPPORTUNIST';
    aiJet.missilesLeft = 0;
    aiJet.pos = { x: 0, y: 1200, z: 22000 };
    aiJet.heading = Math.PI;
    aiJet.targetHeading = Math.PI;
    aiJet.speed = 320;
    engageRTB(aiJet, 'FORWARD');
    expect(aiJet.rtbState).toBe('EN_ROUTE');

    const enemy = world.aircraft[16];
    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6600, z: -20000 };

    // Spawn an active enemy Pitbull missile locking the landing AI jet -> RWR alerts!
    const threat = world.allocMissileSlot()!;
    threat.active = true;
    threat.kind = 'ARM1D';
    threat.team = 1;
    threat.shooterId = 16;
    threat.targetId = aiJet.id;
    threat.targetIsMissile = false;
    threat.guidance = 'ACTIVE';
    threat.pos = { x: 0, y: 1600, z: 9000 };
    threat.prevPos = { ...threat.pos };
    threat.vel = { x: 0, y: 0, z: 900 };
    threat.speed = 900;

    for (let i = 0; i < 15; i++) {
      world.step(SIM_DT);
    }
    expect(aiJet.hasMissileWarning).toBe(true);
    expect(aiJet.rtbState).toBe('NONE'); // Aborted RTB to prioritize evading the missile!
    expect(aiJet.aiNotchCommitTimer).toBeGreaterThan(0);

    // Clear threat -> once notch finishes, AI resumes RTB cleanly
    threat.active = false;
    for (let i = 0; i < 90; i++) {
      world.step(SIM_DT);
    }
    expect(aiJet.rtbState).toBe('EN_ROUTE');
  });

  it('enforces 50km launch range for BVR_SNIPER, 20km for DEFENSIVE_NOTCHER, and 28km for FLANKER', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 2 && i !== 3 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const sniper = world.aircraft[1];
    const flanker = world.aircraft[2];
    const notcher = world.aircraft[3];
    const enemy = world.aircraft[16];

    setFighter1Strategy(sniper, 'BVR_SNIPER');
    sniper.aiBurstCooldown = 0;
    sniper.pos = { x: -500, y: 6600, z: 26500 }; // 53 km from enemy at z=-26500 (> 50km!)
    sniper.heading = 0;

    setFighter1Strategy(flanker, 'FLANKER');
    flanker.aiBurstCooldown = 0;
    flanker.pos = { x: 500, y: 6600, z: -2500 }; // 24 km from enemy (< 28km!)
    flanker.heading = 0;

    setFighter1Strategy(notcher, 'DEFENSIVE_NOTCHER');
    notcher.aiBurstCooldown = 0;
    notcher.pos = { x: 0, y: 6600, z: -2500 }; // 24 km from enemy (> 20km!)
    notcher.heading = 0;

    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6600, z: -26500 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 350 };

    for (let i = 0; i < 12; i++) world.step(SIM_DT);

    expect(sniper.missilesLeft).toBe(10);        // BVR_SNIPER holds fire above 50 km!
    expect(flanker.missilesLeft).toBeLessThan(10); // FLANKER fires at 24 km (< 28 km)!
    expect(notcher.missilesLeft).toBe(10);       // DEFENSIVE_NOTCHER holds fire above 20 km!

    // Move sniper inside 48 km and notcher inside 18 km -> both now fire!
    sniper.pos.z = 20000;
    notcher.pos.z = -9000;
    for (let i = 0; i < 20; i++) world.step(SIM_DT);
    expect(sniper.missilesLeft).toBeLessThan(10);
    expect(notcher.missilesLeft).toBeLessThan(10);
  });

  it('requires enemy to be inside 27°x27° (±13.5° Az & El) nose cone before any AI launches', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 2 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const azTester = world.aircraft[1];
    const elTester = world.aircraft[2];
    const enemy = world.aircraft[16];

    // Enemy 20 km ahead at Z = -20000, Y = 6600
    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6600, z: -20000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 450 };

    // azTester pointing 25° off azimuth (outside ±13.5° but inside ±75° AESA radar!)
    setFighter1Strategy(azTester, 'BVR_SNIPER');
    azTester.aiBurstCooldown = 0;
    azTester.pos = { x: 0, y: 6600, z: 0 };
    azTester.heading = (25 * Math.PI) / 180;
    azTester.targetHeading = azTester.heading;
    azTester.pitch = 0;

    // elTester pointing 22° down in pitch so enemy is +22° above nose (outside ±13.5° El!)
    setFighter1Strategy(elTester, 'FLANKER');
    elTester.aiBurstCooldown = 0;
    elTester.pos = { x: 0, y: 6600, z: 0 };
    elTester.heading = 0;
    elTester.pitch = (-22 * Math.PI) / 180;
    elTester.targetPitch = elTester.pitch;

    // Step 4 ticks (1 full AI stride) — radar tracks enemy, but both MUST hold fire outside 27°x27°!
    for (let i = 0; i < 4; i++) world.step(SIM_DT);
    expect(azTester.tracks.length).toBeGreaterThan(0);
    expect(elTester.tracks.length).toBeGreaterThan(0);
    expect(azTester.missilesLeft).toBe(10);
    expect(elTester.missilesLeft).toBe(10);

    // Point both noses within ±5° of enemy -> both fire cleanly!
    azTester.heading = (5 * Math.PI) / 180;
    azTester.targetHeading = azTester.heading;
    elTester.pitch = 0;
    elTester.targetPitch = 0;
    for (let i = 0; i < 8; i++) world.step(SIM_DT);
    expect(azTester.missilesLeft).toBeLessThan(10);
    expect(elTester.missilesLeft).toBeLessThan(10);
  });

  it('MISSILE_INTERCEPTOR scans and intercepts incoming enemy missiles locking itself', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const interceptor = world.aircraft[1];
    setFighter1Strategy(interceptor, 'MISSILE_INTERCEPTOR');
    interceptor.pos = { x: 0, y: 6600, z: 12000 };
    interceptor.heading = 0;
    interceptor.vel = { x: 0, y: 0, z: -560 };
    interceptor.aiBurstCooldown = 0;

    const enemy = world.aircraft[16];
    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6600, z: -20000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 560 };

    // Spawn an incoming enemy ARM-1D 22 km ahead targeting `interceptor`
    const incoming = world.allocMissileSlot()!;
    incoming.active = true;
    incoming.kind = 'ARM1D';
    incoming.team = 1;
    incoming.shooterId = 16;
    incoming.targetId = interceptor.id;
    incoming.targetIsMissile = false;
    incoming.pos = { x: 0, y: 6600, z: -10000 };
    incoming.prevPos = { x: 0, y: 6600, z: -10000 };
    incoming.vel = { x: 0, y: 0, z: 950 };
    incoming.speed = 950;
    incoming.guidance = 'DATALINK';

    // Default player radarTrackMissiles must be false
    expect(world.settings.radarTrackMissiles).toBe(false);

    // Step until interceptor detects & launches a counter-missile at `incoming`
    let launchedCounter = false;
    for (let i = 0; i < 30; i++) {
      world.step(SIM_DT);
      const counter = world.missiles.find(
        (m) => m.active && m.shooterId === interceptor.id && m.targetIsMissile && m.targetId === incoming.id
      );
      if (counter) {
        launchedCounter = true;
        break;
      }
    }

    expect(launchedCounter).toBe(true);
    expect(interceptor.tracks.some((t) => t.isMissile && t.targetId === incoming.id)).toBe(true);
  });

  it('DS41F1214 multi-threat Doppler nulling beats the single-threat 3-9 beam under two threats', () => {
    const world = new SimulationWorld();
    const hunter = world.aircraft[1];
    hunter.isPlayer = false;
    setFighter1Strategy(hunter, 'DS41F1214');
    hunter.pos = { x: 0, y: 6500, z: 0 };
    hunter.heading = 0;
    hunter.speed = 600;
    hunter.vel = { x: 0, y: 0, z: -600 };
    hunter.tracks.length = 0;

    // Two equally urgent missiles at 0° and 60° bearings. A classic 3-9 beam from the
    // nearest threat (90°) leaves a large radial component toward the second missile;
    // the MT-DNO compromise should split the difference and null more of both.
    const bearings = [0, Math.PI / 3];
    const unitX: number[] = [];
    const unitZ: number[] = [];
    for (const bearing of bearings) {
      const range = 10000;
      const x = Math.sin(bearing) * range;
      const z = -Math.cos(bearing) * range;
      const threat = world.allocMissileSlot()!;
      threat.active = true;
      threat.kind = 'ARM1D';
      threat.team = 1;
      threat.shooterId = 16;
      threat.targetId = hunter.id;
      threat.targetIsMissile = false;
      threat.guidance = 'ACTIVE';
      threat.pos = { x, y: 6500, z };
      threat.prevPos = { ...threat.pos };
      threat.vel = { x: -Math.sin(bearing) * 900, y: 0, z: Math.cos(bearing) * 900 };
      threat.speed = 900;
      threat.age = 0;
      threat.motorBurning = true;

      hunter.tracks.push({
        targetId: threat.id,
        isMissile: true,
        x,
        y: 6500,
        z,
        vx: threat.vel.x,
        vy: 0,
        vz: threat.vel.z,
        dist: range,
        closingSpeed: 900,
        azRad: bearing,
        elRad: 0,
        notchTimer: 0,
        memoryTimer: 0,
        lastSeenTime: world.simTime,
      });
      unitX.push(x / range);
      unitZ.push(z / range);
    }

    const beamHeading = computeDs41MultiThreatBeamHeading(hunter, world.missiles);
    expect(beamHeading).not.toBeNull();
    const weightedRadialEnergy = (heading: number): number => {
      const hx = Math.sin(heading);
      const hz = -Math.cos(heading);
      let sum = 0;
      for (let i = 0; i < unitX.length; i++) {
        const radial = hx * unitX[i] + hz * unitZ[i];
        sum += radial * radial;
      }
      return sum / unitX.length;
    };
    const nearestThreatBeam = Math.PI / 2;
    expect(weightedRadialEnergy(beamHeading!)).toBeLessThan(
      weightedRadialEnergy(nearestThreatBeam) - 0.05
    );
  });

  it('DS41F1214 gates MT-DNO until at least two enemy missiles are in ACTIVE terminal guidance', () => {
    const world = new SimulationWorld();
    const hunter = world.aircraft[1];
    hunter.isPlayer = false;
    setFighter1Strategy(hunter, 'DS41F1214');
    hunter.pos = { x: 0, y: 6500, z: 0 };
    hunter.heading = 0;
    hunter.speed = 600;
    hunter.vel = { x: 0, y: 0, z: -600 };
    hunter.tracks.length = 0;
    hunter.rwrContacts.length = 0;

    // One terminal seeker plus one future datalink-only threat: a single active seeker
    // remains the ordinary ±90° three-nine problem, so the multi-threat solver must wait.
    addDs41TestThreat(world, hunter, 0, { guidance: 'ACTIVE', withTrack: true });
    const futureThreat = addDs41TestThreat(world, hunter, Math.PI / 3, {
      guidance: 'DATALINK',
      withTrack: true,
    });
    expect(computeDs41MultiThreatBeamHeading(hunter, world.missiles)).toBeNull();

    // Once that second missile enters ACTIVE guidance, the two-seeker terminal gate opens.
    futureThreat.guidance = 'ACTIVE';
    expect(computeDs41MultiThreatBeamHeading(hunter, world.missiles)).not.toBeNull();
  });

  it('DS41F1214 fuses RWR-only active seekers into the MT-DNO threat set', () => {
    const world = new SimulationWorld();
    const hunter = world.aircraft[1];
    hunter.isPlayer = false;
    setFighter1Strategy(hunter, 'DS41F1214');
    hunter.pos = { x: 0, y: 6500, z: 0 };
    hunter.heading = 0;
    hunter.speed = 600;
    hunter.vel = { x: 0, y: 0, z: -600 };
    hunter.tracks.length = 0;
    hunter.rwrContacts.length = 0;

    // AESA tracks only the nose threat; the second active seeker is outside the scan cone
    // and arrives solely as an RWR contact.
    addDs41TestThreat(world, hunter, 0, { guidance: 'ACTIVE', withTrack: true });
    addDs41TestThreat(world, hunter, Math.PI / 3, {
      guidance: 'ACTIVE',
      withTrack: false,
      withRwr: true,
    });
    expect(computeDs41MultiThreatBeamHeading(hunter, world.missiles)).not.toBeNull();

    // Remove the RWR contact: only one active seeker remains, below the terminal gate.
    hunter.rwrContacts.length = 0;
    expect(computeDs41MultiThreatBeamHeading(hunter, world.missiles)).toBeNull();
  });

  it('DS41F1214 Apex limits BVR turn commands to preserve energy while v3 still commands the full turn', () => {
    const setup = (strategy: 'DS41F1214' | 'DS41F1214_V3') => {
      const world = new SimulationWorld();
      for (const ac of world.aircraft) {
        ac.lifeState = 'DEAD';
        ac.tracks.length = 0;
        ac.rwrContacts.length = 0;
      }
      const hunter = world.aircraft[1];
      const enemy = world.aircraft[16];
      enemy.lifeState = 'ALIVE';
      enemy.pos = { x: Math.sin(Math.PI / 4) * 40000, y: 6500, z: -Math.cos(Math.PI / 4) * 40000 };
      enemy.prevPos = { ...enemy.pos };
      enemy.heading = Math.PI;
      enemy.vel = { x: 0, y: 0, z: 500 };
      enemy.speed = 500;

      hunter.lifeState = 'ALIVE';
      hunter.isPlayer = false;
      setFighter1Strategy(hunter, strategy);
      hunter.pos = { x: 0, y: 6500, z: 0 };
      hunter.prevPos = { ...hunter.pos };
      hunter.heading = 0;
      hunter.targetHeading = 0;
      hunter.aiCrankSign = 1;
      hunter.aiBurstCooldown = 999;
      hunter.speed = 600;
      hunter.vel = { x: 0, y: 0, z: -600 };
      world.step(SIM_DT);
      return hunter;
    };

    const apex = setup('DS41F1214');
    const legacy = setup('DS41F1214_V3');
    expect(Math.abs(wrapAngle(apex.targetHeading - apex.heading))).toBeLessThan(0.05);
    expect(Math.abs(wrapAngle(legacy.targetHeading - legacy.heading))).toBeGreaterThan(0.5);
  });

  it('DS41F1214 Apex releases a two-missile burst against a hot target while v3 holds the second', () => {
    const setup = (strategy: 'DS41F1214' | 'DS41F1214_V3') => {
      const world = new SimulationWorld();
      for (const ac of world.aircraft) {
        ac.lifeState = 'DEAD';
        ac.tracks.length = 0;
        ac.rwrContacts.length = 0;
      }
      const hunter = world.aircraft[1];
      const target = world.aircraft[16];
      hunter.lifeState = 'ALIVE';
      hunter.isPlayer = false;
      setFighter1Strategy(hunter, strategy);
      hunter.pos = { x: 0, y: 6500, z: 0 };
      hunter.prevPos = { ...hunter.pos };
      hunter.heading = 0;
      hunter.targetHeading = 0;
      hunter.pitch = 0;
      hunter.targetPitch = 0;
      hunter.speed = 600;
      hunter.vel = { x: 0, y: 0, z: -600 };
      hunter.missilesLeft = 10;
      hunter.aiBurstCooldown = 0;
      hunter.aiTimer = 0;
      hunter.fireCooldown = 0;

      target.lifeState = 'ALIVE';
      target.isPlayer = true;
      target.pos = { x: 0, y: 6500, z: -15000 };
      target.prevPos = { ...target.pos };
      target.heading = Math.PI;
      target.targetHeading = Math.PI;
      target.speed = 600;
      target.vel = { x: 0, y: 0, z: 600 };
      target.missilesLeft = 0;

      for (let i = 0; i < 90; i++) world.step(SIM_DT);
      return world.missiles.filter(
        (m) => m.active && m.shooterId === hunter.id && !m.targetIsMissile
      ).length;
    };

    expect(setup('DS41F1214')).toBeGreaterThanOrEqual(2);
    expect(setup('DS41F1214_V3')).toBe(1);
  });

  it('DS41F1214 withholds a shot when three friendly missiles already cover the target', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const hunter = world.aircraft[1];
    const enemy = world.aircraft[16];

    hunter.isPlayer = false;
    setFighter1Strategy(hunter, 'DS41F1214');
    hunter.aiBurstCooldown = 0;
    hunter.fireCooldown = 0;
    hunter.pos = { x: 0, y: 6500, z: 0 };
    hunter.heading = 0;
    hunter.targetHeading = 0;
    hunter.vel = { x: 0, y: 0, z: -600 };
    hunter.speed = 600;

    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6500, z: -20000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 550 };
    enemy.speed = 550;

    const teamMissiles = [] as NonNullable<ReturnType<SimulationWorld['allocMissileSlot']>>[];
    for (let k = 0; k < 3; k++) {
      const msl = world.allocMissileSlot()!;
      msl.active = true;
      msl.kind = 'ARM1D';
      msl.team = 0;
      msl.shooterId = 2 + k;
      msl.targetId = enemy.id;
      msl.targetIsMissile = false;
      msl.guidance = 'DATALINK';
      msl.pos = { x: 0, y: 6500, z: -50000 - k * 100 };
      msl.prevPos = { ...msl.pos };
      msl.vel = { x: 0, y: 0, z: -700 };
      msl.speed = 700;
      msl.age = 0;
      msl.motorBurning = true;
      teamMissiles.push(msl);
    }

    // Three team rounds already cover the target: DS41F1214 must hold its ARM-1D.
    for (let i = 0; i < 20; i++) world.step(SIM_DT);
    expect(hunter.missilesLeft).toBe(10);

    // Remove two team rounds -> the deconflicted target is now a high-Pk shot.
    teamMissiles[0].active = false;
    teamMissiles[1].active = false;
    for (let i = 0; i < 16; i++) world.step(SIM_DT);
    expect(hunter.missilesLeft).toBeLessThan(10);
  });

  it('GEMINI_NEON enforces aspect-adaptive DLZ (never wastes shots on distant cold targets, fires inside NEZ)', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const gc = world.aircraft[1];
    const enemy = world.aircraft[16];

    gc.strategy = 'GEMINI_NEON';
    gc.aircraftType = 'FIGHTER_1';
    gc.missilesLeft = 10;
    gc.maxArm1d = 10;
    gc.irs1mLeft = 0;
    gc.maxIrs1m = 0;
    gc.radarScanAzRad = 0;
    gc.radarScanElRad = 0;
    gc.radarUpdateTimer = 0;
    gc.aiBurstCooldown = 0;
    gc.pos = { x: 0, y: 6500, z: 0 };
    gc.heading = 0;
    gc.targetHeading = 0;
    gc.pitch = 0;
    gc.vel = { x: 0, y: 0, z: -570 };
    gc.speed = 570;

    // 1) Cold fleeing enemy at 22 km (Vc ~ 30 m/s): GEMINI_NEON must conserve ammo and chase!
    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6500, z: -22000 };
    enemy.heading = 0;
    enemy.vel = { x: 0, y: 0, z: -540 };
    enemy.speed = 540;

    for (let i = 0; i < 10; i++) world.step(SIM_DT);
    expect(gc.missilesLeft).toBe(10);

    // 2) Hot head-on enemy at 24 km (Vc > 1100 m/s): inside Mach-4 motor-burn DLZ -> fires immediately!
    enemy.pos = { x: 0, y: 6500, z: -24000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 560 };
    enemy.speed = 560;

    for (let i = 0; i < 12; i++) world.step(SIM_DT);
    expect(gc.missilesLeft).toBe(9);
  });

  it('GEMINI_NEON surgically intercepts nose-on missiles targeting itself and pre-notches fast incoming Fox-3s', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 2 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const gc = world.aircraft[1];
    const teammate = world.aircraft[2];
    const enemy = world.aircraft[16];

    gc.strategy = 'GEMINI_NEON';
    gc.aircraftType = 'FIGHTER_1';
    gc.missilesLeft = 10;
    gc.maxArm1d = 10;
    gc.irs1mLeft = 0;
    gc.maxIrs1m = 0;
    gc.radarScanAzRad = 0;
    gc.radarScanElRad = 0;
    gc.radarUpdateTimer = 0;
    gc.aiBurstCooldown = 0;
    gc.pos = { x: 0, y: 6500, z: 10000 };
    gc.heading = 0;
    gc.targetHeading = 0;
    gc.vel = { x: 0, y: 0, z: -570 };
    gc.speed = 570;

    teammate.isPlayer = true;
    teammate.pos = { x: 6000, y: 6500, z: 10000 };

    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6500, z: -30000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 550 };

    // A) Missile targeting someone else (teammate): GEMINI_NEON must NOT waste ammo intercepting it!
    const otherMsl = world.allocMissileSlot()!;
    otherMsl.active = true;
    otherMsl.kind = 'ARM1D';
    otherMsl.team = 1;
    otherMsl.shooterId = 16;
    otherMsl.targetId = teammate.id;
    otherMsl.targetIsMissile = false;
    otherMsl.pos = { x: 500, y: 6500, z: -10000 };
    otherMsl.prevPos = { ...otherMsl.pos };
    otherMsl.vel = { x: 120, y: 0, z: 920 };
    otherMsl.speed = 928;
    otherMsl.guidance = 'DATALINK';

    for (let i = 0; i < 12; i++) world.step(SIM_DT);
    expect(gc.missilesLeft).toBe(10);

    // B) Missile targeting GEMINI_NEON directly inside nose cone at 20 km -> swats it immediately!
    otherMsl.active = false;
    const selfThreat = world.allocMissileSlot()!;
    selfThreat.active = true;
    selfThreat.kind = 'ARM1D';
    selfThreat.team = 1;
    selfThreat.shooterId = 16;
    selfThreat.targetId = gc.id;
    selfThreat.targetIsMissile = false;
    selfThreat.pos = { x: 0, y: 6500, z: -10000 };
    selfThreat.prevPos = { ...selfThreat.pos };
    selfThreat.vel = { x: 0, y: 0, z: 960 };
    selfThreat.speed = 960;
    selfThreat.guidance = 'DATALINK';

    let intercepted = false;
    for (let i = 0; i < 20; i++) {
      world.step(SIM_DT);
      if (
        world.missiles.some(
          (m) => m.active && m.shooterId === gc.id && m.targetIsMissile && m.targetId === selfThreat.id
        )
      ) {
        intercepted = true;
        break;
      }
    }
    expect(intercepted).toBe(true);
  });

  it('GEMINI_NEON preserves supersonic speed via G-limited steering and notches multi-threat active RWR locks', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const neon = world.aircraft[1];
    const enemy = world.aircraft[16];

    setFighter1Strategy(neon, 'GEMINI_NEON');
    neon.aiBurstCooldown = 0;
    neon.pos = { x: 0, y: 7800, z: 22000 };
    neon.heading = 0;
    neon.targetHeading = 0;
    neon.pitch = 0;
    neon.vel = { x: 0, y: 0, z: -610 };
    neon.speed = 610;

    enemy.isPlayer = true;
    enemy.pos = { x: 18000, y: 7800, z: -22000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 540 };
    enemy.speed = 540;

    // 1) Long-range cruise turn (> 32 km): G-limited steering keeps currentG low and preserves supersonic speed
    let peakCruiseG = 0;
    for (let i = 0; i < 30; i++) {
      world.step(SIM_DT);
      if (neon.currentG > peakCruiseG) peakCruiseG = neon.currentG;
    }
    expect(peakCruiseG).toBeLessThan(3.5);
    expect(neon.speed).toBeGreaterThan(560);

    // 2) Two overlapping active Pitbull missiles ahead (±8° apart): GEMINI_NEON enters NOTCH cleanly
    const m1 = world.allocMissileSlot()!;
    m1.active = true;
    m1.kind = 'ARM1D';
    m1.team = 1;
    m1.shooterId = 16;
    m1.targetId = neon.id;
    m1.targetIsMissile = false;
    m1.guidance = 'ACTIVE';
    m1.pos = { x: neon.pos.x - 1600, y: 8200, z: neon.pos.z - 11500 };
    m1.prevPos = { ...m1.pos };
    m1.vel = { x: 140, y: -30, z: 920 };
    m1.speed = 930;

    const m2 = world.allocMissileSlot()!;
    m2.active = true;
    m2.kind = 'ARM1D';
    m2.team = 1;
    m2.shooterId = 16;
    m2.targetId = neon.id;
    m2.targetIsMissile = false;
    m2.guidance = 'ACTIVE';
    m2.pos = { x: neon.pos.x + 1600, y: 8200, z: neon.pos.z - 11500 };
    m2.prevPos = { ...m2.pos };
    m2.vel = { x: -140, y: -30, z: 920 };
    m2.speed = 930;

    for (let i = 0; i < 12; i++) world.step(SIM_DT);
    expect(neon.aiPhase).toBe('NOTCH');
    expect(neon.aiNotchCommitTimer).toBeGreaterThan(1.0);
  });

  it('MAX fires opportunistic Fox-3 beam shots during NOTCH and exits post-notch hold once threat clears', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const jet = world.aircraft[1];
    const enemy = world.aircraft[16];
    setFighter1Strategy(jet, 'MAX');
    jet.aiBurstCooldown = 0;
    jet.fireCooldown = 0;
    jet.pos = { x: 0, y: 7800, z: 12000 };
    jet.heading = 0;
    jet.targetHeading = 0;
    jet.pitch = 0;
    jet.vel = { x: 0, y: 0, z: -610 };
    jet.speed = 610;

    // Enemy flying straight inside MAX's nose cone at 15 km while a side-aspect Pitbull forces NOTCH
    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 7800, z: -3000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 540 };
    enemy.speed = 540;

    const sideMsl = world.allocMissileSlot()!;
    sideMsl.active = true;
    sideMsl.kind = 'ARM1D';
    sideMsl.team = 1;
    sideMsl.shooterId = enemy.id;
    sideMsl.targetId = jet.id;
    sideMsl.threatenedTargetId = jet.id;
    sideMsl.targetIsMissile = false;
    sideMsl.guidance = 'ACTIVE';
    sideMsl.pos = { x: 11000, y: 7900, z: 12000 };
    sideMsl.prevPos = { ...sideMsl.pos };
    sideMsl.vel = { x: -900, y: 0, z: 0 };
    sideMsl.speed = 900;

    const initMissiles = jet.missilesLeft;
    for (let i = 0; i < 8; i++) world.step(SIM_DT);

    // Must enter NOTCH against the side missile AND opportunistically fire Fox-3 at the nose-on enemy!
    expect(jet.aiPhase).toBe('NOTCH');
    expect(jet.missilesLeft).toBeLessThan(initMissiles);
    expect(jet.aiNotchCommitTimer).toBeGreaterThan(1.0);

    // Once the threatening missile is destroyed, MAX clears its post-notch hold immediately!
    sideMsl.active = false;
    for (let i = 0; i < 8; i++) world.step(SIM_DT);
    expect(jet.aiNotchCommitTimer).toBe(0);
  });

  it('MAX skips CHAFF_SEDUCED duds, snaps to intercept ±22° active Pitbulls, and avoids enemy SAM bubble', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const jet = world.aircraft[1];
    const enemy = world.aircraft[16];
    setFighter1Strategy(jet, 'MAX');
    jet.aiBurstCooldown = 0;
    jet.fireCooldown = 0;
    jet.pos = { x: 0, y: 7800, z: 18000 };
    jet.heading = 0;
    jet.targetHeading = 0;
    jet.pitch = 0;
    jet.vel = { x: 0, y: 0, z: -590 };
    jet.speed = 590;

    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 7800, z: -48000 };
    enemy.heading = 0; // Facing away so enemy radar does NOT break dud out of CHAFF_SEDUCED via datalink
    enemy.vel = { x: 0, y: 0, z: -500 };
    enemy.speed = 500;

    // 1) CHAFF_SEDUCED missile right in front of nose: MAX must NOT waste an interceptor on it!
    const dud = world.allocMissileSlot()!;
    dud.active = true;
    dud.kind = 'ARM1D';
    dud.team = 1;
    dud.shooterId = enemy.id;
    dud.targetId = jet.id;
    dud.targetIsMissile = false;
    dud.guidance = 'CHAFF_SEDUCED';
    dud.seducedTimer = 2.0;
    dud.seducedPos = { x: 0, y: 7800, z: 14000 };
    dud.pos = { x: 0, y: 7800, z: 10000 };
    dud.prevPos = { ...dud.pos };
    dud.vel = { x: 0, y: 0, z: 780 };
    dud.speed = 780;

    const beforeDud = jet.missilesLeft;
    for (let i = 0; i < 8; i++) world.step(SIM_DT);
    expect(jet.missilesLeft).toBe(beforeDud);
    dud.active = false;

    // 2) Active Pitbull ~18° off nose at 11 km: MAX snaps toward it and fires an interceptor!
    const threat = world.allocMissileSlot()!;
    threat.active = true;
    threat.kind = 'ARM1D';
    threat.team = 1;
    threat.shooterId = enemy.id;
    threat.targetId = jet.id;
    threat.threatenedTargetId = jet.id;
    threat.targetIsMissile = false;
    threat.guidance = 'ACTIVE';
    threat.pos = { x: jet.pos.x + 3400, y: jet.pos.y, z: jet.pos.z - 10500 };
    threat.prevPos = { ...threat.pos };
    threat.vel = { x: -280, y: 0, z: 860 };
    threat.speed = 905;

    let intercepted = false;
    for (let i = 0; i < 40; i++) {
      world.step(SIM_DT);
      if (
        world.missiles.some(
          (m) => m.active && m.shooterId === jet.id && m.targetIsMissile && m.targetId === threat.id
        )
      ) {
        intercepted = true;
        break;
      }
    }
    expect(intercepted).toBe(true);

    // 3) Enemy Main Airfield SAM bubble keepout (<10 km from Red main at Z=-58000): MAX turns away!
    threat.active = false;
    jet.aiNotchCommitTimer = 0;
    jet.pos = { x: 2000, y: 6500, z: -49500 };
    jet.heading = 0; // Heading straight into Red main airfield (-Z)
    jet.targetHeading = 0;
    jet.vel = { x: 0, y: 0, z: -580 };
    jet.speed = 580;
    for (let i = 0; i < 60; i++) world.step(SIM_DT);
    expect(Math.abs(jet.targetHeading)).toBeGreaterThan(0.08);
    expect(Math.abs(jet.heading)).toBeGreaterThan(0.06);
  });

  it('defaults to holdToSteer=true & invertPitch=true and persists user settings safely', () => {
    const defaults = createDefaultSettings();
    expect(defaults.holdToSteer).toBe(true);
    expect(defaults.invertPitch).toBe(true);

    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };

    const custom = {
      ...defaults,
      holdToSteer: false,
      invertPitch: false,
      radarMode: 'PPI' as const,
      radarTrackMissiles: true,
      ecoMode: true,
      fpsCap: 30 as const,
      mouseSensitivity: 1.7,
      audioVolume: 0.8,
      friendlyPitbull: true,
    };
    saveSettings(custom, fakeStorage);
    expect(loadSavedSettings(fakeStorage)).toEqual(custom);

    // Corrupted JSON falls back safely to defaults
    fakeStorage.setItem('missile-rush-settings-v1', '{broken-json');
    expect(loadSavedSettings(fakeStorage)).toEqual(defaults);
  });

  it('DECK_HUGGER hugs multipath deck without terrain crashes across mountains, steep dives, damaged airframes, and RWR warnings', () => {
    const world = new SimulationWorld();
    world.resetMatch(16);

    // Keep 4 diverse blue DECK_HUGGER testers + 1 passive enemy + 1 active Pitbull missile threat
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i > 3 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    const testers = [world.aircraft[0], world.aircraft[1], world.aircraft[2], world.aircraft[3]];
    for (const ac of testers) {
      ac.isPlayer = false;
      ac.strategy = 'DECK_HUGGER';
      ac.missilesLeft = 10;
      ac.aiBurstCooldown = 9999;
      ac.heading = 0;
      ac.targetHeading = 0;
    }

    // 0: Normal dive from spawn altitude straight toward West Alpine peaks
    testers[0].pos = { x: -24000, y: 6600, z: 34000 };
    // 1: Steep high-speed dive recovery from 1000m AGL
    const t1g = getTerrainHeight(-18000, 18000);
    testers[1].pos = { x: -18000, y: t1g + 1000, z: 18000 };
    testers[1].pitch = -0.60;
    testers[1].targetPitch = -0.60;
    testers[1].speed = 700;
    testers[1].vel = { x: 0, y: -700 * Math.sin(0.60), z: -700 * Math.cos(0.60) };
    // 2: Damaged airframe (reduced lift/turn G) over rolling hills
    testers[2].pos = { x: -14000, y: 2600, z: 32000 };
    testers[2].airframeHp = 25;
    // 3: Low altitude under active Pitbull RWR missile warning (previously dove -0.48 into dirt!)
    const t3g = getTerrainHeight(0, 10000);
    testers[3].pos = { x: 0, y: t3g + 140, z: 10000 };
    testers[3].aiCrankSign = 1; // deterministic East beam over moderate terrain (avoid flaky random West peak entry)
    testers[3].speed = 560;
    testers[3].vel = { x: 0, y: 0, z: -560 };

    const enemy = world.aircraft[16];
    enemy.isPlayer = true;
    enemy.pos = { x: 0, y: 6600, z: -30000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 0 };
    enemy.speed = 300;

    const threat = world.allocMissileSlot()!;
    threat.active = true;
    threat.kind = 'ARM1D';
    threat.team = 1;
    threat.shooterId = 16;
    threat.targetId = testers[3].id;
    threat.targetIsMissile = false;
    threat.guidance = 'ACTIVE';
    threat.pos = { x: -120, y: t3g + 600, z: -2000 };
    threat.prevPos = { ...threat.pos };
    threat.vel = { x: 0, y: 0, z: 850 };
    threat.speed = 850;

    let terrainCrashes = 0;
    world.callbacks.onAircraftKilled = (_killer, _victim, weapon) => {
      if (weapon === 'TERRAIN') terrainCrashes++;
    };

    let t3LowSamples = 0;
    let t3MultipathSamples = 0;
    for (let tick = 0; tick < 30 * 50; tick++) {
      world.step(SIM_DT);
      if (tick > 30 * 10 && testers[3].lifeState === 'ALIVE') {
        const agl3 = testers[3].pos.y - getTerrainHeight(testers[3].pos.x, testers[3].pos.z);
        t3LowSamples++;
        if (agl3 < ARM1D_MULTIPATH_ALT) t3MultipathSamples++;
      }
    }

    expect(terrainCrashes).toBe(0);
    for (const ac of testers) {
      expect(ac.lifeState).toBe('ALIVE');
    }
    expect(t3LowSamples).toBeGreaterThan(0);
    // Multipath ratio depends on terrain relief along the random evasion track; assert strong low-alt hugging
    // while guaranteeing zero terrain crashes across all 4 stress scenarios.
    expect(t3MultipathSamples / t3LowSamples).toBeGreaterThan(0.25);
  });

  it('force-spots enemies within 8.5 km of ANY alive friendly aircraft even outside radar', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const player = world.aircraft[0];
    const ally = world.aircraft[1];
    const enemy = world.aircraft[16];

    // Player is 40 km away (outside radar), ally is 8.0 km away -> enemy MUST be spotted!
    player.pos = { x: 0, y: 6600, z: 40000 };
    ally.pos = { x: 0, y: 6600, z: 8000 };
    enemy.pos = { x: 0, y: 6600, z: 0 };
    expect(isEnemySpottedByFriendly(enemy, world.aircraft, 0)).toBe(true);

    // Move ally to 9.0 km away -> no longer spotted
    ally.pos = { x: 0, y: 6600, z: 9000 };
    expect(isEnemySpottedByFriendly(enemy, world.aircraft, 0)).toBe(false);

    // Move ally within 8.5 km but mark it DYING/DEAD -> dead friendlies cannot spot
    ally.pos = { x: 0, y: 6600, z: 5000 };
    ally.lifeState = 'DEAD';
    expect(isEnemySpottedByFriendly(enemy, world.aircraft, 0)).toBe(false);
  });

  it('supports asymmetric custom matches (8v32, exact strategy counts, independent altitude & distance)', () => {
    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.blue.teamSize = 8;
    cfg.blue.spawnAlt = 3200;
    cfg.blue.spawnDistKm = 22;
    cfg.blue.spawnWidthKm = 4; // Dense 4 km formation (±2 km)
    cfg.blue.strategyCounts.DS41F1214 = 2;
    cfg.blue.strategyCounts.GEMINI_NEON = 3;
    cfg.blue.strategyCounts.DECK_HUGGER = 3;

    cfg.red.teamSize = 32;
    cfg.red.spawnAlt = 8800;
    cfg.red.spawnDistKm = 46;
    cfg.red.spawnWidthKm = 50; // Wide 50 km formation (±25 km)
    cfg.red.strategyCounts.BVR_SNIPER = 12;
    cfg.red.strategyCounts.FLANKER = 20;

    world.resetMatch(8, cfg);

    const blue = world.aircraft.filter((a) => a.team === 0);
    const red = world.aircraft.filter((a) => a.team === 1);
    expect(blue.length).toBe(8);
    expect(red.length).toBe(32);
    expect(world.aircraft.length).toBe(40);
    expect(world.customConfig).not.toBeNull();

    expect(blue.filter((a) => a.strategy === 'DS41F1214').length).toBe(2);
    expect(blue.filter((a) => a.strategy === 'GEMINI_NEON').length).toBe(3);
    expect(blue.filter((a) => a.strategy === 'DECK_HUGGER').length).toBe(3);
    expect(red.filter((a) => a.strategy === 'BVR_SNIPER').length).toBe(12);
    expect(red.filter((a) => a.strategy === 'FLANKER').length).toBe(20);

    // Check independent altitudes, distances & spawn widths
    expect(blue[0].pos.y).toBeCloseTo(3200, 0);
    expect(blue[0].pos.z).toBeCloseTo(22000, -3);
    expect(red[0].pos.y).toBeGreaterThan(7500);
    expect(red[0].pos.z).toBeLessThan(-44000);
    const blueMaxAbsX = Math.max(...blue.map((a) => Math.abs(a.pos.x)));
    const redMaxAbsX = Math.max(...red.map((a) => Math.abs(a.pos.x)));
    expect(blueMaxAbsX).toBeLessThanOrEqual(2400);
    expect(redMaxAbsX).toBeGreaterThan(22000);
    expect(redMaxAbsX).toBeLessThanOrEqual(26000);

    // Ensure sequential unique IDs and safe teammate spectate cycling for asymmetric team sizes
    for (let i = 0; i < world.aircraft.length; i++) {
      expect(world.aircraft[i].id).toBe(i);
    }
    world.aircraft[0].lifeState = 'DEAD';
    const nextAlly = world.findNextLivingTeammate(0, 1);
    expect(nextAlly).toBeGreaterThanOrEqual(1);
    expect(nextAlly).toBeLessThan(8);
    expect(world.aircraft[nextAlly].team).toBe(0);

    // Ensure 1v4 custom teams are supported and symmetrically centered
    const duelCfg = createDefaultCustomMatchConfig();
    duelCfg.blue.teamSize = 1;
    duelCfg.red.teamSize = 4;
    duelCfg.red.spawnWidthKm = 8;
    world.resetMatch(1, duelCfg);
    expect(world.aircraft.length).toBe(5);
    expect(world.aircraft[0].pos.x).toBe(0);
    const redXs = world.aircraft.slice(1).map((a) => a.pos.x);
    expect(Math.min(...redXs)).toBeLessThan(-2000);
    expect(Math.max(...redXs)).toBeGreaterThan(2000);

    // Ensure spawnOffsetXKm and spawnRotationDeg shift center and rotate formation & heading
    const rotCfg = createDefaultCustomMatchConfig();
    rotCfg.blue.teamSize = 4;
    rotCfg.blue.spawnDistKm = 20;
    rotCfg.blue.spawnWidthKm = 12;
    rotCfg.blue.spawnOffsetXKm = 15;
    rotCfg.blue.spawnRotationDeg = 90; // Blue base 0° + 90° -> heading +PI/2 (East, line runs N-S!)
    rotCfg.red.teamSize = 1;
    rotCfg.red.spawnOffsetXKm = -10;
    rotCfg.red.spawnRotationDeg = -90;
    world.resetMatch(4, rotCfg);
    const blueTeam = world.aircraft.slice(0, 4);
    const avgBlueX = blueTeam.reduce((s, a) => s + a.pos.x, 0) / 4;
    const blueZSpan = Math.max(...blueTeam.map((a) => a.pos.z)) - Math.min(...blueTeam.map((a) => a.pos.z));
    expect(avgBlueX).toBeGreaterThan(14000);
    expect(avgBlueX).toBeLessThan(16000);
    expect(blueZSpan).toBeGreaterThan(10000); // Rotated formation line spans ~12 km along Z!
    expect(blueTeam[0].heading).toBeCloseTo(Math.PI / 2, 4);
    expect(world.aircraft[4].pos.x).toBeCloseTo(-10000, -1);
    expect(world.aircraft[4].heading).toBeCloseTo(Math.PI / 2, 4);

    // Ensure standard resetMatch clears customConfig cleanly
    world.resetMatch(16);
    expect(world.customConfig).toBeNull();
    expect(world.aircraft.length).toBe(32);
  });

  it('allows spectating teammates with Q/E and returning to own jet with U during AI or RTB takeover', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i > 2 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const p = world.getPlayer();

    // Manual flight: not under autopilot, camera stays on own jet
    expect(world.isPlayerUnderAutopilot()).toBe(false);
    expect(world.getCameraSubject().id).toBe(p.id);
    world.spectateId = 1;
    expect(world.getCameraSubject().id).toBe(p.id);
    expect(world.spectateId).toBe(p.id);

    // AI takeover: can cycle to teammate #1 and back with returnToPlayerCamera (U)
    world.cyclePlayerAiMode();
    expect(world.isPlayerUnderAutopilot()).toBe(true);
    world.cycleSpectate(1);
    expect(world.isSpectatingTeammate()).toBe(true);
    expect(world.getCameraSubject().id).toBe(1);
    world.cycleSpectate(1);
    expect(world.getCameraSubject().id).toBe(2);
    expect(world.returnToPlayerCamera()).toBe(true);
    expect(world.isSpectatingTeammate()).toBe(false);
    expect(world.getCameraSubject().id).toBe(p.id);

    // Cancelling AI snaps camera back automatically even while viewing teammate
    world.cycleSpectate(1);
    expect(world.getCameraSubject().id).toBe(1);
    world.cancelPlayerAiMode();
    expect(world.getCameraSubject().id).toBe(p.id);

    // RTB takeover: can cycle to teammate and return with U; DYING snaps back to own jet
    engageRTB(p, 'FORWARD');
    expect(world.isPlayerUnderAutopilot()).toBe(true);
    world.cycleSpectate(1);
    expect(world.isSpectatingTeammate()).toBe(true);
    expect(world.getCameraSubject().id).toBe(1);
    expect(world.returnToPlayerCamera()).toBe(true);
    expect(world.getCameraSubject().id).toBe(p.id);

    world.cycleSpectate(1);
    p.lifeState = 'DYING';
    expect(world.getCameraSubject().id).toBe(p.id);
  });

  it('keeps DS41F1214 v3 selectable as an explicit DS41 comparison strategy', () => {
    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.blue.teamSize = 8;
    cfg.blue.strategyCounts.DS41F1214 = 4;
    cfg.blue.strategyCounts.DS41F1214_V3 = 4;
    world.resetMatch(8, cfg);

    const blue = world.aircraft.filter((a) => a.team === 0);
    expect(blue.filter((a) => a.strategy === 'DS41F1214').length).toBe(4);
    expect(blue.filter((a) => a.strategy === 'DS41F1214_V3').length).toBe(4);
  });

  it('assigns dorsal DeepSeek, Gemini, and MAX logos strictly to matching AI-controlled aircraft', () => {
    const world = new SimulationWorld();
    const p = world.getPlayer();
    const npc = world.aircraft[1];

    p.strategy = 'MAX';
    expect(getAiLogoBrand(p, false)).toBe('NONE');     // Manual player: no AI logo
    expect(getAiLogoBrand(p, true)).toBe('MAX');       // AI takeover: MAX emblem!

    p.strategy = 'DS41F1214';
    expect(getAiLogoBrand(p, false)).toBe('NONE');     // Manual player: no AI logo
    expect(getAiLogoBrand(p, true)).toBe('DEEPSEEK');  // AI takeover: DeepSeek logo!

    p.strategy = 'DS41F1214_V3';
    expect(getAiLogoBrand(p, true)).toBe('DEEPSEEK');

    p.strategy = 'GEMINI_NEON';
    expect(getAiLogoBrand(p, false)).toBe('NONE');
    expect(getAiLogoBrand(p, true)).toBe('GEMINI');

    npc.isPlayer = false;
    npc.strategy = 'MAX';
    expect(getAiLogoBrand(npc, false)).toBe('MAX');
    npc.strategy = 'DS41F1214';
    expect(getAiLogoBrand(npc, false)).toBe('DEEPSEEK');
    npc.strategy = 'GEMINI_NEON';
    expect(getAiLogoBrand(npc, false)).toBe('GEMINI');
    npc.strategy = 'FLANKER';
    expect(getAiLogoBrand(npc, false)).toBe('NONE');
  });

  it('supports spectator mode in custom matches: pure AI, no aircraft control, and T switches spectate team', () => {
    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.blue.teamSize = 8;
    cfg.red.teamSize = 8;
    cfg.blue.strategyCounts.DECK_HUGGER = 8;
    cfg.red.strategyCounts.FLANKER = 8;
    cfg.spectatorMode = true;

    world.resetMatch(8, cfg);

    expect(world.spectatorMode).toBe(true);
    expect(world.spectateTeam).toBe(0);
    expect(world.playerId).toBe(-1);
    expect(world.aircraft.every((ac) => !ac.isPlayer)).toBe(true);
    expect(world.aircraft[0].callsign).not.toBe('YOU');

    // Player takeover / AI toggle / return-to-player controls are completely disabled
    expect(world.takeoverTeammate(1)).toBe(false);
    expect(world.cyclePlayerAiMode().active).toBe(false);
    expect(world.playerAiControl).toBe(false);
    expect(world.returnToPlayerCamera()).toBe(false);

    // Blue #01 is actively controlled by AI (DECK_HUGGER dives on its own)
    const blue0 = world.aircraft[0];
    const startAlt = blue0.pos.y;
    for (let i = 0; i < 60; i++) world.step(SIM_DT);
    expect(blue0.pos.y).toBeLessThan(startAlt - 150);

    // Cycle within Blue team (team 0)
    const firstBlueId = world.getCameraSubject().id;
    expect(world.getCameraSubject().team).toBe(0);
    world.cycleSpectate(1);
    expect(world.getCameraSubject().team).toBe(0);
    expect(world.getCameraSubject().id).not.toBe(firstBlueId);

    // Press [T] -> switch spectated team to Red (team 1)
    expect(world.switchSpectateTeam()).toBe(true);
    expect(world.spectateTeam).toBe(1);
    const firstRed = world.getCameraSubject();
    expect(firstRed.team).toBe(1);

    // Cycle within Red team
    world.cycleSpectate(1);
    expect(world.getCameraSubject().team).toBe(1);
    expect(world.getCameraSubject().id).not.toBe(firstRed.id);

    // If current spectated aircraft dies, camera moves to another living aircraft on the same team
    const watchedRed = world.getCameraSubject();
    watchedRed.lifeState = 'DEAD';
    const nextRed = world.getCameraSubject();
    expect(nextRed.team).toBe(1);
    expect(nextRed.lifeState).toBe('ALIVE');
    expect(nextRed.id).not.toBe(watchedRed.id);

    // If entire Red team dies, camera falls back to Blue team and switchSpectateTeam returns false
    for (const ac of world.aircraft) {
      if (ac.team === 1) ac.lifeState = 'DEAD';
    }
    expect(world.getCameraSubject().team).toBe(0);
    expect(world.spectateTeam).toBe(0);
    expect(world.switchSpectateTeam()).toBe(false);

    // Standard resetMatch exits spectator mode cleanly
    world.resetMatch(16);
    expect(world.spectatorMode).toBe(false);
    expect(world.playerId).toBe(0);
    expect(world.aircraft[0].isPlayer).toBe(true);
    expect(world.aircraft[0].callsign).toBe('YOU');
  });

  it('supports custom team names with sanitization and resets to BLUE/RED in standard matches', () => {
    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.blue.name = '  Apex 蓝鹰  ';
    cfg.red.name = 'Neon 红龙超长名称测试1234567890';
    world.resetMatch(16, cfg);

    expect(world.teamNames[0]).toBe('Apex 蓝鹰');
    expect(world.teamNames[1]).toBe('Neon 红龙超长名称测试1234567'.slice(0, 20));
    expect(world.getTeamName(0)).toBe('Apex 蓝鹰');
    expect(world.getTeamName(1).length).toBeLessThanOrEqual(20);

    // Blank team names fall back to defaults
    expect(sanitizeTeamName('   ', 'BLUE')).toBe('BLUE');
    expect(sanitizeTeamName(null, 'RED')).toBe('RED');

    // Standard match restores defaults
    world.resetMatch(16);
    expect(world.teamNames).toEqual(['BLUE', 'RED']);
  });

  it('supports arbitrary custom team sizes from 1 to 32 with safe clamping', () => {
    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = true;
    cfg.blue.teamSize = 3;
    cfg.red.teamSize = 13;
    world.resetMatch(3, cfg);

    expect(world.aircraft.filter((a) => a.team === 0).length).toBe(3);
    expect(world.aircraft.filter((a) => a.team === 1).length).toBe(13);
    expect(world.aircraft.length).toBe(16);

    // Out-of-range sizes clamp safely to [1, 32]
    const clampedCfg = createDefaultCustomMatchConfig();
    clampedCfg.spectatorMode = true;
    clampedCfg.blue.teamSize = 0;
    clampedCfg.red.teamSize = 99;
    world.resetMatch(0, clampedCfg);

    expect(world.aircraft.filter((a) => a.team === 0).length).toBe(1);
    expect(world.aircraft.filter((a) => a.team === 1).length).toBe(32);
    expect(world.aircraft.length).toBe(33);
  });

  it('supports customizable player ID/callsign with persistence and sanitization', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const world = new SimulationWorld();
    expect(world.settings.playerCallsign).toBe('YOU');
    world.settings.playerCallsign = '  Maverick_01  ';
    saveSettings(world.settings, fakeStorage);

    const loaded = loadSavedSettings(fakeStorage);
    expect(loaded.playerCallsign).toBe('Maverick_01');

    world.settings.playerCallsign = loaded.playerCallsign;
    world.resetMatch(4);
    expect(world.aircraft[0].isPlayer).toBe(true);
    expect(world.aircraft[0].callsign).toBe('Maverick_01');

    // Blank value falls back to default 'YOU'
    world.settings.playerCallsign = '   ';
    world.resetMatch(4);
    expect(world.aircraft[0].callsign).toBe('YOU');
  });

  it('cycles player AI takeover using customizable settings.aiTakeoverOrder and persists safely', () => {
    const customOrder = [...DEFAULT_AI_STRATEGY_ORDER].reverse();
    const world = new SimulationWorld();
    world.settings.aiTakeoverOrder = customOrder;

    for (let i = 0; i < customOrder.length; i++) {
      const res = world.cyclePlayerAiMode();
      expect(res.active).toBe(true);
      expect(res.strategy).toBe(customOrder[i]);
      expect(world.getPlayer().strategy).toBe(customOrder[i]);
    }
    // After final item in custom order, wraps back to first enabled item
    const wrapped = world.cyclePlayerAiMode();
    expect(wrapped.active).toBe(true);
    expect(wrapped.strategy).toBe(customOrder[0]);
    expect(world.playerAiControl).toBe(true);

    // Disabled strategies are skipped during cycling
    world.cancelPlayerAiMode();
    world.settings.aiTakeoverOrder = [...DEFAULT_AI_STRATEGY_ORDER];
    world.settings.aiTakeoverDisabled = DEFAULT_AI_STRATEGY_ORDER.filter(
      (s) => s !== 'MAX' && s !== 'GEMINI_NEON'
    );
    expect(world.cyclePlayerAiMode().strategy).toBe('MAX');
    expect(world.cyclePlayerAiMode().strategy).toBe('GEMINI_NEON');
    expect(world.cyclePlayerAiMode().strategy).toBe('MAX');

    // Sanitizer handles duplicates, unknown strings, and missing items
    const repaired = sanitizeAiStrategyOrder(['GEMINI_NEON', 'INVALID_X', 'GEMINI_NEON', 'FLANKER']);
    expect(repaired[0]).toBe('GEMINI_NEON');
    expect(repaired[1]).toBe('FLANKER');
    expect(repaired.length).toBe(DEFAULT_AI_STRATEGY_ORDER.length);
    expect(new Set(repaired).size).toBe(DEFAULT_AI_STRATEGY_ORDER.length);

    // Settings persistence round-trips aiTakeoverOrder
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    const s = createDefaultSettings();
    s.aiTakeoverOrder = customOrder;
    saveSettings(s, fakeStorage);
    expect(loadSavedSettings(fakeStorage).aiTakeoverOrder).toEqual(customOrder);
  });

  it('loads and parses user-editable NPC callsigns from public/npc-names.json', () => {
    const raw = npcNamesJson;

    const parsed = parseCallsignPool(raw);
    expect(parsed.length).toBeGreaterThanOrEqual(64);
    expect(new Set(parsed).size).toBe(parsed.length);

    // Supports both plain arrays and { callsigns } objects, trimming blanks and deduplicating
    expect(parseCallsignPool(['  Alpha ', '', 'Beta', 'Alpha', 123])).toEqual(['Alpha', 'Beta']);

    setCallsignPool(['CustomOne', 'CustomTwo']);
    const picked = pickUniqueCallsigns(4);
    expect(picked.slice(0, 2).sort()).toEqual(['CustomOne', 'CustomTwo']);
    expect(picked[2]).toBe('PILOT_3');
    expect(picked[3]).toBe('PILOT_4');

    // Restore full JSON pool
    setCallsignPool(raw);
    const full = pickUniqueCallsigns(64);
    expect(new Set(full).size).toBe(64);
    expect(full.every((n) => parsed.includes(n))).toBe(true);
  });

  it('rolls airframe at 90° per 1.0s to align with G-load direction and reports >1G during dives', () => {
    const world = new SimulationWorld();
    const ac = world.getPlayer();
    const field = world.airfields[0];
    const noopCallbacks = {
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
    };

    // 1) Hard level right turn at supersonic speed: rolls negative (right wing down) near -85°
    // at an exact rate limit of 90° / 1.0s (PI/2 rad/s)
    ac.pos = { x: 0, y: 6600, z: 0 };
    ac.heading = 0;
    ac.pitch = 0;
    ac.roll = 0;
    ac.speed = 550;
    ac.airframeHp = 100;
    ac.targetHeading = Math.PI / 2;
    ac.targetPitch = 0;

    stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    expect(ac.roll).toBeCloseTo(-JET_ROLL_RATE_RAD * SIM_DT, 5);
    expect(ac.roll).toBeLessThan(0); // Right turn -> right wing down (-roll in YXZ)

    // After 1.0s (30 ticks total), should be aligned past -80° (nearly perpendicular to horizon)
    for (let i = 1; i < 30; i++) {
      ac.targetHeading = wrapAngle(ac.heading + Math.PI / 2);
      stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    }
    expect(ac.roll).toBeLessThan(-1.38); // Far beyond the old 20°~30° supersonic bank!
    expect(ac.roll).toBeGreaterThan(-Math.PI / 2);

    // 2) Aggressive push-over (negative G dive): rolls toward inverted (±PI) at exact 90°/1.0s
    // and reports high G-load magnitude (> 1G) instead of clamping downward pitch rate to 0
    ac.heading = 0;
    ac.pitch = 0;
    ac.roll = 0;
    ac.currentG = 1;
    ac.speed = 550;
    ac.targetHeading = 0;
    ac.targetPitch = -0.8;

    stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    expect(Math.abs(ac.roll)).toBeCloseTo(JET_ROLL_RATE_RAD * SIM_DT, 5);

    // After 30 ticks (1.0s total), rolled ~90° toward inverted and G-load clearly > 1G
    for (let i = 1; i < 30; i++) {
      ac.targetPitch = ac.pitch - 0.8;
      stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    }
    expect(Math.abs(ac.roll)).toBeCloseTo(Math.PI / 2, 2);
    expect(ac.currentG).toBeGreaterThan(5.0);

    // 3) Roll recovery waits 0.75s after stopping turn, then rolls back at 2/3 speed (60°/s)
    ac.heading = 0;
    ac.pitch = 0;
    ac.roll = 0;
    ac.speed = 550;
    ac.airframeHp = 100;
    ac.targetHeading = 0.8;
    ac.targetPitch = 0;
    stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    expect(ac.rollLevelHoldTimer).toBe(0.75);

    ac.heading = 0;
    ac.pitch = 0;
    ac.roll = -1.2;
    ac.rollLevelHoldTimer = 0.75;
    ac.speed = 550;
    ac.airframeHp = 100;
    ac.targetHeading = 0;
    ac.targetPitch = 0;

    // During the 0.75s hold delay (23 ticks at 30 Hz), roll stays banked at -1.2 rad
    for (let i = 0; i < 23; i++) {
      stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    }
    expect(ac.roll).toBeCloseTo(-1.2, 5);
    expect(ac.rollLevelHoldTimer).toBe(0);

    // Once the 0.75s delay expires, roll recovers toward level at 60°/s (2/3 of 90°/s)
    stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    expect(ac.roll).toBeCloseTo(-1.2 + ((JET_ROLL_RATE_RAD * 2) / 3) * SIM_DT, 5);

    // 4) Stall drop: gravity-induced negative pitch rate must NOT flip wings upside down
    ac.heading = 0;
    ac.pitch = 0;
    ac.roll = 0;
    ac.speed = 40; // Deep stall (well below 1G stall speed)
    ac.targetHeading = 0;
    ac.targetPitch = 0.2;

    for (let i = 0; i < 30; i++) {
      stepAircraftFlight(ac, field, SIM_DT, noopCallbacks);
    }
    expect(Math.abs(ac.roll)).toBeLessThan(0.5);
  });

  it('supports card-based custom match allocations with independent loadouts, player slot reservation, and locked strategy exclusion', () => {
    const world = new SimulationWorld();
    const defaults = createDefaultCustomMatchConfig();
    expect(defaults.blue.strategyCards).toEqual([]);
    expect(defaults.red.strategyCards).toEqual([]);

    // Non-spectator Blue (8 jets = 1 player + 7 AI):
    // Card 1: 2x MAX with 10xARM1D (locked)
    // Card 2: 2x MAX with 8xARM1D_2xIRS1M (locked)
    // Card 3: 0x FLANKER (locked -> banned from random remaining 3 slots)
    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = false;
    cfg.blue.teamSize = 8;
    cfg.blue.strategyCards = [
      { id: 'b1', strategy: 'MAX', count: 2, loadout: '10xARM1D', locked: true },
      { id: 'b2', strategy: 'MAX', count: 2, loadout: '8xARM1D_2xIRS1M', locked: true },
      { id: 'b3', strategy: 'FLANKER', count: 0, loadout: 'AUTO', locked: true },
    ];
    cfg.red.teamSize = 16;
    cfg.red.strategyCards = [
      { id: 'r1', strategy: 'DECK_HUGGER', count: 4, loadout: '8xARM1D_2xIRS1M', locked: true },
    ];

    world.settings.playerLoadout = '10xARM1D';
    world.resetMatch(8, cfg);

    const bluePlayer = world.aircraft[0];
    const blueAi = world.aircraft.slice(1, 8);
    const redAi = world.aircraft.slice(8, 24);

    expect(bluePlayer.isPlayer).toBe(true);
    expect(bluePlayer.maxArm1d).toBe(10);
    expect(bluePlayer.maxIrs1m).toBe(0);

    // Exact counts and independent loadouts for Blue AI slots (player slot never eats a card!)
    const blueMax = blueAi.filter((a) => a.strategy === 'MAX');
    expect(blueMax.length).toBe(4);
    expect(blueMax.filter((a) => a.maxArm1d === 10 && a.maxIrs1m === 0 && a.loadoutLocked).length).toBe(2);
    expect(blueMax.filter((a) => a.maxArm1d === 8 && a.maxIrs1m === 2 && a.loadoutLocked).length).toBe(2);

    // Locked count-0 strategy must never appear in random remaining slots
    expect(blueAi.filter((a) => a.strategy === 'FLANKER').length).toBe(0);

    // Red locked DECK_HUGGER to exactly 4 with mixed loadout; remaining 12 must have zero extra DECK_HUGGER
    const redDeck = redAi.filter((a) => a.strategy === 'DECK_HUGGER');
    expect(redDeck.length).toBe(4);
    expect(redDeck.every((a) => a.maxArm1d === 8 && a.maxIrs1m === 2 && a.loadoutLocked)).toBe(true);

    // All random strategies locked with remaining slots falls back safely without undefined strategies
    const allLockedCfg = createDefaultCustomMatchConfig();
    allLockedCfg.spectatorMode = true;
    allLockedCfg.blue.teamSize = 16;
    allLockedCfg.blue.strategyCards = RANDOM_STRATEGIES.map((s, idx) => ({
      id: `lock-${idx}`,
      strategy: s,
      count: 1,
      loadout: 'AUTO',
      locked: true,
    }));
    world.resetMatch(16, allLockedCfg);
    expect(world.aircraft.slice(0, 16).every((a) => RANDOM_STRATEGIES.includes(a.strategy))).toBe(true);
  });

  it('preserves locked custom weapon loadout for MAX across RTB rearming', () => {
    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = true;
    cfg.blue.teamSize = 4;
    cfg.blue.strategyCards = [
      { id: 'm1', strategy: 'MAX', count: 4, loadout: '8xARM1D_2xIRS1M', locked: true },
    ];
    world.resetMatch(4, cfg);

    const jet = world.aircraft[0];
    expect(jet.strategy).toBe('MAX');
    expect(jet.maxArm1d).toBe(8);
    expect(jet.maxIrs1m).toBe(2);
    expect(jet.loadoutLocked).toBe(true);

    const field = world.getTargetAirfield(jet);
    const noopRearmCallbacks = {
      onGroundCrash: () => {},
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
      onAirfieldStopped: () => {},
    };
    for (let trial = 0; trial < 20; trial++) {
      jet.rtbState = 'REARMING';
      jet.rtbTimer = 0.01;
      jet.missilesLeft = 0;
      jet.irs1mLeft = 0;
      stepAircraftFlight(jet, field, SIM_DT, noopRearmCallbacks);
      expect(jet.maxArm1d).toBe(8);
      expect(jet.maxIrs1m).toBe(2);
      expect(jet.missilesLeft).toBe(8);
      expect(jet.irs1mLeft).toBe(2);
    }
  });

  it('adds TARGET_DRONE as a card-only non-attacking shuttle patrol AI', () => {
    expect(RANDOM_STRATEGIES).not.toContain('TARGET_DRONE');

    const world = new SimulationWorld();
    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = true;
    cfg.blue.teamSize = 4;
    cfg.blue.spawnAlt = 5400;
    cfg.blue.spawnDistKm = 20;
    cfg.blue.spawnWidthKm = 16;
    cfg.blue.strategyCards = [
      { id: 'd1', strategy: 'TARGET_DRONE', count: 4, loadout: '10xARM1D', locked: true },
    ];
    cfg.red.teamSize = 4;
    cfg.red.spawnAlt = 5400;
    cfg.red.spawnDistKm = 20;
    cfg.red.spawnWidthKm = 8; // ±4 km around X=10 km
    cfg.red.spawnOffsetXKm = 10;
    cfg.red.strategyCards = [
      { id: 'e1', strategy: 'FLANKER', count: 4, loadout: '10xARM1D', locked: true },
    ];

    world.resetMatch(4, cfg);
    const drone = world.aircraft[0];
    expect(drone.strategy).toBe('TARGET_DRONE');
    expect(drone.droneHomePos).toBeDefined();
    expect(drone.droneAwayPos).toBeDefined();

    // Every drone's away target lies strictly inside Red's spawn width [6000, 14000]
    for (let i = 0; i < 4; i++) {
      const away = world.aircraft[i].droneAwayPos!;
      expect(away.x).toBeGreaterThanOrEqual(6000);
      expect(away.x).toBeLessThanOrEqual(14000);
      expect(away.z).toBeCloseTo(-20000, -1);
      expect(away.y).toBeCloseTo(world.aircraft[i].droneHomePos!.y, 2);
    }

    // Never fires even with enemy dead ahead at 12 km inside nose cone
    const enemy = world.aircraft[4];
    drone.pos = { x: 10000, y: 5400, z: 0 };
    drone.droneHomePos = { x: 10000, y: 5400, z: 20000 };
    drone.droneAwayPos = { x: 10000, y: 5400, z: -20000 };
    drone.droneHeadingToAway = true;
    drone.droneLegDirX = 0;
    drone.droneLegDirZ = -1;
    drone.heading = 0;
    drone.vel = { x: 0, y: 0, z: -500 };
    enemy.pos = { x: 10000, y: 5400, z: -12000 };
    enemy.heading = Math.PI;
    enemy.vel = { x: 0, y: 0, z: 500 };

    for (let i = 0; i < 40; i++) world.step(SIM_DT);
    expect(drone.missilesLeft).toBe(10);
    expect(drone.irs1mLeft).toBe(0);
    // Holds spawn altitude steadily
    expect(Math.abs(drone.pos.y - 5400)).toBeLessThan(250);

    // Passing behind Red's spawn point flips target back toward own spawn (+Z)
    drone.pos = { x: 10000, y: 5400, z: -20500 };
    for (let i = 0; i < 10; i++) world.step(SIM_DT);
    expect(drone.droneHeadingToAway).toBe(false);
    expect(Math.abs(wrapAngle(drone.targetHeading - Math.PI))).toBeLessThan(0.1);

    // Passing behind Blue's spawn point flips target back toward enemy spawn (-Z)
    drone.pos = { x: 10000, y: 5400, z: 20500 };
    for (let i = 0; i < 10; i++) world.step(SIM_DT);
    expect(drone.droneHeadingToAway).toBe(true);
    expect(Math.abs(wrapAngle(drone.targetHeading - 0))).toBeLessThan(0.1);
  });

  it('keeps camera view direction fixed when aircraft heading changes', () => {
    const world = new SimulationWorld();
    const ac = world.getPlayer();
    ac.pos = { x: 0, y: 3000, z: 0 };
    ac.prevPos = { x: 0, y: 3000, z: 0 };
    ac.heading = 0;
    ac.prevHeading = 0;
    ac.lifeState = 'ALIVE';

    const cam = new THREE.PerspectiveCamera(62, 16 / 9, 2, 260000);
    const ctrl = new CameraController();

    ctrl.update(cam, ac, 1, 1 / 60);
    const initialDir = new THREE.Vector3();
    cam.getWorldDirection(initialDir);
    const initialPosOffset = cam.position.clone().sub(new THREE.Vector3(ac.pos.x, ac.pos.y, ac.pos.z));

    // Change aircraft heading sharply by 90 degrees without moving the mouse
    ac.prevHeading = Math.PI / 2;
    ac.heading = Math.PI / 2;
    for (let i = 0; i < 30; i++) {
      ctrl.update(cam, ac, 1, 1 / 60);
    }

    const afterTurnDir = new THREE.Vector3();
    cam.getWorldDirection(afterTurnDir);
    const afterTurnPosOffset = cam.position.clone().sub(new THREE.Vector3(ac.pos.x, ac.pos.y, ac.pos.z));

    expect(afterTurnDir.distanceTo(initialDir)).toBeLessThan(1e-5);
    expect(afterTurnPosOffset.distanceTo(initialPosOffset)).toBeLessThan(1e-5);

    // Explicit mouse look still rotates camera view direction
    ctrl.addMouseDelta(120, 0, 1.0);
    for (let i = 0; i < 30; i++) {
      ctrl.update(cam, ac, 1, 1 / 60);
    }
    const afterMouseDir = new THREE.Vector3();
    cam.getWorldDirection(afterMouseDir);
    expect(afterMouseDir.distanceTo(initialDir)).toBeGreaterThan(0.1);

    // resetBehindAircraft() re-aligns camera behind current aircraft heading
    ctrl.resetBehindAircraft();
    for (let i = 0; i < 60; i++) {
      ctrl.update(cam, ac, 1, 1 / 60);
    }
    const afterResetDir = new THREE.Vector3();
    cam.getWorldDirection(afterResetDir);
    // Heading +PI/2 faces +X
    expect(afterResetDir.x).toBeGreaterThan(0.9);
    expect(Math.abs(afterResetDir.z)).toBeLessThan(0.1);
  });
});
