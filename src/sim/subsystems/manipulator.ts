import { ALGAE, BARGE, BRANCH_TIPS, CORAL, POST_REACH, REEF, branchRuns, netArea } from '../../games/reefscape-2025/field';
import type { PieceShape } from '../../games/types';
import { outlineOf } from '../../robots/chassis';
import type { SubsystemDef } from '../../robots/types';
import RAPIER, { type Collider } from '@dimforge/rapier3d-compat';
import { add, clamp, conjugate, dot, length, normalize, quatBetween, quatMul, rotate, scale, sub, v3, type Quat, type Vec3 } from '../math';
import type { PieceSet } from '../pieces';
import {
  numberOr,
  resolveSettings,
  SHAPE_SECTION,
  inSection,
  shapeFields,
  shapePart,
  turnQuat,
  type TableColumn,
  type FieldSpec,
  type PartView,
  type PathPoint,
  type Shape,
  type Subsystem,
  type SubsystemContext,
  type SubsystemEnv,
  type SubsystemSpec,
  type Turn,
} from './types';

/** An elevator: a box standing on the robot, in metres, that stretches up as the end effector rises. */
interface Elevator {
  forward: number;
  right: number;
  bottom: number;
  length: number;
  width: number;
  height: number;
}

/** How the end effector is moved at a level, in metres, from where the elevator lifts it, and turned further, in degrees. */
interface EffectorLevel {
  forward: number;
  right: number;
  height: number;
  yaw: number;
  pitch: number;
  roll: number;
}

/** How much longer, wider and taller a telescoping end effector is at a level than lowered, in metres. */
interface EffectorSize {
  length: number;
  width: number;
  height: number;
}

/** How far a coral is moved at a level from where it is placed by default, in metres. */
interface CoralLevel {
  forward: number;
  right: number;
  height: number;
}

/** How far algae is moved, lowered or at a level, from where the end effector would grab and hold it, in metres. */
type AlgaeLevel = CoralLevel;

/** The box settings (x, z, bottom, sizes, color) and turn are the end effector's, lowered. */
export interface ManipulatorSettings extends Shape, Turn {
  /** The elevators the end effector rides up, such as one each side of a ladder elevator, all one color. */
  elevators: Elevator[];
  elevatorColor: string;
  /**
   * For L1 to L4, placing toward the back and toward the front: how the end
   * effector moves and turns on its way up to that level. Then, at L4 holding
   * only algae, scoring it in the net out the back and out the front: how it
   * moves and turns instead.
   */
  effectorLevelsBack: EffectorLevel[];
  effectorLevelsFront: EffectorLevel[];
  /** Whether the end effector changes size at each level, as one that telescopes out does. */
  telescoping: boolean;
  /** For a telescoping end effector, the same rows as its moves: how much longer, wider and taller it is than lowered. */
  effectorSizesBack: EffectorSize[];
  effectorSizesFront: EffectorSize[];
  /** For L1 to L4, placing toward the back and toward the front: where the coral is held, moved from where it is placed by default. */
  coralLevelsBack: CoralLevel[];
  coralLevelsFront: CoralLevel[];
  /** At L1, how much further the coral is turned about the up axis, and tilted, than the coral path leaves it, in degrees. */
  l1Turn: number;
  l1Tilt: number;
  levelL1: boolean;
  levelL2: boolean;
  levelL3: boolean;
  levelL4: boolean;
  /** For L1 to L4: which way the coral is placed, toward the robot's back, its front, or whichever of the two faces the reef. */
  sideL1: SideSetting;
  sideL2: SideSetting;
  sideL3: SideSetting;
  sideL4: SideSetting;
  /** Seconds to swap sides at a level: coral to the side facing the reef, algae to the side facing the barge, or the end effector to scoring algae. */
  flipTime: number;
  /** Seconds to lift from stowed to the top level. */
  liftTime: number;
  /** Seconds from a piece reaching the end effector to its being held, ready to place. */
  processTime: number;
  coral: boolean;
  /**
   * The points a coral passes on its way from an intake to the end effector,
   * and how it is turned at each, and how fast it moves along them, in m/s.
   * The last point's turn is the way the end effector holds it, and places it in L1.
   */
  coralPath: PathPoint[];
  indexSpeed: number;
  algae: boolean;
  /** How many game pieces it holds at once, coral and algae together. */
  maxPieces: number;
  /** Lifts algae over the net and lets it drop in, or shoots it in from a distance. */
  algaeEffector: 'place' | 'shoot';
  /** For a shooter: its launch angle in degrees, top speed in m/s, how far off a shot can go in degrees, and how much it allows for the robot's own motion, in %. */
  algaePitch: number;
  algaeSpeed: number;
  algaeSpread: number;
  algaeMoveAccuracy: number;
  /** How far from the net, in metres, a shooter shoots algae into it; further off, it holds on until it is in range. */
  algaeRange: number;
  /** Where the end effector grabs algae: in front of the robot only, behind it only, or in front and behind. */
  algaeGrab: ScoringSide | 'both';
  /** Which way it lets algae go: out the front, out the back, or out either. */
  algaeRelease: ScoringSide | 'both';
  /** Lowered and at L1 to L4, in front and behind: where algae is grabbed, held and let go, moved from where it would be. */
  algaeLevelsFront: AlgaeLevel[];
  algaeLevelsBack: AlgaeLevel[];
}

/**
 * How far from a reef's trough a robot lined up on a branch stops: the gap
 * between its bumpers and the trough. The robot's alignment and the coral's
 * release points both use it, so a lined-up robot lets go exactly on the branch.
 */
export const REEF_GAP = 0.02;
/**
 * How far from a reef's centre a coral is set down in L1: midway across the
 * trough's floor, between the core and the inside of the lip round its outer
 * edge (3 cm thick), so it lands in the trough and not balanced on the lip.
 */
const TROUGH_MIDDLE = (REEF.coreApothem + REEF.troughApothem - 0.03) / 2;
/** How far a coral set down in L1 stays clear of a branch's post. */
const POST_CLEARANCE = 0.02;
/** How far onto a branch's tip a coral is already pushed when let go, so it slides on. */
const ONTO_BRANCH = 0.04;
/** How far beyond its pickup point the end effector reaches for algae. */
const REACH = 0.1;
/** The weight that rises with the elevator: its carriage, end effector and moving stages, in kilograms. */
const MOVING_MASS = 7;
const GRAVITY = 9.81;
const DEG = Math.PI / 180;
/** Where a held algae sits: this far ahead of the end effector's working point, and this far above it. */
const ALGAE_AHEAD = 0.05;
const ALGAE_ABOVE = 0.12;
/** How far ahead of the end effector algae is let go when it is pushed out or shot, clear of the robot. */
const ALGAE_OUT = 0.25;
/** How far above the net's rim a placing end effector carries the bottom of its algae. */
const NET_CLEARANCE = 0.06;
/** Where a shot aims: over the middle of the net, just above its rim. */
const NET_AIM_HEIGHT = BARGE.netTop + 0.05;
/** A shooter shoots at the net only when the robot faces the barge within this angle; otherwise it pushes the algae out, as into a processor. */
const FACING_BARGE = 60 * DEG;
/**
 * A coral let go this nearly lined up with a branch's tip goes on along the
 * pipe: its end within this far of the tip across the pipe, and its length
 * within this angle of the pipe's. The hollow coral is that much wider than the pipe.
 */
const SEAT_REACH = 0.035;
const SEAT_ANGLE = 20 * DEG;
/** How far down the pipe from a branch's tip the middle of a coral going on starts, so its weight is on the pipe and it slides down. */
const SEAT_DEPTH = 0.04;
/** A coral that cannot go on a branch, as something is in the way, is let go this far clear of it. */
const BUMP_CLEARANCE = 0.02;
/** In the builder, each coral path point is shown as a short rod this long and this thick, lying the way the coral is turned there. */
const MARKER_LENGTH = 0.12;
const MARKER_WIDTH = 0.025;
/** In the builder, a coral runs along the path over and over, resting this long at the end each time. */
const DEMO_PAUSE = 0.5;
/** A coral lying across the robot, side to side: the way it lies when a path says nothing else. */
const ACROSS_AXIS = v3(0, 0, 1);

/**
 * How fast a piece launched at `pitch` must go to pass through a point
 * `distance` away and `rise` higher, up to `top`. A point it cannot reach at
 * that angle is shot at the top speed, and falls short.
 */
function launchSpeed(distance: number, rise: number, pitch: number, top: number): number {
  const denominator = 2 * Math.cos(pitch) ** 2 * (distance * Math.tan(pitch) - rise);
  if (denominator <= 0 || distance <= 0) return top;
  return Math.min(top, Math.sqrt((GRAVITY * distance ** 2) / denominator));
}

/**
 * The line a coral's length runs along at a path point, in the robot's own
 * space: turned from lying across the robot (0°) toward pointing front to back
 * (90°), then tilted so one end is raised.
 */
function pathAxis(point: PathPoint): Vec3 {
  const turn = point.yaw * DEG;
  const tilt = point.pitch * DEG;
  return v3(Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt));
}

/** The line a coral held in the end effector runs along: as at the coral path's last point, or else across the robot. */
function heldAxisOf(s: ManipulatorSettings): Vec3 {
  const last = s.coralPath[s.coralPath.length - 1];
  return last ? pathAxis(last) : ACROSS_AXIS;
}

/** A line a coral lies along, turned further about the up axis and tilted further, in degrees, as path points turn and tilt it. */
function turnedAxis(axis: Vec3, turn: number, tilt: number): Vec3 {
  if (turn === 0 && tilt === 0) return axis;
  const turned = Math.atan2(axis.x, axis.z) / DEG + turn;
  const tilted = clamp(Math.asin(clamp(axis.y, -1, 1)) / DEG + tilt, -90, 90);
  return pathAxis({ forward: 0, right: 0, height: 0, yaw: turned, pitch: tilted });
}

/**
 * Where the lowered end effector holds a coral, in the robot's own space with
 * heights `rest` below their height off the carpet: just over the top of it
 * at its front, as the end effector is turned, lying the way the coral path leaves it.
 */
function holdPointOf(s: ManipulatorSettings, rest: number): Vec3 {
  const axis = heldAxisOf(s);
  const center = v3(s.x, s.bottom + s.sizeY / 2 - rest, s.z);
  const corner = add(center, rotate(turnQuat(s), v3(s.sizeX / 2, s.sizeY / 2, 0)));
  return v3(corner.x - reachAlong(axis.x), corner.y + reachAlong(axis.y), corner.z);
}

/**
 * How long a coral takes to come in with the elevator down: from `mouth`
 * (an intake's middle, its height off the carpet), along the coral path to
 * the end effector at the indexing speed, then secured there.
 */
export function coralIndexTime(s: ManipulatorSettings, mouth: Vec3 | null): number {
  const points = [...(mouth ? [mouth] : []), ...s.coralPath.map((point) => v3(point.forward, point.height, point.right)), holdPointOf(s, 0)];
  return runLength(points) / Math.max(0.05, s.indexSpeed) + s.processTime;
}

/** Part of the way from one line a coral lies along to another; a coral looks the same end to end, so the shorter way round. */
function blendAxis(a: Vec3, b: Vec3, t: number): Vec3 {
  const toward = dot(a, b) < 0 ? scale(b, -1) : b;
  return normalize(add(scale(a, 1 - t), scale(toward, t)), a);
}

/** How a drawn part that stands along its own y axis is turned so that axis runs along `axis`. */
function standAlong(axis: Vec3): { yaw: number; pitch: number; roll: number } {
  return { yaw: Math.atan2(axis.z, -axis.x), pitch: Math.acos(clamp(axis.y, -1, 1)), roll: 0 };
}

/** How far a coral lying along `axis` reaches from its middle in a direction, given as how far its length lines up with it (-1 to 1). */
const reachAlong = (lined: number): number => Math.abs(lined) * (CORAL.length / 2) + Math.sqrt(Math.max(0, 1 - lined ** 2)) * CORAL.radius;

/** Whether a point, in the field's space, is in either alliance's net. */
function inNet(at: Vec3): boolean {
  return (['blue', 'red'] as const).some((alliance) => {
    const net = netArea(alliance);
    return at.y > net.bottom && at.x >= net.minX && at.x <= net.maxX && at.z >= net.minZ && at.z <= net.maxZ;
  });
}

/** How long a run of points is, end to end. */
function runLength(points: Vec3[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += length(sub(points[i], points[i - 1]));
  return total;
}

/** A coral a distance along a run of points: where it is, and the line its length runs along, turning steadily from one point's to the next. */
function alongRun(points: Vec3[], axes: Vec3[], distance: number): { at: Vec3; axis: Vec3 } {
  let left = Math.max(0, distance);
  for (let i = 1; i < points.length; i++) {
    const step = length(sub(points[i], points[i - 1]));
    if (left <= step && step > 0) {
      const t = left / step;
      return { at: add(points[i - 1], scale(sub(points[i], points[i - 1]), t)), axis: blendAxis(axes[i - 1], axes[i], t) };
    }
    left -= step;
  }
  return { at: points[points.length - 1], axis: axes[axes.length - 1] };
}

/**
 * Whether anything loose is where a coral going onto a branch would be: a
 * coral already on that branch, or algae resting on it. If so, how far out
 * past the branch's tip it reaches along the branch (0 for algae, which rests
 * behind the tip); otherwise null.
 */
function inTheWay(pieces: PieceSet, self: number, tip: Vec3, down: Vec3): number | null {
  const center = add(tip, scale(down, SEAT_DEPTH));
  let reach: number | null = null;
  for (let i = 0; i < pieces.count; i++) {
    if (i === self || pieces.heldBy[i] !== -1) continue;
    const at = pieces.position(i);
    const rel = sub(at, center);
    const along = clamp(dot(rel, down), -CORAL.length / 2, CORAL.length / 2);
    const gap = length(sub(rel, scale(down, along)));
    const tube = pieces.shapes[i] === 'tube';
    if (gap >= (tube ? 2 * CORAL.radius : pieces.radii[i] + CORAL.radius)) continue;
    const out = tube ? CORAL.length / 2 - dot(sub(at, tip), down) : 0;
    reach = Math.max(reach ?? 0, out);
  }
  return reach;
}

/**
 * Where a coral let go at `at`, turned `turn`, goes onto a branch: when it is
 * nearly lined up with one's tip at its level and nothing is in the way, it
 * goes on lined up exactly with the pipe, a little way past the tip, and
 * slides down the branch at the branch's own angle. When something is in the
 * way, it is let go just clear of it, and bumps off. Otherwise it is let go
 * where it is.
 */
function seatOnBranch(pieces: PieceSet, self: number, level: 2 | 3 | 4, at: Vec3, turn: Quat): { at: Vec3; turn: Quat } {
  // A held coral's length runs along its x axis, from its end toward the reef outward.
  const axis = rotate(turn, v3(1, 0, 0));
  const end = sub(at, scale(axis, CORAL.length / 2));
  for (const { tip, down } of branchRuns(level)) {
    if (-dot(axis, down) < Math.cos(SEAT_ANGLE)) continue;
    const rel = sub(end, tip);
    const onto = dot(rel, down);
    if (onto < -0.06 || onto > 0.12 || length(sub(rel, scale(down, onto))) > SEAT_REACH) continue;
    // Something in the way: let go just clear of it and of the tip, it has nothing to go onto, and falls.
    const reach = inTheWay(pieces, self, tip, down);
    if (reach !== null) return { at: sub(at, scale(down, onto + Math.max(0, reach) + BUMP_CLEARANCE)), turn };
    return { at: add(tip, scale(down, SEAT_DEPTH)), turn: quatMul(quatBetween(axis, scale(down, -1)), turn) };
  }
  return { at, turn };
}

type Level = 0 | 1 | 2 | 3 | 4;

/** Which way the coral is placed at a level: toward the robot's back or its front. */
export type ScoringSide = 'front' | 'back';
/** A level's setting: always one side, or whichever of the two faces the reef. */
type SideSetting = ScoringSide | 'either';

/**
 * How the end effector is placed relative to where the elevator carries it:
 * moved, in the robot's own space, turned, in degrees, and grown, in metres
 * along its own length (x), height (y) and width (z).
 */
interface EffectorPose {
  offset: Vec3;
  turn: Turn;
  grow: Vec3;
}

/**
 * Where everything the elevator carries was when it last set off for a
 * level, or to swap sides: the elevator's height and the height it is going
 * to, the end effector, and a held coral; and how far along it is, 0 to 1,
 * of a move that takes `duration` seconds.
 */
interface Departure {
  height: number;
  target: number;
  effector: EffectorPose;
  coral: Vec3;
  axis: Vec3;
  /** How algae was moved, in front and behind. */
  algae: Record<ScoringSide, Vec3>;
  /** Held algae crossing to the other side: where it was shown when it set off, in the robot's own space; otherwise null. */
  algaeFrom: Vec3 | null;
  progress: number;
  duration: number;
}

/** Which way a side faces along the robot's length: 1 out the front, -1 out the back. */
const outward = (side: ScoringSide): number => (side === 'front' ? 1 : -1);
const otherSide = (side: ScoringSide): ScoringSide => (side === 'front' ? 'back' : 'front');

/** Whether two end effector poses are the same. */
const samePose = (a: EffectorPose, b: EffectorPose): boolean =>
  length(sub(a.offset, b.offset)) < 1e-6 &&
  length(sub(a.grow, b.grow)) < 1e-6 &&
  a.turn.yaw === b.turn.yaw &&
  a.turn.pitch === b.turn.pitch &&
  a.turn.roll === b.turn.roll;

const NO_CORAL_MOVE: CoralLevel = { forward: 0, right: 0, height: 0 };

/** The pieces a robot holds, by shape. */
type Held = { coral: number | undefined; algae: number | undefined };

/** In the end effector's tables, the row after L4's: how it moves and turns at L4 to score algae in the net. */
const NET_ROW = 4;
/**
 * At a level that places toward whichever side faces the reef, a robot
 * turning about swaps sides only once the other side faces the reef this
 * squarely (1 is straight at it), so it does not swap back and forth side on.
 */
const FACING_MARGIN = 0.25;

/**
 * Where the end effector holds a coral at each level, for a robot lined up
 * on a branch: how far ahead of its bumpers, how high off the carpet, and the
 * line its length runs along, in the robot's own space. In L1 it lies the way
 * the coral path left it (`held`).
 */
function levelPose(level: 1 | 2 | 3 | 4, held: Vec3 = ACROSS_AXIS): { ahead: number; height: number; axis: Vec3 } {
  // From the reef's centre, a lined-up robot's bumpers are here.
  const bumpers = REEF.troughApothem + REEF_GAP;
  if (level === 1) {
    // Set down over the middle of the trough's floor, clear of the core and of the lip, however it is turned.
    return { ahead: bumpers - TROUGH_MIDDLE, height: REEF.troughHeight + 0.05 + reachAlong(held.y), axis: held };
  }
  const tip = BRANCH_TIPS[level];
  // Along the branch's last run, already a little way onto its tip.
  const along = CORAL.length / 2 - ONTO_BRANCH;
  const reach = tip.reach + Math.cos(tip.angle) * along;
  // Its lower end toward the reef: its length runs back and up, as the branch does.
  return { ahead: bumpers - reach, height: tip.height + Math.sin(tip.angle) * along, axis: v3(-Math.cos(tip.angle), Math.sin(tip.angle), 0) };
}

/**
 * An elevator with an end effector, for pick-and-place games: it holds a
 * coral and an algae, and lifts to the levels of the reef. U, I, O and P
 * raise it to L1 to L4 (the same key again lowers it, but not while it holds
 * algae: it lowers by itself once the algae is gone); shoot lets the coral
 * go, or else lets the algae go: dropped into the net from over it, shot in
 * from a distance, or pushed out in front, as into a processor.
 *
 * At each level the end effector can be moved and turned, and the coral
 * moved, from where they would be: everything gets there as the elevator
 * does. The elevator lifts, and a robot lining up on a branch stands, so the
 * coral still reaches its branch.
 *
 * It never picks coral up itself: an intake takes coral in, and the coral
 * travels along the coral path to the end effector, turning as the path
 * says, and waits at the path's end until the elevator is down. Algae it
 * grabs itself.
 */
class Manipulator implements Subsystem {
  readonly type = 'manipulator';
  readonly parts: PartView[];
  private level: Level = 0;
  /** How high the elevator carries the middle of the end effector right now, off the carpet. */
  private height: number;
  private readonly stowHeight: number;
  /** How far the robot's bumpers reach in front of its centre, and behind it. */
  private readonly front: number;
  private readonly back: number;
  /** The side coral is placed toward at the chosen level. */
  private side: ScoringSide = 'back';
  /** How squarely the robot faces the nearest face of its reef: 1 facing it, -1 with its back to it, 0 side on, or with no reef. */
  private facing = 0;
  /** How the lowered end effector is turned. */
  private readonly loweredTurn: Quat;
  /** The lines a coral lies along at each path point, and at the end effector: the last point's, or across the robot. */
  private readonly pathAxes: Vec3[];
  private readonly heldAxis: Vec3;
  /** The line a coral lies along in L1: as held, turned and tilted as set for L1. */
  private readonly troughAxis: Vec3;
  private departure: Departure;
  private intakeHeld = false;
  private wasShooting = false;
  /** A piece being taken in: where it was caught, in the robot's own space, and the seconds until it is held ready. */
  private taking: { piece: number; from: Vec3; left: number } | null = null;
  /** A coral on its way from an intake: the points it passes and how it lies at each, in the robot's own space, and how far along them it has come. */
  private transit: { piece: number; points: Vec3[]; axes: Vec3[]; travelled: number } | null = null;
  /** Shoot was pressed while a piece was still being taken in: it lets go as soon as that is done. */
  private shotAsked = false;
  /** Algae just let go of: it is not grabbed again until it has gone out of reach. */
  private released: number | null = null;
  /** The side held algae is on, in front or behind: a side it can be let go out of. */
  private algaeSide: ScoringSide = 'front';
  /** Whether the end effector is set to score algae in the net: at L4, holding only algae. */
  private net = false;
  /** In the builder: how far along the coral path the coral shown running along it is, and whether it has been stepped yet. */
  private demo = 0;
  private stepped = false;
  private readonly levelKeysDown = [false, false, false, false];
  /** Whether it held algae at the end of the last step, so it lowers once the algae is gone. */
  private hadAlgae = false;
  /** Whether a shooter asked to shoot was facing the barge but out of range, so it shoots once in range while shoot is held. */
  private shotWaiting = false;
  private readonly carriage: PartView;
  private readonly elevatorViews: PartView[];
  private readonly coralView: PartView;
  /** Which of the pieces it holds are drawn: in the builder, either can be hidden. */
  private shownPieces = { coral: true, algae: true };
  private readonly algaeView: PartView;
  /** The end effector and elevators are solid to the field: a raised elevator catches on the barge or the reef. */
  private readonly carriageBody: Collider;
  private readonly elevatorBodies: Collider[];

  constructor(
    private readonly settings: ManipulatorSettings,
    private readonly env: SubsystemEnv,
  ) {
    const { robot } = env;
    const s = settings;
    const outline = outlineOf(robot.def.chassis);
    this.front = outline.front;
    this.back = outline.back;
    this.stowHeight = s.bottom + s.sizeY / 2;
    this.height = this.stowHeight;
    this.loweredTurn = turnQuat(s);
    this.pathAxes = s.coralPath.map(pathAxis);
    this.heldAxis = this.pathAxes[this.pathAxes.length - 1] ?? ACROSS_AXIS;
    this.troughAxis = turnedAxis(this.heldAxis, s.l1Turn, s.l1Tilt);
    this.departure = this.lowered();
    this.algaeSide = this.releaseSides()[0];
    this.carriage = { ...shapePart(s, robot), yaw: s.yaw * DEG, pitch: s.pitch * DEG, roll: s.roll * DEG };
    this.elevatorViews = s.elevators.map((elevator) => ({
      size: [elevator.length, elevator.height, elevator.width],
      color: s.elevatorColor,
      position: v3(elevator.forward, elevator.bottom + elevator.height / 2 - robot.rig.rideHeight, elevator.right),
      yaw: 0,
      pitch: 0,
      visible: true,
    }));
    this.coralView = {
      shape: 'cylinder',
      size: [CORAL.radius * 2, CORAL.length, CORAL.radius * 2],
      color: CORAL.color,
      position: v3(),
      yaw: 0,
      pitch: 0,
      visible: false,
      notMechanism: true,
    };
    const ball = ALGAE.radius * 2;
    this.algaeView = { shape: 'sphere', size: [ball, ball, ball], color: ALGAE.color, position: v3(), yaw: 0, pitch: 0, visible: false, notMechanism: true };
    // In the builder, the coral path's points are marked, lying the way the coral turns at each, so they can be seen while they are set.
    const markers: PartView[] =
      env.showcase && s.coral
        ? this.pathPoints().map((at, i) => ({
            shape: 'cylinder',
            size: [MARKER_WIDTH, MARKER_LENGTH, MARKER_WIDTH],
            color: '#f59e0b',
            position: at,
            ...standAlong(this.pathAxes[i]),
            visible: true,
            notMechanism: true,
          }))
        : [];
    this.parts = [this.carriage, this.coralView, this.algaeView, ...this.elevatorViews, ...markers];
    const solid = (size: [number, number, number], turn: Quat) =>
      env.world.createCollider(
        RAPIER.ColliderDesc.cuboid(size[0] / 2, size[1] / 2, size[2] / 2)
          .setRotation(turn)
          .setDensity(0)
          .setFriction(0.3)
          .setCollisionGroups(robot.fieldOnlyGroups),
        robot.body,
      );
    this.carriageBody = solid(this.carriage.size, this.loweredTurn);
    this.elevatorBodies = this.elevatorViews.map((view) => solid(view.size, { x: 0, y: 0, z: 0, w: 1 }));
    this.place();
  }

  /** How far the raised elevator lifts the robot's centre of mass. */
  comLift(): number {
    const mass = this.env.robot.def.chassis.mass;
    return (MOVING_MASS * (this.height - this.stowHeight)) / Math.max(1, mass);
  }

  private allowed(level: 1 | 2 | 3 | 4): boolean {
    const s = this.settings;
    return [s.levelL1, s.levelL2, s.levelL3, s.levelL4][level - 1];
  }

  /** Everything lowered and at rest. */
  private lowered(): Departure {
    const height = this.stowHeight;
    const algae = { front: this.algaeMove(0, 'front'), back: this.algaeMove(0, 'back') };
    return {
      height,
      target: height,
      effector: this.effectorTarget(0),
      coral: this.holdPoint(),
      axis: this.heldAxis,
      algae,
      algaeFrom: null,
      progress: 1,
      duration: 0,
    };
  }

  /** How fast the elevator moves: from stowed to the top level in its lift time. */
  private liftSpeed(): number {
    return Math.max(0.1, levelPose(4).height - this.stowHeight) / Math.max(0.05, this.settings.liftTime);
  }

  /**
   * Sends the elevator to a level, placing coral toward a side, scoring algae
   * in the net or not, with algae held on a side, everything it carries
   * setting off from wherever it is now. The move takes as long as the
   * longest of: the elevator getting there, swapping sides if it does, and
   * the end effector turning and sliding to how it is at the level.
   */
  private depart(level: Level, side: ScoringSide, net = this.net, algaeSide = this.algaeSide): void {
    const coral = this.coralPose();
    const effector = this.effectorPose();
    const algae = { front: this.algaeOffset('front'), back: this.algaeOffset('back') };
    // Algae crossing to the other side, or still on its way there, sets off from where it is shown.
    const crossing = algaeSide !== this.algaeSide || (this.departure.algaeFrom !== null && this.departure.progress < 1);
    const algaeFrom = crossing ? this.algaeShown() : null;
    const raised = level > 0 && this.level > 0;
    // Swapping coral or algae to the other side takes the swap time, and so does turning to score algae at a level, if the end effector moves for it.
    const turning = raised && net !== this.net && !samePose(this.effectorTarget(this.level), this.effectorTarget(level, side, net, algaeSide));
    const swap = (raised && side !== this.side) || algaeSide !== this.algaeSide || turning ? this.settings.flipTime : 0;
    this.level = level;
    this.side = side;
    this.net = net;
    this.algaeSide = algaeSide;
    const target = this.levelHeight(level, side);
    const travel = Math.abs(target - this.height) / this.liftSpeed();
    // The end effector's own moves take time too, even where the elevator hardly moves: it turns half a turn
    // in the swap time, the furthest it turns any one way, and slides and telescopes as fast as the elevator lifts.
    const to = this.effectorTarget(level);
    const turn = Math.max(...(['yaw', 'pitch', 'roll'] as const).map((axis) => Math.abs(to.turn[axis] - effector.turn[axis])));
    const swing = (turn / 180) * this.settings.flipTime;
    const grown = sub(to.grow, effector.grow);
    const slide = Math.max(length(sub(to.offset, effector.offset)), Math.abs(grown.x), Math.abs(grown.y), Math.abs(grown.z)) / this.liftSpeed();
    const duration = Math.max(travel, swap, swing, slide);
    this.departure = { height: this.height, target, effector, coral: coral.at, axis: coral.axis, algae, algaeFrom, progress: 0, duration };
  }

  private sideSetting(level: 1 | 2 | 3 | 4): SideSetting {
    const s = this.settings;
    return [s.sideL1, s.sideL2, s.sideL3, s.sideL4][level - 1];
  }

  /**
   * The side coral is placed toward at a level: its own, or at a level that
   * places toward whichever side faces the reef, that side (in the builder,
   * the side picked there), unless it holds only algae: then the side the
   * algae is on. Staying at a level, it swaps only once the other side
   * clearly faces the reef.
   */
  private sideFor(level: Level, sim: SubsystemContext['sim']): ScoringSide {
    if (level === 0) return this.side;
    const setting = this.sideSetting(level);
    if (setting !== 'either') return setting;
    if (this.env.showcase) return sim.previewSide;
    // Holding only algae, it points the way the algae is held, not at the reef.
    if (this.holdsOnlyAlgae()) return this.algaeSide;
    if (level === this.level) {
      if (this.side === 'front' && this.facing < -FACING_MARGIN) return 'back';
      if (this.side === 'back' && this.facing > FACING_MARGIN) return 'front';
      return this.side;
    }
    return this.facing > 0 ? 'front' : 'back';
  }

  /** How squarely the robot faces the nearest face of its reef: 1 facing it, -1 with its back to it, 0 side on, or with no reef. */
  private reefFacing({ sim, robot }: SubsystemContext): number {
    const faces = (sim.game.reefFaces ?? []).filter((face) => face.alliance === robot.alliance);
    if (faces.length === 0) return 0;
    const at = robot.position();
    const gap = (face: (typeof faces)[number]) => Math.hypot(face.x - at.x, face.z - at.z);
    const face = faces.reduce((best, other) => (gap(other) < gap(best) ? other : best));
    const forward = rotate(robot.rotation(), v3(1, 0, 0));
    const flat = Math.hypot(forward.x, forward.z) || 1;
    return -(forward.x * face.out.x + forward.z * face.out.z) / flat;
  }

  /** How squarely the robot faces the barge, from wherever it is: 1 facing it, -1 with its back to it, 0 side on. */
  private bargeFacing({ robot }: SubsystemContext): number {
    const at = robot.position();
    // The barge runs along the middle of the field, at x = 0.
    const forward = rotate(robot.rotation(), v3(1, 0, 0));
    const flat = Math.hypot(forward.x, forward.z) || 1;
    return (-Math.sign(at.x) * forward.x) / flat;
  }

  /** Whether it holds algae and no coral. */
  private holdsOnlyAlgae(): boolean {
    const held = this.held();
    return held.algae !== undefined && !this.coralIn(held);
  }

  /** Whether the end effector is set to score algae in the net at a level: at L4 holding algae and no coral (in the builder, when shown scoring algae). */
  private scoresNet(level: Level, sim: SubsystemContext['sim']): boolean {
    if (level !== 4 || !this.settings.algae) return false;
    if (this.env.showcase) return sim.previewLevel > 4;
    return this.holdsOnlyAlgae();
  }

  /**
   * The side held algae is on: as it is, unless it is scoring algae in the net
   * and lets algae go out either side, where it is the side facing the barge
   * (in the builder, the side picked there). It swaps only once the other side
   * clearly faces the barge.
   */
  private algaeSideFor(net: boolean, ctx: SubsystemContext): ScoringSide {
    const both = this.settings.algaeRelease === 'both';
    if (this.env.showcase) return !net ? this.shownAlgaeSide(ctx.sim) : both ? ctx.sim.previewSide : this.releaseSides()[0];
    if (!net || !both) return this.algaeSide;
    const facing = this.bargeFacing(ctx);
    if (this.algaeSide === 'front' && facing < -FACING_MARGIN) return 'back';
    if (this.algaeSide === 'back' && facing > FACING_MARGIN) return 'front';
    return this.algaeSide;
  }

  /** The coral's moves at each level, placing toward a side. */
  private coralMoves(side: ScoringSide): CoralLevel[] {
    return side === 'front' ? this.settings.coralLevelsFront : this.settings.coralLevelsBack;
  }

  /**
   * How high the elevator carries the end effector's middle at a level: so
   * the coral, held where it is set to be at that level, reaches its spot.
   * Scoring algae in the net, a placing end effector's top level carries it
   * up over the net's rim instead, however high the algae is moved there.
   */
  private levelHeight(level: Level, side: ScoringSide = this.side): number {
    if (level === 0) return this.stowHeight;
    if (level === 4 && this.net && this.settings.algaeEffector === 'place') return this.netHeight(this.algaeSide);
    return this.coralHeight(level, side);
  }

  /** How high the elevator carries the end effector's middle placing coral at a level toward a side. */
  private coralHeight(level: 1 | 2 | 3 | 4, side: ScoringSide): number {
    return Math.max(this.stowHeight, levelPose(level, this.troughAxis).height - this.coralMoves(side)[level - 1].height);
  }

  /** How high the elevator carries a placing end effector's middle holding algae just over the net's rim, on a side. */
  private netHeight(algaeSide: ScoringSide): number {
    return Math.max(this.stowHeight, BARGE.netTop + ALGAE.radius + NET_CLEARANCE - ALGAE_ABOVE - this.algaeMove(4, algaeSide).y);
  }

  /**
   * How high off the carpet it can ever reach: the end effector, turned any
   * way, moved up and grown as far as it is, and the elevators, with the
   * elevator at the highest it goes.
   */
  fullHeight(): number {
    const s = this.settings;
    const sides: ScoringSide[] = ['front', 'back'];
    const levels = ([1, 2, 3, 4] as const).filter((level) => this.allowed(level));
    const heights = levels.flatMap((level) => sides.map((side) => this.coralHeight(level, side)));
    if (s.algae && s.algaeEffector === 'place' && this.allowed(4)) heights.push(...sides.map((side) => this.netHeight(side)));
    const top = Math.max(this.stowHeight, ...heights);
    const lift = top - this.stowHeight;
    const moved = Math.max(0, ...[...s.effectorLevelsFront, ...s.effectorLevelsBack].map((move) => move.height));
    const sizes = s.telescoping ? [...s.effectorSizesFront, ...s.effectorSizesBack] : [];
    const reach = Math.max(
      ...[{ length: 0, width: 0, height: 0 }, ...sizes].map((grow) =>
        Math.hypot(Math.max(0.02, s.sizeX + grow.length), Math.max(0.02, s.sizeY + grow.height), Math.max(0.02, s.sizeZ + grow.width)),
      ),
    );
    // With no elevators, the end effector is not lifted: it only moves as set from where it is lowered.
    const effector = (s.elevators.length > 0 ? top : this.stowHeight) + moved + reach / 2;
    // The pieces it holds still go as high as the top level.
    return Math.max(effector, top, ...s.elevators.map((elevator) => elevator.bottom + elevator.height + lift));
  }

  /** The pieces held, by shape, including a coral still on its way in. */
  private held(pieces = this.pieces): Held {
    const { robot } = this.env;
    return {
      coral: robot.held.find((piece) => pieces?.shapes[piece] === 'tube'),
      algae: robot.held.find((piece) => pieces?.shapes[piece] === 'ball'),
    };
  }

  private pieces: PieceSet | null = null;

  /** Whether a held piece is ready to place: not still on its way in. */
  private ready(piece: number | undefined): piece is number {
    return piece !== undefined && this.transit?.piece !== piece && this.taking?.piece !== piece;
  }

  /** The coral path's points, in the robot's own space. */
  private pathPoints(): Vec3[] {
    const rest = this.env.robot.rig.rideHeight;
    return this.settings.coralPath.map((point) => v3(point.forward, point.height - rest, point.right));
  }

  /** How the coral is moved at the chosen level. */
  private coralMove(): CoralLevel {
    return this.level === 0 ? NO_CORAL_MOVE : this.coralMoves(this.side)[this.level - 1];
  }

  /** How far to the robot's right its coral is held at the chosen level, for lining up on a branch. */
  get lateral(): number {
    return this.settings.z + this.coralMove().right;
  }

  /**
   * How much further from the face's middle than its branch a robot lining up
   * at the chosen level sets its coral down: at L1, a coral that would reach
   * in as far as the branch's post, such as one pointing into the reef, goes
   * down just beside the branch, clear of the post, rather than in line with it.
   */
  get branchShift(): number {
    if (this.level !== 1) return 0;
    const axis = this.troughAxis;
    if (TROUGH_MIDDLE - reachAlong(axis.x) > POST_REACH + REEF.pipe / 2 + POST_CLEARANCE) return 0;
    return reachAlong(axis.z) + REEF.pipe / 2 + POST_CLEARANCE;
  }

  /** How much further from the reef than usual a robot lining up on a branch stands, as its coral is held further out toward it at the chosen level. */
  get standoff(): number {
    const forward = this.coralMove().forward;
    return this.side === 'front' ? forward : -forward;
  }

  /**
   * Which side a robot lining up on a branch turns toward the reef: the side
   * its coral is placed toward at the chosen level, or lowered, the side every
   * level it reaches places toward; otherwise null, for whichever needs the
   * smaller turn.
   */
  get alignSide(): ScoringSide | null {
    if (this.level > 0) return this.side;
    const sides = new Set(([1, 2, 3, 4] as const).filter((level) => this.allowed(level)).map((level) => this.sideSetting(level)));
    return sides.size === 1 && !sides.has('either') ? ([...sides][0] as ScoringSide) : null;
  }

  /** A coral and an algae, even when the end effector holds one piece at a time: the coral waits below the elevator. */
  capacity(): number {
    const s = this.settings;
    return (s.coral ? 1 : 0) + (s.algae ? 1 : 0);
  }

  /** Whether a held coral is in the end effector itself: not still on its way along the coral path, nor waiting at its end for room. */
  private coralIn(held: Held): boolean {
    const transit = this.transit;
    if (held.coral === undefined) return false;
    return transit?.piece !== held.coral || transit.travelled > runLength(transit.points) + 1e-6;
  }

  /** Whether the end effector has room for another piece: it holds no more than it is set to at once. */
  private hasRoom(held: Held): boolean {
    return (this.coralIn(held) ? 1 : 0) + (held.algae !== undefined ? 1 : 0) < this.settings.maxPieces;
  }

  /** An intake passes it coral, one at a time, even while the end effector is full: the coral waits below the elevator. Algae it only ever grabs itself. */
  receives(shape: PieceShape, pieces: PieceSet): boolean {
    return shape === 'tube' && this.settings.coral && this.held(pieces).coral === undefined;
  }

  receive(piece: number, from: Vec3, axis: Vec3): void {
    this.transit = { piece, points: [from, ...this.pathPoints()], axes: [axis, ...this.pathAxes], travelled: 0 };
    // Shown at once, where it was caught.
    this.place();
  }

  wantsPiece(shape: PieceShape): boolean {
    if (!this.intakeHeld) return false;
    const held = this.held();
    if (shape === 'ball') return this.settings.algae && held.algae === undefined && this.hasRoom(held);
    // Coral from a coral station comes in through an intake like any other.
    return this.settings.coral && held.coral === undefined && this.env.robot.subsystems.some((subsystem) => subsystem.type === 'intake');
  }

  step(ctx: SubsystemContext): void {
    const { sim, input, dt } = ctx;
    this.pieces = sim.pieces;
    if (this.env.showcase) this.shownPieces = sim.previewPieces;
    this.intakeHeld = input.intake;
    this.facing = this.reefFacing(ctx);

    let level = this.level;
    if (this.env.showcase) {
      // In the builder, the elevator is shown at the level picked there.
      const wanted = Math.round(clamp(sim.previewLevel, 0, 4)) as Level;
      if (wanted === 0 || this.allowed(wanted)) level = wanted;
    } else {
      // A level key lifts to that level; the same key again lowers to stowed, but not while it holds algae:
      // it lowers by itself once the algae is gone.
      const keepUp = this.held().algae !== undefined;
      const keys = [input.level1, input.level2, input.level3, input.level4];
      keys.forEach((down, i) => {
        const key = (i + 1) as 1 | 2 | 3 | 4;
        if (down && !this.levelKeysDown[i] && this.allowed(key)) level = level === key && !keepUp ? 0 : key;
        this.levelKeysDown[i] = down;
      });
    }
    const side = this.sideFor(level, sim);
    const net = this.scoresNet(level, sim);
    const algaeSide = this.algaeSideFor(net, ctx);
    if (level !== this.level || side !== this.side || net !== this.net || algaeSide !== this.algaeSide) {
      this.depart(level, side, net, algaeSide);
      // A robot shown afresh in the builder starts there.
      if (this.env.showcase && !this.stepped) this.departure.progress = 1;
    } else if (Math.abs(this.levelHeight(level, side) - this.departure.target) > 1e-6) {
      // Where it is going has moved: it sets off again from where it is.
      this.depart(level, side);
    }
    this.stepped = true;

    // The elevator, and everything it carries, moves steadily, all arriving together.
    const departure = this.departure;
    if (departure.progress < 1) departure.progress = departure.duration > 0 ? Math.min(1, departure.progress + dt / departure.duration) : 1;
    this.height = departure.height + (departure.target - departure.height) * departure.progress;

    // A piece that has reached the end effector takes a moment to be secured before it can be placed.
    if (this.taking) {
      this.taking.left -= dt;
      if (this.taking.left <= 0 || !ctx.robot.held.includes(this.taking.piece)) this.taking = null;
    }
    if (this.transit) this.bringCoralIn(ctx);
    if (this.env.showcase) this.demo += dt;
    this.forgetReleased(ctx);
    if (input.intake && !this.taking) this.grabAlgae(ctx);
    const shooting = input.shoot;
    // A shooter that was out of range when shoot was pressed tries again while it is held, shooting once in range.
    const waited = this.shotWaiting;
    this.shotWaiting = false;
    if (shooting && (!this.wasShooting || waited)) this.letGo(ctx);
    this.wasShooting = shooting;
    if (this.shotAsked && !this.taking) {
      this.shotAsked = false;
      this.letGo(ctx);
    }
    // Once its algae is gone, let go of anywhere or knocked out, it lowers by itself, unless it still has coral in the
    // end effector to place (a coral waiting below the elevator needs it lowered to come in).
    const held = this.held();
    if (this.hadAlgae && held.algae === undefined && !this.coralIn(held) && this.level !== 0 && !this.env.showcase) {
      this.depart(0, this.side, false, this.algaeSide);
    }
    this.hadAlgae = held.algae !== undefined;
    this.place();
  }

  /** Whether the elevator is all the way down, where a coral coming in can reach the end effector. */
  private stowed(): boolean {
    return this.level === 0 && this.height <= this.stowHeight + 1e-6;
  }

  /**
   * The way a coral coming in goes: from where it was caught, through the
   * path's points, and on to the end effector once the elevator is down and
   * the end effector has room for it. Until then it waits at the path's end.
   */
  private route(): { points: Vec3[]; axes: Vec3[] } {
    const points = this.transit?.points ?? [];
    const axes = this.transit?.axes ?? [];
    return this.letsCoralIn() ? { points: [...points, this.holdPoint()], axes: [...axes, this.heldAxis] } : { points, axes };
  }

  /** Whether a coral coming in can go on into the end effector: the elevator is down, and there is room for it, or it is already on its way in. */
  private letsCoralIn(): boolean {
    const held = this.held();
    return this.stowed() && (this.coralIn(held) || this.hasRoom(held));
  }

  /** Moves a coral coming in along its path at the indexing speed; at the end effector, it is secured. */
  private bringCoralIn({ robot, dt }: SubsystemContext): void {
    const transit = this.transit!;
    if (!robot.held.includes(transit.piece)) {
      this.transit = null;
      return;
    }
    const total = runLength(this.route().points);
    transit.travelled = Math.min(total, transit.travelled + Math.max(0.05, this.settings.indexSpeed) * dt);
    if (!this.letsCoralIn() || transit.travelled < total - 1e-6) return;
    this.transit = null;
    if (this.settings.processTime > 0) this.taking = { piece: transit.piece, from: this.holdPoint(), left: this.settings.processTime };
  }

  /**
   * How far the elevator has come, 0 to 1, from where it set off to the
   * height of the level it is going to. Everything it carries is that far
   * along too, so it all arrives together.
   */
  private arrived(): number {
    return this.departure.progress;
  }

  /**
   * How the end effector is placed at a level, placing coral toward a side, or
   * scoring algae in the net out the side it is held on: lowered, it is just
   * as the box settings have it.
   */
  private effectorTarget(level: Level, side = this.side, net = this.net, algaeSide = this.algaeSide): EffectorPose {
    const s = this.settings;
    if (level === 0) return { offset: v3(), turn: { yaw: s.yaw, pitch: s.pitch, roll: s.roll }, grow: v3() };
    // Scoring algae, the net's row of the table for the side the algae goes out of.
    const front = (net ? algaeSide : side) === 'front';
    const row = net ? NET_ROW : level - 1;
    const move = (front ? s.effectorLevelsFront : s.effectorLevelsBack)[row];
    const size = s.telescoping ? (front ? s.effectorSizesFront : s.effectorSizesBack)[row] : undefined;
    return {
      offset: v3(move.forward, move.height, move.right),
      turn: { yaw: s.yaw + move.yaw, pitch: s.pitch + move.pitch, roll: s.roll + move.roll },
      grow: size ? v3(size.length, size.height, size.width) : v3(),
    };
  }

  /** How the end effector is placed right now: on its way from where it set off to how it is at the chosen level. */
  private effectorPose(): EffectorPose {
    const t = this.arrived();
    const from = this.departure.effector;
    const to = this.effectorTarget(this.level);
    const part = (a: number, b: number) => a + (b - a) * t;
    return {
      offset: add(from.offset, scale(sub(to.offset, from.offset), t)),
      turn: { yaw: part(from.turn.yaw, to.turn.yaw), pitch: part(from.turn.pitch, to.turn.pitch), roll: part(from.turn.roll, to.turn.roll) },
      grow: add(from.grow, scale(sub(to.grow, from.grow), t)),
    };
  }

  /**
   * The middle of the end effector, in the robot's own space, with the
   * elevator at a height (as it is now, unless given). With no elevators,
   * nothing lifts it: it is only moved as set for the level, from where it is lowered.
   */
  private effectorCenter(pose: EffectorPose, height = this.height): Vec3 {
    const s = this.settings;
    const carried = s.elevators.length > 0 ? height : this.stowHeight;
    return v3(s.x + pose.offset.x, carried - this.env.robot.rig.rideHeight + pose.offset.y, s.z + pose.offset.z);
  }

  /** The end effector's size with a pose's growth, never thinner than 2 cm. */
  private effectorSize(pose: EffectorPose): [number, number, number] {
    const s = this.settings;
    return [Math.max(0.02, s.sizeX + pose.grow.x), Math.max(0.02, s.sizeY + pose.grow.y), Math.max(0.02, s.sizeZ + pose.grow.z)];
  }

  /**
   * Where the lowered end effector holds a coral, in the robot's own space: on
   * top of it at its front, as the end effector is turned, lying the way the
   * coral path leaves it.
   */
  private holdPoint(): Vec3 {
    return holdPointOf(this.settings, this.env.robot.rig.rideHeight);
  }

  /** Where a held coral is at a level, placing toward a side, in the robot's own space, and the line its length runs along. */
  private coralTarget(level: Level, side: ScoringSide = this.side): { at: Vec3; axis: Vec3 } {
    if (level === 0) return { at: this.holdPoint(), axis: this.heldAxis };
    const pose = levelPose(level, this.troughAxis);
    const move = this.coralMoves(side)[level - 1];
    const rest = this.env.robot.rig.rideHeight;
    // Toward the back, it is as far out behind the robot as it would be in front, its length running the other way so
    // its lower end still leads onto the branch. In L1 it lies as held, turned as set for L1, either way.
    const out = side === 'front' ? this.front + pose.ahead : -(this.back + pose.ahead);
    const axis = side === 'back' && level >= 2 ? v3(-pose.axis.x, pose.axis.y, pose.axis.z) : pose.axis;
    // Moved up, the elevator lifts that much less, so the coral is still at its spot.
    return { at: v3(out + move.forward, this.levelHeight(level, side) + move.height - rest, this.settings.z + move.right), axis };
  }

  /**
   * Where a held coral is right now, in the robot's own space, and the line
   * its length runs along: on its way from where it set off to where it is
   * held at the chosen level, turning steadily. Its ends keep the way round
   * the level needs, so the end toward the reef leads onto a branch.
   */
  private coralPose(): { at: Vec3; axis: Vec3 } {
    const t = this.arrived();
    const to = this.coralTarget(this.level);
    return { at: add(this.departure.coral, scale(sub(to.at, this.departure.coral), t)), axis: blendAxis(to.axis, this.departure.axis, 1 - t) };
  }

  /** How algae is moved, lowered (0) or at a level, in front or behind: as a point in the robot's own space. */
  private algaeMove(level: Level, side: ScoringSide): Vec3 {
    const s = this.settings;
    const move = (side === 'front' ? s.algaeLevelsFront : s.algaeLevelsBack)?.[level] ?? NO_CORAL_MOVE;
    return v3(move.forward, move.height, move.right);
  }

  /** How algae is moved right now, in front or behind: on its way from how it was when the elevator set off to how it is at the chosen level. */
  private algaeOffset(side: ScoringSide): Vec3 {
    const from = this.departure.algae[side];
    return add(from, scale(sub(this.algaeMove(this.level, side), from), this.arrived()));
  }

  /** The sides it grabs algae on. */
  private grabSides(): ScoringSide[] {
    const way = this.settings.algaeGrab;
    return way === 'both' ? ['front', 'back'] : [way === 'back' ? 'back' : 'front'];
  }

  /** The sides it lets algae go out of. */
  private releaseSides(): ScoringSide[] {
    const way = this.settings.algaeRelease;
    return way === 'both' ? ['front', 'back'] : [way === 'back' ? 'back' : 'front'];
  }

  /** In the builder: the side algae is shown on, the one picked there when algae is grabbed or let go on both. */
  private shownAlgaeSide(sim: SubsystemContext['sim']): ScoringSide {
    const sides = new Set([...this.grabSides(), ...this.releaseSides()]);
    return sides.size > 1 ? sim.previewSide : [...sides][0];
  }

  /**
   * The end effector's working point for algae, in front of the robot or
   * behind it: off its bumpers, at the end effector's height, moved as algae
   * is right now.
   */
  private effectorPoint(side: ScoringSide): Vec3 {
    const rest = this.env.robot.rig.rideHeight;
    const move = this.algaeOffset(side);
    return v3((side === 'front' ? this.front : -this.back) + move.x, this.height - rest + move.y, this.settings.z + move.z);
  }

  /** Where a held algae is, in the robot's own space: on the end effector, just out from its working point on the side it is held. */
  private algaeHold(side: ScoringSide = this.algaeSide): Vec3 {
    const point = this.effectorPoint(side);
    return v3(point.x + outward(side) * ALGAE_AHEAD, point.y + ALGAE_ABOVE, point.z);
  }

  /**
   * Where held algae is right now, in the robot's own space: where it is
   * held, or crossing to the other side, carried round as the end effector
   * swings over, from where it set off to where it is held there. An end
   * effector that does not turn to cross over takes it straight across.
   */
  private algaeShown(): Vec3 {
    const hold = this.algaeHold();
    const { algaeFrom: from, effector: start, height } = this.departure;
    if (!from) return hold;
    const t = this.arrived();
    const pose = this.effectorPose();
    const center = this.effectorCenter(pose);
    const turn = turnQuat(pose.turn);
    // Each end turned as the end effector has turned since it was there: where it set off, and where it is going.
    const carried = (offset: Vec3, there: Turn) => rotate(quatMul(turn, conjugate(turnQuat(there))), offset);
    const leaving = carried(sub(from, this.effectorCenter(start, height)), start.turn);
    const arriving = carried(sub(hold, center), this.effectorTarget(this.level).turn);
    return add(center, add(scale(leaving, 1 - t), scale(arriving, t)));
  }

  /** Where a piece being taken in is drawn: on its way from where it was caught to where it is held. */
  private takingIn(piece: number | undefined, held: Vec3): Vec3 {
    const taking = this.taking;
    if (!taking || taking.piece !== piece) return held;
    const done = 1 - Math.max(0, taking.left) / Math.max(1e-6, this.settings.processTime);
    return v3(
      taking.from.x + (held.x - taking.from.x) * done,
      taking.from.y + (held.y - taking.from.y) * done,
      taking.from.z + (held.z - taking.from.z) * done,
    );
  }

  /** Whether a loose piece is within the end effector's reach on a side. */
  private inReach({ sim, robot }: Pick<SubsystemContext, 'sim' | 'robot'>, piece: number, side: ScoringSide): boolean {
    const point = this.effectorPoint(side);
    const local = robot.toLocal(sim.pieces.position(piece));
    return Math.hypot(local.x - point.x, local.y - point.y, local.z - point.z) <= sim.pieces.radii[piece] + REACH;
  }

  /** Algae let go of can be grabbed again once it has gone out of reach, or someone else has it. */
  private forgetReleased(ctx: SubsystemContext): void {
    const piece = this.released;
    if (piece === null) return;
    if (ctx.sim.pieces.heldBy[piece] !== -1 || !this.grabSides().some((side) => this.inReach(ctx, piece, side))) this.released = null;
  }

  /**
   * The end effector grabs algae within its reach on a side it grabs on, at
   * whatever height it is: off the floor, or off a reef. Not algae it has just
   * let go of, nor algae lying in a net. It holds it on that side, if it can
   * let it go out of that side; otherwise it takes it through to the side it
   * lets it go out of.
   */
  private grabAlgae({ sim, robot }: SubsystemContext): void {
    const { pieces } = sim;
    const s = this.settings;
    const held = this.held();
    if (!s.algae || held.algae !== undefined || !this.hasRoom(held)) return;
    for (let i = 0; i < pieces.count; i++) {
      if (pieces.heldBy[i] !== -1 || pieces.shapes[i] !== 'ball' || i === this.released || inNet(pieces.position(i))) continue;
      const side = this.grabSides().find((way) => this.inReach({ sim, robot }, i, way));
      if (!side) continue;
      const local = robot.toLocal(pieces.position(i));
      const ways = this.releaseSides();
      this.algaeSide = ways.includes(side) ? side : ways[0];
      if (!robot.store(sim, i)) return;
      if (s.processTime > 0) this.taking = { piece: i, from: local, left: s.processTime };
      return;
    }
  }

  private letGo({ sim, robot }: SubsystemContext): void {
    const held = this.held();
    const rot = robot.rotation();
    if (this.ready(held.coral)) {
      const coral = held.coral;
      const pose = this.coralPose();
      let at = add(robot.position(), rotate(rot, pose.at));
      // A coral's length runs along its own x axis.
      let turn = quatMul(rot, quatBetween(v3(1, 0, 0), pose.axis));
      // Lined up closely enough with a branch's tip, it goes on along the pipe.
      if (this.level >= 2 && this.arrived() > 0.5) ({ at, turn } = seatOnBranch(sim.pieces, coral, this.level as 2 | 3 | 4, at, turn));
      this.remove(robot, coral);
      sim.pieces.release(coral, at, robot.pointVelocity(at), turn);
      return;
    }
    if (!this.ready(held.algae)) {
      // A piece still being secured goes as soon as it is.
      if (this.taking) this.shotAsked = true;
      return;
    }
    const algae = held.algae;
    const s = this.settings;
    const side = this.algaeSide;
    const world = (local: Vec3) => add(robot.position(), rotate(rot, local));
    // Held up over the net's rim, a placing end effector just lets go where it is: over the net, it drops in.
    const holding = world(this.algaeShown());
    if (s.algaeEffector === 'place' && holding.y - ALGAE.radius > BARGE.netTop - 0.05) {
      this.released = algae;
      this.remove(robot, algae);
      sim.pieces.release(algae, holding, robot.pointVelocity(holding));
      return;
    }
    // A shooter shoots it into the net out of a side it lets algae go out of that faces the barge, the side it is held on
    // first, from within its range. Facing the barge from further off, it holds on, and shoots once in range if shoot is still held.
    if (s.algaeEffector === 'shoot') {
      let tooFar = false;
      for (const way of s.algaeRelease === 'both' ? [side, otherSide(side)] : [side]) {
        const point = this.effectorPoint(way);
        const from = world(v3(point.x + outward(way) * ALGAE_OUT, this.algaeHold(way).y, point.z));
        const distance = this.netDistance(robot, from, way);
        if (distance === null) continue;
        if (distance > s.algaeRange) {
          tooFar = true;
          continue;
        }
        const shot = this.netShot({ sim, robot }, from, way);
        this.released = algae;
        this.remove(robot, algae);
        sim.pieces.release(algae, from, shot);
        return;
      }
      if (tooFar) {
        this.shotWaiting = true;
        return;
      }
    }
    this.released = algae;
    // Otherwise it is pushed out of the side it is held on, as into the processor.
    const point = this.effectorPoint(side);
    const at = world(v3(point.x + outward(side) * ALGAE_OUT, point.y, point.z));
    this.remove(robot, algae);
    sim.pieces.release(algae, at, add(robot.pointVelocity(at), rotate(rot, v3(1.5 * outward(side), 0.3, 0))));
  }

  /**
   * Where a shot from `from`, out of a side of the robot, aims: the way that
   * side points, just over the net's middle, where that line crosses the
   * barge. None if that side does not face the barge.
   */
  private netAim(robot: SubsystemEnv['robot'], from: Vec3, side: ScoringSide): Vec3 | null {
    const forward = rotate(robot.rotation(), v3(outward(side), 0, 0));
    const flat = Math.hypot(forward.x, forward.z);
    if (flat < 1e-3) return null;
    const dir = { x: forward.x / flat, z: forward.z / flat };
    // The barge runs along the middle of the field, at x = 0.
    const toward = -Math.sign(from.x);
    if (dir.x * toward < Math.cos(FACING_BARGE)) return null;
    const along = -from.x / dir.x;
    return v3(from.x + dir.x * along, NET_AIM_HEIGHT, from.z + dir.z * along);
  }

  /** How far, along the floor, a shot from `from` out of a side has to carry to the net; none if that side does not face the barge. */
  private netDistance(robot: SubsystemEnv['robot'], from: Vec3, side: ScoringSide): number | null {
    const aim = this.netAim(robot, from, side);
    return aim ? Math.hypot(aim.x - from.x, aim.z - from.z) : null;
  }

  /**
   * The velocity a shooter launches algae with from `from`, out of a side of
   * the robot that faces the barge, into the net: aimed just over its middle,
   * fast enough at its launch angle to carry that far (up to its top speed),
   * leading for the robot's own motion as far as it is set to, and off by up
   * to its inaccuracy.
   */
  private netShot({ sim, robot }: Pick<SubsystemContext, 'sim' | 'robot'>, from: Vec3, side: ScoringSide): Vec3 {
    const s = this.settings;
    const target = this.netAim(robot, from, side) ?? v3(0, NET_AIM_HEIGHT, from.z);
    const pitch = s.algaePitch * DEG;
    const own = robot.pointVelocity(from);
    const share = s.algaeMoveAccuracy / 100;
    const speedTo = (point: Vec3) => launchSpeed(Math.hypot(point.x - from.x, point.z - from.z), point.y - from.y, pitch, s.algaeSpeed);
    // Aim where the target appears to be once the robot's motion is taken off the shot.
    let aim = target;
    let speed = speedTo(aim);
    for (let i = 0; i < 3 && share > 0; i++) {
      const time = Math.hypot(aim.x - from.x, aim.z - from.z) / Math.max(0.1, speed * Math.cos(pitch));
      aim = v3(target.x - own.x * time * share, target.y, target.z - own.z * time * share);
      speed = speedTo(aim);
    }
    const wobble = () => (sim.random() - 0.5) * 2 * s.algaeSpread * DEG;
    const bearing = Math.atan2(aim.z - from.z, aim.x - from.x) + wobble();
    const launch = pitch + wobble();
    // The algae keeps the robot's own motion, so a shot not led for it drifts.
    return add(own, v3(Math.cos(launch) * Math.cos(bearing) * speed, Math.sin(launch) * speed, Math.cos(launch) * Math.sin(bearing) * speed));
  }

  private remove(robot: SubsystemEnv['robot'], piece: number): void {
    const index = robot.held.indexOf(piece);
    if (index >= 0) robot.held.splice(index, 1);
  }

  /** In the builder: the coral shown running along the coral path, from the first intake to the end effector and round again. */
  private demoPose(): { at: Vec3; axis: Vec3 } {
    const mouth = this.env.robot.subsystems?.find((subsystem) => subsystem.mouth)?.mouth;
    const first = this.pathAxes[0] ?? this.heldAxis;
    const points = [...(mouth ? [mouth] : []), ...this.pathPoints(), this.holdPoint()];
    const axes = [...(mouth ? [first] : []), ...this.pathAxes, this.heldAxis];
    const speed = Math.max(0.05, this.settings.indexSpeed);
    const cycle = runLength(points) / speed + DEMO_PAUSE;
    return alongRun(points, axes, (this.demo % cycle) * speed);
  }

  /** Moves the parts drawn to where the elevators, the end effector and the pieces it holds are. */
  private place(): void {
    const { robot } = this.env;
    const s = this.settings;
    const rest = robot.rig.rideHeight;
    const pose = this.effectorPose();
    this.carriage.position = this.effectorCenter(pose);
    this.carriage.size = this.effectorSize(pose);
    this.carriage.yaw = pose.turn.yaw * DEG;
    this.carriage.pitch = pose.turn.pitch * DEG;
    this.carriage.roll = pose.turn.roll * DEG;
    // Every elevator stretches up by as much as the end effector has risen.
    const lift = Math.max(0, this.height - this.stowHeight);
    s.elevators.forEach((elevator, i) => {
      const view = this.elevatorViews[i];
      const height = elevator.height + lift;
      view.size = [elevator.length, height, elevator.width];
      view.position = v3(elevator.forward, elevator.bottom - rest + height / 2, elevator.right);
    });
    if (this.carriageBody) {
      this.carriageBody.setTranslationWrtParent(this.carriage.position);
      this.carriageBody.setRotationWrtParent(turnQuat(pose.turn));
      const [length, height, width] = this.carriage.size;
      this.carriageBody.setHalfExtents(v3(length / 2, height / 2, width / 2));
      this.elevatorViews.forEach((view, i) => {
        this.elevatorBodies[i].setHalfExtents(v3(view.size[0] / 2, view.size[1] / 2, view.size[2] / 2));
        this.elevatorBodies[i].setTranslationWrtParent(view.position);
      });
    }

    const held = this.held();
    const coming = this.transit !== null && this.transit.piece === held.coral;
    // In the builder a coral is always shown: running along the coral path while the elevator is down, or held at the level shown; not while scoring algae.
    const showcase = this.env.showcase === true && s.coral && held.coral === undefined && !this.net;
    // In the builder, either piece can be hidden, as an algae held can hide the coral.
    const drawn = this.shownPieces;
    this.coralView.visible = (held.coral !== undefined || showcase) && drawn.coral;
    if (this.coralView.visible) {
      let shown: { at: Vec3; axis: Vec3 };
      if (showcase && this.stowed()) shown = this.demoPose();
      else if (coming) {
        const route = this.route();
        shown = alongRun(route.points, route.axes, this.transit!.travelled);
      } else {
        const coral = this.coralPose();
        shown = { at: this.takingIn(held.coral, coral.at), axis: coral.axis };
      }
      this.coralView.position = shown.at;
      // The drawn coral stands along its own y axis: turned to lie along the line it runs along.
      Object.assign(this.coralView, standAlong(shown.axis));
    }
    // In the builder an algae is shown held too, at the level shown and on the side picked there, so its moves can be seen while they are set.
    this.algaeView.visible = (held.algae !== undefined || (this.env.showcase === true && s.algae)) && drawn.algae;
    if (this.algaeView.visible) this.algaeView.position = this.takingIn(held.algae, this.algaeShown());
  }

  reset(): void {
    this.level = 0;
    this.height = this.stowHeight;
    this.side = 'back';
    this.departure = this.lowered();
    this.wasShooting = false;
    this.taking = null;
    this.transit = null;
    this.shotAsked = false;
    this.released = null;
    this.hadAlgae = false;
    this.shotWaiting = false;
    this.algaeSide = this.releaseSides()[0];
    this.net = false;
    this.levelKeysDown.fill(false);
    this.place();
  }
}

/** The box settings are the end effector's, so the builder says so. */
const EFFECTOR_LABELS: Record<string, string> = {
  x: 'End effector position, back to front',
  z: 'End effector position, left to right',
  bottom: 'End effector height off the floor, lowered',
  sizeX: 'End effector length',
  sizeZ: 'End effector width',
  sizeY: 'End effector height',
  color: 'End effector color',
  yaw: 'End effector turn (about the up axis)',
  pitch: 'End effector tilt (front up or down)',
  roll: 'End effector roll (side up or down)',
};

const LEVEL_ROWS = ['L1', 'L2', 'L3', 'L4'];
const metres = (key: string, label: string, min: number, max: number, value = 0): TableColumn => ({ key, label, min, max, digits: 2, default: value });
const degrees = (key: string, label: string, limit: number): TableColumn => ({ key, label, min: -limit, max: limit, digits: 0, default: 0 });
const SIDE_KEYS = ['sideL1', 'sideL2', 'sideL3', 'sideL4'];

/** Which way a level places coral. */
const sideField = (level: number): FieldSpec => ({
  key: `sideL${level}`,
  label: `Places coral in L${level}`,
  kind: 'choice',
  default: 'back',
  options: [
    { value: 'back', label: "Toward the robot's back" },
    { value: 'front', label: "Toward the robot's front" },
    { value: 'either', label: 'Toward whichever of the two faces the reef (holding only algae, toward the algae)' },
  ],
  showIf: `levelL${level}`,
});

/** How the end effector moves and turns, as a table's columns: in metres, then in degrees. */
const EFFECTOR_COLUMNS: TableColumn[] = [
  metres('forward', 'Forward', -1, 1),
  metres('right', 'Right', -1, 1),
  // With no elevators, the end effector is only moved, from where it is lowered, so it may need to go well up.
  metres('height', 'Up', -1, 2),
  degrees('yaw', 'Turn', 180),
  degrees('pitch', 'Tilt', 180),
  degrees('roll', 'Roll', 180),
];
const NO_EFFECTOR_MOVE = { forward: 0, right: 0, height: 0, yaw: 0, pitch: 0, roll: 0 };

/** The end effector's table rows: each level placing coral, then the net, scoring algae at L4. */
const EFFECTOR_ROWS = [...LEVEL_ROWS, 'Net'];

/**
 * The end effector's moves at each level placing coral toward a side, and at
 * the net scoring algae out of it: shown when some level places toward it, or
 * it lets algae go out of it.
 */
const effectorTable = (side: ScoringSide): FieldSpec => ({
  key: side === 'back' ? 'effectorLevelsBack' : 'effectorLevelsFront',
  label: `End effector at each level placing coral toward the ${side}, and at the net scoring algae out the ${side}: how far it moves from where the elevator lifts it (with no elevators, from where it is lowered), and how much further it turns, tilts and rolls. It gets there as the elevator does`,
  kind: 'table',
  rows: EFFECTOR_ROWS,
  columns: EFFECTOR_COLUMNS,
  default: EFFECTOR_ROWS.map(() => NO_EFFECTOR_MOVE),
  hint: `In metres, and degrees on top of its own turn, tilt and roll: turn to the left, tilt front up, roll left side up. Only levels placing coral toward the ${side} use L1 to L4. Net is at L4 holding only algae, letting it go out the ${side}; letting algae go out either side, it holds the algae on the side facing the barge, carrying it round as it swings over.`,
  showWhenAny: { keys: [...SIDE_KEYS, 'algaeRelease'], values: [side, 'either', 'both'] },
});

/** A telescoping end effector's size at each level placing coral toward a side, and at the net scoring algae out of it: shown with its moves. */
const sizeTable = (side: ScoringSide): FieldSpec => ({
  key: side === 'back' ? 'effectorSizesBack' : 'effectorSizesFront',
  label: `Telescoping end effector's size at each level placing coral toward the ${side}, and at the net scoring algae out the ${side}: how much longer, wider and taller it is than lowered. It gets there as the elevator does`,
  kind: 'table',
  rows: EFFECTOR_ROWS,
  columns: [metres('length', 'Longer', -1, 2.5), metres('width', 'Wider', -1, 2.5), metres('height', 'Taller', -1, 2.5)],
  default: EFFECTOR_ROWS.map(() => ({ length: 0, width: 0, height: 0 })),
  hint: `In metres, added to its length, width and height (it is never under 2 cm). It grows out both ends from its middle, so to keep one end where it is, move it (in the table above) half as far along its length.`,
  showIf: 'telescoping',
  showWhenAny: { keys: [...SIDE_KEYS, 'algaeRelease'], values: [side, 'either', 'both'] },
});

/** The coral's moves at each level, placing toward a side: shown when some level places toward it. */
const coralTable = (side: ScoringSide): FieldSpec => ({
  key: side === 'back' ? 'coralLevelsBack' : 'coralLevelsFront',
  label: `Coral at each level, placing toward the ${side}: where it is held, moved from where it is placed by default. At L2 to L4 it is never turned, so it still goes onto the branch`,
  kind: 'table',
  rows: LEVEL_ROWS,
  columns: [metres('forward', 'Forward', -0.6, 0.6), metres('right', 'Right', -0.6, 0.6), metres('height', 'Up', -0.6, 0.6)],
  default: LEVEL_ROWS.map(() => ({ forward: 0, right: 0, height: 0 })),
  hint: `In metres, toward the robot's own front, right and up. The robot lines up, and the elevator lifts, to make up for it, so the coral still lands where it scores. Only levels placing toward the ${side} use these.`,
  showIf: 'coral',
  showWhenAny: { keys: SIDE_KEYS, values: [side, 'either'] },
});

const ALGAE_ROWS = ['Lowered', ...LEVEL_ROWS];

/** Where algae is grabbed, held and let go at each height, in front or behind: behind only shown when it grabs or lets go of algae there. */
const algaeTable = (side: ScoringSide): FieldSpec => ({
  key: side === 'back' ? 'algaeLevelsBack' : 'algaeLevelsFront',
  label: `Algae ${side === 'front' ? 'in front' : 'behind'}, lowered and at each level: where it is grabbed, held and let go, moved from where it would be. It gets there as the elevator does`,
  kind: 'table',
  rows: ALGAE_ROWS,
  columns: [metres('forward', 'Forward', -1, 1), metres('right', 'Right', -1, 1), metres('height', 'Up', -1, 1)],
  default: ALGAE_ROWS.map(() => ({ forward: 0, right: 0, height: 0 })),
  hint: `In metres, toward the robot's own front, right and up, from just ${side === 'front' ? 'ahead of' : 'behind'} its bumpers at the end effector's height. A placer holding only algae still lifts it just over the net's rim at L4.`,
  showIf: 'algae',
  ...(side === 'back' ? { showWhenAny: { keys: ['algaeGrab', 'algaeRelease'], values: ['both', 'back'] } } : {}),
});

/** The elevator a robot gets when it has none set: a slim mast just behind the end effector. */
const DEFAULT_ELEVATOR = { forward: -0.03, right: 0, bottom: 0.25, length: 0.05, width: 0.32, height: 0.12 };

/** The builder's categories for an elevator and end effector, after its shape and position. */
const SCORING = 'Scoring levels';
const ELEVATORS = 'Elevators';
const INDEXING = 'Game piece indexing';

export const manipulatorSpec: SubsystemSpec = {
  type: 'manipulator',
  label: 'Elevator and end effector',
  description:
    'For pick-and-place games: holds a coral and an algae and lifts them to the reef. U, I, O and P raise it to L1 to L4 (the same key again lowers it, except while it holds algae: once the algae is let go, it lowers by itself); shoot lets the coral go, or else the algae: a placing end effector lifts it over the net at L4 and drops it in, a shooter shoots it in from within its range wherever the robot faces the barge, and either pushes it out otherwise, as into the processor. Coral comes in through an intake and along the coral path; algae the end effector grabs itself, in front, or behind too.',
  fields: [
    ...shapeFields('#64748b', true).map((field) => ({ ...field, label: EFFECTOR_LABELS[field.key] ?? field.label }) as FieldSpec),
    { key: 'elevatorColor', label: 'Elevator color', kind: 'color', default: '#6b7280', section: SHAPE_SECTION },
    ...inSection(SCORING, [
      { key: 'levelL1', label: 'Reaches L1 (the trough)', kind: 'boolean', default: true },
      sideField(1),
      { key: 'levelL2', label: 'Reaches L2', kind: 'boolean', default: true },
      sideField(2),
      { key: 'levelL3', label: 'Reaches L3', kind: 'boolean', default: true },
      sideField(3),
      { key: 'levelL4', label: 'Reaches L4', kind: 'boolean', default: true },
      sideField(4),
      { key: 'liftTime', label: 'Time to lift from stowed to L4', kind: 'number', default: 0.8, min: 0.1, max: 4, step: 0.05, unit: 's' },
      {
        key: 'flipTime',
        label:
          'Time to swap sides at a level (coral to the side facing the reef, algae to the side facing the barge) or turn to score algae. Between levels the end effector turns half a turn in this time, so a big turn takes longer than a short lift',
        kind: 'number',
        default: 0.5,
        min: 0.1,
        max: 3,
        step: 0.05,
        unit: 's',
      },
      effectorTable('back'),
      effectorTable('front'),
      { key: 'telescoping', label: 'Telescoping end effector: it changes size at each level', kind: 'boolean', default: false },
      sizeTable('back'),
      sizeTable('front'),
      coralTable('back'),
      coralTable('front'),
      ...(
        [
          { key: 'l1Turn', label: 'Coral turned at L1, from how it is held', kind: 'number', default: 0, min: -180, max: 180, step: 1, unit: '°', row: { name: 'Coral turned at L1, from how it is held, in degrees', part: 'turn' } },
          { key: 'l1Tilt', label: 'Coral tilted at L1, from how it is held', kind: 'number', default: 0, min: -90, max: 90, step: 1, unit: '°', row: { name: 'Coral turned at L1, from how it is held, in degrees', part: 'tilt' } },
        ] as FieldSpec[]
      ).map((field) => ({ ...field, showIf: 'coral', showWhen: { key: 'levelL1', value: true } }) as FieldSpec),
      {
        key: 'algaeEffector',
        label: 'Algae end effector',
        kind: 'choice',
        default: 'place',
        options: [
          { value: 'place', label: 'Placer: lifts algae over the net at L4 and drops it in' },
          { value: 'shoot', label: 'Shooter: shoots algae into the net from a distance' },
        ],
        showIf: 'algae',
      },
      {
        key: 'algaeRelease',
        label: 'Lets algae go (algae grabbed on a side it is not let go out of is taken through to the side it is)',
        kind: 'choice',
        default: 'front',
        options: [
          { value: 'front', label: 'Out the front' },
          { value: 'back', label: 'Out the back' },
          { value: 'both', label: 'Out either: at L4, the side facing the barge; otherwise the side it was grabbed on' },
        ],
        showIf: 'algae',
      },
      algaeTable('front'),
      algaeTable('back'),
      ...(
        [
          { key: 'algaePitch', label: 'Launch angle', kind: 'number', default: 65, min: 20, max: 85, step: 1, unit: '°' },
          { key: 'algaeSpeed', label: 'Top launch speed', kind: 'number', default: 8, min: 2, max: 15, step: 0.1, unit: 'm/s' },
          { key: 'algaeSpread', label: 'Inaccuracy', kind: 'number', default: 2, min: 0, max: 15, step: 0.5, unit: '°' },
          {
            key: 'algaeRange',
            label: 'Shot range: farthest from the net it shoots (further off, it holds on until in range)',
            kind: 'number',
            default: 5,
            min: 0.5,
            max: 9,
            step: 0.1,
            unit: 'm',
          },
          {
            key: 'algaeMoveAccuracy',
            label: 'Shoot on the Move: how much it leads shots for its own motion (0: not at all)',
            kind: 'number',
            default: 0,
            min: 0,
            max: 100,
            step: 1,
            unit: '%',
          },
        ] as FieldSpec[]
      ).map((field) => ({ ...field, showIf: 'algae', showWhen: { key: 'algaeEffector', value: 'shoot' } }) as FieldSpec),
    ]),
    ...inSection(ELEVATORS, [
      {
        key: 'elevators',
        label:
          'Elevators: each stands on the robot and stretches up as the end effector rises, such as one on each side of a ladder elevator. With none, nothing lifts the end effector: it only moves, turns and telescopes as set at each level, while the pieces it holds still reach each level',
        kind: 'table',
        columns: [
          metres('forward', 'Forward', -1, 1, DEFAULT_ELEVATOR.forward),
          metres('right', 'Right', -1, 1, DEFAULT_ELEVATOR.right),
          metres('bottom', 'Bottom', 0, 1.6, DEFAULT_ELEVATOR.bottom),
          metres('length', 'Length', 0.02, 1.2, DEFAULT_ELEVATOR.length),
          metres('width', 'Width', 0.02, 1.2, DEFAULT_ELEVATOR.width),
          metres('height', 'Height', 0.02, 2, DEFAULT_ELEVATOR.height),
        ],
        max: 6,
        default: [DEFAULT_ELEVATOR],
        addLabel: 'Add elevator',
        addStep: { right: 0.2 },
        hint: "In metres: where each stands from the robot's centre, how high its bottom is off the floor, and its size when lowered.",
      },
    ]),
    ...inSection(INDEXING, [
      { key: 'coral', label: 'Holds coral (an intake takes it in, then it travels along the coral path)', kind: 'boolean', default: true },
      {
        key: 'coralPath',
        label: 'Coral path from the intake to the end effector: the points it passes on the way, in order, and how the coral is turned at each. The end effector holds it, and places it in L1, turned as at the last point',
        kind: 'points',
        default: [],
        max: 8,
        showIf: 'coral',
      },
      { key: 'indexSpeed', label: 'Coral indexing speed along the path', kind: 'number', default: 1.5, min: 0.2, max: 6, step: 0.1, unit: 'm/s', showIf: 'coral' },
      { key: 'processTime', label: 'Time to secure a piece once it reaches the end effector', kind: 'number', default: 0.1, min: 0, max: 2, step: 0.05, unit: 's' },
      { key: 'algae', label: 'Holds algae (grabbed by the end effector)', kind: 'boolean', default: true },
      {
        key: 'maxPieces',
        label: 'Game pieces the end effector holds at once, coral and algae together (a coral that comes in while it is full waits below the elevator)',
        kind: 'number',
        default: 1,
        min: 1,
        max: 2,
        step: 1,
        unit: 'pieces',
      },
      {
        key: 'algaeGrab',
        label: 'Grabs algae',
        kind: 'choice',
        default: 'front',
        options: [
          { value: 'front', label: 'In front only' },
          { value: 'back', label: 'Behind only' },
          { value: 'both', label: 'In front and behind' },
        ],
        showIf: 'algae',
      },
    ]),
  ],
  upgrade: (def) => {
    const effector: SubsystemDef = {
      x: 0.1,
      z: 0,
      bottom: 0.25,
      sizeX: 0.2,
      sizeZ: 0.4,
      sizeY: 0.12,
      sideL1: 'back',
      sideL2: 'back',
      sideL3: 'back',
      sideL4: 'back',
      // Moves set before coral could be placed toward the back: the end effector's suit either side; the coral's were from where it was placed in front.
      ...(Array.isArray(def.effectorLevels) ? { effectorLevelsBack: def.effectorLevels, effectorLevelsFront: def.effectorLevels } : {}),
      ...(Array.isArray(def.coralLevels) ? { coralLevelsFront: def.coralLevels } : {}),
      ...def,
    };
    // The end effector's move for scoring algae in the net out a side is the row after L4 in that side's table. Robots
    // saved with those moves in a table of their own keep them; robots saved before there were any keep their L4 move:
    // the side L4 places toward, or with either, its move toward the front out the front and toward the back out the back.
    const tables = ['effectorLevelsFront', 'effectorLevelsBack'] as const;
    const rowsOf = (key: string) => (Array.isArray(effector[key]) ? (effector[key] as unknown[]) : null);
    const [front, back] = tables.map((key) => rowsOf(key)?.[3]);
    const kept = effector.sideL4 === 'either' ? [front, back] : effector.sideL4 === 'front' ? [front, front] : [back, back];
    tables.forEach((key, i) => {
      const rows = rowsOf(key);
      const net = rowsOf('effectorNet')?.[i] ?? kept[i];
      if ((rows?.length ?? 0) > NET_ROW || net === undefined) return;
      effector[key] = [...LEVEL_ROWS.map((_, row) => rows?.[row] ?? {}), net];
    });
    if (Array.isArray(def.elevators)) return effector;
    const x = numberOr(effector.x, 0.1);
    const sizeX = numberOr(effector.sizeX, 0.2);
    // Robots made before a robot could have several elevators keep the one they had: set apart from the end effector, or before that, a slim mast just behind it.
    const elevator: Elevator = {
      forward: numberOr(def.elevatorX, x - sizeX / 2 - 0.03),
      right: numberOr(def.elevatorZ, numberOr(effector.z, 0)),
      bottom: numberOr(def.elevatorBottom, numberOr(effector.bottom, 0.25)),
      length: numberOr(def.elevatorLength, 0.05),
      width: numberOr(def.elevatorWidth, numberOr(effector.sizeZ, 0.4) * 0.8),
      height: numberOr(def.elevatorHeight, numberOr(effector.sizeY, 0.12)),
    };
    return { ...effector, elevators: [elevator] };
  },
  create: (def: SubsystemDef, env) => new Manipulator(resolveSettings<ManipulatorSettings>(manipulatorSpec, def, env.robot.def.chassis), env),
};
