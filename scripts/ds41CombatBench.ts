import { SIM_DT } from '../src/core/constants';
import type { AIStrategy } from '../src/core/types';
import { createDefaultCustomMatchConfig, SimulationWorld } from '../src/sim/world';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fixed DS41-only-vs-legacy gauntlet. GEMINI_NEON is deliberately never selected:
// this benchmark must not evaluate against Gemini's updated strategy.
const LEGACY_RED: Partial<Record<AIStrategy, number>> = {
  BVR_SNIPER: 4,
  MISSILE_INTERCEPTOR: 4,
  DEFENSIVE_NOTCHER: 4,
  DECK_HUGGER: 2,
  FLANKER: 1,
  RTB_OPPORTUNIST: 1,
};

const DURATION = Number(process.env.DS41_MATCH_SECONDS || 300);
const BLUE_STRATEGY =
  process.env.DS41_BENCH_STRATEGY === 'DS41F1214_V3' ? 'DS41F1214_V3' : 'DS41F1214';
// Three independently generated batches (10 + 20 + 20) used to develop, validate and
// confirm the v3 active-seeker gate. 300 seconds per match.
const SEEDS = (
  process.env.DS41_SEEDS ||
  '11,29,47,53,61,71,83,97,101,113,' +
    '201,211,223,227,233,239,251,257,263,269,271,277,281,283,293,307,311,313,317,331,' +
    '401,409,419,421,431,433,439,443,449,457,461,463,467,479,487,491,499,503,509,521'
)
  .split(',')
  .map(Number);

let totalBlueKills = 0;
let totalRedKills = 0;
let totalBlueDeaths = 0;
let totalRedDeaths = 0;
let blueWins = 0;
let redWins = 0;
let draws = 0;

for (const seed of SEEDS) {
  const savedRandom = Math.random;
  Math.random = mulberry32(seed);
  const world = new SimulationWorld();
  const cfg = createDefaultCustomMatchConfig();
  cfg.blue.teamSize = 16;
  cfg.red.teamSize = 16;
  cfg.blue.strategyCounts = {
    MAX: 0,
    DS41F1214: BLUE_STRATEGY === 'DS41F1214' ? 16 : 0,
    DS41F1214_V3: BLUE_STRATEGY === 'DS41F1214_V3' ? 16 : 0,
    GEMINI_NEON: 0,
    BVR_SNIPER: 0,
    MISSILE_INTERCEPTOR: 0,
    DEFENSIVE_NOTCHER: 0,
    DECK_HUGGER: 0,
    FLANKER: 0,
    RTB_OPPORTUNIST: 0,
  };
  cfg.red.strategyCounts = {
    MAX: 0,
    DS41F1214: 0,
    DS41F1214_V3: 0,
    GEMINI_NEON: 0,
    BVR_SNIPER: LEGACY_RED.BVR_SNIPER || 0,
    MISSILE_INTERCEPTOR: LEGACY_RED.MISSILE_INTERCEPTOR || 0,
    DEFENSIVE_NOTCHER: LEGACY_RED.DEFENSIVE_NOTCHER || 0,
    DECK_HUGGER: LEGACY_RED.DECK_HUGGER || 0,
    FLANKER: LEGACY_RED.FLANKER || 0,
    RTB_OPPORTUNIST: LEGACY_RED.RTB_OPPORTUNIST || 0,
  };
  world.resetMatch(16, cfg);
  world.playerAiControl = true;
  world.playerAiWarmupTimer = 0;

  let blueDeaths = 0;
  let redDeaths = 0;
  world.callbacks.onAircraftKilled = (_killer, victim) => {
    if (victim.team === 0) blueDeaths++;
    else redDeaths++;
  };

  const maxTicks = Math.round(DURATION / SIM_DT);
  for (let t = 0; t < maxTicks && world.winner === null; t++) world.step(SIM_DT);

  let blueKills = 0;
  let redKills = 0;
  for (const ac of world.aircraft) {
    if (ac.team === 0) blueKills += ac.kills;
    else redKills += ac.kills;
  }
  const result =
    world.winner === 0 ? 'BLUE WIN' : world.winner === 1 ? 'RED WIN' : 'DRAW';
  if (world.winner === 0) blueWins++;
  else if (world.winner === 1) redWins++;
  else draws++;
  totalBlueKills += blueKills;
  totalRedKills += redKills;
  totalBlueDeaths += blueDeaths;
  totalRedDeaths += redDeaths;

  console.log(
    `seed=${seed} ${result}  blueKills=${blueKills} redKills=${redKills}  blueDeaths=${blueDeaths} redDeaths=${redDeaths}  time=${world.simTime.toFixed(1)}s`
  );
  Math.random = savedRandom;
}

console.log(
  `\nTOTAL (${SEEDS.length} matches, ${DURATION}s, blue=${BLUE_STRATEGY}) blueKills=${totalBlueKills} blueDeaths=${totalBlueDeaths} redKills=${totalRedKills} redDeaths=${totalRedDeaths}  W/L/D=${blueWins}/${redWins}/${draws}`
);
