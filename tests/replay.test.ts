import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../src/core/constants';
import { getActiveMapId, modRegistry, setActiveMapId } from '../src/mods/registry';
import { SimulationWorld } from '../src/sim/world';
import { decodeReplayFile, encodeReplayFile } from '../default_modules/16-battle-replay/codec';
import {
  buildStoreZip,
  collectDistinctTeamSizes,
  createDefaultHistoryQuery,
  filterAndSortHistory,
} from '../default_modules/16-battle-replay/historyUtils';
import { BattleReplayPlayer } from '../default_modules/16-battle-replay/player';
import { BattleRecorder } from '../default_modules/16-battle-replay/recorder';
import { MemoryReplayBackend, ReplayStore } from '../default_modules/16-battle-replay/storage';
import {
  REPLAY_SAMPLE_INTERVAL_SEC,
  type ReplayIndexEntry,
} from '../default_modules/16-battle-replay/types';

function attachRecorder(world: SimulationWorld, recorder: BattleRecorder): void {
  world.callbacks = {
    onMissileFired: (msl, shooter) => recorder.onMissileFired(world, msl, shooter),
    onMissileEnded: (msl, pos, exploded, scale, isKill) =>
      recorder.onMissileEnded(world, msl, pos, exploded, scale, isKill),
    onExplosion: (pos, isKill, scale) =>
      recorder.onExplosion(world, pos, scale ?? (isKill ? 55 : 28), isKill),
    onChaffDispensed: (ac) => recorder.onChaffDispensed(world, ac),
    onAircraftDamaged: (victim, shooterId, weaponName, afDmg, engDmg, killed, pos) =>
      recorder.onAircraftDamaged(world, victim, shooterId, weaponName, afDmg, engDmg, killed, pos),
    onAircraftRespawn: (ac) => recorder.onAircraftRespawn(world, ac),
    onAirfieldStopped: (ac) => recorder.onAirfieldStopped(world, ac),
    onMissileIntercepted: (shooter, victimTeam) =>
      recorder.onMissileIntercepted(world, shooter, victimTeam),
  };
}

describe('Default Module 16 · Battle Recording & Replay', () => {
  it('records at 5 Hz plus immediate key events (spawn/respawn, damage, launch, explosion, airfield stop) and compresses compactly', async () => {
    const world = new SimulationWorld();
    world.resetMatch(4);
    const recorder = new BattleRecorder();
    attachRecorder(world, recorder);
    recorder.start(world, 1766577600000);

    // 1. Trigger a missile launch immediately on tick 2 (off the 5Hz boundary)
    world.step(SIM_DT);
    recorder.onSimTick(world);
    world.step(SIM_DT);
    const shooter = world.aircraft[0];
    const target = world.aircraft[4];
    expect(world.fireArm1d(shooter, target.id, false)).toBe(true);
    recorder.onSimTick(world);

    // 2. Put aircraft[1] into ROLLOUT right near stopping on its airfield -> triggers AIRFIELD_STOPPED
    const lander = world.aircraft[1];
    const af = world.forwardAirfields[0];
    lander.rtbAirfield = 'FORWARD';
    lander.rtbState = 'ROLLOUT';
    lander.pos.x = af.center.x;
    lander.pos.y = 2.5;
    lander.pos.z = af.center.z;
    lander.speed = 0.25; // Stops within 1 tick!
    world.step(SIM_DT);
    recorder.onSimTick(world);
    expect(lander.rtbState).toBe('REARMING');

    // 3. Fast-forward lander's rearm timer so it respawns (RESPAWN key event!)
    lander.rtbTimer = SIM_DT * 0.5;
    world.step(SIM_DT);
    recorder.onSimTick(world);
    expect(lander.rtbState).toBe('NONE');
    expect(lander.pos.y).toBeGreaterThan(500);

    // 4. Advance simulation for 3 seconds (5 Hz periodic ticks + live BVR activity)
    const ticks = Math.round(3.0 / SIM_DT);
    for (let i = 0; i < ticks; i++) {
      world.step(SIM_DT);
      recorder.onSimTick(world);
    }

    // 5. Force a direct missile hit/damage/kill on target aircraft
    const activeMsl = world.missiles.find((m) => m.active && m.team === 0);
    expect(activeMsl).toBeDefined();
    if (activeMsl) {
      activeMsl.age = 5.0;
      activeMsl.pos.x = target.pos.x;
      activeMsl.pos.y = target.pos.y;
      activeMsl.pos.z = target.pos.z;
      activeMsl.prevPos.x = target.pos.x;
      activeMsl.prevPos.y = target.pos.y;
      activeMsl.prevPos.z = target.pos.z;
    }
    world.step(SIM_DT);
    recorder.onSimTick(world);

    const decoded = recorder.finalize(world, 'BLUE_WIN')!;
    expect(decoded).not.toBeNull();
    expect(decoded.header.result).toBe('BLUE_WIN');
    expect(decoded.header.teamSizes).toEqual([4, 4]);
    expect(decoded.missileTracks.length).toBeGreaterThanOrEqual(1);
    expect(decoded.explosions.length).toBeGreaterThanOrEqual(1);

    // Verify respawn sample is marked discontinuous so playback won't interpolate across teleport
    const landerSamples = decoded.aircraftTracks[1].samples;
    expect(landerSamples.some((s) => s.rtbState === 'REARMING')).toBe(true);
    expect(landerSamples.some((s) => s.discontinuous && s.rtbState === 'NONE' && s.y > 500)).toBe(
      true
    );

    // Verify death marker has victim team color (team 1 = red) and attacker killerId (blue shooter)
    const targetDeath = decoded.deathMarkers.find((d) => d.victimId === target.id);
    expect(targetDeath).toBeDefined();
    expect(targetDeath?.team).toBe(1);
    expect(targetDeath?.killerId).toBe(shooter.id);

    // Encode to compact binary .mrrep and decode back
    const bytes = await encodeReplayFile(decoded);
    expect(bytes.byteLength).toBeGreaterThan(16);
    expect(bytes.byteLength).toBeLessThan(8192); // Very compact for 8 jets over ~3s!

    const roundTrip = await decodeReplayFile(bytes);
    expect(roundTrip.header.result).toBe('BLUE_WIN');
    expect(roundTrip.header.startedAtMs).toBe(1766577600000);
    expect(roundTrip.header.durationMs).toBe(decoded.header.durationMs);
    expect(roundTrip.aircraftTracks.length).toBe(8);
    expect(roundTrip.missileTracks.length).toBe(decoded.missileTracks.length);
    expect(roundTrip.deathMarkers.length).toBe(decoded.deathMarkers.length);
    expect(roundTrip.explosions.length).toBe(decoded.explosions.length);

    // Position precision within 0.25m quantization bound
    const orig0 = decoded.aircraftTracks[0].samples[0];
    const rt0 = roundTrip.aircraftTracks[0].samples[0];
    expect(Math.abs(orig0.x - rt0.x)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(orig0.y - rt0.y)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(orig0.z - rt0.z)).toBeLessThanOrEqual(0.25);
  });

  it('interpolates smoothly between 5 Hz samples, handles respawn discontinuities, seeks cleanly, and pauses at end without setting winner', async () => {
    const world = new SimulationWorld();
    world.resetMatch(4);
    const recorder = new BattleRecorder();
    attachRecorder(world, recorder);
    recorder.start(world, 1766577700000);

    // Run 2 seconds (~10 samples at 5 Hz)
    for (let i = 0; i < 60; i++) {
      world.step(SIM_DT);
      recorder.onSimTick(world);
    }

    const rep = recorder.finalize(world, 'DRAW')!;
    const bytes = await encodeReplayFile(rep);
    const decoded = await decodeReplayFile(bytes);

    const replayWorld = new SimulationWorld();
    const player = new BattleReplayPlayer();
    player.load(decoded, replayWorld);

    expect(replayWorld.spectatorMode).toBe(true);
    expect(replayWorld.winner).toBeNull();

    // Seek to midpoint between first two 5Hz samples (e.g. 0.1s) and verify interpolated position
    const tr0 = decoded.aircraftTracks[0];
    const s0 = tr0.samples[0];
    const s1 = tr0.samples[1];
    expect(s1.tMs - s0.tMs).toBeLessThanOrEqual(Math.round(REPLAY_SAMPLE_INTERVAL_SEC * 1000) + 5);

    const midSec = (s0.tMs + s1.tMs) / 2000;
    player.seek(replayWorld, midSec);
    const ac0 = replayWorld.aircraft[0];
    const expectedX = (s0.x + s1.x) * 0.5;
    const expectedZ = (s0.z + s1.z) * 0.5;
    expect(Math.abs(ac0.pos.x - expectedX)).toBeLessThan(1.0);
    expect(Math.abs(ac0.pos.z - expectedZ)).toBeLessThan(1.0);
    expect(ac0.speed).toBeGreaterThan(50);

    // Advance past end of recording -> auto-pauses at exact end, winner remains null (no summary screen!)
    const stepRes = player.step(replayWorld, 10.0);
    expect(stepRes.endedNow).toBe(true);
    expect(player.isPaused()).toBe(true);
    expect(player.isAtEnd()).toBe(true);
    expect(replayWorld.winner).toBeNull();
  });

  it('persists, lists, loads, and deletes replays via ReplayStore with all outcome statuses', async () => {
    const store = new ReplayStore(new MemoryReplayBackend());
    const results = [
      'BLUE_WIN',
      'RED_WIN',
      'DRAW',
      'ABORTED_RESTART',
      'ABORTED_EXIT',
    ] as const;

    const savedIds: string[] = [];
    for (let i = 0; i < results.length; i++) {
      const world = new SimulationWorld();
      world.resetMatch(1);
      const recorder = new BattleRecorder();
      recorder.start(world, 1766577800000 + i * 60000);
      for (let t = 0; t < 15; t++) {
        world.step(SIM_DT);
        recorder.onSimTick(world);
      }
      const rep = recorder.finalize(world, results[i])!;
      const entry = await store.saveReplay(rep);
      savedIds.push(entry.id);
      expect(entry.result).toBe(results[i]);
      expect(entry.byteSize).toBeGreaterThan(10);
    }

    const list = await store.list();
    expect(list.length).toBe(5);
    // Sorted newest first
    expect(list[0].result).toBe('ABORTED_EXIT');
    expect(list[4].result).toBe('BLUE_WIN');

    // Load & verify
    const loaded = await store.loadReplay(savedIds[2]);
    expect(loaded?.header.result).toBe('DRAW');

    // Delete & verify removal
    await store.remove(savedIds[2]);
    const listAfter = await store.list();
    expect(listAfter.length).toBe(4);
    expect(await store.loadReplay(savedIds[2])).toBeNull();
  });

  it('keeps file size very small even for a 16v16 battle over 30 seconds of active BVR combat', async () => {
    const world = new SimulationWorld();
    world.resetMatch(16);
    const recorder = new BattleRecorder();
    attachRecorder(world, recorder);
    recorder.start(world, 1766577900000);

    // Simulate 30 seconds of 16v16 BVR combat (900 ticks at 30 Hz = 150 samples at 5 Hz)
    for (let i = 0; i < 900; i++) {
      world.step(SIM_DT);
      recorder.onSimTick(world);
    }

    const rep = recorder.finalize(world, 'ABORTED_EXIT')!;
    const bytes = await encodeReplayFile(rep);
    // 32 jets + dozens/hundreds of missiles over 30 seconds should comfortably stay under 60 KB!
    expect(bytes.byteLength).toBeLessThan(60 * 1024);

    // Round-trip decode verification
    const decoded = await decodeReplayFile(bytes);
    expect(decoded.aircraftTracks.length).toBe(32);
    expect(decoded.missileTracks.length).toBe(rep.missileTracks.length);

    // Verify missile guidance/motor states are stored sparsely (only on transition, far fewer than 5Hz position samples)
    const longFlightMissile = decoded.missileTracks.find((m) => m.samples.length >= 20);
    expect(longFlightMissile).toBeDefined();
    if (longFlightMissile) {
      expect(longFlightMissile.stateEvents.length).toBeGreaterThanOrEqual(1);
      expect(longFlightMissile.stateEvents.length).toBeLessThan(longFlightMissile.samples.length);
      // Adjacent state events must always differ (no redundant duplicates)
      for (let i = 1; i < longFlightMissile.stateEvents.length; i++) {
        const prev = longFlightMissile.stateEvents[i - 1];
        const cur = longFlightMissile.stateEvents[i];
        expect(prev.guidance !== cur.guidance || prev.motorBurning !== cur.motorBurning).toBe(true);
      }
    }
  });

  it('filters (including multi-select, last 1h, 5-10m & >=10m), searches by team name, sorts, and builds valid multi-file ZIP archives', () => {
    const now = new Date('2026-12-24T22:00:00+08:00').getTime();
    const dayMs = 24 * 60 * 60 * 1000;
    const entries: ReplayIndexEntry[] = [
      {
        id: 'r0',
        fileName: 'z.mrrep',
        startedAtMs: now - 20 * 60 * 1000, // Last 1 hour
        durationMs: 650_000, // >= 10 min
        result: 'ABORTED_EXIT',
        teamNames: ['BLUE', 'RED'],
        teamSizes: [32, 32],
        spectatorMode: false,
        byteSize: 48000,
      },
      {
        id: 'r1',
        fileName: 'a.mrrep',
        startedAtMs: now - 2 * 60 * 60 * 1000, // Today (outside 1h)
        durationMs: 45_000, // < 1 min
        result: 'BLUE_WIN',
        teamNames: ['ALPHA', 'RED'],
        teamSizes: [16, 16],
        spectatorMode: false,
        byteSize: 12000,
      },
      {
        id: 'r2',
        fileName: 'b.mrrep',
        startedAtMs: now - 3 * dayMs, // Within 7d
        durationMs: 140_000, // 1-3 min
        result: 'RED_WIN',
        teamNames: ['BLUE', 'VIPERS'],
        teamSizes: [8, 32],
        spectatorMode: true,
        byteSize: 24000,
      },
      {
        id: 'r3',
        fileName: 'c.mrrep',
        startedAtMs: now - 40 * dayMs, // Older than 30d
        durationMs: 420_000, // 5-10 min (7 min)
        result: 'DRAW',
        teamNames: ['FALCON', 'EAGLE'],
        teamSizes: [1, 1],
        spectatorMode: true,
        byteSize: 4000,
      },
    ];

    expect(collectDistinctTeamSizes(entries)).toEqual(['1v1', '16v16', '8v32', '32v32']);

    // Search by team name (case-insensitive)
    const searchRes = filterAndSortHistory(
      entries,
      { ...createDefaultHistoryQuery(), search: 'viper' },
      now
    );
    expect(searchRes.map((e) => e.id)).toEqual(['r2']);

    // Filter by start time: LAST_1H vs TODAY
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), timeFilters: ['LAST_1H'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r0']);
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), timeFilters: ['TODAY'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r0', 'r1']);

    // Multi-select result, size, and 5-10m / >=10m duration buckets
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), resultFilters: ['BLUE_WIN', 'DRAW'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r1', 'r3']);
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), sizeFilters: ['1v1', '8v32'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r2', 'r3']);
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), durationFilters: ['5M_10M'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r3']);
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), durationFilters: ['OVER_10M'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r0']);
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), durationFilters: ['UNDER_1M', '5M_10M', 'OVER_10M'] },
        now
      ).map((e) => e.id)
    ).toEqual(['r0', 'r1', 'r3']);

    // Sort by players desc (64 > 40 > 32 > 2) and duration asc (45s < 140s < 420s < 650s)
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), sortField: 'players', sortDir: 'desc' },
        now
      ).map((e) => e.id)
    ).toEqual(['r0', 'r2', 'r1', 'r3']);
    expect(
      filterAndSortHistory(
        entries,
        { ...createDefaultHistoryQuery(), sortField: 'duration', sortDir: 'asc' },
        now
      ).map((e) => e.id)
    ).toEqual(['r1', 'r2', 'r3', 'r0']);

    // Store-mode ZIP packaging check (valid PKZIP signatures & entry count)
    const zip = buildStoreZip([
      { name: 'battle1.mrrep', data: new Uint8Array([1, 2, 3, 4]) },
      { name: 'battle1.mrrep', data: new Uint8Array([5, 6, 7]) }, // Duplicate filename safely deduped
    ]);
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    expect(dv.getUint32(0, true)).toBe(0x04034b50); // Local header signature
    expect(dv.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50); // EOCD signature
    expect(dv.getUint16(zip.byteLength - 12, true)).toBe(2); // 2 entries in archive
  });

  it('preserves mapId and mapSeed across recording, encoding, and replay playback', async () => {
    try {
      expect(setActiveMapId('default.map-desert-oasis')).toBe(true);
      const world = new SimulationWorld();
      world.resetMatch(4, null, 777777);
      const expectedAf0X = world.airfields[0].center.x;
      const expectedAf0Heading = world.airfields[0].runwayHeading;
      expect(world.activeMapId).toBe('default.map-desert-oasis');
      expect(world.mapSeed).toBe(777777);

      const recorder = new BattleRecorder();
      attachRecorder(world, recorder);
      recorder.start(world, 1766577600000);
      world.step(SIM_DT);
      recorder.onSimTick(world);
      const decoded = recorder.finalize(world, 'BLUE_WIN')!;

      expect(decoded.header.mapId).toBe('default.map-desert-oasis');
      expect(decoded.header.mapSeed).toBe(777777);

      const bytes = await encodeReplayFile(decoded);
      const roundTrip = await decodeReplayFile(bytes);
      expect(roundTrip.header.mapId).toBe('default.map-desert-oasis');
      expect(roundTrip.header.mapSeed).toBe(777777);

      // Switch to a different map first, then verify replay player restores the recorded map & airfields!
      setActiveMapId('default.map-tactical');
      const replayWorld = new SimulationWorld();
      const player = new BattleReplayPlayer();
      player.load(roundTrip, replayWorld);

      expect(getActiveMapId()).toBe('default.map-desert-oasis');
      expect(replayWorld.activeMapId).toBe('default.map-desert-oasis');
      expect(replayWorld.mapSeed).toBe(777777);
      expect(replayWorld.airfields[0].center.x).toBe(expectedAf0X);
      expect(replayWorld.airfields[0].runwayHeading).toBeCloseTo(expectedAf0Heading, 6);
    } finally {
      modRegistry.resetToDefaults(false);
    }
  });
});
