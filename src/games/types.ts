import type { Phase } from '../sim/match';
import type { FieldSpec } from '../sim/subsystems/types';
import type { SimWorld } from '../sim/world';
import type { Control } from '../settings';

// A game (one season's challenge) is described as data that the simulation
// and the renderer both read, plus an optional rules object that scores it.
// Lengths are metres, angles are radians.

export interface BoxElement {
  size: [number, number, number];
  position: [number, number, number];
  /** Euler angles, X then Y then Z. */
  rotation?: [number, number, number];
  color: string;
  opacity?: number;
  /** Elements sharing a tag can be lit up together, for example an active goal. */
  tag?: string;
  /** A bar to drive under. Robots labelled as fitting under such bars pass through it. */
  lowBar?: boolean;
  /** Only drawn: nothing touches it, such as a cage's chain. */
  ghost?: boolean;
  /** A round pipe along the element's own x axis instead of a box: as long as size[0], as thick as size[1]. */
  pipe?: boolean;
  /** Netting: drawn see-through with a diamond grid, tinted the element's color. */
  net?: boolean;
  /**
   * A shape other than a box, standing upright and centred on `position` like a box:
   * - prism: a solid whose outline seen from above is `outline` (points as [x, z], about the
   *   element's centre, going round, convex), as tall as size[1]; size[0] and size[2] are
   *   its outline's extent, for the start-position map and wall contact. `taper` scales its top
   *   outline (1 keeps its walls upright, more leans them out). `hollow` keeps only its
   *   side walls, that thick, such as a tray's slanted sides.
   * - cylinder: an upright drum size[0] across and size[1] tall. `taper` scales its top;
   *   `hollow` makes it an open tube with walls that thick.
   */
  shape?:
    | { kind: 'prism'; outline: [number, number][]; taper?: number; hollow?: number }
    | { kind: 'cylinder'; taper?: number; hollow?: number };
  /** What its surface looks like: painted (the default), brushed metal, clear polycarbonate, or diamond plate. */
  finish?: 'paint' | 'metal' | 'clear' | 'diamond';
  /** Felt but not drawn, such as a field's plain perimeter where the game draws its own walls. */
  hidden?: boolean;
  /** Only robots touch it: game pieces pass through. */
  robotsOnly?: boolean;
}

/** A loose object that robots can push around but not pick up. */
export interface PropElement extends BoxElement {
  mass: number;
}

/** The shapes a game piece can have. */
export type PieceShape = 'ball' | 'tube' | 'gear';

/** A set of identical game pieces that robots can collect and score. */
export interface PieceGroup {
  /**
   * A ball; a tube: a length of rigid pipe, open at both ends, lying along its
   * own x axis; or a gear: a flat toothed disc, its axle along its own y axis.
   */
  shape: PieceShape;
  /** A ball's radius, a tube's outside radius, or a gear's radius to the tips of its teeth. */
  radius: number;
  /** A tube's length, or a gear's thickness. */
  length?: number;
  mass: number;
  color: string;
  /** How bouncy the pieces are, 0 to 1. Rigid pieces bounce little; inflated ones more. */
  bounce?: number;
  /** Starting spots on the floor as [x, z]. A tube lies along x. */
  positions: [number, number][];
  /**
   * Starting spots off the floor or turned, such as standing upright or
   * resting on a structure: the centre, and Euler angles. These pieces stay
   * still where they are put until something touches them. Held ones are
   * fixed in place, as algae wedged in a reef is, until a robot reaches them.
   */
  placed?: { at: [number, number, number]; rotation?: [number, number, number]; held?: boolean }[];
  /** Pieces off the field at the start, such as those a human player hands in during the match. */
  stock?: number;
}

export type Alliance = 'blue' | 'red';

export const otherAlliance = (alliance: Alliance): Alliance => (alliance === 'blue' ? 'red' : 'blue');

/** A point an alliance shoots at; turrets aim here. */
export interface Target {
  alliance: Alliance;
  position: [number, number, number];
}

/** A volume that swallows game pieces and sends them back out through its exits. */
export interface Goal {
  alliance: Alliance;
  min: [number, number, number];
  max: [number, number, number];
  exits: { position: [number, number, number]; velocity: [number, number, number] }[];
}

/** A structure robots climb. Rung heights are from the floor, lowest first. */
export interface Tower {
  alliance: Alliance;
  x: number;
  z: number;
  rungs: [number, number, number];
  /** A rope hanging at x, z: a robot grabbing it is pulled under it as it climbs, its climber to the rope. */
  rope?: boolean;
  /** For a rope: how high the underside of the touchpad above it is. A climb ends with the top of the climber against it. */
  touchpad?: number;
}

/**
 * A peg a robot hangs a gear on: where its tip is, how high, and the
 * direction it points out of its structure. The gear goes on it face first.
 */
export interface Peg {
  alliance: Alliance;
  x: number;
  y: number;
  z: number;
  out: { x: number; z: number };
  length: number;
}

/** A cage hanging from the barge, for robots to climb: deep ones hang almost to the carpet, shallow ones higher. */
export interface CageSpot {
  alliance: Alliance;
  x: number;
  z: number;
  kind: 'deep' | 'shallow';
  /** How high its bottom hangs above the carpet. */
  bottom: number;
}

/**
 * One face of a reef, for robots lining up on a branch: the middle of the
 * face's outer edge on the floor, the direction it faces, and how far either
 * side of the middle its two branches stand.
 */
export interface ReefFace {
  alliance: Alliance;
  x: number;
  z: number;
  out: { x: number; z: number };
  branchOffset: number;
}

/** A rectangle on the floor, in field coordinates. */
export interface Area {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * A mark on the start-position map, in field coordinates as [x, z]: a shape,
 * a line or a circle, drawn in one of the map's styles and, for an
 * alliance's things, in its color. Marks of the player's own alliance are drawn a little stronger.
 */
export type MapMark = { style: MapStyle; alliance?: Alliance } & (
  | { kind: 'polygon'; points: [number, number][] }
  | { kind: 'line'; from: [number, number]; to: [number, number] }
  | { kind: 'circle'; at: [number, number]; radius: number }
);

/**
 * How a map mark is drawn: zone, an alliance's tinted floor; element, a
 * structure in its alliance's color; outline, a dashed outline; line, a line
 * on the carpet; station, a thick line along a wall; dot, a small filled
 * circle; frame, a plain structure belonging to neither alliance.
 */
export type MapStyle = 'zone' | 'element' | 'outline' | 'line' | 'station' | 'dot' | 'frame';

export interface Spawn {
  x: number;
  z: number;
  yaw: number;
  alliance: Alliance;
}

/** How a goal's lights look: steady, pulsing, alliance color with a white light running round, all white, or dark. */
export type GoalLight = 'on' | 'pulse' | 'chase' | 'white' | 'off';

export interface StatusInfo {
  goalActive: boolean;
  label: string;
  light: GoalLight;
  /** How far the alliance is toward its next bonus that is counted in game pieces, or in another unit. */
  progress?: { value: number; goal: number; unit?: string };
  /** How other lit parts of the field look right now, by their tag, for games with more lights than the goal's. */
  lights?: Record<string, GoalLight>;
  /** Which part of the driver-controlled period this is, counted from 1. Absent in auto and in practice. */
  stage?: { index: number; total: number };
  /** What the STEAMWORKS score bar counts. Absent in other games. */
  steamworks?: SteamworksStatus;
}

/** One alliance's counts on the 2017 score bar. */
export interface SteamworksStatus {
  /** Touchpads lit: robots ready for takeoff. */
  touchpads: number;
  /** Rotors turning. */
  rotors: number;
  /** Whole kPa of pressure, and ninths of a kPa toward the next: a high-goal fuel in teleop is 3, a low-goal one 1. */
  kpa: number;
  ninths: number;
}

export interface Bonus {
  label: string;
  achieved: boolean;
  detail: string;
}

/** The scoring logic for one game. A fresh one is made for every match. */
export interface GameRules {
  /** The periods of a full match, in order. */
  phases: Phase[];
  /** Called once the field is built, before anything moves. */
  init?(sim: SimWorld): void;
  /** Called after every simulation step. */
  step(sim: SimWorld): void;
  /** Called once when a period finishes. */
  phaseEnded(sim: SimWorld, phase: Phase): void;
  /** What the HUD should say about an alliance's goal right now. */
  status(sim: SimWorld, alliance: Alliance): StatusInfo;
  /** False once robots must stop, for example while the last shots are still being counted. */
  driving?(sim: SimWorld): boolean;
  /** Ranking-point style bonuses for the results screen. */
  bonuses(sim: SimWorld, alliance: Alliance): Bonus[];
}

/** A game piece as the Change game screen draws it: its name, and a simple shape in its color. */
export interface PieceCard {
  name: string;
  shape: 'ball' | 'tube' | 'football' | 'gear';
  color: string;
}

export interface GameDefinition {
  id: string;
  name: string;
  description?: string;
  /** The game's short name, shown on the main menu above the title, such as REBUILT. */
  title?: string;
  /** The season the game is from, or how it is used, for the Change game screen. */
  season?: string;
  /** Controls this game uses in place of the usual Shoot and Climb ones, such as its own keys to score and to climb. Any of them works. */
  controls?: Partial<Record<'shoot' | 'climb', Control[]>>;
  /** The game's pieces, drawn on its card on the Change game screen. */
  pieceCards?: PieceCard[];
  field: {
    length: number;
    width: number;
    wallHeight: number;
    /** Depth of each alliance's colored zone. */
    zoneDepth?: number;
    /** Where the blue driver stands along the alliance wall, for the driver camera. */
    driverStationZ?: number;
    /** How high the field's low bars are above the carpet, if it has any. */
    lowBarClearance?: number;
    /** The carpet's color, if not the usual grey. */
    carpet?: string;
    /**
     * The game draws its own walls and floor tape: the plain perimeter is felt
     * but not drawn, and the floor has no alliance zones or centre line.
     */
    ownWalls?: boolean;
    /** Game pieces roll in and out through the ends of the field, past the alliance walls; only robots are held in there. */
    openEnds?: boolean;
  };
  statics: BoxElement[];
  props: PropElement[];
  spawns: Spawn[];
  pieces?: PieceGroup[];
  targets?: Target[];
  goals?: Goal[];
  towers?: Tower[];
  /**
   * Where a robot at a spot should pass its pieces instead of shooting at its
   * goal, or null when it should shoot. Only x and z of the spot are used;
   * reach is how far the robot's outline extends along the field from there.
   */
  passTarget?: (alliance: Alliance, from: { x: number; z: number }, reach?: number) => [number, number, number] | null;
  /**
   * Where a robot may be placed before the match: its whole outline must be
   * inside one of these. underBars is true for robots that fit under low bars.
   */
  startAreas?: (alliance: Alliance, underBars: boolean) => Area[];
  /** If given, a starting robot's outline must also reach into this area. */
  startZone?: (alliance: Alliance) => Area;
  /** A plain picture of the field from above for the start-position map, drawn in place of the outlines of its structures. */
  startMap?: MapMark[];
  /** Choices offered on the menu before a match, such as how much fuel there is. */
  options?: FieldSpec[];
  /** This game set up with the given choices (keyed like `options`). */
  configure?: (values: Record<string, unknown>) => GameDefinition;
  /** Cages robots can climb, for games that have them. */
  cages?: CageSpot[];
  /** Reef faces robots can line up on to place coral, for games that have them. */
  reefFaces?: ReefFace[];
  /** Pegs robots hang gears on, for games that have them. */
  pegs?: Peg[];
  /** Game pieces each robot starts the match holding. */
  preload?: number;
  /**
   * The fuel in robots' hoppers stays loose: real balls held in by the hoppers'
   * walls, tumbling as the robot drives and spilling out when overfull. Hoppers
   * are drawn clear, so the fuel shows.
   */
  physicalHoppers?: boolean;
  createRules?: () => GameRules;
}
