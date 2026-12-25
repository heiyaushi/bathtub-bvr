import type { AirfieldPose } from '../../src/mods/types';
import mapConfig from './config.json';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getOasisLakeRadius(x: number, z: number): number {
  const angle = Math.atan2(z, x);
  return 5200 + Math.sin(angle * 3 + 0.6) * 650 + Math.cos(angle * 2 - 0.4) * 520;
}

export function getOasisAirfieldLayout(seed: number): AirfieldPose[] {
  const rand = mulberry32((seed ^ 0x2f4e9b27) >>> 0);
  const mainZ = mapConfig.airfieldZOffset;
  const fwdZ = mapConfig.forwardAirfieldZOffset;

  const mkPose = (
    team: 0 | 1,
    kind: 'MAIN' | 'FORWARD',
    baseZ: number,
    maxOffsetX: number,
    hasSam: boolean
  ): AirfieldPose => {
    const x = Math.round((rand() * 2 - 1) * maxOffsetX);
    const zJitter = Math.round((rand() * 2 - 1) * 3200);
    const z = baseZ + zJitter;
    const baseHeading = team === 0 ? Math.PI : 0;
    const rotOffset = (rand() * 2 - 1) * Math.PI * 0.9;
    const runwayHeading = Math.atan2(
      Math.sin(baseHeading + rotOffset),
      Math.cos(baseHeading + rotOffset)
    );
    const approachDirZ = -Math.cos(runwayHeading) >= 0 ? -1 : 1;
    return { team, kind, x, z, runwayHeading, approachDirZ, hasSam };
  };

  return [
    mkPose(0, 'MAIN', mainZ, 34000, true),
    mkPose(1, 'MAIN', -mainZ, 34000, true),
    mkPose(0, 'FORWARD', fwdZ, 30000, false),
    mkPose(1, 'FORWARD', -fwdZ, 30000, false),
  ];
}

let activeSeed = 0;
let activeAirfields: AirfieldPose[] = getOasisAirfieldLayout(0);

export function configureOasisLayout(seed: number): void {
  activeSeed = seed >>> 0;
  activeAirfields = getOasisAirfieldLayout(activeSeed);
}

export function getOasisActiveSeed(): number {
  return activeSeed;
}

export function getOasisActiveAirfields(): readonly AirfieldPose[] {
  return activeAirfields;
}

/**
 * Rolling desert dunes with a central oasis lake basin at (0, 0).
 * Flat (0 m) around all 4 randomized airfields and inside the central oasis water basin.
 */
export function getDesertOasisTerrainHeight(x: number, z: number): number {
  let minAirfieldDist = Infinity;
  for (let i = 0; i < activeAirfields.length; i++) {
    const af = activeAirfields[i];
    const d = Math.hypot(x - af.x, z - af.z);
    if (d < minAirfieldDist) minAirfieldDist = d;
  }
  if (minAirfieldDist < 4400) {
    return 0;
  }

  // Central small oasis lake basin
  const distCenter = Math.hypot(x, z);
  const lakeR = getOasisLakeRadius(x, z);
  if (distCenter < lakeR - 350) {
    return 0;
  }
  const oasisCarve = clamp((distCenter - (lakeR - 350)) / 3200, 0, 1);
  const smoothOasis = oasisCarve * oasisCarve * (3 - 2 * oasisCarve);

  // Sweeping desert sand dunes
  const duneWaves =
    Math.sin(x * 0.00012 + Math.cos(z * 0.00008) * 1.4) * 68 +
    Math.sin(z * 0.00019 - x * 0.00007) * 42 +
    Math.cos(x * 0.00037 + z * 0.00029) * 18;

  // Low weathered sandstone mesas on the far flanks for orientation
  const flankMask = clamp((Math.hypot(x, z) - 24000) / 36000, 0, 1);
  const rawMesa = Math.sin(x * 0.000085 + 0.4) * Math.cos(z * 0.000075 - 0.5);
  const mesas = flankMask * clamp((rawMesa + 0.25) * 340, 0, 290);

  const rawH = Math.max(0, (duneWaves + 95 + mesas) * smoothOasis);
  const airfieldBlend = clamp((minAirfieldDist - 4400) / 4800, 0, 1);
  return rawH * airfieldBlend;
}
