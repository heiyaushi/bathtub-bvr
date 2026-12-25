import { DEFAULT_AI_STRATEGY_ORDER } from '../../src/core/settingsStorage';
import type {
  AircraftLifeState,
  AircraftType,
  AirfieldKind,
  AIStrategy,
  MissileGuidanceState,
  MissileKind,
  RTBState,
  Team,
} from '../../src/core/types';
import {
  REPLAY_FORMAT_VERSION,
  REPLAY_MAGIC,
  REPLAY_MIN_SUPPORTED_VERSION,
  type DecodedReplay,
  type ReplayAircraftMeta,
  type ReplayAircraftSample,
  type ReplayAircraftTrack,
  type ReplayChaffRecord,
  type ReplayDeathMarker,
  type ReplayExplosionRecord,
  type ReplayHeader,
  type ReplayKillFeedRecord,
  type ReplayMissileSample,
  type ReplayMissileStateEvent,
  type ReplayMissileTrack,
  type ReplayResult,
} from './types';

// Enum lookup tables for ultra-compact encoding
const RESULT_LIST: readonly ReplayResult[] = [
  'BLUE_WIN',
  'RED_WIN',
  'DRAW',
  'ABORTED_RESTART',
  'ABORTED_EXIT',
];

const LIFE_STATE_LIST: readonly AircraftLifeState[] = ['ALIVE', 'DYING', 'DEAD'];

const RTB_STATE_LIST: readonly RTBState[] = [
  'NONE',
  'EN_ROUTE',
  'APPROACH',
  'ROLLOUT',
  'REARMING',
];

const AIRFIELD_KIND_LIST: readonly AirfieldKind[] = ['FORWARD', 'MAIN'];

const MISSILE_KIND_LIST: readonly MissileKind[] = ['ARM1D', 'IRS1M', 'SAM'];

const GUIDANCE_LIST: readonly MissileGuidanceState[] = [
  'DATALINK',
  'IOG',
  'ACTIVE',
  'CHAFF_SEDUCED',
  'IR_LOCK',
  'FLARE_SEDUCED',
];

const WEAPON_PRESETS = ['ARM-1D', 'IRS-1M', 'SAM', 'TERRAIN', 'INTERCEPT'] as const;

const STRATEGY_LIST: readonly AIStrategy[] = DEFAULT_AI_STRATEGY_ORDER;
const BASE_AIRCRAFT_TYPES: readonly AircraftType[] = ['FIGHTER_1', 'FIGHTER_2'];

// Position & angle quantization factors
const AC_POS_SCALE = 4; // 0.25m resolution
const MSL_POS_SCALE = 2; // 0.50m resolution
const EXP_POS_SCALE = 2; // 0.50m resolution
const ANGLE_HALF_STEPS = 4096; // 8192 steps per 2π (~0.044° resolution)
const ANGLE_FULL_STEPS = ANGLE_HALF_STEPS * 2;
const RAD_TO_Q = ANGLE_HALF_STEPS / Math.PI;
const Q_TO_RAD = Math.PI / ANGLE_HALF_STEPS;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function quantizeAngle(rad: number): number {
  let q = Math.round(rad * RAD_TO_Q) % ANGLE_FULL_STEPS;
  if (q >= ANGLE_HALF_STEPS) q -= ANGLE_FULL_STEPS;
  if (q < -ANGLE_HALF_STEPS) q += ANGLE_FULL_STEPS;
  return q;
}

function wrapAngleDeltaQ(dq: number): number {
  let w = dq % ANGLE_FULL_STEPS;
  if (w >= ANGLE_HALF_STEPS) w -= ANGLE_FULL_STEPS;
  if (w < -ANGLE_HALF_STEPS) w += ANGLE_FULL_STEPS;
  return w;
}

function strategyToIdx(s: AIStrategy, table: readonly AIStrategy[] = STRATEGY_LIST): number {
  const idx = table.indexOf(s);
  return idx >= 0 ? idx : 0;
}

function idxToStrategy(idx: number, table: readonly AIStrategy[] = STRATEGY_LIST): AIStrategy {
  return table[idx] ?? 'MAX';
}

function aircraftTypeToIdx(a: AircraftType | undefined, table: readonly AircraftType[]): number {
  const target = a ?? 'FIGHTER_1';
  const idx = table.indexOf(target);
  return idx >= 0 ? idx : 0;
}

// ---------------------------------------------------------------------------
// Fast growable ByteWriter / ByteReader with varint & zigzag encoding
// ---------------------------------------------------------------------------

class ByteWriter {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCapacity = 8192) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len), 0);
    this.buf = next;
  }

  public u8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  public f64(v: number): void {
    this.ensure(8);
    const dv = new DataView(this.buf.buffer, this.buf.byteOffset + this.len, 8);
    dv.setFloat64(0, v, true);
    this.len += 8;
  }

  public uvarint(val: number): void {
    let v = Math.max(0, Math.floor(val)) >>> 0;
    this.ensure(5);
    while (v >= 0x80) {
      this.buf[this.len++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    this.buf[this.len++] = v;
  }

  public svarint(val: number): void {
    const n = val | 0;
    const zigzag = ((n << 1) ^ (n >> 31)) >>> 0;
    this.uvarint(zigzag);
  }

  public str(s: string): void {
    const bytes = textEncoder.encode(s);
    this.uvarint(bytes.length);
    this.ensure(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }

  public toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

class ByteReader {
  private buf: Uint8Array;
  private pos = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  public u8(): number {
    if (this.pos >= this.buf.length) {
      throw new Error('Unexpected end of replay stream');
    }
    return this.buf[this.pos++];
  }

  public f64(): number {
    if (this.pos + 8 > this.buf.length) {
      throw new Error('Unexpected end of replay stream');
    }
    const dv = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8);
    const v = dv.getFloat64(0, true);
    this.pos += 8;
    return v;
  }

  public uvarint(): number {
    let result = 0;
    let shift = 0;
    while (true) {
      const b = this.u8();
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 35) throw new Error('Corrupt varint in replay stream');
    }
    return result >>> 0;
  }

  public svarint(): number {
    const z = this.uvarint();
    return (z >>> 1) ^ -(z & 1);
  }

  public str(): string {
    const len = this.uvarint();
    if (this.pos + len > this.buf.length) {
      throw new Error('Unexpected end of string in replay stream');
    }
    const s = textDecoder.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }
}

// ---------------------------------------------------------------------------
// Raw binary payload encode / decode
// ---------------------------------------------------------------------------

// Bitmask for sparse aircraft metadata updates
const META_LIFE_STATE = 1 << 0;
const META_RTB_STATE = 1 << 1;
const META_RTB_AIRFIELD = 1 << 2;
const META_RTB_TIMER = 1 << 3;
const META_AIRFRAME_HP = 1 << 4;
const META_ENGINE_HP = 1 << 5;
const META_MISSILES_LEFT = 1 << 6;
const META_IRS1M_LEFT = 1 << 7;
const META_MAX_LOADOUT = 1 << 8;
const META_CHAFF_FLARE = 1 << 9;
const META_KILLS = 1 << 10;
const META_ASSISTS = 1 << 11;
const META_EVADED = 1 << 12;
const META_REARMS = 1 << 13;
const META_SCORE = 1 << 14;
const META_STRATEGY = 1 << 15;

export function encodeReplayPayload(replay: DecodedReplay): Uint8Array {
  const w = new ByteWriter(16384);

  // 1. Header
  const h = replay.header;
  w.f64(h.startedAtMs);
  w.uvarint(Math.max(0, Math.round(h.durationMs)));
  const resIdx = RESULT_LIST.indexOf(h.result);
  w.u8(resIdx >= 0 ? resIdx : 4);
  w.u8(h.spectatorMode ? 1 : 0);
  w.str(h.teamNames[0]);
  w.str(h.teamNames[1]);
  w.uvarint(h.teamSizes[0]);
  w.uvarint(h.teamSizes[1]);
  w.str(h.mapId ?? 'default.map-tactical');
  w.uvarint((h.mapSeed ?? 0) >>> 0);

  // v4 dynamic string tables for external-mod strategies & aircraft types
  const strategyTable: AIStrategy[] = [...STRATEGY_LIST];
  const aircraftTypeTable: AircraftType[] = [...BASE_AIRCRAFT_TYPES];
  const extraStrategies: AIStrategy[] = [];
  const extraAircraftTypes: AircraftType[] = [];
  for (let i = 0; i < replay.aircraftTracks.length; i++) {
    const tr = replay.aircraftTracks[i];
    if (!strategyTable.includes(tr.meta.strategy)) {
      strategyTable.push(tr.meta.strategy);
      extraStrategies.push(tr.meta.strategy);
    }
    const acType = tr.meta.aircraftType ?? 'FIGHTER_1';
    if (!aircraftTypeTable.includes(acType)) {
      aircraftTypeTable.push(acType);
      extraAircraftTypes.push(acType);
    }
    for (let s = 0; s < tr.samples.length; s++) {
      const st = tr.samples[s].strategy;
      if (!strategyTable.includes(st)) {
        strategyTable.push(st);
        extraStrategies.push(st);
      }
    }
  }
  w.uvarint(extraStrategies.length);
  for (let i = 0; i < extraStrategies.length; i++) w.str(extraStrategies[i]);
  w.uvarint(extraAircraftTypes.length);
  for (let i = 0; i < extraAircraftTypes.length; i++) w.str(extraAircraftTypes[i]);

  // 2. Aircraft roster & tracks
  w.uvarint(replay.aircraftTracks.length);
  for (let i = 0; i < replay.aircraftTracks.length; i++) {
    const tr = replay.aircraftTracks[i];
    const m = tr.meta;
    const packedMeta =
      ((m.team & 1) << 0) |
      ((m.isPlayer ? 1 : 0) << 1) |
      ((strategyToIdx(m.strategy, strategyTable) & 0x3f) << 2);
    w.u8(packedMeta);
    w.u8(aircraftTypeToIdx(m.aircraftType, aircraftTypeTable) & 0xff);
    w.u8(Math.min(255, Math.max(0, m.maxArm1d)));
    w.u8(Math.min(255, Math.max(0, m.maxIrs1m)));
    w.str(m.tailNumber);
    w.str(m.callsign);

    // Samples for this aircraft
    const samples = tr.samples;
    w.uvarint(samples.length);

    let prevT = 0;
    let prevDt = 200;
    let prevQX = 0;
    let prevQY = 0;
    let prevQZ = 0;
    let prevDX = 0;
    let prevDY = 0;
    let prevDZ = 0;
    let prevQH = 0;
    let prevQP = 0;
    let prevQR = 0;

    // Initial baseline meta state
    let curLife: AircraftLifeState = 'ALIVE';
    let curRtb: RTBState = 'NONE';
    let curRtbAf: AirfieldKind = 'FORWARD';
    let curRtbTimerQ = 0; // tenths of a second
    let curAfHp = 100;
    let curEngHp = 100;
    let curArm1d = m.maxArm1d;
    let curIrs1m = m.maxIrs1m;
    let curMaxArm1d = m.maxArm1d;
    let curMaxIrs1m = m.maxIrs1m;
    let curChaff = 120;
    let curFlares = 120;
    let curKills = 0;
    let curAssists = 0;
    let curEvaded = 0;
    let curRearms = 0;
    let curScore = 0;
    let curStrat: AIStrategy = m.strategy;

    for (let s = 0; s < samples.length; s++) {
      const sp = samples[s];
      const tMs = Math.max(prevT, Math.round(sp.tMs));
      const dtMs = s === 0 ? tMs : tMs - prevT;
      const qx = Math.round(sp.x * AC_POS_SCALE);
      const qy = Math.round(sp.y * AC_POS_SCALE);
      const qz = Math.round(sp.z * AC_POS_SCALE);
      const qh = quantizeAngle(sp.heading);
      const qp = quantizeAngle(sp.pitch);
      const qr = quantizeAngle(sp.roll);
      const thr4 = Math.min(15, Math.max(0, Math.round(sp.throttle * 15)));

      const isFirstOrDisc = s === 0 || sp.discontinuous;
      const hasPosDelta = isFirstOrDisc || qx !== prevQX || qy !== prevQY || qz !== prevQZ;
      const hasAttDelta = isFirstOrDisc || qh !== prevQH || qp !== prevQP || qr !== prevQR;

      const rtbTimerQ = Math.min(600, Math.max(0, Math.round(sp.rtbTimer * 10)));
      const afHp = Math.min(100, Math.max(0, Math.round(sp.airframeHp)));
      const engHp = Math.min(100, Math.max(0, Math.round(sp.engineHp)));

      let metaMask = 0;
      if (sp.lifeState !== curLife) metaMask |= META_LIFE_STATE;
      if (sp.rtbState !== curRtb) metaMask |= META_RTB_STATE;
      if (sp.rtbAirfield !== curRtbAf) metaMask |= META_RTB_AIRFIELD;
      if (rtbTimerQ !== curRtbTimerQ) metaMask |= META_RTB_TIMER;
      if (afHp !== curAfHp) metaMask |= META_AIRFRAME_HP;
      if (engHp !== curEngHp) metaMask |= META_ENGINE_HP;
      if (sp.missilesLeft !== curArm1d) metaMask |= META_MISSILES_LEFT;
      if (sp.irs1mLeft !== curIrs1m) metaMask |= META_IRS1M_LEFT;
      if (sp.maxArm1d !== curMaxArm1d || sp.maxIrs1m !== curMaxIrs1m) metaMask |= META_MAX_LOADOUT;
      if (sp.chaffLeft !== curChaff || sp.flaresLeft !== curFlares) metaMask |= META_CHAFF_FLARE;
      if (sp.kills !== curKills) metaMask |= META_KILLS;
      if (sp.assists !== curAssists) metaMask |= META_ASSISTS;
      if (sp.missilesEvaded !== curEvaded) metaMask |= META_EVADED;
      if (sp.rearms !== curRearms) metaMask |= META_REARMS;
      if (sp.score !== curScore) metaMask |= META_SCORE;
      if (sp.strategy !== curStrat) metaMask |= META_STRATEGY;

      const flags =
        (sp.discontinuous ? 1 : 0) |
        (hasPosDelta ? 2 : 0) |
        (hasAttDelta ? 4 : 0) |
        (metaMask !== 0 ? 8 : 0) |
        ((thr4 & 0x0f) << 4);

      w.uvarint(dtMs);
      w.u8(flags);

      if (hasPosDelta) {
        if (isFirstOrDisc) {
          w.svarint(qx);
          w.svarint(qy);
          w.svarint(qz);
          prevDX = 0;
          prevDY = 0;
          prevDZ = 0;
        } else {
          const predX = prevQX + Math.trunc((prevDX * dtMs) / Math.max(1, prevDt));
          const predY = prevQY + Math.trunc((prevDY * dtMs) / Math.max(1, prevDt));
          const predZ = prevQZ + Math.trunc((prevDZ * dtMs) / Math.max(1, prevDt));
          w.svarint(qx - predX);
          w.svarint(qy - predY);
          w.svarint(qz - predZ);
          prevDX = qx - prevQX;
          prevDY = qy - prevQY;
          prevDZ = qz - prevQZ;
        }
        prevQX = qx;
        prevQY = qy;
        prevQZ = qz;
      } else {
        prevDX = 0;
        prevDY = 0;
        prevDZ = 0;
      }

      if (hasAttDelta) {
        if (isFirstOrDisc) {
          w.svarint(qh);
          w.svarint(qp);
          w.svarint(qr);
        } else {
          w.svarint(wrapAngleDeltaQ(qh - prevQH));
          w.svarint(qp - prevQP);
          w.svarint(wrapAngleDeltaQ(qr - prevQR));
        }
        prevQH = qh;
        prevQP = qp;
        prevQR = qr;
      }

      if (metaMask !== 0) {
        w.uvarint(metaMask);
        if (metaMask & META_LIFE_STATE) {
          w.u8(Math.max(0, LIFE_STATE_LIST.indexOf(sp.lifeState)));
          curLife = sp.lifeState;
        }
        if (metaMask & META_RTB_STATE) {
          w.u8(Math.max(0, RTB_STATE_LIST.indexOf(sp.rtbState)));
          curRtb = sp.rtbState;
        }
        if (metaMask & META_RTB_AIRFIELD) {
          w.u8(sp.rtbAirfield === 'MAIN' ? 1 : 0);
          curRtbAf = sp.rtbAirfield;
        }
        if (metaMask & META_RTB_TIMER) {
          w.uvarint(rtbTimerQ);
          curRtbTimerQ = rtbTimerQ;
        }
        if (metaMask & META_AIRFRAME_HP) {
          w.u8(afHp);
          curAfHp = afHp;
        }
        if (metaMask & META_ENGINE_HP) {
          w.u8(engHp);
          curEngHp = engHp;
        }
        if (metaMask & META_MISSILES_LEFT) {
          w.u8(Math.min(255, Math.max(0, sp.missilesLeft)));
          curArm1d = sp.missilesLeft;
        }
        if (metaMask & META_IRS1M_LEFT) {
          w.u8(Math.min(255, Math.max(0, sp.irs1mLeft)));
          curIrs1m = sp.irs1mLeft;
        }
        if (metaMask & META_MAX_LOADOUT) {
          w.u8(Math.min(255, Math.max(0, sp.maxArm1d)));
          w.u8(Math.min(255, Math.max(0, sp.maxIrs1m)));
          curMaxArm1d = sp.maxArm1d;
          curMaxIrs1m = sp.maxIrs1m;
        }
        if (metaMask & META_CHAFF_FLARE) {
          w.uvarint(Math.max(0, sp.chaffLeft));
          w.uvarint(Math.max(0, sp.flaresLeft));
          curChaff = sp.chaffLeft;
          curFlares = sp.flaresLeft;
        }
        if (metaMask & META_KILLS) {
          w.uvarint(Math.max(0, sp.kills));
          curKills = sp.kills;
        }
        if (metaMask & META_ASSISTS) {
          w.uvarint(Math.max(0, sp.assists));
          curAssists = sp.assists;
        }
        if (metaMask & META_EVADED) {
          w.uvarint(Math.max(0, sp.missilesEvaded));
          curEvaded = sp.missilesEvaded;
        }
        if (metaMask & META_REARMS) {
          w.uvarint(Math.max(0, sp.rearms));
          curRearms = sp.rearms;
        }
        if (metaMask & META_SCORE) {
          w.svarint(Math.round(sp.score));
          curScore = sp.score;
        }
        if (metaMask & META_STRATEGY) {
          w.u8(strategyToIdx(sp.strategy, strategyTable));
          curStrat = sp.strategy;
        }
      }

      if (s > 0 && dtMs > 0) prevDt = dtMs;
      prevT = tMs;
    }
  }

  // 3. Missile tracks
  w.uvarint(replay.missileTracks.length);
  let prevLaunchT = 0;
  for (let i = 0; i < replay.missileTracks.length; i++) {
    const mt = replay.missileTracks[i];
    const kindIdx = Math.max(0, MISSILE_KIND_LIST.indexOf(mt.kind));
    const packed =
      (kindIdx & 0x03) |
      ((mt.team & 1) << 2) |
      ((mt.targetIsMissile ? 1 : 0) << 3) |
      ((mt.exploded ? 1 : 0) << 4) |
      ((mt.explodeIsKill ? 1 : 0) << 5);
    w.u8(packed);
    w.svarint(mt.shooterId);
    w.svarint(mt.targetId);
    const launchT = Math.max(prevLaunchT, Math.round(mt.launchTimeMs));
    w.uvarint(launchT - prevLaunchT);
    prevLaunchT = launchT;
    if (mt.exploded) {
      w.u8(Math.min(255, Math.max(0, Math.round(mt.explodeScale))));
    }

    // Sparse guidance / motorBurning state changes (only recorded on transition)
    const stateEvents = mt.stateEvents;
    w.uvarint(stateEvents.length);
    let prevStateT = launchT;
    for (let s = 0; s < stateEvents.length; s++) {
      const ev = stateEvents[s];
      const tMs = Math.max(prevStateT, Math.round(ev.tMs));
      w.uvarint(tMs - prevStateT);
      prevStateT = tMs;
      const gIdx = Math.max(0, GUIDANCE_LIST.indexOf(ev.guidance));
      w.u8((gIdx & 0x07) | (ev.motorBurning ? 8 : 0));
    }

    // Pure position samples (no per-frame stateByte overhead)
    const samples = mt.samples;
    w.uvarint(samples.length);
    let prevT = launchT;
    let prevDt = 200;
    let prevQX = 0;
    let prevQY = 0;
    let prevQZ = 0;
    let prevDX = 0;
    let prevDY = 0;
    let prevDZ = 0;

    for (let s = 0; s < samples.length; s++) {
      const sp = samples[s];
      const tMs = Math.max(prevT, Math.round(sp.tMs));
      const dtMs = tMs - prevT;
      const qx = Math.round(sp.x * MSL_POS_SCALE);
      const qy = Math.round(sp.y * MSL_POS_SCALE);
      const qz = Math.round(sp.z * MSL_POS_SCALE);

      if (s === 0) {
        w.svarint(qx);
        w.svarint(qy);
        w.svarint(qz);
        prevDX = 0;
        prevDY = 0;
        prevDZ = 0;
      } else {
        w.uvarint(dtMs);
        const predX = prevQX + Math.trunc((prevDX * dtMs) / Math.max(1, prevDt));
        const predY = prevQY + Math.trunc((prevDY * dtMs) / Math.max(1, prevDt));
        const predZ = prevQZ + Math.trunc((prevDZ * dtMs) / Math.max(1, prevDt));
        w.svarint(qx - predX);
        w.svarint(qy - predY);
        w.svarint(qz - predZ);
        prevDX = qx - prevQX;
        prevDY = qy - prevQY;
        prevDZ = qz - prevQZ;
        if (dtMs > 0) prevDt = dtMs;
      }
      prevQX = qx;
      prevQY = qy;
      prevQZ = qz;
      prevT = tMs;
    }
  }

  // 4. Explosions
  w.uvarint(replay.explosions.length);
  let prevExpT = 0;
  for (let i = 0; i < replay.explosions.length; i++) {
    const ex = replay.explosions[i];
    const tMs = Math.max(prevExpT, Math.round(ex.tMs));
    w.uvarint(tMs - prevExpT);
    prevExpT = tMs;
    w.svarint(Math.round(ex.x * EXP_POS_SCALE));
    w.svarint(Math.round(ex.y * EXP_POS_SCALE));
    w.svarint(Math.round(ex.z * EXP_POS_SCALE));
    w.u8(((Math.min(127, Math.max(0, Math.round(ex.scale))) & 0x7f) << 1) | (ex.isKill ? 1 : 0));
  }

  // 5. KillFeed & Death Events
  w.uvarint(replay.killFeed.length);
  let prevKfT = 0;
  for (let i = 0; i < replay.killFeed.length; i++) {
    const kf = replay.killFeed[i];
    const tMs = Math.max(prevKfT, Math.round(kf.tMs));
    w.uvarint(tMs - prevKfT);
    prevKfT = tMs;
    w.svarint(kf.victimId);
    w.svarint(kf.killerId);
    const killerTeamCode = kf.killerTeam === -1 ? 2 : kf.killerTeam;
    const wpnIdx = WEAPON_PRESETS.indexOf(kf.weapon as (typeof WEAPON_PRESETS)[number]);
    const hasCustomWpn = wpnIdx === -1;
    w.u8(
      ((kf.victimTeam & 1) << 0) |
        ((killerTeamCode & 3) << 1) |
        (((hasCustomWpn ? 7 : wpnIdx) & 7) << 3)
    );
    if (hasCustomWpn) {
      w.str(kf.weapon);
    }
    w.str(kf.killerName);
    w.str(kf.victimName);
  }

  // 6. Chaff / Flare Events
  w.uvarint(replay.chaffEvents.length);
  let prevChT = 0;
  for (let i = 0; i < replay.chaffEvents.length; i++) {
    const ch = replay.chaffEvents[i];
    const tMs = Math.max(prevChT, Math.round(ch.tMs));
    w.uvarint(tMs - prevChT);
    prevChT = tMs;
    w.uvarint(Math.max(0, ch.aircraftId));
    w.u8((ch.spawnChaff ? 1 : 0) | (ch.spawnFlare ? 2 : 0));
  }

  return w.toUint8Array();
}

export function decodeReplayPayload(
  bytes: Uint8Array,
  version = REPLAY_FORMAT_VERSION
): DecodedReplay {
  const r = new ByteReader(bytes);

  // 1. Header
  const startedAtMs = r.f64();
  const durationMs = r.uvarint();
  const resIdx = r.u8();
  const result: ReplayResult = RESULT_LIST[resIdx] ?? 'ABORTED_EXIT';
  const flags = r.u8();
  const spectatorMode = (flags & 1) !== 0;
  const blueName = r.str();
  const redName = r.str();
  const blueSize = r.uvarint();
  const redSize = r.uvarint();
  const mapId = version >= 2 ? r.str() || 'default.map-tactical' : 'default.map-tactical';
  const mapSeed = version >= 2 ? r.uvarint() >>> 0 : 0;

  const strategyTable: AIStrategy[] = [...STRATEGY_LIST];
  const aircraftTypeTable: AircraftType[] = [...BASE_AIRCRAFT_TYPES];
  if (version >= 4) {
    const extraStratCount = r.uvarint();
    for (let i = 0; i < extraStratCount; i++) {
      const s = r.str();
      if (s) strategyTable.push(s);
    }
    const extraAcCount = r.uvarint();
    for (let i = 0; i < extraAcCount; i++) {
      const a = r.str();
      if (a) aircraftTypeTable.push(a);
    }
  }

  const header: ReplayHeader = {
    version,
    startedAtMs,
    durationMs,
    result,
    spectatorMode,
    teamNames: [blueName, redName],
    teamSizes: [blueSize, redSize],
    mapId,
    mapSeed,
  };

  // 2. Aircraft roster & tracks
  const acCount = r.uvarint();
  const aircraftTracks: ReplayAircraftTrack[] = [];

  for (let i = 0; i < acCount; i++) {
    const packedMeta = r.u8();
    const team: Team = (packedMeta & 1) === 1 ? 1 : 0;
    const isPlayer = ((packedMeta >> 1) & 1) === 1;
    const strategy = idxToStrategy((packedMeta >> 2) & 0x3f, strategyTable);
    const aircraftType: AircraftType =
      version >= 4
        ? (aircraftTypeTable[r.u8()] ?? 'FIGHTER_1')
        : version >= 3 && r.u8() === 1
        ? 'FIGHTER_2'
        : 'FIGHTER_1';
    const maxArm1d = r.u8();
    const maxIrs1m = r.u8();
    const tailNumber = r.str();
    const callsign = r.str();

    const meta: ReplayAircraftMeta = {
      id: i,
      team,
      tailNumber,
      callsign,
      isPlayer,
      aircraftType,
      strategy,
      maxArm1d,
      maxIrs1m,
    };

    const sampleCount = r.uvarint();
    const samples: ReplayAircraftSample[] = [];

    let curT = 0;
    let prevDt = 200;
    let curQX = 0;
    let curQY = 0;
    let curQZ = 0;
    let prevDX = 0;
    let prevDY = 0;
    let prevDZ = 0;
    let curQH = 0;
    let curQP = 0;
    let curQR = 0;

    let curLife: AircraftLifeState = 'ALIVE';
    let curRtb: RTBState = 'NONE';
    let curRtbAf: AirfieldKind = 'FORWARD';
    let curRtbTimer = 0;
    let curAfHp = 100;
    let curEngHp = 100;
    let curArm1d = maxArm1d;
    let curIrs1m = maxIrs1m;
    let curMaxArm1d = maxArm1d;
    let curMaxIrs1m = maxIrs1m;
    let curChaff = 120;
    let curFlares = 120;
    let curKills = 0;
    let curAssists = 0;
    let curEvaded = 0;
    let curRearms = 0;
    let curScore = 0;
    let curStrat: AIStrategy = strategy;

    for (let s = 0; s < sampleCount; s++) {
      const dtMs = r.uvarint();
      curT = s === 0 ? dtMs : curT + dtMs;
      const sFlags = r.u8();
      const discontinuous = (sFlags & 1) !== 0;
      const hasPos = (sFlags & 2) !== 0;
      const hasAtt = (sFlags & 4) !== 0;
      const hasMeta = (sFlags & 8) !== 0;
      const throttle = ((sFlags >> 4) & 0x0f) / 15;

      const isFirstOrDisc = s === 0 || discontinuous;

      if (hasPos) {
        if (isFirstOrDisc) {
          curQX = r.svarint();
          curQY = r.svarint();
          curQZ = r.svarint();
          prevDX = 0;
          prevDY = 0;
          prevDZ = 0;
        } else {
          const predX = curQX + Math.trunc((prevDX * dtMs) / Math.max(1, prevDt));
          const predY = curQY + Math.trunc((prevDY * dtMs) / Math.max(1, prevDt));
          const predZ = curQZ + Math.trunc((prevDZ * dtMs) / Math.max(1, prevDt));
          const nextQX = predX + r.svarint();
          const nextQY = predY + r.svarint();
          const nextQZ = predZ + r.svarint();
          prevDX = nextQX - curQX;
          prevDY = nextQY - curQY;
          prevDZ = nextQZ - curQZ;
          curQX = nextQX;
          curQY = nextQY;
          curQZ = nextQZ;
        }
      } else {
        prevDX = 0;
        prevDY = 0;
        prevDZ = 0;
      }

      if (hasAtt) {
        if (isFirstOrDisc) {
          curQH = r.svarint();
          curQP = r.svarint();
          curQR = r.svarint();
        } else {
          curQH = wrapAngleDeltaQ(curQH + r.svarint());
          curQP = curQP + r.svarint();
          curQR = wrapAngleDeltaQ(curQR + r.svarint());
        }
      }

      if (hasMeta) {
        const mask = r.uvarint();
        if (mask & META_LIFE_STATE) curLife = LIFE_STATE_LIST[r.u8()] ?? 'ALIVE';
        if (mask & META_RTB_STATE) curRtb = RTB_STATE_LIST[r.u8()] ?? 'NONE';
        if (mask & META_RTB_AIRFIELD) curRtbAf = AIRFIELD_KIND_LIST[r.u8()] ?? 'FORWARD';
        if (mask & META_RTB_TIMER) curRtbTimer = r.uvarint() / 10;
        if (mask & META_AIRFRAME_HP) curAfHp = r.u8();
        if (mask & META_ENGINE_HP) curEngHp = r.u8();
        if (mask & META_MISSILES_LEFT) curArm1d = r.u8();
        if (mask & META_IRS1M_LEFT) curIrs1m = r.u8();
        if (mask & META_MAX_LOADOUT) {
          curMaxArm1d = r.u8();
          curMaxIrs1m = r.u8();
        }
        if (mask & META_CHAFF_FLARE) {
          curChaff = r.uvarint();
          curFlares = r.uvarint();
        }
        if (mask & META_KILLS) curKills = r.uvarint();
        if (mask & META_ASSISTS) curAssists = r.uvarint();
        if (mask & META_EVADED) curEvaded = r.uvarint();
        if (mask & META_REARMS) curRearms = r.uvarint();
        if (mask & META_SCORE) curScore = r.svarint();
        if (mask & META_STRATEGY) curStrat = idxToStrategy(r.u8(), strategyTable);
      }

      samples.push({
        tMs: curT,
        x: curQX / AC_POS_SCALE,
        y: curQY / AC_POS_SCALE,
        z: curQZ / AC_POS_SCALE,
        heading: curQH * Q_TO_RAD,
        pitch: curQP * Q_TO_RAD,
        roll: curQR * Q_TO_RAD,
        throttle,
        lifeState: curLife,
        rtbState: curRtb,
        rtbAirfield: curRtbAf,
        rtbTimer: curRtbTimer,
        airframeHp: curAfHp,
        engineHp: curEngHp,
        missilesLeft: curArm1d,
        irs1mLeft: curIrs1m,
        maxArm1d: curMaxArm1d,
        maxIrs1m: curMaxIrs1m,
        chaffLeft: curChaff,
        flaresLeft: curFlares,
        kills: curKills,
        assists: curAssists,
        missilesEvaded: curEvaded,
        rearms: curRearms,
        score: curScore,
        strategy: curStrat,
        discontinuous,
      });

      if (s > 0 && dtMs > 0) prevDt = dtMs;
    }

    aircraftTracks.push({ meta, samples });
  }

  // 3. Missile tracks
  const missileCount = r.uvarint();
  const missileTracks: ReplayMissileTrack[] = [];
  let curLaunchT = 0;

  for (let i = 0; i < missileCount; i++) {
    const packed = r.u8();
    const kind: MissileKind = MISSILE_KIND_LIST[packed & 0x03] ?? 'ARM1D';
    const team: Team = ((packed >> 2) & 1) === 1 ? 1 : 0;
    const targetIsMissile = ((packed >> 3) & 1) === 1;
    const exploded = ((packed >> 4) & 1) === 1;
    const explodeIsKill = ((packed >> 5) & 1) === 1;
    const shooterId = r.svarint();
    const targetId = r.svarint();
    curLaunchT += r.uvarint();
    const explodeScale = exploded ? r.u8() : 0;

    // Sparse guidance / motorBurning transitions + pure position samples
    const stateEvents: ReplayMissileStateEvent[] = [];
    const stateCount = r.uvarint();
    let curStateT = curLaunchT;
    for (let s = 0; s < stateCount; s++) {
      curStateT += r.uvarint();
      const sb = r.u8();
      stateEvents.push({
        tMs: curStateT,
        guidance: GUIDANCE_LIST[sb & 0x07] ?? 'IOG',
        motorBurning: (sb & 8) !== 0,
      });
    }

    const samples: ReplayMissileSample[] = [];
    const sampleCount = r.uvarint();
    let curT = curLaunchT;
    let prevDt = 200;
    let curQX = 0;
    let curQY = 0;
    let curQZ = 0;
    let prevDX = 0;
    let prevDY = 0;
    let prevDZ = 0;

    for (let s = 0; s < sampleCount; s++) {
      if (s === 0) {
        curQX = r.svarint();
        curQY = r.svarint();
        curQZ = r.svarint();
        prevDX = 0;
        prevDY = 0;
        prevDZ = 0;
      } else {
        const dtMs = r.uvarint();
        curT += dtMs;
        const predX = curQX + Math.trunc((prevDX * dtMs) / Math.max(1, prevDt));
        const predY = curQY + Math.trunc((prevDY * dtMs) / Math.max(1, prevDt));
        const predZ = curQZ + Math.trunc((prevDZ * dtMs) / Math.max(1, prevDt));
        const nextQX = predX + r.svarint();
        const nextQY = predY + r.svarint();
        const nextQZ = predZ + r.svarint();
        prevDX = nextQX - curQX;
        prevDY = nextQY - curQY;
        prevDZ = nextQZ - curQZ;
        curQX = nextQX;
        curQY = nextQY;
        curQZ = nextQZ;
        if (dtMs > 0) prevDt = dtMs;
      }

      samples.push({
        tMs: curT,
        x: curQX / MSL_POS_SCALE,
        y: curQY / MSL_POS_SCALE,
        z: curQZ / MSL_POS_SCALE,
      });
    }

    const endTimeMs = samples.length > 0 ? samples[samples.length - 1].tMs : curLaunchT;
    missileTracks.push({
      uid: i,
      kind,
      team,
      shooterId,
      targetId,
      targetIsMissile,
      launchTimeMs: curLaunchT,
      endTimeMs,
      exploded,
      explodeScale,
      explodeIsKill,
      samples,
      stateEvents,
    });
  }

  // 4. Explosions
  const expCount = r.uvarint();
  const explosions: ReplayExplosionRecord[] = [];
  let curExpT = 0;
  for (let i = 0; i < expCount; i++) {
    curExpT += r.uvarint();
    const x = r.svarint() / EXP_POS_SCALE;
    const y = r.svarint() / EXP_POS_SCALE;
    const z = r.svarint() / EXP_POS_SCALE;
    const packed = r.u8();
    explosions.push({
      tMs: curExpT,
      x,
      y,
      z,
      scale: packed >> 1,
      isKill: (packed & 1) !== 0,
    });
  }

  // 5. KillFeed & Death Markers
  const kfCount = r.uvarint();
  const killFeed: ReplayKillFeedRecord[] = [];
  const deathMarkers: ReplayDeathMarker[] = [];
  let curKfT = 0;
  for (let i = 0; i < kfCount; i++) {
    curKfT += r.uvarint();
    const victimId = r.svarint();
    const killerId = r.svarint();
    const packed = r.u8();
    const victimTeam: Team = (packed & 1) === 1 ? 1 : 0;
    const ktCode = (packed >> 1) & 3;
    const killerTeam: Team | -1 = ktCode === 0 ? 0 : ktCode === 1 ? 1 : -1;
    const wpnIdx = (packed >> 3) & 7;
    const weapon = wpnIdx === 7 ? r.str() : (WEAPON_PRESETS[wpnIdx] ?? 'ARM-1D');
    const killerName = r.str();
    const victimName = r.str();

    killFeed.push({
      tMs: curKfT,
      victimId,
      killerId,
      victimTeam,
      killerTeam,
      killerName,
      victimName,
      weapon,
    });

    if (victimId >= 0) {
      deathMarkers.push({
        tMs: curKfT,
        timeSec: curKfT / 1000,
        victimId,
        killerId,
        team: victimTeam,
        victimName,
        killerName,
        weapon,
      });
    }
  }

  // 6. Chaff / Flare events
  const chaffCount = r.uvarint();
  const chaffEvents: ReplayChaffRecord[] = [];
  let curChT = 0;
  for (let i = 0; i < chaffCount; i++) {
    curChT += r.uvarint();
    const aircraftId = r.uvarint();
    const mask = r.u8();
    chaffEvents.push({
      tMs: curChT,
      aircraftId,
      spawnChaff: (mask & 1) !== 0,
      spawnFlare: (mask & 2) !== 0,
    });
  }

  return {
    header,
    aircraftTracks,
    missileTracks,
    explosions,
    killFeed,
    chaffEvents,
    deathMarkers,
  };
}

// ---------------------------------------------------------------------------
// Compression envelope (gzip via Web Streams API with raw fallback)
// ---------------------------------------------------------------------------

async function concatStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return out;
}

async function gzipCompress(raw: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const writePromise = writer.write(copy).then(() => writer.close());
    const readPromise = concatStream(cs.readable);
    const [, compressed] = await Promise.all([writePromise, readPromise]);
    return compressed;
  } catch {
    return null;
  }
}

async function gzipDecompress(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for gzip replay');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const writePromise = writer.write(copy).then(() => writer.close());
  const readPromise = concatStream(ds.readable);
  const [, raw] = await Promise.all([writePromise, readPromise]);
  return raw;
}

export async function encodeReplayFile(replay: DecodedReplay): Promise<Uint8Array> {
  const rawPayload = encodeReplayPayload(replay);
  const compressed = await gzipCompress(rawPayload);
  const useGzip = compressed !== null && compressed.byteLength < rawPayload.byteLength;
  const body = useGzip ? compressed : rawPayload;

  const out = new Uint8Array(6 + body.byteLength);
  out[0] = REPLAY_MAGIC[0];
  out[1] = REPLAY_MAGIC[1];
  out[2] = REPLAY_MAGIC[2];
  out[3] = REPLAY_MAGIC[3];
  out[4] = REPLAY_FORMAT_VERSION;
  out[5] = useGzip ? 1 : 0;
  out.set(body, 6);
  return out;
}

export async function decodeReplayFile(fileBytes: Uint8Array): Promise<DecodedReplay> {
  if (fileBytes.byteLength < 6) {
    throw new Error('Replay file too small');
  }
  if (
    fileBytes[0] !== REPLAY_MAGIC[0] ||
    fileBytes[1] !== REPLAY_MAGIC[1] ||
    fileBytes[2] !== REPLAY_MAGIC[2] ||
    fileBytes[3] !== REPLAY_MAGIC[3]
  ) {
    throw new Error('Invalid replay file magic');
  }
  const version = fileBytes[4];
  if (version < REPLAY_MIN_SUPPORTED_VERSION || version > REPLAY_FORMAT_VERSION) {
    throw new Error(`Unsupported replay format version: ${version}`);
  }
  const compFlag = fileBytes[5];
  const body = fileBytes.subarray(6);
  const payload = compFlag === 1 ? await gzipDecompress(body) : body;
  return decodeReplayPayload(payload, version);
}
