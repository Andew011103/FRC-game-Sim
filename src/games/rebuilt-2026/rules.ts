import { againstField, cornersOf, footprintOf, overlap } from '../../sim/contact';
import { expelGoalPiece, takeGoalPieces } from '../../sim/goals';
import type { Match, Phase } from '../../sim/match';
import { v3 } from '../../sim/math';
import { OFF_FIELD } from '../../sim/pieces';
import { SIM_DT, type SimWorld } from '../../sim/world';
import { otherAlliance, type Alliance, type Bonus, type GameRules, type Goal, type GoalLight, type StatusInfo } from '../types';
import { HALF_LENGTH, HUB_HEIGHT, OUTPOST, end, hubX } from './field';

// Scoring for the 2026 game, from the official game manual:
// - Fuel in an active hub is 1 point; fuel in an inactive hub is 0.
// - Both hubs are active in auto, the transition shift and the end game.
//   In shifts 1-4 they alternate, and the alliance that scored more fuel in
//   auto has its hub inactive first.
// - Fuel still in flight when a period ends counts for that period if it
//   scores within 3 seconds. After the end game the robots stop and the
//   field keeps counting for those 3 seconds.
// - Hub lights: alliance color while active, dark while inactive, pulsing
//   for the last 3 seconds before it goes inactive or the match ends,
//   alliance color with a white light running round during the transition
//   shift on the hub that will be inactive first, and white while the last
//   shots are counted after the match.
// - Tower: level 1 is 15 points in auto (two robots at most) and 10 in
//   teleop; level 2 is 20 and level 3 is 30, teleop only.
// - Fuel pushed into the outpost goes to the human player, who throws it at
//   the hub while the hub is active.
// - Fouls give points to the other alliance: 5 for a minor, 15 for a major.
//   Minor: touching fuel leaving a hub before it reaches the carpet.
//   Major: in auto, touching an opposing robot after crossing the centre
//   line completely; in the end game, touching an opposing robot that is at
//   its tower. Pinning an opposing robot against the field for 3 seconds is
//   a minor, then a major for every 3 seconds more.

/** Fuel that scores this soon after a period ends still counts for that period. */
const GRACE_SECONDS = 3;

export const PHASES: Phase[] = [
  { id: 'auto', label: 'Auto', duration: 20, pauseAfter: 3 },
  { id: 'transition', label: 'Transition', duration: 10 },
  { id: 'shift1', label: 'Shift 1', duration: 25 },
  { id: 'shift2', label: 'Shift 2', duration: 25 },
  { id: 'shift3', label: 'Shift 3', duration: 25 },
  { id: 'shift4', label: 'Shift 4', duration: 25 },
  { id: 'endgame', label: 'End game', duration: 30 },
  { id: 'assessment', label: 'Counting last shots', duration: GRACE_SECONDS, extra: true },
];

/** A hub takes this long, in seconds, to pass fuel through. Fuel counts as it comes out, not as it goes in. */
const HUB_SECONDS = [0.45, 0.55];

/** The hub lights pulse for this long before the hub goes inactive. */
const WARNING_SECONDS = 3;

const AUTO_TOWER_POINTS = 15;
const AUTO_TOWER_ROBOTS = 2;
const TELEOP_TOWER_POINTS = [0, 10, 20, 30];

// Regional and district event thresholds.
const ENERGIZED_FUEL = 630;
const SUPERCHARGED_FUEL = 1000;
const TRAVERSAL_POINTS = 50;

/** The human player at an outpost: throws per second, and the share of throws aimed well enough to go in. */
export interface HumanPlayer {
  perSecond: number;
  accuracy: number;
}

/** How a throw leaves the human player's hands, and how far off a bad throw is. */
const THROW = { height: 1.5, pitch: (62 * Math.PI) / 180, missAim: [0.07, 0.16], missSpeed: [0.06, 0.14] };
/**
 * The chute above each outpost, holding up to 24 fuel as 4 rows of 6. One
 * press of a driver's key has the human player let go of all of it: the rows
 * drop one after another, 6 side by side each time, onto the field in front of
 * the outpost, where a robot with an open-top hopper can catch them. The human
 * player then fills it again from what they hold, a few pieces a second, and
 * only throws at the hub once that is done.
 */
const CHUTE = {
  capacity: 24,
  refillPerSecond: 2,
  /** Pieces side by side in a row, and the gap between them. */
  row: 6,
  spacing: 0.16,
  /** Seconds between rows: long enough for one row to move out of the next one's way. */
  rowGap: 0.15,
  height: 1.0,
  speed: 1.6,
  fromWall: 0.15,
};
/** Fuel this close to the alliance wall, in front of the outpost opening, has been pushed in. */
const OUTPOST_DEPTH = 0.16;
/** How fast an outpost takes in fuel pushed into it. */
const OUTPOST_INTAKE_PER_SECOND = 5;
/** Where an outpost's own fuel is laid out before the match, so it can be put inside instead. */
const OUTPOST_START_DEPTH = 1.2;
const OUTPOST_START_HALF_WIDTH = 0.5;
const ALLIANCES: Alliance[] = ['blue', 'red'];

/** The period a piece scoring right now belongs to, allowing for the grace time after each period. */
function scoringPhase(match: Match): Phase {
  const inGrace = match.phaseIndex > 0 && match.phaseElapsed < GRACE_SECONDS;
  return inGrace ? match.phases[match.phaseIndex - 1] : match.phase;
}

const MINOR_FOUL = 5;
const MAJOR_FOUL = 15;
const PIN_SECONDS = 3;
/** A robot is charged for touching fuel leaving the hub at most this often. */
const FUEL_FOUL_INTERVAL = 1;
/** How close to its tower a robot counts as being at it. */
const TOWER_REACH = 0.9;

export function createRebuiltRules(setup: { humanPlayer: HumanPlayer | null; fouls: boolean }): GameRules {
  /** Fuel that has left a hub and not yet reached the carpet. */
  const leavingHub = new Set<number>();
  /** Seconds until each robot can be charged again for touching such fuel. */
  const fuelFoulWait: number[] = [];
  /** For each pair of opposing robots, by "offender>other": contact so far. */
  const contacts = new Map<string, { touching: boolean; pinned: number; pinFouls: number }>();

  /** Foul points owed to each alliance. They are added to the score only once the match is over. */
  const owed: Record<Alliance, number> = { blue: 0, red: 0 };

  const foul = (sim: SimWorld, offender: Alliance, points: number): void => {
    const match = sim.match!;
    owed[otherAlliance(offender)] += points;
    match.count(offender, points === MINOR_FOUL ? 'minorFouls' : 'majorFouls');
    match.fouls.push({ offender, major: points !== MINOR_FOUL, at: match.elapsed });
  };

  const fuelFouls = (sim: SimWorld): void => {
    const { pieces } = sim;
    sim.robots.forEach((_, i) => (fuelFoulWait[i] = Math.max(0, (fuelFoulWait[i] ?? 0) - SIM_DT)));
    const charge = (robot: SimWorld['robots'][number]): void => {
      if (fuelFoulWait[robot.index] > 0) return;
      foul(sim, robot.alliance, MINOR_FOUL);
      fuelFoulWait[robot.index] = FUEL_FOUL_INTERVAL;
    };
    for (const i of [...leavingHub]) {
      const holder = pieces.heldBy[i];
      const grounded = pieces.cur[i * 3 + 1] <= pieces.radii[i] + 0.02;
      // Collected before it reached the carpet: a foul only for a robot with an open-top hopper.
      if (holder >= 0) {
        const robot = sim.robots[holder];
        if (robot.subsystems.some((subsystem) => subsystem.openTop)) charge(robot);
      }
      if (holder !== -1 || grounded) leavingHub.delete(i);
    }
  };

  const atTower = (sim: SimWorld, robot: SimWorld['robots'][number]): boolean => {
    if (robot.climbing) return true;
    const position = robot.position();
    return (sim.game.towers ?? []).some(
      (tower) =>
        tower.alliance === robot.alliance &&
        Math.abs(position.x - tower.x) < TOWER_REACH &&
        Math.abs(position.z - tower.z) < TOWER_REACH,
    );
  };

  const contactFouls = (sim: SimWorld): void => {
    const phaseId = sim.match!.phase.id;
    for (const offender of sim.robots) {
      for (const other of sim.robots) {
        if (offender.alliance === other.alliance) continue;
        const key = `${offender.index}>${other.index}`;
        const state = contacts.get(key) ?? { touching: false, pinned: 0, pinFouls: 0 };
        contacts.set(key, state);
        const touching = overlap(footprintOf(offender, 0.03), footprintOf(other, 0.03));

        if (touching && !state.touching) {
          // Completely over the centre line: every corner is on the other alliance's half.
          const e = end(offender.alliance);
          const across = cornersOf(footprintOf(offender)).every(([x]) => e * x < 0);
          if (phaseId === 'auto' && across) foul(sim, offender.alliance, MAJOR_FOUL);
          if (phaseId === 'endgame' && atTower(sim, other)) foul(sim, offender.alliance, MAJOR_FOUL);
        }
        state.touching = touching;

        // Pinning: holding a stopped opponent against the field while free oneself.
        const pinning = touching && other.speed() < 0.3 && againstField(sim, other) && !againstField(sim, offender);
        if (!pinning) {
          state.pinned = 0;
          state.pinFouls = 0;
          continue;
        }
        state.pinned += SIM_DT;
        if (state.pinned >= PIN_SECONDS * (state.pinFouls + 1)) {
          foul(sim, offender.alliance, state.pinFouls === 0 ? MINOR_FOUL : MAJOR_FOUL);
          state.pinFouls++;
        }
      }
    }
  };

  /** The alliance whose hub goes dark in shifts 1 and 3. Decided once auto's last shots are counted. */
  let firstInactive: Alliance | null = null;
  /**
   * Fuel each human player is holding and the time until their next throw;
   * how much of it is in the chute, whether they are filling it again after a
   * drop, and how much of a drop is still pouring out.
   */
  type HumanState = {
    fuel: number[];
    wait: number;
    intakeWait: number;
    chute: number;
    refilling: boolean;
    refillWait: number;
    pouring: number;
    pourWait: number;
  };
  const freshHuman = (): HumanState => ({ fuel: [], wait: 0, intakeWait: 0, chute: 0, refilling: false, refillWait: 0, pouring: 0, pourWait: 0 });
  const humanPlayer: Record<Alliance, HumanState> = { blue: freshHuman(), red: freshHuman() };

  /** Fuel inside each hub, on its way through. */
  let inHub: { piece: number; goal: Goal; wait: number }[] = [];

  /**
   * Whether fuel leaving an alliance's hub right now scores: the hub is
   * active, or was active until less than the grace time ago.
   */
  const hubCounting = (match: Match, alliance: Alliance): boolean => {
    if (activeIn(match.phase.id, alliance)) return true;
    const previous = match.phaseIndex > 0 ? match.phases[match.phaseIndex - 1] : null;
    return previous !== null && match.phaseElapsed < GRACE_SECONDS && activeIn(previous.id, alliance);
  };

  const activeIn = (phaseId: string, alliance: Alliance): boolean => {
    if (!phaseId.startsWith('shift') || firstInactive === null) return true;
    const shift = Number(phaseId.slice('shift'.length));
    const inactive = shift % 2 === 1 ? firstInactive : otherAlliance(firstInactive);
    return alliance !== inactive;
  };

  const hubActive = (sim: SimWorld, alliance: Alliance): boolean => activeIn(sim.match?.phase.id ?? '', alliance);

  const hubLight = (sim: SimWorld, alliance: Alliance): GoalLight => {
    const match = sim.match;
    if (!match || match.mode !== 'match') return 'on';
    if (match.finished) return 'off';
    if (match.phase.extra) return 'white';
    if (!hubActive(sim, alliance)) return 'off';
    const next = match.phases[match.phaseIndex + 1];
    const goingDark = !next || next.extra || !activeIn(next.id, alliance);
    if (goingDark && match.phaseRemaining <= WARNING_SECONDS) return 'pulse';
    if (match.phase.id === 'transition' && alliance === firstInactive) return 'chase';
    return 'on';
  };

  /** Puts a piece in an alliance's outpost, for its human player to throw. */
  const store = (sim: SimWorld, alliance: Alliance, piece: number): void => {
    sim.pieces.hold(piece, OFF_FIELD);
    // What the human player throws in is nobody's own score.
    sim.pieces.lastRobot[piece] = -1;
    humanPlayer[alliance].fuel.push(piece);
  };

  /**
   * The chute: answers a driver's press by pouring out everything in it, a
   * piece at a time in quick succession, then fills it again from what the
   * human player holds. Without a drop, it simply holds whatever they have, up to its capacity.
   */
  const runChute = (sim: SimWorld, alliance: Alliance, playing: boolean): void => {
    const player = humanPlayer[alliance];
    const full = Math.min(CHUTE.capacity, player.fuel.length);
    // Between drops, the chute holds whatever the human player has, up to its capacity.
    if (!player.refilling && player.pouring === 0) player.chute = full;
    const asked = sim.robots.some((robot) => robot.alliance === alliance && robot.humanDropAsked);
    if (asked && playing && player.pouring === 0 && player.chute > 0) {
      player.pouring = player.chute;
      player.chute = 0;
      player.refilling = true;
      player.refillWait = 1 / CHUTE.refillPerSecond;
    }

    if (player.pouring > 0) {
      player.pourWait = Math.max(0, player.pourWait - SIM_DT);
      if (player.pourWait === 0 && player.fuel.length > 0) {
        // The next row: up to 6 side by side across the outpost, all let go together.
        const e = end(alliance);
        const jitter = (size: number) => (sim.random() - 0.5) * 2 * size;
        const count = Math.min(CHUTE.row, player.pouring, player.fuel.length);
        for (let k = 0; k < count; k++) {
          const across = (k - (count - 1) / 2) * CHUTE.spacing;
          sim.pieces.release(
            player.fuel.shift()!,
            v3(e * (HALF_LENGTH - CHUTE.fromWall), CHUTE.height, -e * OUTPOST.z + across),
            v3(-e * (CHUTE.speed + jitter(0.1)), 0, jitter(0.1)),
          );
        }
        player.pouring -= count;
        player.pourWait = CHUTE.rowGap;
      }
      if (player.fuel.length === 0) player.pouring = 0;
    } else if (player.refilling) {
      player.refillWait = Math.max(0, player.refillWait - SIM_DT);
      if (player.refillWait === 0 && player.chute < full) {
        player.chute += 1;
        player.refillWait = 1 / CHUTE.refillPerSecond;
      }
      if (player.chute >= full) player.refilling = false;
    }
    player.chute = Math.min(player.chute, player.fuel.length);
  };

  /** Takes in fuel pushed into an outpost and has its human player throw it at the hub. */
  const runOutpost = (sim: SimWorld, alliance: Alliance, skill: HumanPlayer): void => {
    const { pieces } = sim;
    const e = end(alliance);
    const z = -e * OUTPOST.z;
    const player = humanPlayer[alliance];

    // The outpost takes fuel in one piece at a time. The rest waits, still, in the opening for its turn.
    player.intakeWait = Math.max(0, player.intakeWait - SIM_DT);
    for (let i = 0; i < pieces.count; i++) {
      if (pieces.heldBy[i] !== -1) continue;
      const k = i * 3;
      if (e * pieces.cur[k] < HALF_LENGTH - OUTPOST_DEPTH) continue;
      if (pieces.cur[k + 1] > OUTPOST.height || Math.abs(pieces.cur[k + 2] - z) > OUTPOST.width / 2) continue;
      if (player.intakeWait <= 0) {
        store(sim, alliance, i);
        player.intakeWait = 1 / OUTPOST_INTAKE_PER_SECOND;
      } else {
        const body = pieces.bodies[i];
        body.setLinvel(v3(), true);
        body.setAngvel(v3(), true);
      }
    }

    const playing = !sim.match || (!sim.match.finished && !sim.match.phase.extra);
    runChute(sim, alliance, playing);

    player.wait = Math.max(0, player.wait - SIM_DT);
    // The human player only throws while they have nothing else to do: not pouring the chute out or filling it.
    const idle = !player.refilling && player.pouring === 0;
    // A human player who throws nothing a second never throws.
    if (!idle || skill.perSecond <= 0 || player.wait > 0 || player.fuel.length === 0 || !playing || !hubActive(sim, alliance)) return;

    // A lob from behind the wall toward the top of the hub. A good throw is on
    // target; a bad one is off to one side and too long or too short.
    const good = sim.random() < skill.accuracy;
    const miss = ([least, most]: number[]): number =>
      good ? 0 : (sim.random() < 0.5 ? -1 : 1) * (least + sim.random() * (most - least));
    const from = v3(e * (HALF_LENGTH - 0.25), THROW.height, z);
    const dx = hubX(alliance) - from.x;
    const dz = -from.z;
    const distance = Math.hypot(dx, dz);
    const rise = HUB_HEIGHT + 0.25 - from.y;
    const speed =
      Math.sqrt((9.81 * distance ** 2) / (2 * Math.cos(THROW.pitch) ** 2 * (distance * Math.tan(THROW.pitch) - rise))) *
      (1 + miss(THROW.missSpeed));
    const bearing = Math.atan2(dz, dx) + miss(THROW.missAim);
    const flat = speed * Math.cos(THROW.pitch);
    pieces.release(
      player.fuel.shift()!,
      from,
      v3(Math.cos(bearing) * flat, speed * Math.sin(THROW.pitch), Math.sin(bearing) * flat),
    );
    player.wait = 1 / skill.perSecond;
  };

  return {
    phases: PHASES,

    init(sim) {
      // Each outpost starts the match with its fuel already inside, ready for the human player.
      if (!setup.humanPlayer) return;
      const { pieces } = sim;
      for (const alliance of ALLIANCES) {
        const e = end(alliance);
        for (let i = 0; i < pieces.count; i++) {
          if (pieces.heldBy[i] !== -1) continue;
          const at = pieces.position(i);
          if (e * at.x >= HALF_LENGTH - OUTPOST_START_DEPTH && Math.abs(at.z + e * OUTPOST.z) <= OUTPOST_START_HALF_WIDTH) {
            store(sim, alliance, i);
          }
        }
      }
    },

    step(sim) {
      const match = sim.match!;
      const phase = scoringPhase(match);

      // Auto's fuel is compared once its last shots have landed.
      const autoCounted = match.phaseIndex > 1 || (match.phaseIndex === 1 && match.phaseElapsed >= GRACE_SECONDS);
      if (firstInactive === null && autoCounted) {
        const blue = match.counted('blue', 'autoFuel');
        const red = match.counted('red', 'autoFuel');
        // On a tie the field picks at random.
        firstInactive = blue > red ? 'blue' : red > blue ? 'red' : sim.random() < 0.5 ? 'blue' : 'red';
      }

      // Fuel that drops into a hub is out of sight for a moment, then counted as it rolls out.
      const released: number[] = [];
      for (const goal of sim.game.goals ?? []) {
        for (const piece of takeGoalPieces(sim, goal)) {
          inHub.push({ piece, goal, wait: HUB_SECONDS[0] + sim.random() * (HUB_SECONDS[1] - HUB_SECONDS[0]) });
        }
      }
      for (const entry of inHub) entry.wait -= SIM_DT;
      for (const goal of sim.game.goals ?? []) {
        const leaving = inHub.filter((entry) => entry.goal === goal && entry.wait <= 0);
        const scored = leaving.length;
        if (scored === 0) continue;
        // Fuel counts by the hub as it leaves: active now, or switched off less than the grace time ago.
        // Fuel taken in while the hub was off still counts if the hub is on by the time it comes out.
        const active = hubCounting(match, goal.alliance);
        for (const { piece } of leaving) {
          // A point goes to the robot that shot the fuel, if it shot at its own hub.
          const shooter = sim.robots[sim.pieces.lastRobot[piece]];
          if (active && shooter?.alliance === goal.alliance) match.addSolo(shooter.index, 1);
          sim.pieces.lastRobot[piece] = -1;
          expelGoalPiece(sim, goal, piece);
          released.push(piece);
        }
        inHub = inHub.filter((entry) => entry.wait > 0 || entry.goal !== goal);
        const inAuto = phase.id === 'auto';
        if (inAuto) match.count(goal.alliance, 'autoFuel', scored);
        if (active) {
          match.count(goal.alliance, 'activeFuel', scored);
          match.addPoints(goal.alliance, inAuto ? 'Auto fuel' : 'Teleop fuel', scored);
        } else {
          match.count(goal.alliance, 'inactiveFuel', scored);
        }
      }

      if (setup.fouls) {
        for (const piece of released) leavingHub.add(piece);
        fuelFouls(sim);
        contactFouls(sim);
      }

      if (setup.humanPlayer) {
        for (const alliance of ALLIANCES) runOutpost(sim, alliance, setup.humanPlayer);
      }
      // A press counts once, whether or not the human player could drop just then.
      for (const robot of sim.robots) robot.humanDropAsked = false;
    },

    phaseEnded(sim, phase) {
      const match = sim.match!;
      if (phase.id === 'auto') {
        const climbed: Record<Alliance, number> = { blue: 0, red: 0 };
        for (const robot of sim.robots) {
          if (robot.climbLevel() >= 1 && climbed[robot.alliance] < AUTO_TOWER_ROBOTS) {
            climbed[robot.alliance]++;
            match.addPoints(robot.alliance, 'Auto tower', AUTO_TOWER_POINTS);
            match.addSolo(robot.index, AUTO_TOWER_POINTS);
          }
        }
      }
      if (match.finished) {
        // Fouls count toward the final score, and only the final score.
        for (const alliance of ALLIANCES) {
          if (owed[alliance] > 0) match.addPoints(alliance, 'Opponent fouls', owed[alliance]);
          owed[alliance] = 0;
        }
        for (const robot of sim.robots) {
          const points = TELEOP_TOWER_POINTS[robot.climbLevel()] ?? 0;
          if (points > 0) {
            match.addPoints(robot.alliance, 'Teleop tower', points);
            match.addSolo(robot.index, points);
          }
        }
      }
    },

    status(sim, alliance): StatusInfo {
      const goalActive = hubActive(sim, alliance);
      const match = sim.match;
      const fuel = match?.counted(alliance, 'activeFuel') ?? 0;
      // Teleop is counted in parts: the transition, the four shifts and the end game.
      const teleop = PHASES.filter((phase) => !phase.extra && phase.id !== 'auto');
      const part = match?.mode === 'match' ? teleop.findIndex((phase) => phase.id === match.phase.id) : -1;
      return {
        goalActive,
        label: goalActive ? 'Hub active' : 'Hub inactive',
        light: hubLight(sim, alliance),
        progress: { value: fuel, goal: fuel < ENERGIZED_FUEL ? ENERGIZED_FUEL : SUPERCHARGED_FUEL },
        stage: part >= 0 ? { index: part + 1, total: teleop.length } : undefined,
      };
    },

    driving(sim) {
      return !sim.match?.phase.extra;
    },

    bonuses(sim, alliance): Bonus[] {
      const match = sim.match!;
      const fuel = match.counted(alliance, 'activeFuel');
      const towerPoints =
        (match.points[alliance]['Auto tower'] ?? 0) + (match.points[alliance]['Teleop tower'] ?? 0);
      return [
        { label: 'Energized', achieved: fuel >= ENERGIZED_FUEL, detail: `${fuel} / ${ENERGIZED_FUEL} fuel` },
        { label: 'Supercharged', achieved: fuel >= SUPERCHARGED_FUEL, detail: `${fuel} / ${SUPERCHARGED_FUEL} fuel` },
        {
          label: 'Traversal',
          achieved: towerPoints >= TRAVERSAL_POINTS,
          detail: `${towerPoints} / ${TRAVERSAL_POINTS} tower points`,
        },
      ];
    },
  };
}
