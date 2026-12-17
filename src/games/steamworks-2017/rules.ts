import { againstField, cornersOf, footprintOf, overlap } from '../../sim/contact';
import type { Phase } from '../../sim/match';
import { v3, type Vec3 } from '../../sim/math';
import { OFF_FIELD } from '../../sim/pieces';
import type { SimRobot } from '../../sim/robot';
import { SIM_DT, type SimWorld } from '../../sim/world';
import { otherAlliance, type Alliance, type Bonus, type GameRules, type GoalLight, type Peg, type StatusInfo } from '../types';
import {
  HALF_WIDTH,
  HOPPER_BINS,
  PEGS,
  ROPES,
  boilerGoals,
  domeTag,
  inKey,
  inLaunchpad,
  inRetrievalZone,
  liftPath,
  loadingStation,
  pastBaseLine,
  rotorTag,
} from './field';

// Scoring for FIRST STEAMWORKS (2017), from Sections 4 to 7 of the game manual:
// - Mobility: 5 points in auto for each robot whose bumpers break the base line.
// - Fuel builds pressure in the boiler, which takes in about 5 fuel a second
//   through each goal. In auto 1 kPa takes 1 fuel in the high goal or 3 in the
//   low; in teleop 3 in the high goal or 9 in the low. Each whole kPa is 1
//   point, and the parts left over carry on. The boiler stops counting at the
//   end of the match. 40 kPa earns a ranking point.
// - Gears hung on the airship's lift pegs are lifted aboard by the pilots,
//   who fit them to the rotors: 1 gear for rotor 1, 2 more for rotor 2, 4 for
//   rotor 3 and 6 for rotor 4, then turn the crank. A rotor turning by the end
//   of auto is 60 points, and each one after that 40. Each airship's reserve
//   gear goes in once teleop starts. All four turning earns a ranking point.
// - Ready for takeoff: 50 points for each touchpad held down at the end of the
//   match by a robot on the rope below it, once pressed for a full second in
//   the last 30 seconds. A robot presses it with the top of its climber, or
//   within an inch of it. Climbs don't stop dead at the buzzer: for a few
//   seconds after it they slow to a stop, and a touchpad pressed then counts.
// - Fouls give points to the other alliance: 5 for a foul, 25 for a technical foul.
//   Foul: shooting fuel from outside the alliance's own launchpad (G23, at most
//   one a second for each robot); more than 5 seconds in the other alliance's
//   key (G17); pinning for more than 5 seconds (G11, technical in the pinned
//   robot's own key); in auto, any bumper in the other alliance's launchpad
//   (A04, technical with contact). Technical foul: touching an opponent in its
//   retrieval zone (G13); touching an opponent on its rope in the last 30
//   seconds (G07, and that robot's touchpad counts as pressed).
// - Human players are automatic: at the loading station a pilot drops a gear
//   into a robot's empty gear holder, and pours fuel into its hopper.
// - Not in the manual: an imaginary fuel retriever takes each 40 fuel a boiler
//   has counted and, 10 seconds on, once one of that alliance's robots comes to
//   its loading station, drops them back: into the robots there while they have
//   room, and the rest out of the station onto the field.

/** How long after the buzzer the field stays in view while the climbs still going slow to a stop. */
export const SETTLE_SECONDS = 3;

export const PHASES: Phase[] = [
  { id: 'auto', label: 'Auto', duration: 15, pauseAfter: 3 },
  { id: 'teleop', label: 'Teleop', duration: 105 },
  { id: 'endgame', label: 'End game', duration: 30 },
  { id: 'settling', label: 'Climbs settling', duration: SETTLE_SECONDS, extra: true },
];

const ALLIANCES: Alliance[] = ['blue', 'red'];
const FOUL = 5;
const TECH_FOUL = 25;

/** Fuel each boiler goal takes in a second, give or take, and the most each holds at once. */
const BOILER_RATE = 5;
const LOW_CAPACITY = 70;
const HIGH_CAPACITY = 150;
/** Ninths of a kPa for each fuel, by goal and period: whole numbers, so the parts add up exactly. */
const NINTHS = { auto: { high: 9, low: 3 }, teleop: { high: 3, low: 1 } };
const PRESSURE_RP = 40;

const MOBILITY_POINTS = 5;
const AUTO_ROTOR_POINTS = 60;
const TELEOP_ROTOR_POINTS = 40;
/** Gears fitted in all before each rotor can turn: 1, then 2, 4 and 6 more. The reserve gear counts. */
const ROTOR_GEARS = [1, 3, 7, 13];
/** How long a gear sits on its peg before a pilot starts pulling it up, how fast it goes up the lift, and how long a crank takes to start a rotor. */
const PILOT_LIFT_SECONDS = 0.4;
const LIFT_SPEED = 1.3;
const CRANK_SECONDS = 2;
const TAKEOFF_POINTS = 50;
/** How long a touchpad must be pressed before it lights. */
const TOUCHPAD_SECONDS = 1;
/** How far from the rope a robot can be and still be pressing its touchpad. */
const ROPE_RANGE = 0.9;

/** How close a gear holder's slot must come to a loading station opening, how long a pilot takes to drop a gear in, and how fast fuel is poured. */
const LOAD_REACH = 0.6;
const GEAR_DROP_SECONDS = 1;
const FUEL_POUR_PER_SECOND = 6;
/** Fuel in each loading lane, and in each hopper bin. */
export const LANE_FUEL = 20;
export const BIN_FUEL = 50;
export const LANE_GEARS = 18;
/** How fast a dumped hopper bin pours its fuel over the rail. */
const BIN_POUR_PER_SECOND = 40;
/** The fuel retriever: how many counted fuel it takes back at a time, how long until they can come back, and how fast it drops them. */
export const RETRIEVE_LOAD = 40;
export const RETRIEVE_DELAY = 10;
const RETRIEVE_PER_SECOND = 20;

const KEY_SECONDS = 5;
const PIN_SECONDS = 5;
const LAUNCH_FOUL_INTERVAL = 1;

type BoilerEntry = { piece: number; auto: boolean };

export function createSteamworksRules(setup: { fouls: boolean }): GameRules {
  /** Pressure built in each alliance's boiler, in ninths of a kPa, and how many whole kPa have been scored. */
  const pressure: Record<Alliance, number> = { blue: 0, red: 0 };
  const scoredKpa: Record<Alliance, number> = { blue: 0, red: 0 };
  const kpaOf = (alliance: Alliance): number => Math.floor(pressure[alliance] / 9);
  /** Fuel inside each boiler goal, waiting to be counted, and the time until the next is. */
  const boiler: Record<Alliance, Record<'high' | 'low', { queue: BoilerEntry[]; wait: number }>> = {
    blue: { high: { queue: [], wait: 0 }, low: { queue: [], wait: 0 } },
    red: { high: { queue: [], wait: 0 }, low: { queue: [], wait: 0 } },
  };

  /** Gears the pilots have aboard each airship, rotors turning, and how far the crank of the next rotor has got. */
  const gears: Record<Alliance, number> = { blue: 0, red: 0 };
  const rotors: Record<Alliance, number> = { blue: 0, red: 0 };
  const crank: Record<Alliance, number> = { blue: 0, red: 0 };
  const reserveUsed: Record<Alliance, boolean> = { blue: false, red: false };
  /** The robot whose gear last went aboard each airship, for the credit when a rotor starts. */
  const lastGearBy: Record<Alliance, number> = { blue: -1, red: -1 };
  /** Each gear hanging on a peg or on its way up a lift: its peg, the way up, and how long it has been there. */
  const onPeg = new Map<number, { peg: Peg; path: Vec3[]; waited: number }>();

  /** Spare pieces off the field: gears and fuel in each alliance's loading lane, and fuel in each hopper bin. */
  const laneGears: Record<Alliance, number[]> = { blue: [], red: [] };
  const laneFuel: Record<Alliance, number[]> = { blue: [], red: [] };
  const bins: { fuel: number[]; pouring: boolean; wait: number }[] = HOPPER_BINS.map(() => ({ fuel: [], pouring: false, wait: 0 }));
  const preloaded = new Set<number>();
  /** How long each robot has waited at the loading station for a gear, and for its next fuel. */
  const gearWait: number[] = [];
  const fuelWait: number[] = [];
  /**
   * The fuel retriever: fuel each boiler has counted since it last took a load, the loads it has
   * taken and how long until each can come back, and the load each loading station is dropping now.
   */
  const counted: Record<Alliance, number[]> = { blue: [], red: [] };
  const retrieved: Record<Alliance, { fuel: number[]; wait: number }[]> = { blue: [], red: [] };
  const returning: Record<Alliance, { fuel: number[]; wait: number } | null> = { blue: null, red: null };

  /** Robots that have broken the base line in auto. */
  const mobile = new Set<number>();
  /** How long each touchpad has been pressed, by its place in ROPES; which are lit; and which an opponent's foul has lit. */
  const pressed = ROPES.map(() => 0);
  const lit = ROPES.map(() => false);
  const granted = ROPES.map(() => false);
  /** The robot on each rope. */
  const onRope = ROPES.map(() => -1);

  // Fouls.
  const owed: Record<Alliance, number> = { blue: 0, red: 0 };
  const contacts = new Map<string, { touching: boolean; pinned: number; pinFouls: number }>();
  const inOtherKey: number[] = [];
  const keyFouls: number[] = [];
  const launchWait: number[] = [];
  const launched = new Set<number>();
  const padFouled = new Set<number>();

  const foul = (sim: SimWorld, offender: Alliance, points: number): void => {
    const match = sim.match!;
    owed[otherAlliance(offender)] += points;
    match.count(offender, points === FOUL ? 'fouls' : 'techFouls');
    match.fouls.push({ offender, major: points !== FOUL, at: match.elapsed });
  };

  const phaseId = (sim: SimWorld): string => sim.match?.phase.id ?? 'practice';
  /** The touchpads count only in the last 30 seconds, or at any time in practice. */
  const touchpadsOn = (sim: SimWorld): boolean => ['endgame', 'settling', 'practice'].includes(phaseId(sim));

  /** Takes fuel that has dropped into either goal of each boiler. */
  const takeIntoBoilers = (sim: SimWorld): void => {
    const { pieces } = sim;
    const auto = phaseId(sim) === 'auto';
    for (const alliance of ALLIANCES) {
      const { high, low } = boilerGoals(alliance);
      const goals = boiler[alliance];
      const along = [low.b[0] - low.a[0], low.b[1] - low.a[1]];
      const span = Math.hypot(along[0], along[1]);
      // Fuel lying loose in a robot's hopper is still the robot's, however close it comes to a goal.
      const inRobots = new Set(sim.robots.flatMap((robot) => robot.held));
      for (let i = 0; i < pieces.count; i++) {
        if (pieces.heldBy[i] !== -1 || pieces.shapes[i] !== 'ball' || inRobots.has(i)) continue;
        const k = i * 3;
        const x = pieces.cur[k];
        const y = pieces.cur[k + 1];
        const z = pieces.cur[k + 2];
        // Fallen inside the high goal's tube, below its rim.
        const inHigh = y > high.bottom && y < high.top - 0.04 && Math.hypot(x - high.x, z - high.z) < high.diameter / 2;
        if (inHigh && goals.high.queue.length < HIGH_CAPACITY) {
          pieces.hold(i, OFF_FIELD);
          goals.high.queue.push({ piece: i, auto });
          continue;
        }
        // Against the low goal's slot in the boiler's face.
        if (y < low.bottom || y > low.top + 0.02) continue;
        const front = (x - low.a[0]) * low.out[0] + (z - low.a[1]) * low.out[1];
        if (front < -0.02 || front > pieces.radii[i] + 0.06) continue;
        const t = ((x - low.a[0]) * along[0] + (z - low.a[1]) * along[1]) / (span * span);
        if (t < 0 || t > 1 || goals.low.queue.length >= LOW_CAPACITY) continue;
        pieces.hold(i, OFF_FIELD);
        goals.low.queue.push({ piece: i, auto });
      }
    }
  };

  /** Counts the fuel in each boiler at its steady rate, turning it into pressure and points. */
  const runBoilers = (sim: SimWorld): void => {
    const match = sim.match!;
    for (const alliance of ALLIANCES) {
      for (const goal of ['high', 'low'] as const) {
        const state = boiler[alliance][goal];
        state.wait = Math.max(0, state.wait - SIM_DT);
        if (state.wait > 0 || state.queue.length === 0) continue;
        const { piece, auto } = state.queue.shift()!;
        state.wait = (0.85 + 0.3 * sim.random()) / BOILER_RATE;
        match.count(alliance, goal === 'high' ? 'highFuel' : 'lowFuel');
        pressure[alliance] += NINTHS[auto ? 'auto' : 'teleop'][goal];
        const whole = kpaOf(alliance);
        const gained = whole - scoredKpa[alliance];
        if (gained > 0) {
          scoredKpa[alliance] = whole;
          match.addPoints(alliance, auto ? 'Auto fuel' : 'Teleop fuel', gained);
          const shooter = sim.robots[sim.pieces.lastRobot[piece]];
          if (shooter?.alliance === alliance) match.addSolo(shooter.index, gained);
        }
        sim.pieces.lastRobot[piece] = -1;
        // Counted fuel waits for the retriever, which takes it 40 at a time.
        counted[alliance].push(piece);
        if (counted[alliance].length >= RETRIEVE_LOAD) {
          retrieved[alliance].push({ fuel: counted[alliance].splice(0, RETRIEVE_LOAD), wait: RETRIEVE_DELAY });
        }
      }
    }
  };

  /** The gear holder on a robot, if it has one. */
  const holderOf = (robot: SimRobot) => robot.subsystems.find((subsystem) => subsystem.giveGear && subsystem.slot);

  /** Gears hanging on pegs are lifted aboard by the pilots, who fit them and crank the rotors round. */
  const runAirships = (sim: SimWorld): void => {
    const { pieces } = sim;
    const match = sim.match!;
    for (const piece of onPeg.keys()) if (!pieces.pinned.has(piece)) onPeg.delete(piece);
    for (const piece of pieces.pinned) {
      if (pieces.shapes[piece] !== 'gear') continue;
      let lift = onPeg.get(piece);
      if (!lift) {
        const at = pieces.position(piece);
        const peg = PEGS.find((p) => Math.hypot(at.x - p.x, at.z - p.z) < p.length && Math.abs(at.y - p.y) < 0.1);
        if (!peg) continue;
        lift = { peg, path: liftPath(at, peg.out), waited: 0 };
        onPeg.set(piece, lift);
      }
      lift.waited += SIM_DT;
      // It hangs a moment, then goes up the lift, easing in and out, to the pilot.
      const { peg, path } = lift;
      const legs = path.slice(1).map((point, i) => Math.hypot(point.x - path[i].x, point.y - path[i].y, point.z - path[i].z));
      const total = legs.reduce((sum, leg) => sum + leg, 0);
      const climbTime = total / LIFT_SPEED;
      const t = (lift.waited - PILOT_LIFT_SECONDS) / climbTime;
      if (t <= 0) continue;
      if (t < 1) {
        let along = total * (0.5 - 0.5 * Math.cos(Math.PI * t));
        let leg = 0;
        while (leg < legs.length - 1 && along > legs[leg]) along -= legs[leg++];
        const a = path[leg];
        const b = path[leg + 1];
        const f = legs[leg] > 0 ? Math.min(1, along / legs[leg]) : 1;
        pieces.moveTo(piece, v3(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f));
        continue;
      }
      onPeg.delete(piece);
      pieces.hold(piece, OFF_FIELD);
      gears[peg.alliance]++;
      lastGearBy[peg.alliance] = pieces.lastRobot[piece];
      match.count(peg.alliance, 'gears');
      pieces.lastRobot[piece] = -1;
    }
    for (const alliance of ALLIANCES) {
      // The reserve gear goes in as soon as teleop starts.
      if (!reserveUsed[alliance] && phaseId(sim) !== 'auto') {
        reserveUsed[alliance] = true;
        gears[alliance]++;
      }
      const next = rotors[alliance];
      if (next >= ROTOR_GEARS.length || gears[alliance] < ROTOR_GEARS[next]) continue;
      crank[alliance] += SIM_DT;
      if (crank[alliance] < CRANK_SECONDS) continue;
      crank[alliance] = 0;
      rotors[alliance]++;
      const points = phaseId(sim) === 'auto' ? AUTO_ROTOR_POINTS : TELEOP_ROTOR_POINTS;
      match.addPoints(alliance, phaseId(sim) === 'auto' ? 'Auto rotors' : 'Teleop rotors', points);
      match.count(alliance, 'rotors');
      const by = sim.robots[lastGearBy[alliance]];
      if (by?.alliance === alliance) match.addSolo(by.index, points);
    }
  };

  /** The pilots at each loading station: a gear into an empty gear holder that waits at an opening, and fuel poured into a robot there. */
  const runLoadingStations = (sim: SimWorld): void => {
    const { pieces } = sim;
    for (const robot of sim.robots) {
      const i = robot.index;
      // Every robot starts with a gear in its holder.
      const holder = holderOf(robot);
      if (!preloaded.has(i)) {
        preloaded.add(i);
        const gear = holder ? laneGears[robot.alliance].pop() : undefined;
        if (gear !== undefined && !holder!.giveGear!(sim, gear)) laneGears[robot.alliance].push(gear);
      }
      const station = loadingStation(robot.alliance);
      const at = robot.position();
      if (!inRetrievalZone(robot.alliance, at.x, at.z)) {
        gearWait[i] = 0;
        continue;
      }
      if (holder?.wantsPiece?.('gear')) {
        const { mouth, facing } = holder.slot!();
        const near = station.openings.some(([x, z]) => Math.hypot(mouth.x - x, mouth.z - z) < LOAD_REACH);
        const facingWall = facing.x * station.out[0] + facing.z * station.out[1] < -0.5;
        gearWait[i] = near && facingWall ? (gearWait[i] ?? 0) + SIM_DT : 0;
        if (gearWait[i] >= GEAR_DROP_SECONDS) {
          gearWait[i] = 0;
          const gear = laneGears[robot.alliance].pop();
          if (gear !== undefined && !holder.giveGear!(sim, gear)) laneGears[robot.alliance].push(gear);
        }
      } else {
        gearWait[i] = 0;
      }
      // Fuel is poured into any robot with room that waits close to an opening.
      const close = station.openings.some(([x, z]) => Math.hypot(at.x - x, at.z - z) < LOAD_REACH + Math.max(robot.half.x, robot.half.z));
      fuelWait[i] = Math.max(0, (fuelWait[i] ?? 0) - SIM_DT);
      if (!close || robot.speed() > 0.6 || fuelWait[i] > 0 || robot.held.length >= robot.capacity()) continue;
      const fuel = laneFuel[robot.alliance].pop();
      if (fuel === undefined) continue;
      if (!robot.store(sim, fuel)) laneFuel[robot.alliance].push(fuel);
      else pieces.lastRobot[fuel] = -1;
      fuelWait[i] = 1 / FUEL_POUR_PER_SECOND;
    }
  };

  /**
   * The fuel retriever brings each load back through the alliance's loading station once it has
   * waited its time and one of the alliance's robots is in the retrieval zone in front of it: into
   * those robots while they have room, and the rest out of the station's openings onto the field.
   */
  const runRetriever = (sim: SimWorld): void => {
    for (const alliance of ALLIANCES) {
      for (const load of retrieved[alliance]) load.wait = Math.max(0, load.wait - SIM_DT);
      const at = sim.robots.filter((robot) => {
        if (robot.alliance !== alliance) return false;
        const { x, z } = robot.position();
        return inRetrievalZone(alliance, x, z);
      });
      if (!returning[alliance] && at.length > 0 && retrieved[alliance][0]?.wait === 0) {
        returning[alliance] = { fuel: retrieved[alliance].shift()!.fuel, wait: 0 };
      }
      const load = returning[alliance];
      if (!load) continue;
      const station = loadingStation(alliance);
      const along = [-station.out[1], station.out[0]];
      load.wait -= SIM_DT;
      while (load.wait <= 0 && load.fuel.length > 0) {
        load.wait += 1 / RETRIEVE_PER_SECOND;
        const fuel = load.fuel.pop()!;
        const robot = at.find((candidate) => candidate.held.length < candidate.capacity());
        if (robot?.store(sim, fuel)) continue;
        const [x, z] = station.openings[Math.floor(sim.random() * station.openings.length)];
        const jitter = (size: number) => (sim.random() - 0.5) * 2 * size;
        const side = jitter(0.2);
        const speed = 0.8 + sim.random() * 1.2;
        const spread = jitter(0.5);
        sim.pieces.release(
          fuel,
          v3(x + station.out[0] * 0.12 + along[0] * side, station.height - 0.05 + jitter(0.05), z + station.out[1] * 0.12 + along[1] * side),
          v3(station.out[0] * speed + along[0] * spread, 0.2 + sim.random() * 0.4, station.out[1] * speed + along[1] * spread),
        );
      }
      if (load.fuel.length === 0) returning[alliance] = null;
    }
  };

  /** A robot pushing a hopper's panel tips that bin, which pours its fuel over the rail onto the field. */
  const runHoppers = (sim: SimWorld): void => {
    HOPPER_BINS.forEach((bin, b) => {
      const state = bins[b];
      if (state.fuel.length === 0) return;
      if (!state.pouring) {
        state.pouring = sim.robots.some((robot) => {
          const near = cornersOf(footprintOf(robot, 0.04)).filter(([, z]) => bin.side * z > HALF_WIDTH - 0.09);
          if (near.length === 0) return false;
          const xs = near.map(([x]) => x);
          return Math.max(...xs) > bin.x - bin.width / 2 && Math.min(...xs) < bin.x + bin.width / 2;
        });
        return;
      }
      state.wait -= SIM_DT;
      while (state.wait <= 0 && state.fuel.length > 0) {
        state.wait += 1 / BIN_POUR_PER_SECOND;
        const jitter = (size: number) => (sim.random() - 0.5) * 2 * size;
        sim.pieces.release(
          state.fuel.pop()!,
          v3(bin.x + jitter(bin.width / 2 - 0.08), bin.pour.y + jitter(0.08), bin.pour.z),
          v3(jitter(0.5), 0.4 + sim.random() * 0.9, -bin.side * (1.0 + sim.random() * 1.4)),
        );
      }
    });
  };

  /** Which rope a robot is on, by its place in ROPES, or -1. */
  const ropeOf = (robot: SimRobot): number => {
    if (!robot.climbing) return -1;
    const at = robot.position();
    return ROPES.findIndex((rope) => rope.alliance === robot.alliance && Math.hypot(at.x - rope.x, at.z - rope.z) < ROPE_RANGE);
  };

  /** Touchpads light once a robot has held them down for a second in the last 30 seconds, and go dark when it lets go. */
  const runTouchpads = (sim: SimWorld): void => {
    onRope.fill(-1);
    for (const robot of sim.robots) {
      const rope = ropeOf(robot);
      if (rope >= 0 && robot.climbLevel() >= 2) onRope[rope] = robot.index;
    }
    const on = touchpadsOn(sim);
    ROPES.forEach((_, r) => {
      pressed[r] = on && onRope[r] >= 0 ? pressed[r] + SIM_DT : 0;
      lit[r] = granted[r] || pressed[r] >= TOUCHPAD_SECONDS;
    });
  };

  const runFouls = (sim: SimWorld): void => {
    const auto = phaseId(sim) === 'auto';
    const { pieces } = sim;
    for (const robot of sim.robots) {
      const i = robot.index;
      const at = robot.position();
      // G17: more than 5 seconds in the other alliance's key.
      if (inKey(otherAlliance(robot.alliance), at.x, at.z)) {
        inOtherKey[i] = (inOtherKey[i] ?? 0) + SIM_DT;
        if (inOtherKey[i] >= KEY_SECONDS * ((keyFouls[i] ?? 0) + 1)) {
          foul(sim, robot.alliance, FOUL);
          keyFouls[i] = (keyFouls[i] ?? 0) + 1;
        }
      } else {
        inOtherKey[i] = 0;
        keyFouls[i] = 0;
      }
      launchWait[i] = Math.max(0, (launchWait[i] ?? 0) - SIM_DT);
    }
    // A04: in auto, a bumper in the other alliance's launchpad, once for each robot.
    if (auto) {
      for (const robot of sim.robots) {
        if (padFouled.has(robot.index)) continue;
        if (cornersOf(footprintOf(robot)).some(([x]) => inLaunchpad(otherAlliance(robot.alliance), x))) {
          padFouled.add(robot.index);
          foul(sim, robot.alliance, FOUL);
        }
      }
    }
    // G23: fuel shot from outside the robot's own launchpad.
    for (let p = 0; p < pieces.count; p++) {
      const by = pieces.launchedBy[p];
      if (by < 0) {
        if (launched.size > 0) launched.delete(p);
        continue;
      }
      if (launched.has(p)) continue;
      launched.add(p);
      const robot = sim.robots[by];
      if (!robot || inLaunchpad(robot.alliance, robot.position().x) || launchWait[by] > 0) continue;
      foul(sim, robot.alliance, FOUL);
      launchWait[by] = LAUNCH_FOUL_INTERVAL;
    }

    for (const offender of sim.robots) {
      for (const other of sim.robots) {
        if (offender.alliance === other.alliance) continue;
        const key = `${offender.index}>${other.index}`;
        const state = contacts.get(key) ?? { touching: false, pinned: 0, pinFouls: 0 };
        contacts.set(key, state);
        const touching = overlap(footprintOf(offender, 0.03), footprintOf(other, 0.03));
        const there = other.position();
        if (touching && !state.touching) {
          // G13: an opponent in its retrieval zone.
          if (inRetrievalZone(other.alliance, there.x, there.z)) foul(sim, offender.alliance, TECH_FOUL);
          // A04 with contact: in the other alliance's launchpad in auto.
          if (auto && cornersOf(footprintOf(offender)).some(([x]) => inLaunchpad(other.alliance, x))) foul(sim, offender.alliance, TECH_FOUL);
          // G07: an opponent on its rope in the last 30 seconds; its touchpad counts as pressed.
          const rope = ropeOf(other);
          if (rope >= 0 && touchpadsOn(sim)) {
            foul(sim, offender.alliance, TECH_FOUL);
            granted[rope] = true;
          }
        }
        state.touching = touching;
        // G11: holding a stopped opponent against the field while free oneself.
        const pinning = touching && other.speed() < 0.3 && againstField(sim, other) && !againstField(sim, offender);
        if (!pinning) {
          state.pinned = 0;
          state.pinFouls = 0;
          continue;
        }
        state.pinned += SIM_DT;
        if (state.pinned >= PIN_SECONDS * (state.pinFouls + 1)) {
          foul(sim, offender.alliance, inKey(other.alliance, there.x, there.z) ? TECH_FOUL : FOUL);
          state.pinFouls++;
        }
      }
    }
  };

  const lights = (alliance: Alliance): Record<string, GoalLight> => {
    const out: Record<string, GoalLight> = {};
    ROPES.forEach((rope, r) => {
      if (rope.alliance === alliance) out[domeTag(alliance, rope.k)] = lit[r] ? 'on' : 'off';
    });
    for (let n = 1; n <= ROTOR_GEARS.length; n++) out[rotorTag(alliance, n)] = rotors[alliance] >= n ? 'on' : 'off';
    out[`steam-${alliance}`] = kpaOf(alliance) >= PRESSURE_RP ? 'on' : boiler[alliance].high.queue.length + boiler[alliance].low.queue.length > 0 ? 'pulse' : 'off';
    return out;
  };

  return {
    phases: PHASES,

    init(sim) {
      // The spare pieces start off the field: gears and fuel shared out between the loading lanes, fuel into the hopper bins.
      const { pieces } = sim;
      const spare = (shape: 'ball' | 'gear') => pieces.heldBy.flatMap((holder, i) => (holder === OFF_FIELD && pieces.shapes[i] === shape ? [i] : []));
      const gearStock = spare('gear');
      const fuelStock = spare('ball');
      ALLIANCES.forEach((alliance, a) => {
        laneGears[alliance] = gearStock.filter((_, i) => i % 2 === a);
        laneFuel[alliance] = fuelStock.splice(0, LANE_FUEL);
      });
      for (const bin of bins) bin.fuel = fuelStock.splice(0, BIN_FUEL);
    },

    step(sim) {
      // After the buzzer only the climbs carry on, slowing to a stop, and the touchpads they press.
      if (sim.match?.phase.extra) {
        runTouchpads(sim);
        return;
      }
      takeIntoBoilers(sim);
      runBoilers(sim);
      runAirships(sim);
      runLoadingStations(sim);
      runRetriever(sim);
      runHoppers(sim);
      runTouchpads(sim);
      if (phaseId(sim) === 'auto') {
        for (const robot of sim.robots) {
          if (cornersOf(footprintOf(robot)).some(([x]) => pastBaseLine(robot.alliance, x))) mobile.add(robot.index);
        }
      }
      // Foul timers, such as for time in the other key, stop with the clock in the pause after auto.
      if (setup.fouls && sim.match?.mode === 'match' && !sim.match.holding) runFouls(sim);
      for (const robot of sim.robots) robot.humanDropAsked = false;
    },

    phaseEnded(sim, phase) {
      const match = sim.match!;
      if (phase.id === 'auto') {
        for (const robot of sim.robots) {
          if (!mobile.has(robot.index)) continue;
          match.addPoints(robot.alliance, 'Mobility', MOBILITY_POINTS);
          match.addSolo(robot.index, MOBILITY_POINTS);
          match.count(robot.alliance, 'mobility');
        }
      }
      if (match.finished) {
        ROPES.forEach((rope, r) => {
          if (!lit[r]) return;
          match.addPoints(rope.alliance, 'Ready for takeoff', TAKEOFF_POINTS);
          match.count(rope.alliance, 'takeoff');
          if (onRope[r] >= 0) match.addSolo(onRope[r], TAKEOFF_POINTS);
        });
        for (const alliance of ALLIANCES) {
          if (owed[alliance] > 0) match.addPoints(alliance, 'Opponent fouls', owed[alliance]);
          owed[alliance] = 0;
        }
      }
    },

    status(sim, alliance): StatusInfo {
      const kpa = kpaOf(alliance);
      const match = sim.match;
      const teleop = PHASES.filter((phase) => phase.id !== 'auto');
      const part = match?.mode === 'match' ? teleop.findIndex((phase) => phase.id === match.phase.id) : -1;
      return {
        goalActive: true,
        label: `${kpa} kPa · ${rotors[alliance]} rotor${rotors[alliance] === 1 ? '' : 's'}`,
        light: 'on',
        progress: { value: kpa, goal: PRESSURE_RP, unit: 'kPa' },
        stage: part >= 0 ? { index: part + 1, total: teleop.length } : undefined,
        lights: lights(alliance),
        steamworks: {
          touchpads: ROPES.filter((rope, r) => rope.alliance === alliance && lit[r]).length,
          rotors: rotors[alliance],
          kpa,
          ninths: pressure[alliance] % 9,
        },
      };
    },

    driving(sim) {
      return !sim.match?.phase.extra;
    },

    bonuses(_sim, alliance): Bonus[] {
      const kpa = kpaOf(alliance);
      return [
        { label: 'kPa Ranking Point', achieved: kpa >= PRESSURE_RP, detail: `${kpa} / ${PRESSURE_RP} kPa` },
        { label: 'Rotor Ranking Point', achieved: rotors[alliance] >= ROTOR_GEARS.length, detail: `${rotors[alliance]} / ${ROTOR_GEARS.length} rotors turning` },
      ];
    },
  };
}
