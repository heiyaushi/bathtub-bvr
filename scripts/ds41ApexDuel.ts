import { SIM_DT } from '../src/core/constants';
import { createDefaultCustomMatchConfig, SimulationWorld } from '../src/sim/world';
import type { AIStrategy } from '../src/core/types';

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

// DS41 Apex (new) vs DS41 v3 (legacy). This benchmark intentionally does not configure,
// import, or invoke GEMINI_NEON; it only compares the two DS41 generations.
const DURATION = Number(process.env.DS41_DUEL_SECONDS || 300);
const SEEDS = (
  process.env.DS41_DUEL_SEEDS ||
  '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25'
)
  .split(',')
  .map(Number);
const BOTH_SIDES = process.env.DS41_DUEL_BOTH_SIDES !== '0';

interface DuelTotals {
  newKills: number;
  newDeaths: number;
  oldKills: number;
  oldDeaths: number;
  newWins: number;
  oldWins: number;
  draws: number;
}

function blankDuelTotals(): DuelTotals {
  return { newKills: 0, newDeaths: 0, oldKills: 0, oldDeaths: 0, newWins: 0, oldWins: 0, draws: 0 };
}

function blankCounts(): Record<AIStrategy, number> {
  return {
    MAX: 0,
    DS41F1214: 0,
    DS41F1214_V3: 0,
    GEMINI_NEON: 0,
    BVR_SNIPER: 0,
    MISSILE_INTERCEPTOR: 0,
    DEFENSIVE_NOTCHER: 0,
    DECK_HUGGER: 0,
    FLANKER: 0,
    RTB_OPPORTUNIST: 0,
  };
}

function runDuel(seed: number, newOnBlue: boolean): {
  newKills: number;
  newDeaths: number;
  oldKills: number;
  oldDeaths: number;
  winner: number | null;
} {
  const savedRandom = Math.random;
  Math.random = mulberry32(seed);
  const world = new SimulationWorld();
  const cfg = createDefaultCustomMatchConfig();
  cfg.blue.teamSize = 16;
  cfg.red.teamSize = 16;
  cfg.blue.strategyCounts = blankCounts();
  cfg.red.strategyCounts = blankCounts();
  if (newOnBlue) {
    cfg.blue.strategyCounts.DS41F1214 = 16;
    cfg.red.strategyCounts.DS41F1214_V3 = 16;
  } else {
    cfg.blue.strategyCounts.DS41F1214_V3 = 16;
    cfg.red.strategyCounts.DS41F1214 = 16;
  }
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

  const newTeam = newOnBlue ? 0 : 1;
  const newKills = newTeam === 0 ? blueKills : redKills;
  const newDeaths = newTeam === 0 ? blueDeaths : redDeaths;
  const oldKills = newTeam === 0 ? redKills : blueKills;
  const oldDeaths = newTeam === 0 ? redDeaths : blueDeaths;
  Math.random = savedRandom;
  return { newKills, newDeaths, oldKills, oldDeaths, winner: world.winner };
}

const totals = blankDuelTotals();
let matches = 0;

for (const seed of SEEDS) {
  const orientations = BOTH_SIDES ? [true, false] : [true];
  for (const newOnBlue of orientations) {
    const run = runDuel(seed * 2 + (newOnBlue ? 0 : 1), newOnBlue);
    matches++;
    totals.newKills += run.newKills;
    totals.newDeaths += run.newDeaths;
    totals.oldKills += run.oldKills;
    totals.oldDeaths += run.oldDeaths;
    if (run.winner === null) totals.draws++;
    else if ((run.winner === 0) === newOnBlue) totals.newWins++;
    else totals.oldWins++;

    console.log(
      `seed=${seed} new=${newOnBlue ? 'BLUE' : 'RED'} winner=${run.winner === null ? 'DRAW' : run.winner === 0 ? 'BLUE' : 'RED'}  new ${run.newKills}/${run.newDeaths}  old ${run.oldKills}/${run.oldDeaths}`
    );
  }
}

console.log(
  `\nDS41 APEX vs DS41 v3 — ${matches} matches x ${DURATION}s  NEW kills=${totals.newKills} deaths=${totals.newDeaths}  OLD kills=${totals.oldKills} deaths=${totals.oldDeaths}  W/L/D=${totals.newWins}/${totals.oldWins}/${totals.draws}  (kills/deaths for each version shown separately)`
);
