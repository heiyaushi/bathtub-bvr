import type { Aircraft, Missile } from '../../src/core/types';

/**
 * DS41F1214's original core: **Terminal-Gated Multi-Threat Doppler-Null Optimizer (MT-DNO)**.
 *
 * A classic 3-9 notch points the aircraft at ±90° from *one* threat's line of sight.
 * With N missiles in flight, each threat i defines a "Doppler potential" over candidate
 * heading h:
 *
 *     w_i  = α_i / max(0.45, time-to-go_i)²
 *     J(h) = Σ w_i · (h · u_i)² / Σ w_i  +  λ_turn · (1 − cos(h − h_current))
 *
 * where u_i is the horizontal unit vector from the aircraft to missile i and
 * α_i = 1 for an ACTIVE seeker and 0.25 for a future DATALINK/IOG threat. The minimum of
 * the first term is the heading with the smallest urgency-weighted radial velocity toward
 * the threats that matter now, while still respecting where future threats will be.
 *
 * - N = 1: the minima are the familiar ±90° beams; the turn term picks the closer side.
 * - N ≥ 2: if the beams differ, the solver finds the least-bad compromise, or effectively
 *   commits to the most imminent threat when no common null exists. This avoids the
 *   common failure mode of averaging two wildly different RWR bearings.
 *
 * Version 3 adds three changes to the v2 solver:
 * 1. Terminal gate: the solver only engages when at least two enemy missiles are in
 *    ACTIVE terminal guidance. A single active seeker is the familiar ±90° problem and
 *    stays on the proven baseline; future DATALINK/IOG tracks must not pull that beam.
 * 2. Sensor fusion: AESA tracks give precise velocity state inside their ±75° scan cone,
 *    while active RWR contacts cover the other 360°. RWR-only active missiles are inserted
 *    with the same geometry and urgency, and duplicates are suppressed by missile id.
 * 3. Terminal weighting: future AESA-only tracks remain as low-weight look-ahead
 *    constraints (α = 0.25), so a salvo approaching outside the notch does not hijack the
 *    current defensive geometry.
 *
 * Single-threat pre-notch and notch behaviour stay on the proven baseline because
 * overriding those phases loses kills without improving survival. The 2° scan with a turn
 * regulariser provides smooth side selection.
 */

const MAX_THREATS = 6;
const MIN_ACTIVE_SEEKERS = 2;
const HEADING_STEPS = 180;
const URGENCY_POWER = 2;
const TURN_COST = 0.035;
const NON_ACTIVE_WEIGHT = 0.25;
const MIN_URGENCY_TTG = 0.45;
const MIN_CLOSING_SPEED = 120;
const MAX_TRACK_RANGE = 32000;

// Reused scratch buffers keep the hot path free of per-call threat/heading arrays.
const _ux = new Float64Array(MAX_THREATS);
const _uz = new Float64Array(MAX_THREATS);
const _weight = new Float64Array(MAX_THREATS);
const _usedMissileIds = new Int16Array(MAX_THREATS);

/**
 * Returns the optimal multi-threat beam heading, or null when fewer than two enemy
 * missiles are in ACTIVE terminal guidance toward this aircraft. The caller then keeps
 * its legacy ±90° notch logic.
 */
export function computeDs41MultiThreatBeamHeading(
  ac: Aircraft,
  missiles: Missile[]
): number | null {
  let count = 0;
  let activeSeekers = 0;
  let weightSum = 0;

  const addThreat = (
    missileId: number,
    missile: Missile,
    x: number,
    z: number,
    dist: number,
    closingSpeed: number
  ): boolean => {
    if (count >= MAX_THREATS) return false;
    if (
      !missile.active ||
      missile.team === ac.team ||
      missile.targetIsMissile ||
      missile.targetId !== ac.id
    ) {
      return false;
    }
    if (dist > MAX_TRACK_RANGE || dist < 1 || closingSpeed < MIN_CLOSING_SPEED) return false;

    // AESA and RWR can both report the same missile; never double-count it.
    for (let k = 0; k < count; k++) {
      if (_usedMissileIds[k] === missileId) return false;
    }

    const dx = x - ac.pos.x;
    const dz = z - ac.pos.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz < 1) return false;

    const ttg = dist / Math.max(120, closingSpeed);
    if (missile.guidance === 'ACTIVE') activeSeekers++;
    // Only ACTIVE seekers define the terminal notch geometry. Future datalink/IOG
    // threats stay in the model at reduced weight as look-ahead constraints.
    const seekerWeight = missile.guidance === 'ACTIVE' ? 1 : NON_ACTIVE_WEIGHT;
    _ux[count] = dx / horiz;
    _uz[count] = dz / horiz;
    _weight[count] = seekerWeight / Math.pow(Math.max(MIN_URGENCY_TTG, ttg), URGENCY_POWER);
    _usedMissileIds[count] = missileId;
    weightSum += _weight[count];
    count++;
    return true;
  };

  // Primary sensing: AESA tracks carry precise velocity and are already filtered for ghosts.
  for (let t = 0; t < ac.tracks.length; t++) {
    const tr = ac.tracks[t];
    if (!tr.isMissile || tr.memoryTimer > 0 || count >= MAX_THREATS) continue;
    const msl = missiles[tr.targetId];
    if (!msl) continue;
    addThreat(tr.targetId, msl, tr.x, tr.z, tr.dist, tr.closingSpeed);
  }

  // Secondary sensing: active-seeker RWR contacts cover the 360° outside the AESA scan cone.
  for (let r = 0; r < ac.rwrContacts.length && count < MAX_THREATS; r++) {
    const contact = ac.rwrContacts[r];
    if (contact.type !== 'MSL' && contact.type !== 'SAM') continue;
    const missileId = contact.sourceId - 1000;
    if (missileId < 0) continue;
    const msl = missiles[missileId];
    if (!msl) continue;
    // RWR can lag one radar tick behind the missile state; never let a stale contact
    // satisfy the terminal active-seeker gate.
    if (msl.guidance !== 'ACTIVE') continue;

    const dx = msl.pos.x - ac.pos.x;
    const dy = msl.pos.y - ac.pos.y;
    const dz = msl.pos.z - ac.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1) continue;

    // Closing speed from the same ground-velocity convention used by the AESA track.
    const ux = dx / dist;
    const uy = dy / dist;
    const uz = dz / dist;
    const closingSpeed =
      (ac.vel.x - msl.vel.x) * ux +
      (ac.vel.y - msl.vel.y) * uy +
      (ac.vel.z - msl.vel.z) * uz;
    addThreat(missileId, msl, msl.pos.x, msl.pos.z, dist, closingSpeed);
  }

  if (activeSeekers < MIN_ACTIVE_SEEKERS || weightSum <= 0) return null;

  const step = (2 * Math.PI) / HEADING_STEPS;
  let bestHeading = ac.heading;
  let bestCost = Infinity;

  for (let k = 0; k < HEADING_STEPS; k++) {
    const heading = -Math.PI + k * step;
    const hx = Math.sin(heading);
    const hz = -Math.cos(heading);

    let radialEnergy = 0;
    for (let i = 0; i < count; i++) {
      const dot = hx * _ux[i] + hz * _uz[i];
      radialEnergy += _weight[i] * dot * dot;
    }
    radialEnergy /= weightSum;

    const turn = 1 - Math.cos(wrapHeading(heading - ac.heading));
    const cost = radialEnergy + TURN_COST * turn;
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      bestHeading = heading;
    }
  }

  return bestHeading;
}

/** Local wrap to [-π, π] without pulling the AI module into this hot helper. */
function wrapHeading(angle: number): number {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}
