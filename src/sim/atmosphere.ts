// Simplified International Standard Atmosphere (ISA) model

export const SEA_LEVEL_RHO = 1.225; // kg/m^3
const SCALE_HEIGHT = 8500.0;        // m

/**
 * Air density in kg/m^3 at altitude (meters).
 * At 6600m: ~0.563 kg/m^3 (~46% sea level).
 * At 12000m: ~0.299 kg/m^3 (~24% sea level).
 */
export function airDensity(altM: number): number {
  const h = altM < 0 ? 0 : altM;
  return SEA_LEVEL_RHO * Math.exp(-h / SCALE_HEIGHT);
}

/**
 * Speed of sound in m/s at altitude (meters).
 * Drops linearly in troposphere, clamps at tropopause (~11.3 km).
 */
export function speedOfSound(altM: number): number {
  const h = altM < 0 ? 0 : altM;
  const a = 340.3 - 0.004 * h;
  return a < 295.1 ? 295.1 : a;
}

export function tasToMach(tasMs: number, altM: number): number {
  return tasMs / speedOfSound(altM);
}

export function machToTas(mach: number, altM: number): number {
  return mach * speedOfSound(altM);
}

/**
 * Equivalent / Indicated Airspeed in km/h (War Thunder HUD convention).
 */
export function tasToIasKmh(tasMs: number, altM: number): number {
  const rho = airDensity(altM);
  return tasMs * Math.sqrt(rho / SEA_LEVEL_RHO) * 3.6;
}
