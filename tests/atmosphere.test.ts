import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../src/core/constants';
import { airDensity, machToTas, speedOfSound, tasToMach } from '../src/sim/atmosphere';
import { stepAircraftFlight } from '../src/sim/flightPhysics';
import { SimulationWorld } from '../src/sim/world';

describe('ISA Atmosphere & Aircraft Energy Physics', () => {
  it('computes accurate air density and speed of sound across altitudes', () => {
    expect(airDensity(0)).toBeCloseTo(1.225, 3);
    expect(airDensity(6600)).toBeGreaterThan(0.5);
    expect(airDensity(6600)).toBeLessThan(0.62);
    expect(airDensity(12000)).toBeLessThan(airDensity(6600));

    expect(speedOfSound(0)).toBeCloseTo(340.3, 1);
    expect(speedOfSound(6600)).toBeCloseTo(313.9, 1);
    expect(speedOfSound(14000)).toBeCloseTo(295.1, 1);

    const tas = machToTas(1.8, 6600);
    expect(tasToMach(tas, 6600)).toBeCloseTo(1.8, 4);
  });

  it('bleeds energy faster in hard 90-degree turns than in level flight', () => {
    const worldA = new SimulationWorld();
    const worldB = new SimulationWorld();

    const levelJet = worldA.aircraft[0];
    const turnJet = worldB.aircraft[0];

    turnJet.targetHeading = Math.PI * 0.5; // Hard right 3-9 turn

    const noop = {
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
    };

    // At Mach 1.8 (565 m/s), an 11G turn rate is ~11 deg/s -> ~9s to turn 90 degrees
    for (let i = 0; i < 300; i++) {
      stepAircraftFlight(levelJet, worldA.airfields[0], SIM_DT, noop);
      stepAircraftFlight(turnJet, worldB.airfields[0], SIM_DT, noop);
    }

    expect(turnJet.speed).toBeLessThan(levelJet.speed - 50);
    expect(Math.abs(turnJet.heading - Math.PI * 0.5)).toBeLessThan(0.15);
  });

  it('degrades thrust and maneuverability under modular engine and airframe damage', () => {
    const healthyWorld = new SimulationWorld();
    const damagedWorld = new SimulationWorld();

    const healthy = healthyWorld.aircraft[0];
    const damaged = damagedWorld.aircraft[0];
    damaged.airframeHp = 25;
    damaged.engineHp = 20;

    const noop = {
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
    };

    for (let i = 0; i < 240; i++) {
      stepAircraftFlight(healthy, healthyWorld.airfields[0], SIM_DT, noop);
      stepAircraftFlight(damaged, damagedWorld.airfields[0], SIM_DT, noop);
    }

    expect(damaged.speed).toBeLessThan(healthy.speed - 80);
  });

  it('drains damaged engine HP at 1%/5s normal, 2%/5s on WEP, and 0% when shut off', () => {
    const noop = {
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
    };

    const runFiveSeconds = (startHp: number, throttle: number): number => {
      const w = new SimulationWorld();
      const jet = w.aircraft[0];
      jet.engineHp = startHp;
      jet.throttle = throttle;
      for (let i = 0; i < 150; i++) {
        stepAircraftFlight(jet, w.airfields[0], SIM_DT, noop);
      }
      return jet.engineHp;
    };

    // Healthy engine loses 0 HP even on WEP
    expect(runFiveSeconds(100, 1.0)).toBeCloseTo(100, 3);
    // Damaged engine shut off (0% throttle) loses 0 HP
    expect(runFiveSeconds(80, 0.0)).toBeCloseTo(80, 3);
    // Damaged engine running at 80% (no WEP) loses 1% over 5s
    expect(runFiveSeconds(80, 0.8)).toBeCloseTo(79.0, 2);
    // Damaged engine running on WEP (100%) loses 2% over 5s (doubled!)
    expect(runFiveSeconds(80, 1.0)).toBeCloseTo(78.0, 2);
  });

  it('loses airspeed and enters a real aerodynamic stall (nose drop & altitude loss) at 245 IAS engine OFF', () => {
    const w = new SimulationWorld();
    const jet = w.aircraft[0];
    jet.pos = { x: 0, y: 2000, z: 0 };
    // ~245 km/h IAS at 2000m altitude (rho ≈ 0.968 -> TAS ≈ 76.5 m/s)
    jet.speed = 76.5;
    jet.throttle = 0.0; // Engine OFF
    jet.pitch = 0;
    jet.targetPitch = 0; // Pilot tries to hold level flight
    jet.targetHeading = Math.PI * 0.5; // And tries to turn!

    const noop = {
      onTerrainCrash: () => {},
      onWreckGroundHit: () => {},
      onRearmComplete: () => {},
    };

    const startAlt = jet.pos.y;
    let sawSub220Ias = false;
    for (let i = 0; i < 300; i++) {
      stepAircraftFlight(jet, w.airfields[0], SIM_DT, noop);
      if (jet.ias < 220) sawSub220Ias = true;
    }

    // Must NOT stay artificially frozen at 245 IAS!
    expect(sawSub220Ias).toBe(true);
    // Stall must force the nose downward and lose significant altitude instead of magically circling level
    expect(jet.pitch).toBeLessThan(-0.15);
    expect(jet.pos.y).toBeLessThan(startAlt - 80);
    // Stalled aircraft cannot complete a crisp 90-degree turn without lift
    expect(Math.abs(jet.heading)).toBeLessThan(0.5);
  });
});
