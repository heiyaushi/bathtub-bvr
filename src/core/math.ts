import { getActiveMapModule } from '../mods/registry';
import type { Vec3 } from './types';

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const TWO_PI = Math.PI * 2;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function wrapAngle(rad: number): number {
  let a = rad % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a < -Math.PI) a += TWO_PI;
  return a;
}

export function lerpAngle(a: number, b: number, t: number): number {
  return wrapAngle(a + wrapAngle(b - a) * t);
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function copyVec3(out: Vec3, src: Vec3): Vec3 {
  out.x = src.x;
  out.y = src.y;
  out.z = src.z;
  return out;
}

export function setVec3(out: Vec3, x: number, y: number, z: number): Vec3 {
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

export function lenSq3(x: number, y: number, z: number): number {
  return x * x + y * y + z * z;
}

export function len3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

export function distSqVec3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

export function distVec3(a: Vec3, b: Vec3): number {
  return Math.sqrt(distSqVec3(a, b));
}

/**
 * Forward unit vector from heading (0 = -Z North, +PI/2 = +X East) and pitch (+ = up).
 */
export function forwardFromAngles(heading: number, pitch: number, out: Vec3): Vec3 {
  const cp = Math.cos(pitch);
  out.x = Math.sin(heading) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(heading) * cp;
  return out;
}

/**
 * Compute heading and pitch from a non-zero direction vector.
 */
export function anglesFromVector(vx: number, vy: number, vz: number): { heading: number; pitch: number } {
  const horiz = Math.sqrt(vx * vx + vz * vz);
  const heading = Math.atan2(vx, -vz);
  const pitch = Math.atan2(vy, horiz);
  return { heading, pitch };
}

/**
 * Minimum distance squared between moving point A (a0 -> a1) and moving point B (b0 -> b1)
 * over t in [0, 1]. Used for swept-segment proximity fuse checks so Mach 4+ missiles never tunnel.
 */
export function sweptClosestDistSq(
  a0: Vec3,
  a1: Vec3,
  b0: Vec3,
  b1: Vec3,
  outHitPos?: Vec3
): { distSq: number; t: number } {
  const rx0 = a0.x - b0.x;
  const ry0 = a0.y - b0.y;
  const rz0 = a0.z - b0.z;

  const dvx = (a1.x - a0.x) - (b1.x - b0.x);
  const dvy = (a1.y - a0.y) - (b1.y - b0.y);
  const dvz = (a1.z - a0.z) - (b1.z - b0.z);

  const dvLenSq = dvx * dvx + dvy * dvy + dvz * dvz;
  let t = 0;
  if (dvLenSq > 1e-8) {
    t = clamp(-(rx0 * dvx + ry0 * dvy + rz0 * dvz) / dvLenSq, 0, 1);
  }

  const cx = rx0 + dvx * t;
  const cy = ry0 + dvy * t;
  const cz = rz0 + dvz * t;

  if (outHitPos) {
    outHitPos.x = a0.x + (a1.x - a0.x) * t;
    outHitPos.y = a0.y + (a1.y - a0.y) * t;
    outHitPos.z = a0.z + (a1.z - a0.z) * t;
  }

  return { distSq: cx * cx + cy * cy + cz * cz, t };
}

/**
 * Terrain height function delegated to the active map module (default: Mod 01 `01-map-tactical`).
 */
export function getTerrainHeight(x: number, z: number): number {
  return getActiveMapModule().getTerrainHeight(x, z);
}
