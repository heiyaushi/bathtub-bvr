import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../src/core/constants';
import { SimulationWorld } from '../src/sim/world';

describe('32 Aircraft + 256 Active Missiles Performance Benchmark', () => {
  it('simulates 300 ticks (10 seconds of full 30 Hz Fox-3 chaos) well under laptop CPU budget', () => {
    const world = new SimulationWorld();

    // Launch 8 missiles per aircraft, then top up to 256 if any Fighter 2 jets carry 7 missiles
    const targetActive = 256;
    let launched = 0;
    for (let i = 0; i < world.aircraft.length && launched < targetActive; i++) {
      const shooter = world.aircraft[i];
      const enemyOffset = shooter.team === 0 ? 16 : 0;
      const armVolley = Math.min(8, targetActive - launched, shooter.missilesLeft);
      for (let m = 0; m < armVolley; m++) {
        shooter.fireCooldown = 0;
        if (world.fireArm1d(shooter, enemyOffset + (m % 16))) launched++;
      }
      const irRem = Math.min(8 - armVolley, targetActive - launched, shooter.irs1mLeft);
      for (let m = 0; m < irRem; m++) {
        shooter.fireCooldown = 0;
        if (world.fireIRS1M(shooter, enemyOffset + (m % 16))) launched++;
      }
    }
    for (let i = 0; i < world.aircraft.length && launched < targetActive; i++) {
      const shooter = world.aircraft[i];
      const enemyOffset = shooter.team === 0 ? 16 : 0;
      while (launched < targetActive && shooter.missilesLeft > 0) {
        shooter.fireCooldown = 0;
        if (world.fireArm1d(shooter, enemyOffset + (launched % 16))) launched++;
        else break;
      }
    }

    const activeCount = world.missiles.filter((m) => m.active).length;
    expect(activeCount).toBe(targetActive);

    const t0 = performance.now();
    const TICKS = 300; // 10 seconds at 30 Hz
    for (let i = 0; i < TICKS; i++) {
      world.step(SIM_DT);
    }
    const elapsedMs = performance.now() - t0;
    const avgMsPerTick = elapsedMs / TICKS;

    // 30 Hz tick budget is 33.3 ms; we aim for < 8 ms average so thin laptops stay cool!
    expect(avgMsPerTick).toBeLessThan(8.0);
  });

  it('supports 32v32 mode (64 aircraft + 512 simultaneous active ARM-1Ds) cleanly within 30 Hz budget', () => {
    const world = new SimulationWorld();
    world.resetMatch(32);

    expect(world.aircraft.length).toBe(64);
    expect(world.getAliveCounts()).toEqual({ blue: 32, red: 32 });
    // All callsigns are populated strings
    for (const ac of world.aircraft) {
      expect(ac.callsign.length).toBeGreaterThan(0);
    }

    // Launch every missile from all 64 aircraft (Fighter 1 = 10, Fighter 2 = 7) -> >512 simultaneous active missiles!
    const expectedTotalMissiles = world.aircraft.reduce(
      (sum, ac) => sum + ac.missilesLeft + ac.irs1mLeft,
      0
    );
    for (let i = 0; i < world.aircraft.length; i++) {
      const shooter = world.aircraft[i];
      const enemyOffset = shooter.team === 0 ? 32 : 0;
      const aimCount = shooter.missilesLeft;
      for (let m = 0; m < aimCount; m++) {
        shooter.fireCooldown = 0;
        world.fireArm1d(shooter, enemyOffset + (m % 32));
      }
      const irs1mCount = shooter.irs1mLeft;
      for (let m = 0; m < irs1mCount; m++) {
        shooter.fireCooldown = 0;
        world.fireIRS1M(shooter, enemyOffset + (m % 32));
      }
    }

    const activeCount = world.missiles.filter((m) => m.active).length;
    expect(activeCount).toBe(expectedTotalMissiles);
    expect(activeCount).toBeGreaterThanOrEqual(512);

    const t0 = performance.now();
    const TICKS = 150; // 5 seconds at 30 Hz
    for (let i = 0; i < TICKS; i++) {
      world.step(SIM_DT);
    }
    const avgMsPerTick = (performance.now() - t0) / TICKS;
    expect(avgMsPerTick).toBeLessThan(18.0);
  });
});
