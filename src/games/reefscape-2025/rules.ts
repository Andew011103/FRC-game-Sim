import type { Phase } from '../../sim/match';
import { OFF_FIELD } from '../../sim/pieces';
import type { SimWorld } from '../../sim/world';
import type { Alliance, Bonus, GameRules, StatusInfo } from '../types';
import type { HumanPlayer } from '../rebuilt-2026/rules';
import { quatFromEuler, v3 } from '../../sim/math';
import {
  BARGE,
  CORAL_STATIONS,
  FACE_ANGLES,
  LEVEL_RUNS,
  PROCESSOR,
  REEF,
  STARTING_LINE,
  STATION,
  end,
  netArea,
  processorAt,
  HALF_WIDTH,
  reefX,
} from './field';

// REEFSCAPE (2025) scoring, as in the game manual:
// - Auto: 15 seconds. Leaving the starting line is 3 points a robot.
// - Coral on the reef: L1 (the trough) 3 in auto, 2 in teleop; L2 4 / 3;
//   L3 6 / 4; L4 7 / 5. A coral counts while it rests on a branch or in the trough.
// - Algae: 6 in the processor, 4 in the net.
// - End game: parked in the barge zone 2, a shallow cage 6, a deep cage 12.
// - Bonuses: Auto (every robot left and a coral was scored in auto), Coral
//   (5 coral on each level) and Barge (14 points in the end game).

export const PHASES: Phase[] = [
  { id: 'auto', label: 'Auto', duration: 15, pauseAfter: 3 },
  { id: 'teleop', label: 'Teleop', duration: 115 },
  { id: 'endgame', label: 'End game', duration: 20 },
  { id: 'assessment', label: 'Counting', duration: 2, extra: true },
];

const CORAL_POINTS: Record<number, { auto: number; teleop: number }> = {
  1: { auto: 3, teleop: 2 },
  2: { auto: 4, teleop: 3 },
  3: { auto: 6, teleop: 4 },
  4: { auto: 7, teleop: 5 },
};
const LEAVE_POINTS = 3;
const PROCESSOR_POINTS = 6;
const NET_POINTS = 4;
const PARK_POINTS = 2;
const SHALLOW_POINTS = 6;
const DEEP_POINTS = 12;
const CORAL_RP_PER_LEVEL = 5;
const BARGE_RP_POINTS = 14;
/** A coral this close to a branch's pipe, and nearly still, is on it. */
const ON_BRANCH = 0.05;
const STILL = 0.4;
/** A human player drops a coral down the chute for a robot waiting at a coral station this often. */
const FEED_SECONDS = 1.0;
/** How far out from a coral station's face a robot can wait and still be fed: coral is thrown out of the chute and lands a way out. */
const FEED_REACH = 2.0;
/** How a coral leaves the chute: thrown out into the field, angled downward. */
const CHUTE_SPEED = { out: 2.2, down: 1.2 };
const ALLIANCES: Alliance[] = ['blue', 'red'];
const other = (alliance: Alliance): Alliance => (alliance === 'blue' ? 'red' : 'blue');
/** How a human player's throw leaves their hands, and how far off a bad throw is, as in REBUILT. */
const THROW = { height: 1.5, pitch: (62 * Math.PI) / 180, missAim: [0.07, 0.16], missSpeed: [0.06, 0.14] };
/** Where in its net a human player aims: the middle, a little above the bottom. */
const NET_AIM_HEIGHT = BARGE.netTop + 0.05;

/** Where a coral is scored: the reef's alliance, the level, and for L2 to L4 the branch (face and side). */
interface Placement {
  alliance: Alliance;
  level: number;
  branch: string | null;
  auto: boolean;
}

export function createReefscapeRules(setup: { humanPlayer: HumanPlayer }): GameRules {
  /** Algae lying in each net right now, by piece: it counts as long as it stays. */
  const inNets = new Map<number, Alliance>();
  /** Algae each human player has from the other alliance's processor, and the time until their next throw. */
  const humans: Record<Alliance, { algae: number[]; wait: number }> = { blue: { algae: [], wait: 0 }, red: { algae: [], wait: 0 } };
  /** Every coral counted right now, by piece. */
  const placed = new Map<number, Placement>();
  /** Seconds until each coral station can feed again. */
  const feedWait = CORAL_STATIONS.map(() => 0);
  /** Robots that had left their starting line when auto ended. */
  const left = new Set<number>();

  const coralValue = (placement: Placement) => CORAL_POINTS[placement.level][placement.auto ? 'auto' : 'teleop'];
  const category = (placement: Placement) => (placement.auto ? 'Auto coral' : 'Teleop coral');

  /** Where a loose coral is resting on a reef, if anywhere. */
  const coralPlacement = (sim: SimWorld, piece: number, auto: boolean, taken: Set<string>): Placement | null => {
    const body = sim.pieces.bodies[piece];
    const speed = body.linvel();
    if (Math.hypot(speed.x, speed.y, speed.z) > STILL) return null;
    const at = sim.pieces.position(piece);
    for (const alliance of ALLIANCES) {
      const cx = reefX(alliance);
      const dx = at.x - cx;
      const dz = at.z;
      const reach = Math.hypot(dx, dz);
      if (reach > REEF.troughApothem + 0.2) continue;
      // The trough: lying in it, between the core and the lip.
      if (at.y > REEF.troughHeight && at.y < REEF.troughHeight + 0.16 && reach > REEF.coreApothem && reach < REEF.troughApothem + 0.02) {
        return { alliance, level: 1, branch: null, auto };
      }
      // A branch: its centre on the run of pipe for a level.
      for (let face = 0; face < FACE_ANGLES.length; face++) {
        const angle = FACE_ANGLES[face];
        const out = { x: Math.cos(angle), z: Math.sin(angle) };
        const right = { x: Math.sin(angle), z: -Math.cos(angle) };
        const along = dx * out.x + dz * out.z;
        const across = dx * right.x + dz * right.z;
        for (const side of [-1, 1] as const) {
          if (Math.abs(across - side * REEF.branchOffset) > ON_BRANCH) continue;
          for (const level of [2, 3, 4] as const) {
            const [[r0, h0], [r1, h1]] = LEVEL_RUNS[level];
            // Distance from the coral's centre to the run, in the face's plane.
            const run = { r: r1 - r0, h: h1 - h0 };
            const lengthSq = run.r * run.r + run.h * run.h;
            const t = Math.min(1.4, Math.max(0, ((along - r0) * run.r + (at.y - h0) * run.h) / lengthSq));
            const gap = Math.hypot(along - (r0 + run.r * t), at.y - (h0 + run.h * t));
            const key = `${alliance} ${face} ${side} ${level}`;
            if (gap <= ON_BRANCH && !taken.has(key)) return { alliance, level, branch: key, auto };
          }
        }
      }
    }
    return null;
  };

  const scoreCoral = (sim: SimWorld): void => {
    const match = sim.match!;
    const auto = match.phase.id === 'auto';
    const { pieces } = sim;
    const taken = new Set<string>();
    for (const placement of placed.values()) if (placement.branch) taken.add(placement.branch);
    for (let i = 0; i < pieces.count; i++) {
      if (pieces.shapes[i] !== 'tube') continue;
      const before = placed.get(i);
      if (pieces.heldBy[i] !== -1) {
        if (before) unplace(sim, i, before);
        continue;
      }
      // A coral that stays where it was keeps its place, and when it was scored.
      if (before) {
        if (before.branch) taken.delete(before.branch);
        const still = coralPlacement(sim, i, before.auto, taken);
        if (still && still.level === before.level && still.alliance === before.alliance) {
          if (still.branch) taken.add(still.branch);
          continue;
        }
        unplace(sim, i, before);
      }
      const now = coralPlacement(sim, i, auto, taken);
      if (!now) continue;
      placed.set(i, now);
      if (now.branch) taken.add(now.branch);
      match.addPoints(now.alliance, category(now), coralValue(now));
      match.count(now.alliance, `coralL${now.level}`);
    }
  };

  const unplace = (sim: SimWorld, piece: number, placement: Placement): void => {
    placed.delete(piece);
    sim.match!.addPoints(placement.alliance, category(placement), -coralValue(placement));
    sim.match!.count(placement.alliance, `coralL${placement.level}`, -1);
  };

  /** Which alliance's net a piece is lying in, if any. */
  const netHolding = (sim: SimWorld, piece: number): Alliance | null => {
    const at = sim.pieces.position(piece);
    for (const alliance of ALLIANCES) {
      const net = netArea(alliance);
      if (at.y > net.bottom && at.y < BARGE.netTop + 0.3 && at.x >= net.minX && at.x <= net.maxX && at.z >= net.minZ && at.z <= net.maxZ) {
        return alliance;
      }
    }
    return null;
  };

  /**
   * Algae in a net counts for as long as it lies there; algae pushed into a
   * processor scores and goes to that alliance's human player to throw.
   */
  const scoreAlgae = (sim: SimWorld): void => {
    const match = sim.match!;
    const { pieces } = sim;
    for (let i = 0; i < pieces.count; i++) {
      if (pieces.shapes[i] !== 'ball') continue;
      const before = inNets.get(i);
      const now = pieces.heldBy[i] === -1 ? netHolding(sim, i) : null;
      if (before !== now) {
        if (before) {
          inNets.delete(i);
          match.addPoints(before, 'Net', -NET_POINTS);
          match.count(before, 'netAlgae', -1);
        }
        if (now) {
          inNets.set(i, now);
          match.addPoints(now, 'Net', NET_POINTS);
          match.count(now, 'netAlgae');
        }
      }
      if (pieces.heldBy[i] !== -1 || now) continue;
      const at = pieces.position(i);
      for (const alliance of ALLIANCES) {
        const door = processorAt(alliance);
        const inProcessor =
          Math.abs(at.x - door.x) <= PROCESSOR.halfWidth &&
          Math.abs(at.z) > Math.abs(door.z) - 0.3 &&
          Math.sign(at.z) === Math.sign(door.z) &&
          at.y < PROCESSOR.height;
        if (!inProcessor) continue;
        match.addPoints(alliance, 'Processor', PROCESSOR_POINTS);
        match.count(alliance, 'processorAlgae');
        pieces.hold(i, OFF_FIELD);
        // Out the back of the processor, to the other alliance's human player.
        humans[other(alliance)].algae.push(i);
        break;
      }
    }
  };

  /**
   * Each human player throws the algae they have at their net, standing
   * outside the wall by the other alliance's processor, on their net's side:
   * a good throw drops into the net, a bad one is off to one side and too long
   * or short, and may bounce off the barge.
   */
  const throwAlgae = (sim: SimWorld): void => {
    const skill = setup.humanPlayer;
    const playing = !sim.match || (!sim.match.finished && !sim.match.phase.extra);
    for (const alliance of ALLIANCES) {
      const human = humans[alliance];
      human.wait = Math.max(0, human.wait - 1 / 60);
      if (!playing || skill.perSecond <= 0 || human.wait > 0 || human.algae.length === 0) continue;
      const door = processorAt(other(alliance));
      // Standing just outside the wall, by the processor.
      const from = v3(door.x, THROW.height, Math.sign(door.z) * (HALF_WIDTH + 0.3));
      const net = netArea(alliance);
      const good = sim.random() < skill.accuracy;
      const miss = ([least, most]: number[]): number =>
        good ? 0 : (sim.random() < 0.5 ? -1 : 1) * (least + sim.random() * (most - least));
      const dx = 0 - from.x;
      const dz = (net.minZ + net.maxZ) / 2 - from.z;
      const distance = Math.hypot(dx, dz);
      const rise = NET_AIM_HEIGHT - from.y;
      const speed =
        Math.sqrt((9.81 * distance ** 2) / (2 * Math.cos(THROW.pitch) ** 2 * (distance * Math.tan(THROW.pitch) - rise))) *
        (1 + miss(THROW.missSpeed));
      const bearing = Math.atan2(dz, dx) + miss(THROW.missAim);
      const flat = speed * Math.cos(THROW.pitch);
      sim.pieces.release(
        human.algae.shift()!,
        from,
        v3(Math.cos(bearing) * flat, speed * Math.sin(THROW.pitch), Math.sin(bearing) * flat),
      );
      human.wait = 1 / skill.perSecond;
    }
  };

  /**
   * A human player drops a coral down the chute for a robot waiting at their
   * coral station with its intake running: it is thrown out and down in front
   * of the face, lying along it, in line with the robot. A robot whose intake is
   * up high catches it on the way down; one that takes coral off the floor
   * waits a little way out for it to land.
   */
  const feedCoral = (sim: SimWorld): void => {
    const { pieces } = sim;
    CORAL_STATIONS.forEach((station, s) => {
      feedWait[s] = Math.max(0, feedWait[s] - 1 / 60);
      if (feedWait[s] > 0) return;
      const across = { x: -station.facing.z, z: station.facing.x };
      /** How far along the face, and out from it, a point is. */
      const onFace = (at: { x: number; z: number }) => {
        const dx = at.x - station.x;
        const dz = at.z - station.z;
        return { along: dx * across.x + dz * across.z, out: dx * station.facing.x + dz * station.facing.z };
      };
      const robot = sim.robots.find((candidate) => {
        if (candidate.alliance !== station.alliance) return false;
        const { along, out } = onFace(candidate.position());
        if (out < 0 || out > FEED_REACH || Math.abs(along) > STATION.length / 2 + 0.3) return false;
        return candidate.subsystems.some((subsystem) => subsystem.wantsPiece?.('tube'));
      });
      if (!robot) return;
      const piece = pieces.heldBy.findIndex((holder, i) => holder === OFF_FIELD && pieces.shapes[i] === 'tube' && !placed.has(i));
      if (piece < 0) return;
      const room = STATION.length / 2 - 0.25;
      const along = Math.max(-room, Math.min(room, onFace(robot.position()).along));
      const at = v3(
        station.x + across.x * along + station.facing.x * STATION.chuteOut,
        STATION.chuteHeight,
        station.z + across.z * along + station.facing.z * STATION.chuteOut,
      );
      const velocity = v3(station.facing.x * CHUTE_SPEED.out, -CHUTE_SPEED.down, station.facing.z * CHUTE_SPEED.out);
      // Lying along the face, as it rolls down the chute.
      pieces.release(piece, at, velocity, quatFromEuler(0, -Math.atan2(across.z, across.x), 0));
      feedWait[s] = FEED_SECONDS;
    });
  };

  /** Points for the end game: a robot on a cage, or else parked in its barge zone. */
  const endGame = (sim: SimWorld): void => {
    const match = sim.match!;
    for (const robot of sim.robots) {
      const level = robot.climbLevel();
      const at = robot.position();
      const e = end(robot.alliance);
      const parked = e * at.x > 0 && e * at.x < STARTING_LINE && Math.abs(at.z) < BARGE.netOuter;
      const points = level >= 3 ? DEEP_POINTS : level >= 2 ? SHALLOW_POINTS : parked ? PARK_POINTS : 0;
      if (points === 0) continue;
      match.addPoints(robot.alliance, 'Barge', points);
      match.addSolo(robot.index, points);
    }
  };

  return {
    phases: PHASES,

    step(sim) {
      scoreCoral(sim);
      scoreAlgae(sim);
      throwAlgae(sim);
      feedCoral(sim);
    },

    phaseEnded(sim, phase) {
      const match = sim.match!;
      if (phase.id === 'auto') {
        // Leaving: the robot is wholly past its starting line, toward its reef.
        for (const robot of sim.robots) {
          const e = end(robot.alliance);
          if (-e * robot.position().x < STARTING_LINE + robot.half.x) continue;
          left.add(robot.index);
          match.addPoints(robot.alliance, 'Leave', LEAVE_POINTS);
          match.addSolo(robot.index, LEAVE_POINTS);
        }
      }
      if (phase.id === 'endgame') endGame(sim);
    },

    status(sim, alliance): StatusInfo {
      const match = sim.match;
      const levels = [1, 2, 3, 4].map((level) => match?.counted(alliance, `coralL${level}`) ?? 0);
      return {
        goalActive: true,
        label: `Coral ${levels.map((n, i) => `L${i + 1}:${n}`).join(' ')}`,
        light: 'on',
        // Toward the Coral bonus: the level with the fewest coral.
        progress: { value: Math.min(...levels), goal: CORAL_RP_PER_LEVEL },
      };
    },

    driving(sim) {
      return !sim.match?.phase.extra;
    },

    bonuses(sim, alliance): Bonus[] {
      const match = sim.match!;
      const robots = sim.robots.filter((robot) => robot.alliance === alliance);
      const autoCoral = match.points[alliance]['Auto coral'] ?? 0;
      const levels = [1, 2, 3, 4].map((level) => match.counted(alliance, `coralL${level}`));
      const barge = match.points[alliance]['Barge'] ?? 0;
      return [
        {
          label: 'Auto',
          achieved: robots.length > 0 && robots.every((robot) => left.has(robot.index)) && autoCoral > 0,
          detail: `${robots.filter((robot) => left.has(robot.index)).length} / ${robots.length} left, ${autoCoral > 0 ? 'coral' : 'no coral'} in auto`,
        },
        {
          label: 'Coral',
          achieved: levels.every((n) => n >= CORAL_RP_PER_LEVEL),
          detail: levels.map((n, i) => `L${i + 1} ${n}`).join(', '),
        },
        { label: 'Barge', achieved: barge >= BARGE_RP_POINTS, detail: `${barge} / ${BARGE_RP_POINTS} barge points` },
      ];
    },
  };
}
