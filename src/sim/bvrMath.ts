import { clamp, getTerrainHeight } from '../core/math';
import type { Aircraft, RadarTrack } from '../core/types';

/**
 * Compute the dynamic No-Escape / High-Pk launch envelope (DLZ) shared by the Gemini and
 * DS41F1214 controllers.
 * - Hot head-on targets: ~23.5 km (rocket motor burns nearly all the way to 16 km Pitbull at Mach 4!).
 * - Cold tail-chase targets: ~16.2 km (immediately Pitbull off the rail -> forces RTB abort & high-energy catch!).
 * - Landing / Rollout / Crippled targets: up to ~23.5 km.
 */
export function computeBvrDlz(ac: Aircraft, tr: RadarTrack, tgt: Aircraft): number {
  const tgtGround = getTerrainHeight(tr.x, tr.z);
  const tgtAgl = tr.y - tgtGround;

  if (tgt.rtbState === 'ROLLOUT' || tgt.rtbState === 'APPROACH') {
    return 26000;
  }

  let dlz = 17600 + clamp(tr.closingSpeed, -80, 1200) * 7.0 + (ac.mach - 1.5) * 1550;

  if (tgt.speed < 265 || tgt.airframeHp < 75) {
    dlz += 2500;
  }

  if (tgtAgl < 68) {
    const horiz = Math.max(1, Math.hypot(tr.x - ac.pos.x, tr.z - ac.pos.z));
    const lookDownSlope = (ac.pos.y - tr.y) / horiz;
    dlz = Math.min(dlz, lookDownSlope > 0.26 ? 23200 : 19200);
  }

  return clamp(dlz, 16000, 27500);
}
