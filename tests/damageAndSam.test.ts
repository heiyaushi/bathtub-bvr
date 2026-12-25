import { describe, expect, it } from 'vitest';
import {
  ARM1D_BLAST_MAX_DIST,
  ARM1D_INTERCEPT_PROX_RADIUS,
  ARM1D_PROX_RADIUS,
  AIRFIELD_Z_OFFSET,
  FORWARD_AIRFIELD_Z_OFFSET,
  MISSILE_DAMAGE_MULTIPLIER,
  RTB_REARM_DURATION,
  RTB_RESPAWN_ALT,
  SAM_AMMO_CAPACITY,
  SAM_COOLDOWN,
  SAM_PROX_RADIUS,
  SAM_RADAR_RANGE,
  SAM_RANGE,
  SAM_RELOAD_TIME,
  SAM_SPEED_INIT,
  SIM_DT,
} from '../src/core/constants';
import { computeBlastDamage, applyBlastDamage } from '../src/sim/damage';
import { cancelRTB, engageRTB, toggleRTBAirfield } from '../src/sim/flightPhysics';
import { initSamMissile } from '../src/sim/samSystem';
import { SimulationWorld } from '../src/sim/world';

describe('Modular Damage, Airfield SAMs & RTB Respawn', () => {
  it('scales proximity blast damage with detonation distance', () => {
    const close = computeBlastDamage(3.0, 22, () => 0.5);
    const mid = computeBlastDamage(11.0, 22, () => 0.5);
    const far = computeBlastDamage(23.0, 22, () => 0.5);

    expect(close.airframeDmg).toBeGreaterThanOrEqual(100);
    expect(mid.airframeDmg).toBeGreaterThan(15);
    expect(mid.airframeDmg).toBeLessThan(95);
    expect(far.airframeDmg).toBe(0);

    // Verify +7% fuse radius, blast radius, and warhead damage scaling
    expect(ARM1D_PROX_RADIUS).toBeCloseTo(14.5 * 1.07, 4);
    expect(ARM1D_INTERCEPT_PROX_RADIUS).toBeCloseTo(22.0 * 1.07, 4);
    expect(SAM_PROX_RADIUS).toBeCloseTo(18 * 1.07, 4);
    expect(ARM1D_BLAST_MAX_DIST).toBeCloseTo(22.0 * 1.07, 4);
    expect(MISSILE_DAMAGE_MULTIPLIER).toBeCloseTo(1.15, 4);
    expect(computeBlastDamage(23.0, undefined, () => 0.5).airframeDmg).toBeGreaterThan(0);
    expect(computeBlastDamage(24.0, undefined, () => 0.5).airframeDmg).toBe(0);
  });

  it('fires airfield SAMs within 8km against enemy aircraft and respects 2.5s cooldown', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }

    // Place enemy Red jet 5 km from Blue airfield (Z = +58000)
    const red = world.aircraft[16];
    red.isPlayer = true;
    red.pos = { x: 0, y: 1200, z: 53000 };
    red.heading = Math.PI;
    red.targetHeading = Math.PI;

    world.step(SIM_DT);
    const activeSams = world.missiles.filter((m) => m.active && m.kind === 'SAM');
    // All 3 Blue SAM turrets within 8 km should fire immediately
    expect(activeSams.length).toBe(3);
    expect(world.samTurrets[0].cooldown).toBeCloseTo(SAM_COOLDOWN, 1);

    // Next tick should NOT fire again while on 2.5s CD
    world.step(SIM_DT);
    const activeSamsAfter = world.missiles.filter((m) => m.active && m.kind === 'SAM');
    expect(activeSamsAfter.length).toBe(3);
  });

  it('enforces 4-round SAM magazine and 20s reload per launcher', () => {
    const world = new SimulationWorld();
    const sam = world.samTurrets[0];
    expect(sam.ammo).toBe(SAM_AMMO_CAPACITY);
    expect(SAM_AMMO_CAPACITY).toBe(4);
    expect(SAM_RELOAD_TIME).toBe(20);

    // Disable other turrets for isolated test; put enemy aircraft inside 8km of turret 0
    for (let i = 1; i < world.samTurrets.length; i++) {
      world.samTurrets[i].ammo = 0;
      world.samTurrets[i].reloadTimer = 999;
    }
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const red = world.aircraft[16];
    red.isPlayer = true;
    red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 5000 };
    red.vel = { x: 0, y: 0, z: 0 };
    red.speed = 0;

    let shotsFired = 0;
    world.callbacks.onMissileFired = (msl) => {
      if (msl.kind === 'SAM' && msl.shooterId === -100 - sam.id) shotsFired++;
    };

    // Fire 4 rounds over ~10 seconds (keep red alive and inside range)
    for (let tick = 0; tick < 30 * 12; tick++) {
      red.lifeState = 'ALIVE';
      red.airframeHp = 100;
      red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 5000 };
      world.step(SIM_DT);
    }

    expect(shotsFired).toBe(4);
    expect(sam.ammo).toBe(0);
    expect(sam.reloadTimer).toBeGreaterThan(15);

    // Advance 12 more seconds (total ~14.5s into reload): must NOT have fired a 5th shot yet
    for (let tick = 0; tick < 30 * 12; tick++) {
      red.lifeState = 'ALIVE';
      red.airframeHp = 100;
      red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 5000 };
      world.step(SIM_DT);
    }
    expect(shotsFired).toBe(4);

    // Advance 8 more seconds (past 20s reload): turret refills to 4 and fires again!
    for (let tick = 0; tick < 30 * 8; tick++) {
      red.lifeState = 'ALIVE';
      red.airframeHp = 100;
      red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 5000 };
      world.step(SIM_DT);
    }
    expect(shotsFired).toBeGreaterThanOrEqual(5);
  });

  it('intercepts incoming enemy missiles inside 8km SAM dome', () => {
    const world = new SimulationWorld();
    for (let i = 0; i < world.aircraft.length; i++) {
      world.aircraft[i].lifeState = 'DEAD';
    }
    world.aircraft[0].lifeState = 'ALIVE';
    world.aircraft[0].pos = { x: 0, y: 100, z: 58000 };

    // Spawn an enemy ARM-1D 5km from Blue airfield
    const enemyMsl = world.allocMissileSlot()!;
    enemyMsl.active = true;
    enemyMsl.kind = 'ARM1D';
    enemyMsl.team = 1;
    enemyMsl.pos = { x: 0, y: 800, z: 53500 };
    enemyMsl.prevPos = { x: 0, y: 800, z: 53500 };
    enemyMsl.vel = { x: 0, y: -50, z: 650 };
    enemyMsl.speed = 652;
    enemyMsl.guidance = 'ACTIVE';
    enemyMsl.targetId = 0;

    world.step(SIM_DT);
    const interceptors = world.missiles.filter(
      (m) => m.active && m.kind === 'SAM' && m.targetIsMissile
    );
    expect(interceptors.length).toBeGreaterThanOrEqual(1);
    expect(interceptors[0].guidance).toBe('DATALINK');
    expect(interceptors[0].hasTriggeredPitbull).toBe(false);
  });

  it('launches airfield SAMs straight upward regardless of target bearing', () => {
    const world = new SimulationWorld();
    const sam = world.samTurrets[0];
    const slot = world.allocMissileSlot()!;
    initSamMissile(
      slot,
      sam,
      16,
      false,
      { x: sam.pos.x + 5000, y: 200, z: sam.pos.z - 4000 },
      { x: -200, y: 0, z: 300 }
    );
    expect(slot.vel.x).toBe(0);
    expect(slot.vel.y).toBe(SAM_SPEED_INIT);
    expect(slot.vel.z).toBe(0);
    expect(slot.speed).toBe(SAM_SPEED_INIT);
  });

  it('tracks enemy aircraft at 12km via launcher radar, fires only at 8km, and uses pure DL -> IOG -> DL', () => {
    const world = new SimulationWorld();
    const sam = world.samTurrets[0];
    // Disable other turrets for isolated single-launcher test
    for (let i = 1; i < world.samTurrets.length; i++) {
      world.samTurrets[i].ammo = 0;
      world.samTurrets[i].reloadTimer = 999;
    }
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    expect(SAM_RADAR_RANGE).toBe(12000);
    expect(SAM_RANGE).toBe(8000);

    const red = world.aircraft[16];
    red.isPlayer = true;
    red.heading = 0;
    red.targetHeading = 0;
    red.vel = { x: 0, y: 0, z: 0 };
    red.speed = 0;

    // 1) At 10 km: launcher radar detects target, but must NOT fire (> 8 km)
    red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 10000 };
    world.step(SIM_DT);
    expect(sam.tracks.some((tr) => !tr.isMissile && tr.targetId === red.id && tr.memoryTimer === 0)).toBe(true);
    expect(world.missiles.filter((m) => m.active && m.kind === 'SAM').length).toBe(0);

    // 2) Move inside 8 km (7 km): launcher fires pure-DL SAM (never ACTIVE/pitbull)
    red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 7000 };
    world.step(SIM_DT);
    const samMsl = world.missiles.find((m) => m.active && m.kind === 'SAM' && m.shooterId === -100 - sam.id);
    expect(samMsl).toBeDefined();
    expect(samMsl!.guidance).toBe('DATALINK');
    expect(samMsl!.hasTriggeredPitbull).toBe(false);

    // Next tick RWR emits SAM warning while DL-guided
    world.step(SIM_DT);
    expect(red.hasSamWarning).toBe(true);
    expect(red.rwrContacts.some((c) => c.type === 'SAM')).toBe(true);

    // 3) Move to 10 km (between 8 km and 12 km): SAM stays DL-guided!
    red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 10000 };
    world.step(SIM_DT);
    expect(samMsl!.guidance).toBe('DATALINK');

    // 4) Escape beyond 12 km (13.5 km): loses launcher radar track -> drops to IOG
    red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 13500 };
    world.step(SIM_DT);
    expect(samMsl!.guidance).toBe('IOG');
    world.step(SIM_DT);
    expect(red.hasSamWarning).toBe(false);

    // 5) Re-enter 12 km radar dome (10.5 km): launcher radar reacquires -> DL reconnects!
    red.pos = { x: sam.pos.x, y: 1200, z: sam.pos.z - 10500 };
    world.step(SIM_DT);
    expect(samMsl!.guidance).toBe('DATALINK');
  });

  it('completes RTB approach -> vulnerable rollout -> 10s rearm -> respawn at 1000m Mach 1.0', () => {
    const world = new SimulationWorld();
    for (let i = 1; i < world.aircraft.length; i++) {
      world.aircraft[i].lifeState = 'DEAD';
    }

    const jet = world.aircraft[0];
    jet.pos = { x: 100, y: 800, z: 19000 }; // 10 km from Blue forward airfield (Z = +29000)
    jet.heading = Math.PI;
    jet.speed = 240;
    jet.missilesLeft = 1;
    jet.airframeHp = 50;
    jet.engineHp = 40;

    engageRTB(jet);
    expect(jet.rtbState).toBe('EN_ROUTE');
    expect(jet.rtbAirfield).toBe('FORWARD');

    let sawFastAbove6km = false;
    let sawRollout = false;
    let sawRearming = false;
    let rearmed = false;

    for (let i = 0; i < 3600; i++) {
      world.step(SIM_DT);
      const targetAf = world.getTargetAirfield(jet);
      const distToField = Math.hypot(
        jet.pos.x - targetAf.center.x,
        jet.pos.z - targetAf.center.z
      );
      if (distToField > 6500 && jet.rtbState === 'EN_ROUTE' && jet.throttle >= 0.8 && jet.throttle < 0.95) {
        // Damaged engine cruises fast without WEP above 6km to avoid 2x thermal drain!
        sawFastAbove6km = true;
      }
      if (jet.rtbState === 'ROLLOUT') {
        sawRollout = true;
        expect(jet.lifeState).toBe('ALIVE'); // Vulnerable on runway until speed === 0!
      }
      if (jet.rtbState === 'REARMING') {
        sawRearming = true;
        expect(jet.rtbTimer).toBeLessThanOrEqual(RTB_REARM_DURATION);
      }
      if (sawRearming && jet.rtbState === 'NONE') {
        rearmed = true;
        break;
      }
    }

    expect(sawFastAbove6km).toBe(true);
    expect(sawRollout).toBe(true);
    expect(sawRearming).toBe(true);
    expect(rearmed).toBe(true);
    expect(jet.pos.y).toBeCloseTo(RTB_RESPAWN_ALT, -1);
    expect(jet.pos.z).toBeCloseTo(FORWARD_AIRFIELD_Z_OFFSET, -1);
    expect(jet.mach).toBeCloseTo(1.0, 1);
    expect(jet.missilesLeft).toBe(jet.maxArm1d);
    expect(jet.irs1mLeft).toBe(jet.maxIrs1m);
    expect(jet.chaffLeft).toBe(240);
    expect(jet.flaresLeft).toBe(120);
    expect(jet.airframeHp).toBe(100);
    expect(jet.engineHp).toBe(100);
  });

  it('places forward airfields at half distance (±29km) with zero SAM protection and supports RTB toggle/cancel', () => {
    const world = new SimulationWorld();
    expect(world.forwardAirfields[0].center.z).toBe(AIRFIELD_Z_OFFSET / 2);
    expect(world.forwardAirfields[1].center.z).toBe(-AIRFIELD_Z_OFFSET / 2);
    expect(world.forwardAirfields[0].hasSam).toBe(false);

    // Place enemy Red jet directly over Blue forward airfield (Z = +29000): NO SAMs should fire!
    for (let i = 0; i < world.aircraft.length; i++) {
      if (i !== 16) world.aircraft[i].lifeState = 'DEAD';
    }
    const red = world.aircraft[16];
    red.isPlayer = true;
    red.pos = { x: 0, y: 1200, z: FORWARD_AIRFIELD_Z_OFFSET };
    world.step(SIM_DT);
    expect(world.missiles.filter((m) => m.active && m.kind === 'SAM').length).toBe(0);

    // RTB defaults to FORWARD, toggles to MAIN and back, and cancels cleanly
    const jet = world.aircraft[0];
    jet.lifeState = 'ALIVE';
    engageRTB(jet);
    expect(jet.rtbAirfield).toBe('FORWARD');
    expect(world.getTargetAirfield(jet).center.z).toBe(FORWARD_AIRFIELD_Z_OFFSET);

    toggleRTBAirfield(jet);
    expect(jet.rtbAirfield).toBe('MAIN');
    expect(world.getTargetAirfield(jet).center.z).toBe(AIRFIELD_Z_OFFSET);

    toggleRTBAirfield(jet);
    expect(jet.rtbAirfield).toBe('FORWARD');

    cancelRTB(jet);
    expect(jet.rtbState).toBe('NONE');
  });

  it('invokes onAircraftKilled callback with killer & victim when a missile scores a kill', () => {
    const world = new SimulationWorld();
    const killer = world.aircraft[0];
    const victim = world.aircraft[16];
    let killedEvent: { killerId: number; victimId: number; weapon: string } | null = null;

    applyBlastDamage(
      {
        aircraft: world.aircraft,
        explosions: world.explosions,
        killFeed: world.killFeed,
        simTime: 42,
        onAircraftKilled: (k, v, wpn) => {
          killedEvent = { killerId: k ? k.id : -1, victimId: v.id, weapon: wpn };
        },
      },
      victim,
      killer.id,
      'ARM-1D',
      2.0,
      victim.pos
    );

    expect(killedEvent).toEqual({
      killerId: killer.id,
      victimId: victim.id,
      weapon: 'ARM-1D',
    });
    expect(killer.kills).toBe(1);
  });

  it('invokes onAircraftHit only on non-lethal enemy hits and skips it on kills or friendly fire', () => {
    const world = new SimulationWorld();
    const shooter = world.aircraft[0];
    const ally = world.aircraft[1];
    const enemy = world.aircraft[16];
    const hits: Array<{ shooterId: number; victimId: number; weapon: string; points: number }> = [];
    const kills: number[] = [];

    const ctx = {
      aircraft: world.aircraft,
      explosions: world.explosions,
      killFeed: world.killFeed,
      simTime: 50,
      onAircraftHit: (s: typeof shooter, v: typeof enemy, wpn: string, _af: number, _eng: number, pts: number) => {
        hits.push({ shooterId: s.id, victimId: v.id, weapon: wpn, points: pts });
      },
      onAircraftKilled: (_k: typeof shooter | null, v: typeof enemy) => {
        kills.push(v.id);
      },
    };

    // 1) Glancing non-lethal hit on enemy (~16m away) -> fires onAircraftHit, not onAircraftKilled
    applyBlastDamage(ctx, enemy, shooter.id, 'ARM-1D', 16.0, enemy.pos);
    expect(enemy.lifeState).toBe('ALIVE');
    expect(hits.length).toBe(1);
    expect(hits[0].shooterId).toBe(shooter.id);
    expect(hits[0].victimId).toBe(enemy.id);
    expect(hits[0].weapon).toBe('ARM-1D');
    expect(kills.length).toBe(0);

    // 2) Friendly hit -> must NOT fire onAircraftHit
    applyBlastDamage(ctx, ally, shooter.id, 'ARM-1D', 16.0, ally.pos);
    expect(hits.length).toBe(1);

    // 3) Lethal hit on enemy -> fires onAircraftKilled only, NOT onAircraftHit
    applyBlastDamage(ctx, enemy, shooter.id, 'ARM-1D', 2.0, enemy.pos);
    expect(enemy.lifeState).toBe('DYING');
    expect(hits.length).toBe(1);
    expect(kills).toEqual([enemy.id]);
  });
});
