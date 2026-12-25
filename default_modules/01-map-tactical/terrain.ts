import mapConfig from './config.json';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Directional minimalist terrain height function:
 * - Flat around all 4 airfields: rear main (0, ±58000) & forward strips (0, ±29000)
 * - Tall alpine mountain ridge on the West flank (x < -12km) for unmistakable orientation
 * - Low central river/lake basin cutting across Z ≈ 0
 * - Sunlit rolling mesas/plateaus on the East flank (x > +12km)
 */
export function getDefaultTerrainHeight(x: number, z: number): number {
  const mainZ = mapConfig.airfieldZOffset;
  const fwdZ = mapConfig.forwardAirfieldZOffset;

  const dBlueMain = Math.hypot(x, z - mainZ);
  const dRedMain = Math.hypot(x, z + mainZ);
  const dBlueFwd = Math.hypot(x, z - fwdZ);
  const dRedFwd = Math.hypot(x, z + fwdZ);
  const minAirfieldDist = Math.min(dBlueMain, dRedMain, dBlueFwd, dRedFwd);
  if (minAirfieldDist < 4200) {
    return 0;
  }

  // Rolling base hills
  const baseHills =
    Math.sin(x * 0.000095) * Math.cos(z * 0.000085) * 160 +
    Math.sin(x * 0.00023 + z * 0.00019) * 75 +
    Math.cos(x * 0.00041 - z * 0.00033) * 32;

  // West Alpine Mountain Range (X < -10 km) -> broad 1000m-class range (avg ~1050-1150m, peaks ~1770m)
  const westMask = clamp((-x - 10000) / 18000, 0, 1);
  const ridge =
    280 +
    Math.abs(Math.sin(z * 0.00009 + x * 0.00005)) * 780 +
    Math.abs(Math.cos(x * 0.00017 - z * 0.00014)) * 480;
  const westMountains = westMask * westMask * ridge;

  // East Plateau / Mesa formations (X > +12 km) -> stepped mesas up to ~520m
  const eastMask = clamp((x - 12000) / 20000, 0, 1);
  const rawMesa = Math.sin(x * 0.00013) * Math.sin(z * 0.00011);
  const eastMesas = eastMask * clamp((rawMesa + 0.35) * 480, 0, 460);

  // Winding central river & lake depression near Z ≈ sin(x)*5000
  const riverCenterZ = Math.sin(x * 0.00007) * 5200;
  const distToRiver = Math.abs(z - riverCenterZ);
  const riverCarve = clamp((distToRiver - 1600) / 3600, 0, 1);

  const rawH = Math.max(0, (baseHills + 90 + westMountains + eastMesas) * riverCarve);
  const airfieldBlend = clamp((minAirfieldDist - 4200) / 5000, 0, 1);
  return rawH * airfieldBlend;
}
