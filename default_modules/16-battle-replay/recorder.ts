import type { Aircraft, Missile, Team, Vec3 } from '../../src/core/types';
import type { ReplayHostWorld, ReplayResult } from '../../src/mods/types';
import {
  REPLAY_FORMAT_VERSION,
  REPLAY_SAMPLE_INTERVAL_SEC,
  type DecodedReplay,
  type ReplayAircraftSample,
  type ReplayAircraftTrack,
  type ReplayChaffRecord,
  type ReplayDeathMarker,
  type ReplayExplosionRecord,
  type ReplayKillFeedRecord,
  type ReplayMissileSample,
  type ReplayMissileStateEvent,
  type ReplayMissileTrack,
} from './types';

function snapshotAircraft(ac: Aircraft, tMs: number, discontinuous = false): ReplayAircraftSample {
  return {
    tMs,
    x: ac.pos.x,
    y: ac.pos.y,
    z: ac.pos.z,
    heading: ac.heading,
    pitch: ac.pitch,
    roll: ac.roll,
    throttle: ac.throttle,
    lifeState: ac.lifeState,
    rtbState: ac.rtbState,
    rtbAirfield: ac.rtbAirfield,
    rtbTimer: ac.rtbTimer,
    airframeHp: ac.airframeHp,
    engineHp: ac.engineHp,
    missilesLeft: ac.missilesLeft,
    irs1mLeft: ac.irs1mLeft,
    maxArm1d: ac.maxArm1d,
    maxIrs1m: ac.maxIrs1m,
    chaffLeft: ac.chaffLeft,
    flaresLeft: ac.flaresLeft,
    kills: ac.kills,
    assists: ac.assists,
    missilesEvaded: ac.missilesEvaded,
    rearms: ac.rearms,
    score: ac.score,
    strategy: ac.strategy,
    discontinuous,
  };
}

function pushAircraftSample(track: ReplayAircraftTrack, sample: ReplayAircraftSample): void {
  const list = track.samples;
  if (list.length > 0) {
    const last = list[list.length - 1];
    if (sample.tMs <= last.tMs) {
      // Same timestamp (e.g. multiple key events in one tick): merge & keep discontinuous flag
      sample.tMs = last.tMs;
      sample.discontinuous = last.discontinuous || sample.discontinuous;
      list[list.length - 1] = sample;
      return;
    }
  }
  list.push(sample);
}

function pushMissileSample(track: ReplayMissileTrack, sample: ReplayMissileSample): void {
  const list = track.samples;
  if (list.length > 0) {
    const last = list[list.length - 1];
    if (sample.tMs <= last.tMs) {
      sample.tMs = last.tMs;
      list[list.length - 1] = sample;
      return;
    }
  }
  list.push(sample);
}

function pushMissileStateIfChanged(
  track: ReplayMissileTrack,
  tMs: number,
  guidance: ReplayMissileStateEvent['guidance'],
  motorBurning: boolean
): void {
  const list = track.stateEvents;
  if (list.length > 0) {
    const last = list[list.length - 1];
    if (last.guidance === guidance && last.motorBurning === motorBurning) {
      return;
    }
    if (tMs <= last.tMs) {
      last.guidance = guidance;
      last.motorBurning = motorBurning;
      return;
    }
  }
  list.push({ tMs, guidance, motorBurning });
}

export class BattleRecorder {
  private active = false;
  private startedAtMs = 0;
  private spectatorMode = false;
  private teamNames: [string, string] = ['BLUE', 'RED'];
  private teamSizes: [number, number] = [0, 0];
  private mapId = 'default.map-tactical';
  private mapSeed = 0;
  private nextSampleTimeSec = REPLAY_SAMPLE_INTERVAL_SEC;

  private aircraftTracks: ReplayAircraftTrack[] = [];
  private missileTracks: ReplayMissileTrack[] = [];
  private explosions: ReplayExplosionRecord[] = [];
  private killFeed: ReplayKillFeedRecord[] = [];
  private chaffEvents: ReplayChaffRecord[] = [];

  private activeMissileUidBySlot = new Map<number, number>();
  private recordedDead = new Set<number>();

  public isActive(): boolean {
    return this.active;
  }

  public start(world: ReplayHostWorld, startedAtMs = Date.now()): void {
    this.active = true;
    this.startedAtMs = startedAtMs;
    this.spectatorMode = world.spectatorMode;
    this.teamNames = [world.teamNames[0], world.teamNames[1]];
    this.mapId = world.activeMapId || 'default.map-tactical';
    this.mapSeed = (world.mapSeed ?? 0) >>> 0;
    this.nextSampleTimeSec = REPLAY_SAMPLE_INTERVAL_SEC;

    this.aircraftTracks = [];
    this.missileTracks = [];
    this.explosions = [];
    this.killFeed = [];
    this.chaffEvents = [];
    this.activeMissileUidBySlot.clear();
    this.recordedDead.clear();

    let blueCount = 0;
    let redCount = 0;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));

    // Key Event 1 (part A): Initial Spawn (出生)
    for (let i = 0; i < world.aircraft.length; i++) {
      const ac = world.aircraft[i];
      if (ac.team === 0) blueCount++;
      else redCount++;

      this.aircraftTracks.push({
        meta: {
          id: ac.id,
          team: ac.team,
          tailNumber: ac.tailNumber,
          callsign: ac.callsign,
          isPlayer: ac.isPlayer,
          aircraftType: ac.aircraftType,
          strategy: ac.strategy,
          maxArm1d: ac.maxArm1d,
          maxIrs1m: ac.maxIrs1m,
        },
        samples: [snapshotAircraft(ac, tMs, false)],
      });
    }

    this.teamSizes = [blueCount, redCount];
  }

  public cancel(): void {
    this.active = false;
    this.aircraftTracks = [];
    this.missileTracks = [];
    this.explosions = [];
    this.killFeed = [];
    this.chaffEvents = [];
    this.activeMissileUidBySlot.clear();
    this.recordedDead.clear();
  }

  /**
   * Called after each fixed simulation step: samples active entities at 5 Hz (0.2s)
   * and captures DYING -> DEAD transitions promptly.
   */
  public onSimTick(world: ReplayHostWorld): void {
    if (!this.active) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));

    // Record exact transition into DEAD once so wrecks disappear cleanly
    for (let i = 0; i < world.aircraft.length; i++) {
      const ac = world.aircraft[i];
      if (ac.lifeState === 'DEAD' && !this.recordedDead.has(ac.id)) {
        const track = this.aircraftTracks[ac.id];
        if (track) {
          pushAircraftSample(track, snapshotAircraft(ac, tMs, false));
        }
        this.recordedDead.add(ac.id);
      }
    }

    // Record missile guidance / motorBurning transitions immediately ONLY when changed
    for (const [slotId, uid] of this.activeMissileUidBySlot.entries()) {
      const msl = world.missiles[slotId];
      const mt = this.missileTracks[uid];
      if (!mt || !msl || !msl.active) continue;
      pushMissileStateIfChanged(mt, tMs, msl.guidance, msl.motorBurning);
    }

    // 5 Hz periodic sampling
    if (world.simTime + 1e-6 < this.nextSampleTimeSec) {
      return;
    }
    while (this.nextSampleTimeSec <= world.simTime + 1e-6) {
      this.nextSampleTimeSec += REPLAY_SAMPLE_INTERVAL_SEC;
    }

    this.sampleAllActive(world, tMs);
  }

  private sampleAllActive(world: ReplayHostWorld, tMs: number): void {
    for (let i = 0; i < world.aircraft.length; i++) {
      const ac = world.aircraft[i];
      if (ac.lifeState === 'DEAD' && this.recordedDead.has(ac.id)) continue;
      const track = this.aircraftTracks[ac.id];
      if (!track) continue;
      pushAircraftSample(track, snapshotAircraft(ac, tMs, false));
      if (ac.lifeState === 'DEAD') {
        this.recordedDead.add(ac.id);
      }
    }

    for (const [slotId, uid] of this.activeMissileUidBySlot.entries()) {
      const msl = world.missiles[slotId];
      const mt = this.missileTracks[uid];
      if (!mt) continue;
      if (!msl || !msl.active) {
        this.activeMissileUidBySlot.delete(slotId);
        continue;
      }
      pushMissileSample(mt, {
        tMs,
        x: msl.pos.x,
        y: msl.pos.y,
        z: msl.pos.z,
      });
      pushMissileStateIfChanged(mt, tMs, msl.guidance, msl.motorBurning);
      mt.endTimeMs = tMs;
    }
  }

  // Key Event 1 (part B): Airfield Respawn (重生)
  public onAircraftRespawn(world: ReplayHostWorld, ac: Aircraft): void {
    if (!this.active) return;
    const track = this.aircraftTracks[ac.id];
    if (!track) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    this.recordedDead.delete(ac.id);
    // Mark discontinuous=true so playback snaps directly to respawn altitude instead of sliding
    pushAircraftSample(track, snapshotAircraft(ac, tMs, true));
  }

  // Key Event 2: Aircraft Damaged / Destroyed (战机受损)
  public onAircraftDamaged(
    world: ReplayHostWorld,
    victim: Aircraft,
    shooterId: number,
    weaponName: string,
    _airframeDmg: number,
    _engineDmg: number,
    killed: boolean,
    _pos: Vec3
  ): void {
    if (!this.active) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    const vTrack = this.aircraftTracks[victim.id];
    if (vTrack) {
      pushAircraftSample(vTrack, snapshotAircraft(victim, tMs, false));
    }

    // Sync shooter's updated score/kills immediately
    if (shooterId >= 0 && shooterId < world.aircraft.length) {
      const shooter = world.aircraft[shooterId];
      const sTrack = this.aircraftTracks[shooter.id];
      if (sTrack && !this.recordedDead.has(shooter.id)) {
        pushAircraftSample(sTrack, snapshotAircraft(shooter, tMs, false));
      }
    }

    if (killed) {
      // Sync assisters' scores as well
      victim.damagedBySet.forEach((assisterId) => {
        if (assisterId >= 0 && assisterId < world.aircraft.length && assisterId !== shooterId) {
          const assister = world.aircraft[assisterId];
          const aTrack = this.aircraftTracks[assister.id];
          if (aTrack && !this.recordedDead.has(assister.id)) {
            pushAircraftSample(aTrack, snapshotAircraft(assister, tMs, false));
          }
        }
      });

      const effectiveKillerId =
        shooterId <= -100
          ? -1
          : shooterId >= 0 && shooterId < world.aircraft.length
          ? shooterId
          : victim.lastDamagedBy >= 0 && victim.lastDamagedBy < world.aircraft.length
          ? victim.lastDamagedBy
          : -1;

      const latestKf = world.killFeed[0];
      const expectedVictimName = `${victim.callsign} #${victim.tailNumber}`;
      let killerName = weaponName === 'SAM' ? 'AIRFIELD SAM' : 'TERRAIN';
      let killerTeam: Team | -1 = -1;

      if (latestKf && latestKf.victimName === expectedVictimName) {
        killerName = latestKf.killerName;
        killerTeam = latestKf.killerTeam;
      } else if (shooterId <= -100) {
        const samTeam: Team = victim.team === 0 ? 1 : 0;
        killerName = `${world.teamNames[samTeam]} SAM`;
        killerTeam = samTeam;
      } else if (effectiveKillerId >= 0 && effectiveKillerId < world.aircraft.length) {
        const killer = world.aircraft[effectiveKillerId];
        killerName = `${killer.callsign} #${killer.tailNumber}`;
        killerTeam = killer.team;
      }

      this.killFeed.push({
        tMs,
        victimId: victim.id,
        killerId: effectiveKillerId,
        victimTeam: victim.team,
        killerTeam,
        killerName,
        victimName: expectedVictimName,
        weapon: weaponName,
      });
    }
  }

  // Key Event 3: Missile Launch (导弹发射)
  public onMissileFired(world: ReplayHostWorld, msl: Missile, shooter: Aircraft | null): void {
    if (!this.active) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    const uid = this.missileTracks.length;
    const mt: ReplayMissileTrack = {
      uid,
      kind: msl.kind,
      team: msl.team,
      shooterId: msl.shooterId,
      targetId: msl.targetId,
      targetIsMissile: msl.targetIsMissile,
      launchTimeMs: tMs,
      endTimeMs: tMs,
      exploded: false,
      explodeScale: 0,
      explodeIsKill: false,
      samples: [
        {
          tMs,
          x: msl.pos.x,
          y: msl.pos.y,
          z: msl.pos.z,
        },
      ],
      stateEvents: [
        {
          tMs,
          guidance: msl.guidance,
          motorBurning: msl.motorBurning,
        },
      ],
    };
    this.missileTracks.push(mt);
    this.activeMissileUidBySlot.set(msl.id, uid);

    // Immediately record shooter's updated missile count
    if (shooter) {
      const sTrack = this.aircraftTracks[shooter.id];
      if (sTrack) {
        pushAircraftSample(sTrack, snapshotAircraft(shooter, tMs, false));
      }
    }
  }

  // Key Event 4: Missile Explosion / End (导弹爆炸)
  public onMissileEnded(
    world: ReplayHostWorld,
    msl: Missile,
    pos: Vec3,
    exploded: boolean,
    scale: number,
    isKill: boolean
  ): void {
    if (!this.active) return;
    const uid = this.activeMissileUidBySlot.get(msl.id);
    if (uid === undefined) return;
    this.activeMissileUidBySlot.delete(msl.id);

    const mt = this.missileTracks[uid];
    if (!mt) return;
    const tMs = Math.max(mt.launchTimeMs, Math.round(world.simTime * 1000));
    pushMissileSample(mt, {
      tMs,
      x: pos.x,
      y: pos.y,
      z: pos.z,
    });
    pushMissileStateIfChanged(mt, tMs, msl.guidance, false);
    mt.endTimeMs = tMs;
    if (exploded) {
      mt.exploded = true;
      mt.explodeScale = scale;
      mt.explodeIsKill = isKill;
    }
  }

  // Key Event 5: Aircraft Stopped on Airfield (机场停稳)
  public onAirfieldStopped(world: ReplayHostWorld, ac: Aircraft): void {
    if (!this.active) return;
    const track = this.aircraftTracks[ac.id];
    if (!track) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    pushAircraftSample(track, snapshotAircraft(ac, tMs, false));
  }

  // Auxiliary: All explosions (missile blasts, kills, terrain impacts, wreck ground hits)
  public onExplosion(world: ReplayHostWorld, pos: Vec3, scale: number, isKill: boolean): void {
    if (!this.active) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    this.explosions.push({
      tMs,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      scale,
      isKill,
    });
  }

  // Auxiliary: Missile intercept killfeed & score update
  public onMissileIntercepted(world: ReplayHostWorld, shooter: Aircraft, victimTeam: Team): void {
    if (!this.active) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    const sTrack = this.aircraftTracks[shooter.id];
    if (sTrack) {
      pushAircraftSample(sTrack, snapshotAircraft(shooter, tMs, false));
    }
    this.killFeed.push({
      tMs,
      victimId: -1,
      killerId: shooter.id,
      victimTeam,
      killerTeam: shooter.team,
      killerName: `${shooter.callsign} #${shooter.tailNumber}`,
      victimName: '主动-1D [拦截]',
      weapon: 'INTERCEPT',
    });
  }

  // Auxiliary: Chaff / flare visual bursts
  public onChaffDispensed(world: ReplayHostWorld, ac: Aircraft): void {
    if (!this.active) return;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));
    this.chaffEvents.push({
      tMs,
      aircraftId: ac.id,
      spawnChaff: ac.chaffLeft >= 0,
      spawnFlare: ac.flaresLeft >= 0,
    });
  }

  public finalize(world: ReplayHostWorld, result: ReplayResult): DecodedReplay | null {
    if (!this.active) return null;
    const tMs = Math.max(0, Math.round(world.simTime * 1000));

    // Final snapshot at exact stop time so playback smoothly reaches durationMs
    this.sampleAllActive(world, tMs);

    const deathMarkers: ReplayDeathMarker[] = [];
    for (let i = 0; i < this.killFeed.length; i++) {
      const kf = this.killFeed[i];
      if (kf.victimId >= 0) {
        deathMarkers.push({
          tMs: kf.tMs,
          timeSec: kf.tMs / 1000,
          victimId: kf.victimId,
          killerId: kf.killerId,
          team: kf.victimTeam,
          victimName: kf.victimName,
          killerName: kf.killerName,
          weapon: kf.weapon,
        });
      }
    }

    const replay: DecodedReplay = {
      header: {
        version: REPLAY_FORMAT_VERSION,
        startedAtMs: this.startedAtMs,
        durationMs: tMs,
        result,
        spectatorMode: this.spectatorMode,
        teamNames: [this.teamNames[0], this.teamNames[1]],
        teamSizes: [this.teamSizes[0], this.teamSizes[1]],
        mapId: this.mapId,
        mapSeed: this.mapSeed,
      },
      aircraftTracks: this.aircraftTracks,
      missileTracks: this.missileTracks,
      explosions: this.explosions,
      killFeed: this.killFeed,
      chaffEvents: this.chaffEvents,
      deathMarkers,
    };

    this.active = false;
    this.activeMissileUidBySlot.clear();
    this.recordedDead.clear();
    return replay;
  }
}
