import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../src/core/constants';
import { createDefaultSettings, sanitizeAircraftType } from '../src/core/settingsStorage';
import { getAircraftConfigById, getAircraftModelById } from '../src/mods/registry';
import { type FlightCallbacks, stepAircraftFlight } from '../src/sim/flightPhysics';
import {
  cycleMechanicalRadarMode,
  cycleRadarTarget,
  evaluateRadarDetection,
  getRadarScanLimits,
  setMechanicalRadarMode,
  slewMechanicalRadar,
  updateRadarsAndRWR,
} from '../src/sim/radar';
import { updateAI } from '../src/sim/ai';
import { createDefaultCustomMatchConfig, SimulationWorld } from '../src/sim/world';

describe('Fighter 2 (Mod 19 Config + Mod 20 Model) & GEMINI_NEON_F2', () => {
  it('reduces turn rate by 15% and drag/mass by 10% relative to Fighter 1 under identical flight conditions', () => {
    const world = new SimulationWorld();
    const f1 = world.aircraft[0];
    const f2 = world.aircraft[1];

    f1.aircraftType = 'FIGHTER_1';
    f2.aircraftType = 'FIGHTER_2';

    for (const ac of [f1, f2]) {
      ac.lifeState = 'ALIVE';
      ac.rtbState = 'NONE';
      ac.pos = { x: 0, y: 6500, z: 0 };
      ac.heading = 0;
      ac.targetHeading = 0.6; // hard right turn command
      ac.pitch = 0;
      ac.targetPitch = 0;
      ac.roll = 0;
      ac.speed = 460;
      ac.vel = { x: 0, y: 0, z: -460 };
      ac.throttle = 1.0;
      ac.missilesLeft = 0;
      ac.irs1mLeft = 0;
      ac.airframeHp = 100;
      ac.engineHp = 100;
    }

    const noopFlightCb: FlightCallbacks = {
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
    };

    stepAircraftFlight(f1, world.airfields[0], SIM_DT, noopFlightCb);
    stepAircraftFlight(f2, world.airfields[0], SIM_DT, noopFlightCb);

    // Turn rate strictly ~15% lower on Fighter 2
    expect(f2.heading).toBeGreaterThan(0);
    expect(f2.heading / f1.heading).toBeCloseTo(0.85, 2);

    // Straight-line acceleration test: Fighter 2 (-10% mass & drag) accelerates faster
    for (const ac of [f1, f2]) {
      ac.pos = { x: 0, y: 7000, z: 0 };
      ac.heading = 0;
      ac.targetHeading = 0;
      ac.pitch = 0;
      ac.targetPitch = 0;
      ac.roll = 0;
      ac.speed = 400;
      ac.vel = { x: 0, y: 0, z: -400 };
      ac.throttle = 1.0;
    }
    for (let i = 0; i < 60; i++) {
      stepAircraftFlight(f1, world.airfields[0], SIM_DT, noopFlightCb);
      stepAircraftFlight(f2, world.airfields[0], SIM_DT, noopFlightCb);
    }
    expect(f2.speed).toBeGreaterThan(f1.speed + 1.5);
  });

  it('enforces 50°×10° mechanical radar cone, manual arrow-key slewing, gimbal limits, and 0.75s discrete updates', () => {
    const world = new SimulationWorld();
    for (let i = 2; i < world.aircraft.length; i++) {
      world.aircraft[i].lifeState = 'DEAD';
    }

    const obs = world.aircraft[0];
    const tgt = world.aircraft[1];
    obs.team = 0;
    tgt.team = 1;
    obs.aircraftType = 'FIGHTER_2';
    tgt.aircraftType = 'FIGHTER_1';
    obs.lifeState = 'ALIVE';
    tgt.lifeState = 'ALIVE';
    obs.rtbState = 'NONE';
    tgt.rtbState = 'NONE';

    obs.pos = { x: 0, y: 6500, z: 0 };
    obs.heading = 0;
    obs.pitch = 0;
    obs.vel = { x: 0, y: 0, z: -450 };
    obs.speed = 450;
    obs.radarScanAzRad = 0;
    obs.radarScanElRad = 0;
    obs.radarUpdateTimer = 0;
    obs.tracks = [];

    // Place hot target at 80 km straight ahead -> inside max range (85 km) & inside 50°×10°
    tgt.pos = { x: 0, y: 6500, z: -80000 };
    tgt.heading = Math.PI;
    tgt.vel = { x: 0, y: 0, z: 450 };
    tgt.speed = 450;
    expect(evaluateRadarDetection(obs, tgt).detected).toBe(true);

    // Move target to +30° azimuth (outside 50° wide = ±25° centered at 0°)
    const dist = 30000;
    const az30 = (30 * Math.PI) / 180;
    tgt.pos = { x: Math.sin(az30) * dist, y: 6500, z: -Math.cos(az30) * dist };
    expect(evaluateRadarDetection(obs, tgt).detected).toBe(false);

    // Slew mechanical radar right by +20° -> center +20° covers [-5°, +45°], detects +30°!
    slewMechanicalRadar(obs, (20 * Math.PI) / 180, 0);
    expect(evaluateRadarDetection(obs, tgt).detected).toBe(true);

    // Move target +7° above horizon (outside 10° tall = ±5° centered at 0° El)
    const el7 = (7 * Math.PI) / 180;
    tgt.pos = {
      x: Math.sin(az30) * dist * Math.cos(el7),
      y: 6500 + Math.sin(el7) * dist,
      z: -Math.cos(az30) * dist * Math.cos(el7),
    };
    expect(evaluateRadarDetection(obs, tgt).detected).toBe(false);

    // Slew mechanical radar up by +6° -> center +6° covers [+1°, +11°], detects +7°!
    slewMechanicalRadar(obs, 0, (6 * Math.PI) / 180);
    expect(evaluateRadarDetection(obs, tgt).detected).toBe(true);

    // Gimbal clamp check (±50° az, ±70° el)
    const lim = getRadarScanLimits(obs);
    expect(lim.isMechanical).toBe(true);
    slewMechanicalRadar(obs, 10, -10);
    expect(obs.radarScanAzRad).toBeCloseTo((50 * Math.PI) / 180, 5);
    expect(obs.radarScanElRad).toBeCloseTo((-70 * Math.PI) / 180, 5);

    // 0.75s discrete target refresh interval check
    obs.radarScanAzRad = 0;
    obs.radarScanElRad = 0;
    obs.radarUpdateTimer = 0;
    obs.tracks = [];
    tgt.pos = { x: 0, y: 6500, z: -30000 };
    tgt.vel = { x: 0, y: 0, z: 450 };

    const noopChaff = () => {};
    // Before 0.75s has elapsed (0.50s), no new sweep fires yet
    updateRadarsAndRWR([obs, tgt], [], 0.5, 0.5, noopChaff, false);
    expect(obs.tracks.length).toBe(0);

    // Crossing 0.75s fires sweep #1 and captures snapshot at z = -30000
    updateRadarsAndRWR([obs, tgt], [], 0.76, 0.26, noopChaff, false);
    expect(obs.tracks.length).toBe(1);
    expect(obs.tracks[0].z).toBeCloseTo(-30000, 3);
    expect(obs.tracks[0].sampleAge).toBe(0);

    // Target moves significantly between sweeps (0.40s later) -> held snapshot does NOT jump yet
    tgt.pos.z = -28000;
    updateRadarsAndRWR([obs, tgt], [], 1.16, 0.4, noopChaff, false);
    expect(obs.tracks[0].z).toBeCloseTo(-30000, 3);
    expect(obs.tracks[0].sampleAge).toBeGreaterThan(0.35);

    // Next 0.75s tick fires sweep #2 -> track refreshes to new target position!
    updateRadarsAndRWR([obs, tgt], [], 1.52, 0.36, noopChaff, false);
    expect(obs.tracks[0].z).toBeCloseTo(-28000, 3);
    expect(obs.tracks[0].sampleAge).toBe(0);
  });

  it('builds Fighter 2 single-engine low-poly detail mesh and assigns 7-missile / 5+2 loadouts and default AI aircraft correctly', () => {
    const world = new SimulationWorld();
    const settings = createDefaultSettings();
    settings.playerAircraft = sanitizeAircraftType('FIGHTER_2');
    settings.playerLoadout = '8xARM1D_2xIRS1M';
    world.settings = settings;

    const cfg = createDefaultCustomMatchConfig();
    cfg.spectatorMode = false;
    cfg.blue.teamSize = 4;
    cfg.red.teamSize = 4;
    cfg.blue.strategyCards = [
      { id: 'b1', strategy: 'GEMINI_NEON', count: 2, loadout: '10xARM1D', locked: true },
      { id: 'b2', strategy: 'GEMINI_NEON_F2', count: 1, loadout: '10xARM1D', locked: true },
    ];
    cfg.red.strategyCards = [
      { id: 'r1', strategy: 'DS41F1214', count: 2, loadout: 'AUTO', locked: true },
      {
        id: 'r2',
        strategy: 'BVR_SNIPER',
        aircraft: 'FIGHTER_2',
        count: 2,
        loadout: '8xARM1D_2xIRS1M',
        locked: true,
      },
    ];
    world.resetMatch(4, cfg, 42);

    // Player in Fighter 2 mixed loadout: 5× ARM-1D + 2× IRS-1M = 7 missiles
    const player = world.aircraft[world.playerId];
    const f2Model = getAircraftModelById('FIGHTER_2');
    const mats = f2Model.createSharedMaterials();
    const detail = f2Model.createDetailModel(
      player,
      mats,
      new THREE.MeshBasicMaterial(),
      new THREE.PlaneGeometry(2.2, 2.2)
    );
    expect(detail.detailGroup.children.length).toBe(3); // merged airframe body + edge wireframe + dorsal stencil
    expect(detail.plumeGroup.children.length).toBe(2); // single-engine nozzle outer + inner Mach-diamond plume
    expect(detail.outerPlumeMat).toBeDefined();
    expect(detail.innerPlumeMat).toBeDefined();
    expect(detail.logoMount).toBeDefined();
    expect(player.aircraftType).toBe('FIGHTER_2');
    expect(player.missilesLeft).toBe(5);
    expect(player.irs1mLeft).toBe(2);
    expect(player.missilesLeft + player.irs1mLeft).toBe(
      getAircraftConfigById('FIGHTER_2').missileCapacity
    );

    // Blue AI: GEMINI_NEON defaults to FIGHTER_1 (10 missiles), GEMINI_NEON_F2 defaults to FIGHTER_2 (7 missiles)
    const blueAi = world.aircraft.filter((a) => a.team === 0 && !a.isPlayer);
    const neon1 = blueAi.filter((a) => a.strategy === 'GEMINI_NEON');
    const neon2 = blueAi.filter((a) => a.strategy === 'GEMINI_NEON_F2');
    expect(neon1.length).toBe(2);
    expect(neon2.length).toBe(1);
    for (const a of neon1) {
      expect(a.aircraftType).toBe('FIGHTER_1');
      expect(a.missilesLeft).toBe(10);
    }
    expect(neon2[0].aircraftType).toBe('FIGHTER_2');
    expect(neon2[0].missilesLeft).toBe(7);

    // Red AI: DS41F1214 defaults to FIGHTER_1; BVR_SNIPER explicitly overridden to FIGHTER_2 + 5+2
    const redDs = world.aircraft.filter((a) => a.team === 1 && a.strategy === 'DS41F1214');
    const redF2 = world.aircraft.filter((a) => a.team === 1 && a.strategy === 'BVR_SNIPER');
    expect(redDs.every((a) => a.aircraftType === 'FIGHTER_1' && a.missilesLeft === 10)).toBe(true);
    expect(
      redF2.every((a) => a.aircraftType === 'FIGHTER_2' && a.missilesLeft === 5 && a.irs1mLeft === 2)
    ).toBe(true);
  });

  it('supports TWS_AUTO auto-follow and STT dedicated single-target lock on mechanical radar', () => {
    const world = new SimulationWorld();
    for (let i = 3; i < world.aircraft.length; i++) {
      world.aircraft[i].lifeState = 'DEAD';
    }
    const obs = world.aircraft[0];
    const tgtA = world.aircraft[1];
    const tgtB = world.aircraft[2];
    obs.team = 0;
    tgtA.team = 1;
    tgtB.team = 1;
    obs.aircraftType = 'FIGHTER_2';
    tgtA.aircraftType = 'FIGHTER_1';
    tgtB.aircraftType = 'FIGHTER_1';
    obs.lifeState = 'ALIVE';
    tgtA.lifeState = 'ALIVE';
    tgtB.lifeState = 'ALIVE';
    obs.rtbState = 'NONE';
    tgtA.rtbState = 'NONE';
    tgtB.rtbState = 'NONE';

    obs.pos = { x: 0, y: 6500, z: 0 };
    obs.heading = 0;
    obs.pitch = 0;
    obs.vel = { x: 0, y: 0, z: -450 };
    obs.speed = 450;
    obs.radarScanAzRad = 0;
    obs.radarScanElRad = 0;
    obs.radarUpdateTimer = 0.75;
    obs.radarMode = 'MANUAL';
    obs.tracks = [];
    obs.selectedTargetId = -1;
    obs.selectedTargetIsMissile = false;

    // Cycle with no tracks skips STT (MANUAL -> TWS_AUTO -> MANUAL)
    expect(cycleMechanicalRadarMode(obs)).toBe('TWS_AUTO');
    expect(cycleMechanicalRadarMode(obs)).toBe('MANUAL');

    // Place tgtA dead ahead at 30 km, tgtB off-axis at +12° and 35 km
    tgtA.pos = { x: 0, y: 6500, z: -30000 };
    tgtA.vel = { x: 0, y: 0, z: 450 };
    tgtA.speed = 450;
    tgtB.pos = { x: Math.sin((12 * Math.PI) / 180) * 35000, y: 6500, z: -Math.cos((12 * Math.PI) / 180) * 35000 };
    tgtB.vel = { x: 0, y: 0, z: 450 };
    tgtB.speed = 450;

    const noopChaff = () => {};
    updateRadarsAndRWR([obs, tgtA, tgtB], [], 0.1, 0.1, noopChaff, false);
    expect(obs.tracks.length).toBe(2);
    expect(obs.selectedTargetId).toBe(tgtA.id);

    // Cycle through TWS_AUTO -> STT once a track is locked
    expect(cycleMechanicalRadarMode(obs)).toBe('TWS_AUTO');
    expect(cycleMechanicalRadarMode(obs)).toBe('STT');
    expect(obs.radarMode).toBe('STT');

    // In STT: tgtA updates CONTINUOUSLY every 0.1s (sampleAge === 0), emits isSttLock on RWR,
    // while tgtB is NOT refreshed (memoryTimer grows)
    tgtA.pos.z = -29500;
    tgtB.pos.z = -34000;
    updateRadarsAndRWR([obs, tgtA, tgtB], [], 0.2, 0.1, noopChaff, false);
    const trA = obs.tracks.find((t) => t.targetId === tgtA.id)!;
    const trB = obs.tracks.find((t) => t.targetId === tgtB.id)!;
    expect(trA.z).toBeCloseTo(-29500, 1);
    expect(trA.sampleAge).toBe(0);
    expect(trB.memoryTimer).toBeGreaterThan(0);
    const rwrOnA = tgtA.rwrContacts.find((c) => c.sourceId === obs.id);
    expect(rwrOnA?.isRadarLock).toBe(true);
    expect(rwrOnA?.isSttLock).toBe(true);

    // STT notch gate is 30% tighter than TWS (look-down gate 48 m/s -> 33.6 m/s)
    tgtA.vel = { x: 400, y: 0, z: 40 }; // radial speed = 40 m/s
    tgtA.speed = Math.hypot(400, 40);
    expect(evaluateRadarDetection(obs, tgtA, false).notched).toBe(true);
    expect(evaluateRadarDetection(obs, tgtA, true).notched).toBe(false);

    // Cycling target via Q/E drops STT cleanly back to TWS_AUTO
    cycleRadarTarget(obs, 1);
    expect(obs.radarMode).toBe('TWS_AUTO');
    expect(obs.selectedTargetId).toBe(tgtB.id);

    // TWS_AUTO auto-slews the mechanical dish toward the selected target (tgtB at +12°)
    obs.radarScanAzRad = 0;
    setMechanicalRadarMode(obs, 'TWS_AUTO');
    updateRadarsAndRWR([obs, tgtA, tgtB], [], 0.3, 0.1, noopChaff, false);
    expect(obs.radarScanAzRad).toBeGreaterThan(0.05);

    // Destroying the STT target drops back to TWS_AUTO automatically
    obs.selectedTargetId = tgtA.id;
    obs.radarMode = 'STT';
    tgtA.lifeState = 'DEAD';
    updateRadarsAndRWR([obs, tgtA, tgtB], [], 0.4, 0.1, noopChaff, false);
    expect(obs.radarMode).toBe('TWS_AUTO');
  });

  it('adapts GEMINI_NEON_F2 to use STT selectively and gives other built-in NPCs TWS_AUTO fallback on Fighter 2', () => {
    const world = new SimulationWorld();
    const blueF2 = world.aircraft[0];
    const blueFallback = world.aircraft[1];
    const red = world.aircraft[16];
    for (const ac of world.aircraft) {
      ac.lifeState = 'DEAD';
    }
    for (const ac of [blueF2, blueFallback, red]) {
      ac.lifeState = 'ALIVE';
      ac.rtbState = 'NONE';
      ac.pos = { x: 0, y: 7000, z: 0 };
      ac.vel = { x: 0, y: 0, z: -500 };
      ac.speed = 500;
      ac.heading = 0;
      ac.pitch = 0;
      ac.airframeHp = 100;
      ac.engineHp = 100;
      ac.missilesLeft = 7;
      ac.irs1mLeft = 0;
      ac.rwrContacts = [];
      ac.hasMissileWarning = false;
      ac.hasSamWarning = false;
    }

    blueF2.isPlayer = false;
    blueF2.strategy = 'GEMINI_NEON_F2';
    blueF2.aircraftType = 'FIGHTER_2';
    blueF2.radarMode = 'MANUAL';

    blueFallback.isPlayer = false;
    blueFallback.strategy = 'DS41F1214';
    blueFallback.aircraftType = 'FIGHTER_2';
    blueFallback.radarMode = 'MANUAL';

    red.team = 1;
    red.pos = { x: 0, y: 7000, z: -16000 };
    red.vel = { x: 0, y: 0, z: 500 };
    red.heading = Math.PI;

    // Seed live tracks within 16 km (close duel -> GEMINI_NEON_F2 engages STT; DS41F1214 falls back to TWS_AUTO)
    blueF2.tracks = [
      {
        targetId: red.id,
        isMissile: false,
        x: red.pos.x,
        y: red.pos.y,
        z: red.pos.z,
        vx: red.vel.x,
        vy: red.vel.y,
        vz: red.vel.z,
        dist: 16000,
        closingSpeed: 1000,
        azRad: 0,
        elRad: 0,
        notchTimer: 0,
        memoryTimer: 0,
        lastSeenTime: 0,
        sampleAge: 0,
      },
    ];
    blueF2.selectedTargetId = red.id;
    blueF2.selectedTargetIsMissile = false;

    blueFallback.tracks = [{ ...blueF2.tracks[0] }];
    blueFallback.selectedTargetId = red.id;
    blueFallback.selectedTargetIsMissile = false;

    // Tick indices 0 and 1 hit aircraft[0] and aircraft[1] (STRIDE=4 for <=32 jets)
    const noopFire = () => false;
    updateAI(world.aircraft, [], world.airfields, 0, SIM_DT * 4, noopFire, false);
    updateAI(world.aircraft, [], world.airfields, 1, SIM_DT * 4, noopFire, false);

    expect(blueF2.radarMode).toBe('STT');
    expect(blueFallback.radarMode).toBe('TWS_AUTO');
  });
});
