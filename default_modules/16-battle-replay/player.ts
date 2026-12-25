import { clamp, copyVec3, forwardFromAngles, lerp, lerpAngle, vec3, wrapAngle } from '../../src/core/math';

const GRAVITY = 9.81;
import type { Aircraft, CustomTeamSize, Missile, Team } from '../../src/core/types';
import { getAircraftConfigById, getActiveIrs1mConfig } from '../../src/mods/registry';
import {
  getActiveMapId,
  getActiveMapModule,
  getActiveSamTurretConfig,
  setActiveMapId,
} from '../../src/mods/registry';
import type { ReplayAudioHooks, ReplayHostWorld } from '../../src/mods/types';
import { tasToIasKmh, tasToMach } from '../../src/sim/atmosphere';
import {
  evaluateMissileRadarDetection,
  evaluateRadarDetection,
} from '../../src/sim/radar';
import type {
  DecodedReplay,
  ReplayAircraftSample,
  ReplayAircraftTrack,
  ReplayMissileSample,
  ReplayMissileTrack,
} from './types';

function findSampleIndex(samples: readonly { tMs: number }[], tMs: number): number {
  const n = samples.length;
  if (n === 0) return -1;
  if (tMs <= samples[0].tMs) return 0;
  if (tMs >= samples[n - 1].tMs) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].tMs <= tMs) lo = mid;
    else hi = mid;
  }
  return lo;
}

function buildReplayAircraft(track: ReplayAircraftTrack): Aircraft {
  const m = track.meta;
  const s0 = track.samples[0];
  const aircraftType = m.aircraftType ?? 'FIGHTER_1';
  const jetCfg = getAircraftConfigById(aircraftType);
  return {
    id: m.id,
    team: m.team,
    tailNumber: m.tailNumber,
    callsign: m.callsign,
    isPlayer: m.isPlayer,
    aircraftType,
    strategy: m.strategy,
    lifeState: s0?.lifeState ?? 'ALIVE',

    pos: vec3(s0?.x ?? 0, s0?.y ?? 6000, s0?.z ?? 0),
    prevPos: vec3(s0?.x ?? 0, s0?.y ?? 6000, s0?.z ?? 0),
    vel: vec3(),
    speed: 0,
    mach: 0,
    ias: 0,

    heading: s0?.heading ?? 0,
    pitch: s0?.pitch ?? 0,
    roll: s0?.roll ?? 0,
    prevHeading: s0?.heading ?? 0,
    prevPitch: s0?.pitch ?? 0,
    prevRoll: s0?.roll ?? 0,

    targetHeading: s0?.heading ?? 0,
    targetPitch: s0?.pitch ?? 0,
    throttle: s0?.throttle ?? 1,
    currentG: 1.0,

    missilesLeft: s0?.missilesLeft ?? m.maxArm1d,
    maxArm1d: s0?.maxArm1d ?? m.maxArm1d,
    irs1mLeft: s0?.irs1mLeft ?? m.maxIrs1m,
    maxIrs1m: s0?.maxIrs1m ?? m.maxIrs1m,
    activeWeapon: 'ARM1D',
    fireCooldown: 0,
    chaffLeft: s0?.chaffLeft ?? jetCfg.chaffCapacity,
    flaresLeft: s0?.flaresLeft ?? jetCfg.flareCapacity,
    chaffCooldown: 0,
    chaffActiveTimer: 0,

    airframeHp: s0?.airframeHp ?? 100,
    engineHp: s0?.engineHp ?? 100,
    lastDamagedBy: -1,
    damagedBySet: new Set<number>(),

    deathTimer: 0,
    wreckSpin: vec3(),

    rtbState: s0?.rtbState ?? 'NONE',
    rtbAirfield: s0?.rtbAirfield ?? 'FORWARD',
    rtbTimer: s0?.rtbTimer ?? 0,
    rtbStartPos: vec3(),
    rtbProgress: 0,

    tracks: [],
    selectedTargetId: -1,
    selectedTargetIsMissile: false,
    radarScanAzRad: 0,
    radarScanElRad: 0,
    radarUpdateTimer: jetCfg.radar.updateInterval ?? 0,
    rwrContacts: [],
    hasMissileWarning: false,
    hasSamWarning: false,

    aiTimer: 0,
    aiPhase: 'CLIMB_BVR',
    aiCrankSign: 1,
    aiVolleyLeft: 1,
    aiBurstCooldown: 0,
    aiNotchCommitTimer: 0,
    aiFiredTargets: new Set<number>(),

    kills: s0?.kills ?? 0,
    assists: s0?.assists ?? 0,
    damageDealt: 0,
    missilesEvaded: s0?.missilesEvaded ?? 0,
    rearms: s0?.rearms ?? 0,
    score: s0?.score ?? 0,
  };
}

function closestTeamSize(n: number): CustomTeamSize {
  if (n <= 1) return 1;
  if (n <= 4) return 4;
  if (n <= 8) return 8;
  if (n <= 16) return 16;
  return 32;
}

export class BattleReplayPlayer {
  private replay: DecodedReplay | null = null;
  private currentTimeSec = 0;
  private paused = false;
  private playbackSpeed = 1.0;

  // Consistent missile uid -> world.missiles pool slot mapping so TrailSystem draws smooth trails
  private uidToSlot = new Map<number, number>();
  private slotToUid = new Map<number, number>();

  public isLoaded(): boolean {
    return this.replay !== null;
  }

  public getReplay(): DecodedReplay | null {
    return this.replay;
  }

  public getCurrentTimeSec(): number {
    return this.currentTimeSec;
  }

  public getDurationSec(): number {
    return this.replay ? this.replay.header.durationMs / 1000 : 0;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public isAtEnd(): boolean {
    if (!this.replay) return false;
    return this.currentTimeSec >= this.getDurationSec() - 1e-4;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public getPlaybackSpeed(): number {
    return this.playbackSpeed;
  }

  public setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = clamp(speed, 0.25, 8);
  }

  public unload(): void {
    this.replay = null;
    this.currentTimeSec = 0;
    this.paused = false;
    this.playbackSpeed = 1.0;
    this.uidToSlot.clear();
    this.slotToUid.clear();
  }

  public load(replay: DecodedReplay, world: ReplayHostWorld): void {
    this.replay = replay;
    this.currentTimeSec = 0;
    this.paused = false;
    this.playbackSpeed = 1.0;
    this.uidToSlot.clear();
    this.slotToUid.clear();

    // Configure world in pure spectator-style mode for replay
    world.spectatorMode = true;
    world.playerId = -1;
    world.playerAiControl = false;
    world.winner = null;
    world.teamNames = [replay.header.teamNames[0], replay.header.teamNames[1]];
    world.teamSize = closestTeamSize(
      Math.max(replay.header.teamSizes[0], replay.header.teamSizes[1])
    );

    // Restore exact recorded map & airfield/SAM layout (backward compatible with v1 replays)
    const targetMapId = replay.header.mapId || 'default.map-tactical';
    const targetSeed = (replay.header.mapSeed ?? 0) >>> 0;
    if (!setActiveMapId(targetMapId)) {
      setActiveMapId('default.map-tactical');
    }
    const activeMap = getActiveMapModule();
    activeMap.configureLayout?.(targetSeed);
    world.activeMapId = activeMap.id ?? getActiveMapId();
    world.mapSeed = targetSeed;

    const mapCfg = activeMap.config;
    world.airfields[0].center.x = 0;
    world.airfields[0].center.y = 0;
    world.airfields[0].center.z = mapCfg.airfieldZOffset;
    world.airfields[0].runwayHeading = Math.PI;
    world.airfields[0].approachDirZ = -1;
    world.airfields[1].center.x = 0;
    world.airfields[1].center.y = 0;
    world.airfields[1].center.z = -mapCfg.airfieldZOffset;
    world.airfields[1].runwayHeading = 0;
    world.airfields[1].approachDirZ = 1;
    world.forwardAirfields[0].center.x = 0;
    world.forwardAirfields[0].center.y = 0;
    world.forwardAirfields[0].center.z = mapCfg.forwardAirfieldZOffset;
    world.forwardAirfields[0].runwayHeading = Math.PI;
    world.forwardAirfields[0].approachDirZ = -1;
    world.forwardAirfields[1].center.x = 0;
    world.forwardAirfields[1].center.y = 0;
    world.forwardAirfields[1].center.z = -mapCfg.forwardAirfieldZOffset;
    world.forwardAirfields[1].runwayHeading = 0;
    world.forwardAirfields[1].approachDirZ = 1;

    const layout = activeMap.getAirfieldLayout?.(targetSeed);
    if (layout) {
      for (let i = 0; i < layout.length; i++) {
        const pose = layout[i];
        const dst =
          pose.kind === 'MAIN' ? world.airfields[pose.team] : world.forwardAirfields[pose.team];
        dst.center.x = pose.x;
        dst.center.y = 0;
        dst.center.z = pose.z;
        dst.runwayHeading = pose.runwayHeading;
        dst.approachDirZ = pose.approachDirZ;
        dst.hasSam = pose.hasSam;
      }
    }

    const samCfg = getActiveSamTurretConfig();
    const perAf = Math.max(1, samCfg.perAirfield);
    world.samTurrets = [];
    let samId = 0;
    for (let t = 0; t < 2; t++) {
      const af = world.airfields[t];
      const spacing = mapCfg.runwayLength * samCfg.runwaySpacingRatio;
      const mid = (perAf - 1) * 0.5;
      const fwdX = Math.sin(af.runwayHeading);
      const fwdZ = -Math.cos(af.runwayHeading);
      const rightX = Math.cos(af.runwayHeading);
      const rightZ = Math.sin(af.runwayHeading);
      for (let idx = 0; idx < perAf; idx++) {
        const k = idx - mid;
        const sideX = k === 0 ? -samCfg.sideOffsetX : samCfg.sideOffsetX;
        world.samTurrets.push({
          id: samId++,
          team: t as Team,
          pos: {
            x: af.center.x + rightX * sideX + fwdX * k * spacing,
            y: 4,
            z: af.center.z + rightZ * sideX + fwdZ * k * spacing,
          },
          ammo: samCfg.ammoCapacity,
          reloadTimer: 0,
          cooldown: 0,
          lastTargetPos: null,
          tracks: [],
        });
      }
    }

    world.aircraft = replay.aircraftTracks.map((tr) => buildReplayAircraft(tr));
    world.spectateTeam = 0;
    world.spectateId = 0;

    for (let i = 0; i < world.missiles.length; i++) {
      world.missiles[i].active = false;
    }
    for (let i = 0; i < world.chaffPool.length; i++) {
      world.chaffPool[i].active = false;
    }
    world.explosions.length = 0;
    world.killFeed.length = 0;

    this.applyAtTime(world, 0);
  }

  public seek(world: ReplayHostWorld, targetTimeSec: number): boolean {
    if (!this.replay) return false;
    const durationSec = this.getDurationSec();
    const clamped = clamp(targetTimeSec, 0, durationSec);
    const jumped = Math.abs(clamped - this.currentTimeSec) > 0.35 || clamped < this.currentTimeSec;
    this.currentTimeSec = clamped;

    if (jumped) {
      this.uidToSlot.clear();
      this.slotToUid.clear();
      for (let i = 0; i < world.missiles.length; i++) {
        world.missiles[i].active = false;
      }
    }

    this.applyAtTime(world, this.currentTimeSec);
    return jumped;
  }

  public step(
    world: ReplayHostWorld,
    dt: number,
    audioHooks?: ReplayAudioHooks
  ): { advanced: boolean; endedNow: boolean; seeked: boolean } {
    if (!this.replay) {
      return { advanced: false, endedNow: false, seeked: false };
    }

    const durationSec = this.getDurationSec();
    if (this.paused) {
      return { advanced: false, endedNow: false, seeked: false };
    }

    if (this.currentTimeSec >= durationSec) {
      this.paused = true;
      return { advanced: false, endedNow: false, seeked: false };
    }

    const prevTimeSec = this.currentTimeSec;
    let nextTimeSec = prevTimeSec + dt * this.playbackSpeed;
    let endedNow = false;

    if (nextTimeSec >= durationSec) {
      nextTimeSec = durationSec;
      this.paused = true;
      endedNow = true;
    }

    this.currentTimeSec = nextTimeSec;
    this.applyAtTime(world, nextTimeSec);

    // Emit one-shot sound cues for events crossed during forward playback
    if (audioHooks && nextTimeSec > prevTimeSec && nextTimeSec - prevTimeSec < 1.5) {
      const prevMs = prevTimeSec * 1000;
      const curMs = nextTimeSec * 1000;
      this.emitAudioInWindow(prevMs, curMs, audioHooks);
    }

    return { advanced: true, endedNow, seeked: false };
  }

  private emitAudioInWindow(
    prevMs: number,
    curMs: number,
    hooks: ReplayAudioHooks
  ): void {
    const rep = this.replay;
    if (!rep) return;

    if (hooks.onMissileFired) {
      let launchCues = 0;
      for (let i = 0; i < rep.missileTracks.length; i++) {
        const mt = rep.missileTracks[i];
        if (mt.launchTimeMs > prevMs && mt.launchTimeMs <= curMs) {
          const s0 = mt.samples[0];
          if (s0 && launchCues < 4) {
            hooks.onMissileFired({ x: s0.x, y: s0.y, z: s0.z }, mt.kind, mt.shooterId);
            launchCues++;
          }
        }
      }
    }

    if (hooks.onExplosion) {
      let expCues = 0;
      for (let i = 0; i < rep.explosions.length; i++) {
        const ex = rep.explosions[i];
        if (ex.tMs > prevMs && ex.tMs <= curMs && expCues < 4) {
          hooks.onExplosion({ x: ex.x, y: ex.y, z: ex.z }, ex.isKill);
          expCues++;
        }
      }
    }

    if (hooks.onChaffDispensed) {
      for (let i = 0; i < rep.chaffEvents.length; i++) {
        const ch = rep.chaffEvents[i];
        if (ch.tMs > prevMs && ch.tMs <= curMs) {
          hooks.onChaffDispensed(ch.aircraftId);
        }
      }
    }
  }

  public applyAtTime(world: ReplayHostWorld, tSec: number): void {
    const rep = this.replay;
    if (!rep) return;

    const tMs = tSec * 1000;
    world.simTime = tSec;
    world.winner = null; // Never trigger live-match victory banner or end-match scoreboard in replay

    // 1. Interpolate all aircraft from 5 Hz + key-event tracks
    for (let i = 0; i < rep.aircraftTracks.length; i++) {
      const track = rep.aircraftTracks[i];
      const ac = world.aircraft[i];
      if (!ac || track.samples.length === 0) continue;
      this.applyAircraftSample(ac, track.samples, tMs);
    }

    // 2. Interpolate active missiles in stable pool slots
    this.applyMissiles(world, rep.missileTracks, tMs);

    // 3. Reconstruct active explosions at tMs
    world.explosions.length = 0;
    for (let i = 0; i < rep.explosions.length; i++) {
      const ex = rep.explosions[i];
      const maxAge = ex.isKill ? 1.8 : 0.9;
      const age = (tMs - ex.tMs) / 1000;
      if (age >= 0 && age < maxAge) {
        world.explosions.push({
          pos: { x: ex.x, y: ex.y, z: ex.z },
          scale: ex.scale,
          isKill: ex.isKill,
          age,
          maxAge,
        });
      }
    }

    // 4. Reconstruct recent killFeed up to tMs (up to 7 entries, newest first)
    world.killFeed.length = 0;
    for (let i = rep.killFeed.length - 1; i >= 0 && world.killFeed.length < 7; i--) {
      const kf = rep.killFeed[i];
      if (kf.tMs <= tMs) {
        world.killFeed.push({
          time: kf.tMs / 1000,
          killerName: kf.killerName,
          killerTeam: kf.killerTeam,
          victimName: kf.victimName,
          victimTeam: kf.victimTeam,
          weapon: kf.weapon,
        });
      }
    }

    // 5. Reconstruct active chaff & flare clouds deterministically
    this.applyChaffClouds(world, rep, tMs);

    // 6. Refresh live radar tracks & RWR contacts for the currently spectated aircraft
    const subject = world.getCameraSubject();
    if (subject) {
      this.updateSubjectSensors(subject, world.aircraft, world.missiles, tSec);
    }
  }

  private applyAircraftSample(
    ac: Aircraft,
    samples: readonly ReplayAircraftSample[],
    tMs: number
  ): void {
    const idx = findSampleIndex(samples, tMs);
    if (idx < 0) return;

    const a = samples[idx];
    const b = idx + 1 < samples.length ? samples[idx + 1] : null;

    // Discrete state from latest sample <= tMs
    ac.lifeState = a.lifeState;
    ac.rtbState = a.rtbState;
    ac.rtbAirfield = a.rtbAirfield;
    ac.rtbTimer =
      a.rtbState === 'REARMING' ? Math.max(0, a.rtbTimer - (tMs - a.tMs) / 1000) : a.rtbTimer;
    ac.airframeHp = a.airframeHp;
    ac.engineHp = a.engineHp;
    ac.missilesLeft = a.missilesLeft;
    ac.irs1mLeft = a.irs1mLeft;
    ac.maxArm1d = a.maxArm1d;
    ac.maxIrs1m = a.maxIrs1m;
    ac.chaffLeft = a.chaffLeft;
    ac.flaresLeft = a.flaresLeft;
    ac.kills = a.kills;
    ac.assists = a.assists;
    ac.missilesEvaded = a.missilesEvaded;
    ac.rearms = a.rearms;
    ac.score = a.score;
    ac.strategy = a.strategy;

    const canInterpolate =
      b !== null &&
      !b.discontinuous &&
      b.tMs > a.tMs &&
      a.lifeState !== 'DEAD' &&
      a.rtbState !== 'REARMING';

    if (canInterpolate && b) {
      const dtSec = (b.tMs - a.tMs) / 1000;
      const u = clamp((tMs - a.tMs) / (b.tMs - a.tMs), 0, 1);

      ac.pos.x = lerp(a.x, b.x, u);
      ac.pos.y = lerp(a.y, b.y, u);
      ac.pos.z = lerp(a.z, b.z, u);
      ac.heading = lerpAngle(a.heading, b.heading, u);
      ac.pitch = lerp(a.pitch, b.pitch, u);
      ac.roll = lerpAngle(a.roll, b.roll, u);
      ac.throttle = lerp(a.throttle, b.throttle, u);

      const vx = (b.x - a.x) / dtSec;
      const vy = (b.y - a.y) / dtSec;
      const vz = (b.z - a.z) / dtSec;
      ac.vel.x = vx;
      ac.vel.y = vy;
      ac.vel.z = vz;
      ac.speed = Math.hypot(vx, vy, vz);

      // Estimate G-load from turn & pitch angular rates
      const yawRate = wrapAngle(b.heading - a.heading) / dtSec;
      const pitchRate = (b.pitch - a.pitch) / dtSec;
      const loadRight = ac.speed * yawRate * Math.cos(ac.pitch);
      const loadUp = ac.speed * pitchRate + GRAVITY * Math.cos(ac.pitch);
      ac.currentG = clamp(Math.hypot(loadRight, loadUp) / GRAVITY, 0.2, 12.0);
    } else {
      ac.pos.x = a.x;
      ac.pos.y = a.y;
      ac.pos.z = a.z;
      ac.heading = a.heading;
      ac.pitch = a.pitch;
      ac.roll = a.roll;
      ac.throttle = a.throttle;

      if (a.rtbState === 'REARMING' || a.lifeState === 'DEAD') {
        ac.vel.x = 0;
        ac.vel.y = 0;
        ac.vel.z = 0;
        ac.speed = 0;
        ac.currentG = 1.0;
      } else if (idx > 0 && !a.discontinuous && a.tMs > samples[idx - 1].tMs) {
        const prev = samples[idx - 1];
        const dtSec = (a.tMs - prev.tMs) / 1000;
        ac.vel.x = (a.x - prev.x) / dtSec;
        ac.vel.y = (a.y - prev.y) / dtSec;
        ac.vel.z = (a.z - prev.z) / dtSec;
        ac.speed = Math.hypot(ac.vel.x, ac.vel.y, ac.vel.z);
        ac.currentG = 1.0;
      } else {
        ac.vel.x = 0;
        ac.vel.y = 0;
        ac.vel.z = 0;
        ac.speed = 0;
        ac.currentG = 1.0;
      }
    }

    ac.mach = tasToMach(ac.speed, Math.max(0, ac.pos.y));
    ac.ias = tasToIasKmh(ac.speed, Math.max(0, ac.pos.y));

    // Pose is already interpolated to exact currentTimeSec, so prev == current (render alpha = 1)
    copyVec3(ac.prevPos, ac.pos);
    ac.prevHeading = ac.heading;
    ac.prevPitch = ac.pitch;
    ac.prevRoll = ac.roll;
    ac.targetHeading = ac.heading;
    ac.targetPitch = ac.pitch;
  }

  private allocSlotForMissile(world: ReplayHostWorld, uid: number): number {
    const existing = this.uidToSlot.get(uid);
    if (existing !== undefined) return existing;

    for (let i = 0; i < world.missiles.length; i++) {
      if (!this.slotToUid.has(i)) {
        this.uidToSlot.set(uid, i);
        this.slotToUid.set(i, uid);
        return i;
      }
    }
    return -1;
  }

  private applyMissiles(
    world: ReplayHostWorld,
    missileTracks: readonly ReplayMissileTrack[],
    tMs: number
  ): void {
    // 1. Release slots whose missiles are outside [launchTimeMs, endTimeMs]
    for (const [uid, slotIdx] of this.uidToSlot.entries()) {
      const mt = missileTracks[uid];
      if (!mt || tMs < mt.launchTimeMs || tMs > mt.endTimeMs || mt.samples.length === 0) {
        this.uidToSlot.delete(uid);
        this.slotToUid.delete(slotIdx);
        world.missiles[slotIdx].active = false;
      }
    }

    // 2. Activate & interpolate active missiles
    for (let i = 0; i < missileTracks.length; i++) {
      const mt = missileTracks[i];
      if (tMs < mt.launchTimeMs || tMs > mt.endTimeMs || mt.samples.length === 0) continue;

      const slotIdx = this.allocSlotForMissile(world, mt.uid);
      if (slotIdx < 0) continue;

      const m = world.missiles[slotIdx];
      m.active = true;
      m.kind = mt.kind;
      m.team = mt.team;
      m.shooterId = mt.shooterId;
      m.targetId = mt.targetId;
      m.targetIsMissile = mt.targetIsMissile;
      m.age = Math.max(0, (tMs - mt.launchTimeMs) / 1000);

      const idx = findSampleIndex(mt.samples, tMs);
      const a: ReplayMissileSample = mt.samples[idx];
      const b: ReplayMissileSample | null =
        idx + 1 < mt.samples.length ? mt.samples[idx + 1] : null;

      // Look up guidance & motorBurning from sparse state-change events
      const stateIdx = findSampleIndex(mt.stateEvents, tMs);
      if (stateIdx >= 0) {
        const st = mt.stateEvents[stateIdx];
        m.guidance = st.guidance;
        m.motorBurning = st.motorBurning;
      } else {
        m.guidance = 'IOG';
        m.motorBurning = false;
      }

      if (b && b.tMs > a.tMs) {
        const dtSec = (b.tMs - a.tMs) / 1000;
        const u = clamp((tMs - a.tMs) / (b.tMs - a.tMs), 0, 1);
        m.pos.x = lerp(a.x, b.x, u);
        m.pos.y = lerp(a.y, b.y, u);
        m.pos.z = lerp(a.z, b.z, u);
        m.vel.x = (b.x - a.x) / dtSec;
        m.vel.y = (b.y - a.y) / dtSec;
        m.vel.z = (b.z - a.z) / dtSec;
        m.speed = Math.hypot(m.vel.x, m.vel.y, m.vel.z);
      } else {
        m.pos.x = a.x;
        m.pos.y = a.y;
        m.pos.z = a.z;
        if (idx > 0 && a.tMs > mt.samples[idx - 1].tMs) {
          const prev = mt.samples[idx - 1];
          const dtSec = (a.tMs - prev.tMs) / 1000;
          m.vel.x = (a.x - prev.x) / dtSec;
          m.vel.y = (a.y - prev.y) / dtSec;
          m.vel.z = (a.z - prev.z) / dtSec;
          m.speed = Math.hypot(m.vel.x, m.vel.y, m.vel.z);
        } else {
          m.vel.x = 0;
          m.vel.y = 0;
          m.vel.z = -500;
          m.speed = 500;
        }
      }

      copyVec3(m.prevPos, m.pos);
    }
  }

  private applyChaffClouds(world: ReplayHostWorld, rep: DecodedReplay, tMs: number): void {
    const jetCfg = getAircraftConfigById();
    const maxLifeSec = Math.max(jetCfg.chaffLifetime, jetCfg.flareLifetime);
    let slot = 0;

    // Reset aircraft chaffActiveTimer
    for (let i = 0; i < world.aircraft.length; i++) {
      world.aircraft[i].chaffActiveTimer = 0;
    }

    const fwd = vec3();
    for (let i = 0; i < rep.chaffEvents.length && slot < world.chaffPool.length; i++) {
      const ev = rep.chaffEvents[i];
      const age = (tMs - ev.tMs) / 1000;
      if (age < 0 || age >= maxLifeSec) continue;

      const track = rep.aircraftTracks[ev.aircraftId];
      if (!track || track.samples.length === 0) continue;

      const ac = world.aircraft[ev.aircraftId];
      if (ac && age < 0.85) {
        ac.chaffActiveTimer = Math.max(ac.chaffActiveTimer, 0.85 - age);
      }

      // Evaluate aircraft position at dispense timestamp
      const idx = findSampleIndex(track.samples, ev.tMs);
      const s = track.samples[idx];
      const sNext = idx + 1 < track.samples.length ? track.samples[idx + 1] : null;
      let ox = s.x;
      let oy = s.y;
      let oz = s.z;
      let vx = 0;
      let vy = 0;
      let vz = 0;
      if (sNext && !sNext.discontinuous && sNext.tMs > s.tMs) {
        const u = clamp((ev.tMs - s.tMs) / (sNext.tMs - s.tMs), 0, 1);
        const dtSec = (sNext.tMs - s.tMs) / 1000;
        ox = lerp(s.x, sNext.x, u);
        oy = lerp(s.y, sNext.y, u);
        oz = lerp(s.z, sNext.z, u);
        vx = (sNext.x - s.x) / dtSec;
        vy = (sNext.y - s.y) / dtSec;
        vz = (sNext.z - s.z) / dtSec;
      } else {
        forwardFromAngles(s.heading, s.pitch, fwd);
        vx = fwd.x * 320;
        vy = fwd.y * 320;
        vz = fwd.z * 320;
      }

      if (ev.spawnChaff && age < jetCfg.chaffLifetime && slot < world.chaffPool.length) {
        const ch = world.chaffPool[slot++];
        const drag = (1 - Math.exp(-2.4 * age)) / 2.4;
        ch.active = true;
        ch.kind = 'CHAFF';
        ch.team = track.meta.team;
        ch.ownerId = ev.aircraftId;
        ch.age = age;
        ch.pos.x = ox + vx * 0.22 * drag;
        ch.pos.y = Math.max(2, oy + vy * 0.15 * drag - 3.5 * age);
        ch.pos.z = oz + vz * 0.22 * drag;
        ch.vel.x = 0;
        ch.vel.y = -2;
        ch.vel.z = 0;
      }

      if (ev.spawnFlare && age < jetCfg.flareLifetime && slot < world.chaffPool.length) {
        const fl = world.chaffPool[slot++];
        const drag = (1 - Math.exp(-1.55 * age)) / 1.55;
        const side = i % 2 === 0 ? -1 : 1;
        const rx = Math.cos(s.heading) * side * 24;
        const rz = Math.sin(s.heading) * side * 24;
        fl.active = true;
        fl.kind = 'FLARE';
        fl.team = track.meta.team;
        fl.ownerId = ev.aircraftId;
        fl.age = age;
        fl.pos.x = ox + (vx * 0.45 + rx) * drag;
        fl.pos.y = Math.max(2, oy + (vy * 0.35 - 16) * drag - 4.25 * age * age);
        fl.pos.z = oz + (vz * 0.45 + rz) * drag;
        fl.vel.x = 0;
        fl.vel.y = -8;
        fl.vel.z = 0;
      }
    }

    for (let i = slot; i < world.chaffPool.length; i++) {
      world.chaffPool[i].active = false;
    }
  }

  /**
   * Compute authentic AESA radar tracks and RWR contacts for the spectated aircraft
   * purely from the interpolated replay world state (zero bytes needed in file!).
   */
  private updateSubjectSensors(
    subject: Aircraft,
    aircraft: readonly Aircraft[],
    missiles: readonly Missile[],
    simTime: number
  ): void {
    subject.tracks.length = 0;
    subject.rwrContacts.length = 0;
    subject.hasMissileWarning = false;
    subject.hasSamWarning = false;

    if (subject.lifeState !== 'ALIVE' || subject.rtbState === 'REARMING') {
      subject.selectedTargetId = -1;
      subject.selectedTargetIsMissile = false;
      return;
    }

    // 1. AESA radar tracks (enemy aircraft + enemy missiles)
    for (let i = 0; i < aircraft.length; i++) {
      const tgt = aircraft[i];
      if (tgt.team === subject.team || tgt.lifeState !== 'ALIVE' || tgt.rtbState === 'REARMING') {
        continue;
      }
      const res = evaluateRadarDetection(subject, tgt);
      if (res.detected) {
        subject.tracks.push({
          targetId: tgt.id,
          isMissile: false,
          x: tgt.pos.x,
          y: tgt.pos.y,
          z: tgt.pos.z,
          vx: tgt.vel.x,
          vy: tgt.vel.y,
          vz: tgt.vel.z,
          dist: res.dist,
          closingSpeed: res.closingSpeed,
          azRad: res.azRad,
          elRad: res.elRad,
          notchTimer: 0,
          memoryTimer: 0,
          lastSeenTime: simTime,
        });
      }
    }

    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.team === subject.team) continue;
      const res = evaluateMissileRadarDetection(subject, msl);
      if (res.detected) {
        subject.tracks.push({
          targetId: msl.id,
          isMissile: true,
          x: msl.pos.x,
          y: msl.pos.y,
          z: msl.pos.z,
          vx: msl.vel.x,
          vy: msl.vel.y,
          vz: msl.vel.z,
          dist: res.dist,
          closingSpeed: res.closingSpeed,
          azRad: res.azRad,
          elRad: res.elRad,
          notchTimer: 0,
          memoryTimer: 0,
          lastSeenTime: simTime,
        });
      }
    }

    // Pick closest track for HUD display clarity
    if (subject.tracks.length > 0) {
      let closest = subject.tracks[0];
      for (let i = 1; i < subject.tracks.length; i++) {
        if (!subject.tracks[i].isMissile && (closest.isMissile || subject.tracks[i].dist < closest.dist)) {
          closest = subject.tracks[i];
        }
      }
      subject.selectedTargetId = closest.targetId;
      subject.selectedTargetIsMissile = closest.isMissile;
    } else {
      subject.selectedTargetId = -1;
      subject.selectedTargetIsMissile = false;
    }

    // 2. RWR contacts from illuminating enemy radars & active/IR/SAM missiles
    for (let i = 0; i < aircraft.length; i++) {
      const enemy = aircraft[i];
      if (enemy.team === subject.team || enemy.lifeState !== 'ALIVE' || enemy.rtbState === 'REARMING') {
        continue;
      }
      const det = evaluateRadarDetection(enemy, subject);
      if (det.detected) {
        const worldAz = Math.atan2(enemy.pos.x - subject.pos.x, -(enemy.pos.z - subject.pos.z));
        const bearing = wrapAngle(worldAz - subject.heading);
        subject.rwrContacts.push({
          sourceId: enemy.id,
          type: 'SEARCH',
          bearingRad: bearing,
          dist: det.dist,
          signalStrength: clamp(1 - det.dist / 85000, 0.15, 1),
        });
      }
    }

    const irsCfg = getActiveIrs1mConfig();
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.targetIsMissile || msl.targetId !== subject.id) continue;
      const dx = msl.pos.x - subject.pos.x;
      const dy = msl.pos.y - subject.pos.y;
      const dz = msl.pos.z - subject.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      const worldAz = Math.atan2(dx, -dz);
      const bearing = wrapAngle(worldAz - subject.heading);

      if (msl.kind === 'SAM' && msl.guidance === 'DATALINK') {
        subject.hasSamWarning = true;
        subject.rwrContacts.push({
          sourceId: 2000 + msl.id,
          type: 'SAM',
          bearingRad: bearing,
          dist,
          signalStrength: clamp(1 - dist / 14000, 0.3, 1),
        });
      } else if (msl.kind === 'ARM1D' && msl.guidance === 'ACTIVE') {
        subject.hasMissileWarning = true;
        subject.rwrContacts.push({
          sourceId: 1000 + msl.id,
          type: 'MSL',
          bearingRad: bearing,
          dist,
          signalStrength: clamp(1 - dist / 18000, 0.3, 1),
        });
      } else if (msl.kind === 'IRS1M' && msl.guidance === 'IR_LOCK' && dist <= irsCfg.mawWarningRange) {
        subject.hasMissileWarning = true;
        subject.rwrContacts.push({
          sourceId: 1500 + msl.id,
          type: 'MSL',
          bearingRad: bearing,
          dist,
          signalStrength: clamp(1 - dist / irsCfg.mawWarningRange, 0.4, 1),
        });
      }
    }
  }
}
