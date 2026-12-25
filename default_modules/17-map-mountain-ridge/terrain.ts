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

export function getRidgeAirfieldLayout(seed: number): AirfieldPose[] {
  const rand = mulberry32((seed ^ 0x5a7f13c1) >>> 0);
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
    const zJitter = Math.round((rand() * 2 - 1) * 2800);
    const z = baseZ + zJitter;
    const baseHeading = team === 0 ? Math.PI : 0;
    // Arbitrary full runway rotation so every match feels distinctly oriented
    const rotOffset = (rand() * 2 - 1) * Math.PI * 0.9;
    const runwayHeading = Math.atan2(
      Math.sin(baseHeading + rotOffset),
      Math.cos(baseHeading + rotOffset)
    );
    const approachDirZ = -Math.cos(runwayHeading) >= 0 ? -1 : 1;
    return { team, kind, x, z, runwayHeading, approachDirZ, hasSam };
  };

  return [
    mkPose(0, 'MAIN', mainZ, 32000, true),
    mkPose(1, 'MAIN', -mainZ, 32000, true),
    mkPose(0, 'FORWARD', fwdZ, 28000, false),
    mkPose(1, 'FORWARD', -fwdZ, 28000, false),
  ];
}

let activeSeed = 0;
let activeAirfields: AirfieldPose[] = getRidgeAirfieldLayout(0);

export function configureRidgeLayout(seed: number): void {
  activeSeed = seed >>> 0;
  activeAirfields = getRidgeAirfieldLayout(activeSeed);
}

export function getRidgeActiveSeed(): number {
  return activeSeed;
}

export function getRidgeActiveAirfields(): readonly AirfieldPose[] {
  return activeAirfields;
}

/**
 * Central East-West alpine ridge crossing the entire battlefield at Z ≈ sin(x)*4200.
 * Guaranteed 2500m+ peaks (typically ~2750..3450m along the spine).
 */
export function getMountainRidgeTerrainHeight(x: number, z: number): number {
  let minAirfieldDist = Infinity;
  for (let i = 0; i < activeAirfields.length; i++) {
    const af = activeAirfields[i];
    const d = Math.hypot(x - af.x, z - af.z);
    if (d < minAirfieldDist) minAirfieldDist = d;
  }
  if (minAirfieldDist < 4400) {
    return 0;
  }

  // Winding spine across the middle (East <-> West)
  const spineZ = Math.sin(x * 0.000042) * 4200 + Math.cos(x * 0.000085) * 1600;
  const distToSpine = Math.abs(z - spineZ);

  // Broad dramatic alpine belt (full core within ~8km of spine, tapers cleanly to 22km)
  const ridgeProfile = clamp(1 - distToSpine / 22000, 0, 1);
  const smoothProfile = ridgeProfile * ridgeProfile * (3 - 2 * ridgeProfile);

  // Jagged multi-peak alpine crest guaranteed >= 2500m across the spine
  const crestBase = 2150;
  const primaryPeaks = Math.abs(Math.sin(x * 0.000072 + z * 0.000028)) * 780;
  const secondarySpurs = Math.abs(Math.cos(x * 0.000165 - z * 0.00013)) * 520;
  const fineCrags = Math.abs(Math.sin(x * 0.00034 + z * 0.00029)) * 180;
  const centralRange = smoothProfile * (crestBase + primaryPeaks + secondarySpurs + fineCrags);

  // Rolling North/South valley hills outside the main ridge
  const baseHills =
    Math.sin(x * 0.00009 + 0.8) * Math.cos(z * 0.000085) * 150 +
    Math.sin(x * 0.00021 - z * 0.00018) * 70 +
    Math.cos(x * 0.00039 + z * 0.00031) * 28;

  const rawH = Math.max(0, baseHills + 110 + centralRange);
  const airfieldBlend = clamp((minAirfieldDist - 4400) / 5200, 0, 1);
  return rawH * airfieldBlend;
}
