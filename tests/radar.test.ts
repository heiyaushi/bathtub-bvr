import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../src/core/constants';
import { evaluateRadarDetection, updateRadarsAndRWR } from '../src/sim/radar';
import { SimulationWorld } from '../src/sim/world';

describe('AESA TWS 150x150 Radar & Doppler Notch', () => {
  it('detects head-on enemy at 68 km inside ±75° cone', () => {
    const world = new SimulationWorld();
    const blue = world.aircraft[0];
    const red = world.aircraft[16];

    blue.pos = { x: 0, y: 6600, z: 34000 };
    blue.heading = 0;
    blue.pitch = 0;
    blue.vel = { x: 0, y: 0, z: -565 };

    red.pos = { x: 0, y: 6600, z: -34000 };
    red.heading = Math.PI;
    red.vel = { x: 0, y: 0, z: 565 };

    const res = evaluateRadarDetection(blue, red);
    expect(res.detected).toBe(true);
    expect(res.dist).toBeCloseTo(68000, -1);
    expect(res.closingSpeed).toBeGreaterThan(1100);
  });

  it('drops track when observer cranks past ±75° AESA azimuth limit', () => {
    const world = new SimulationWorld();
    const blue = world.aircraft[0];
    const red = world.aircraft[16];

    blue.pos = { x: 0, y: 6600, z: 25000 };
    red.pos = { x: 0, y: 6600, z: -25000 };
    red.vel = { x: 0, y: 0, z: 565 };

    // 70 deg crank -> still inside ±75° cone!
    blue.heading = (70 * Math.PI) / 180;
    expect(evaluateRadarDetection(blue, red).detected).toBe(true);

    // 82 deg notch -> outside ±75° AESA cone!
    blue.heading = (82 * Math.PI) / 180;
    expect(evaluateRadarDetection(blue, red).detected).toBe(false);
  });

  it('loses Doppler return when target flies perpendicular (3-9 notch)', () => {
    const world = new SimulationWorld();
    const blue = world.aircraft[0];
    const red = world.aircraft[16];

    blue.pos = { x: 0, y: 6600, z: 20000 };
    blue.heading = 0;
    blue.vel = { x: 0, y: 0, z: -560 };

    // Target flying purely perpendicular (+X) at same altitude -> radial velocity = 0!
    red.pos = { x: 0, y: 6200, z: -20000 };
    red.heading = Math.PI * 0.5;
    red.vel = { x: 520, y: 0, z: 0 };
    red.speed = 520;

    const res = evaluateRadarDetection(blue, red);
    expect(res.detected).toBe(false);
    expect(res.notched).toBe(true);
  });

  it('maintains live TWS lock through 3-9 notch for ~1.0s before dropping to memory coast', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const blue = world.aircraft[0];
    const red = world.aircraft[16];

    blue.pos = { x: 0, y: 6600, z: 20000 };
    blue.heading = 0;
    blue.vel = { x: 0, y: 0, z: -560 };

    // First acquire live head-on lock
    red.pos = { x: 0, y: 6200, z: -20000 };
    red.heading = Math.PI;
    red.vel = { x: 0, y: 0, z: 520 };
    red.speed = 520;
    updateRadarsAndRWR(world.aircraft, world.missiles, 0, SIM_DT, () => {});
    expect(blue.tracks.length).toBe(1);
    expect(blue.tracks[0].memoryTimer).toBe(0);

    // Snap target into pure 3-9 notch
    red.heading = Math.PI * 0.5;
    red.vel = { x: 520, y: 0, z: 0 };

    // After 0.5s (15 ticks) of notch -> MUST STILL HOLD LIVE LOCK!
    for (let k = 0; k < 15; k++) {
      updateRadarsAndRWR(world.aircraft, world.missiles, k * SIM_DT, SIM_DT, () => {});
    }
    expect(blue.tracks.length).toBe(1);
    expect(blue.tracks[0].memoryTimer).toBe(0);

    // After another 0.7s (total 1.2s >= 1.0s) -> lock breaks into memory coast!
    for (let k = 0; k < 21; k++) {
      updateRadarsAndRWR(world.aircraft, world.missiles, (15 + k) * SIM_DT, SIM_DT, () => {});
    }
    expect(blue.tracks[0].memoryTimer).toBeGreaterThan(0);
  });

  it('marks RWR contact with isRadarLock only for the target actively locked by enemy airborne radar', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 0 && i !== 1 && i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const blue0 = world.aircraft[0];
    const blue1 = world.aircraft[1];
    const red = world.aircraft[16];

    red.pos = { x: 0, y: 6600, z: -20000 };
    red.heading = Math.PI;
    red.vel = { x: 0, y: 0, z: 560 };

    // blue0 is closer (25 km), blue1 is farther (35 km); red explicitly locks blue1
    blue0.pos = { x: -2000, y: 6600, z: 5000 };
    blue0.heading = 0;
    blue0.vel = { x: 0, y: 0, z: -560 };

    blue1.pos = { x: 2000, y: 6600, z: 15000 };
    blue1.heading = 0;
    blue1.vel = { x: 0, y: 0, z: -560 };

    red.selectedTargetId = blue1.id;
    red.selectedTargetIsMissile = false;

    updateRadarsAndRWR(world.aircraft, world.missiles, 0, SIM_DT, () => {});

    const rwrOnBlue0 = blue0.rwrContacts.find((c) => c.sourceId === red.id);
    const rwrOnBlue1 = blue1.rwrContacts.find((c) => c.sourceId === red.id);
    expect(rwrOnBlue0).toBeDefined();
    expect(rwrOnBlue1).toBeDefined();
    expect(rwrOnBlue0!.type).toBe('SEARCH');
    expect(rwrOnBlue0!.isRadarLock).toBe(false);
    expect(rwrOnBlue1!.type).toBe('SEARCH');
    expect(rwrOnBlue1!.isRadarLock).toBe(true);
  });
});
