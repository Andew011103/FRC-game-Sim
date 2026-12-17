import type { World } from '@dimforge/rapier3d-compat';
import type { PieceShape } from '../../games/types';
import type { DriverInput } from '../../input/types';
import type { ChassisDef, SubsystemDef } from '../../robots/types';
import { clamp, v3, type Vec3 } from '../math';
import type { PieceSet } from '../pieces';
import type { SimRobot } from '../robot';
import type { SimWorld } from '../world';

// A subsystem is one mechanism on a robot (intake, hopper, shooter, blocker).
// Each is a box the designer sizes and places anywhere on the robot.
// Each type declares its settings as a list of fields, so robot files are
// plain data and the robot builder can generate its form from the same list.

export type Side = 'front' | 'back' | 'left' | 'right';

interface FieldBase {
  key: string;
  label: string;
  /** Only shown in the builder when this other (boolean) setting is on. */
  showIf?: string;
  /** Hidden in the builder when this other (boolean) setting is on. */
  hideIf?: string;
  /** Only shown in the builder when this other setting has this value. */
  showWhen?: { key: string; value: unknown };
  /** Only shown in the builder when any of these other settings has any of these values. */
  showWhenAny?: { keys: string[]; values: unknown[] };
  /** The category the builder lists this field under, each one folding away; fields with none are listed under Settings. */
  section?: string;
}

export type FieldSpec =
  | (FieldBase & {
      kind: 'number';
      default: number;
      min: number;
      max: number;
      /** Slider increment in the builder. Use 1 for whole numbers. */
      step?: number;
      unit?: string;
      /**
       * Numbers that go together, such as a position's x, y and z: listed one
       * after another with the same row name, the builder shows them as boxes
       * in a line under that name, each named by its part, with no slider.
       */
      row?: { name: string; part: string };
    })
  | (FieldBase & { kind: 'boolean'; default: boolean })
  | (FieldBase & { kind: 'choice'; default: string; options: { value: string; label: string }[] })
  | (FieldBase & { kind: 'color'; default: string })
  /** A list of points on the robot, such as the path a piece takes through it, up to `max` of them. */
  | (FieldBase & { kind: 'points'; default: PathPoint[]; max: number })
  /**
   * A table of numbers: a row for each label in `rows` (such as one per
   * level), or else rows added and removed freely, up to `max`.
   */
  | (FieldBase & {
      kind: 'table';
      columns: TableColumn[];
      rows?: string[];
      max?: number;
      default: Record<string, number>[];
      /** Shown under the table, to say what its numbers mean. */
      hint?: string;
      /** For a table rows are added to: what the button says, and how a new row differs from the last. */
      addLabel?: string;
      addStep?: Record<string, number>;
    })
  /**
   * A list of conditions, each added on its own, with the color and pattern
   * shown while it applies: each condition at most once, kept in the order of
   * `conditions`, which is the order they win in when more than one applies.
   */
  | (FieldBase & {
      kind: 'conditions';
      default: ConditionRow[];
      conditions: readonly { value: string; label: string }[];
      patterns: readonly { value: string; label: string }[];
      hint?: string;
    });

/** One row of a conditions field: while `when` applies, the color, pattern and accent color shown. */
export interface ConditionRow {
  when: string;
  color: string;
  pattern: string;
  accent: string;
}

const isHex = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** A conditions field's rows from untrusted data: only known conditions, each once, in the order they win, with colors and patterns kept valid. */
function conditionRows(field: Extract<FieldSpec, { kind: 'conditions' }>, raw: unknown): ConditionRow[] {
  if (!Array.isArray(raw)) return field.default.map((row) => ({ ...row }));
  const order = field.conditions.map((condition) => condition.value);
  const rows = new Map<string, ConditionRow>();
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const { when, color, pattern, accent } = item as Record<string, unknown>;
    if (typeof when !== 'string' || !order.includes(when) || rows.has(when)) continue;
    rows.set(when, {
      when,
      color: isHex(color) ? color : '#ffffff',
      pattern: field.patterns.some((option) => option.value === pattern) ? (pattern as string) : 'solid',
      accent: isHex(accent) ? accent : '#ffffff',
    });
  }
  return [...rows.values()].sort((a, b) => order.indexOf(a.when) - order.indexOf(b.when));
}

/** A column of a table field: one number in each row, kept within its limits. */
export interface TableColumn {
  key: string;
  label: string;
  min: number;
  max: number;
  /** Decimal places shown and typed. */
  digits: number;
  default: number;
}

/** A table field's rows from untrusted data: each number kept within its column's limits, and a missing one filled in. */
function tableRows(field: Extract<FieldSpec, { kind: 'table' }>, raw: unknown): Record<string, number>[] {
  const read = (item: unknown, fallback?: Record<string, number>) =>
    Object.fromEntries(
      field.columns.map((column) => {
        const value = typeof item === 'object' && item !== null ? (item as Record<string, unknown>)[column.key] : undefined;
        const number = typeof value === 'number' && Number.isFinite(value) ? clamp(value, column.min, column.max) : null;
        return [column.key, number ?? fallback?.[column.key] ?? column.default];
      }),
    );
  const list = Array.isArray(raw) ? raw : null;
  // A row for each label, whatever the data has.
  if (field.rows) return field.rows.map((_, i) => read(list?.[i], field.default[i]));
  if (!list) return field.default.map((row) => read(row));
  return list
    .slice(0, field.max ?? list.length)
    .filter((item) => typeof item === 'object' && item !== null)
    .map((item) => read(item));
}

/**
 * A point on the robot: how far forward of its centre (back is negative), how
 * far to its right (left is negative), and how high off the floor, in metres.
 * A piece passing it is turned too, in degrees: `yaw` turns it about the up
 * axis, from lying across the robot (0) to pointing front to back (90), and
 * `pitch` then tilts it, raising one end.
 */
export interface PathPoint {
  forward: number;
  right: number;
  height: number;
  yaw: number;
  pitch: number;
}

/** How far a path point can be from the robot's centre, and how high; and how far a piece can be turned there, and tilted, in degrees. */
export const POINT_LIMITS = { across: 1, height: 2.5, turn: 180, tilt: 90 };

/** A list of path points from untrusted data: only well-formed points, each kept on the robot, and no more than `max`. */
function pathPoints(raw: unknown, max: number): PathPoint[] | null {
  if (!Array.isArray(raw)) return null;
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const points: PathPoint[] = [];
  for (const item of raw.slice(0, max)) {
    if (typeof item !== 'object' || item === null) continue;
    const { forward, right, height, yaw, pitch } = item as Record<string, unknown>;
    const [f, r, h] = [number(forward), number(right), number(height)];
    if (f === null || r === null || h === null) continue;
    const { across, height: top, turn, tilt } = POINT_LIMITS;
    points.push({
      forward: clamp(f, -across, across),
      right: clamp(r, -across, across),
      height: clamp(h, 0, top),
      // Points saved before pieces turned along a path lie across the robot.
      yaw: clamp(number(yaw) ?? 0, -turn, turn),
      pitch: clamp(number(pitch) ?? 0, -tilt, tilt),
    });
  }
  return points;
}

/**
 * Every subsystem is a box the robot's designer sizes and places freely.
 * x runs back (-) to front (+), z runs left (-) to right (+), and bottom is
 * the height of the box's underside above the floor when the robot is at rest.
 */
export interface Shape {
  x: number;
  z: number;
  bottom: number;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  color: string;
}

/** The builder's first category on every subsystem: where its box is, how it is turned, its size and color. */
export const SHAPE_SECTION = 'Shape and position';

/** Puts fields in one of the builder's categories. */
export const inSection = (section: string, fields: FieldSpec[]): FieldSpec[] => fields.map((field) => ({ ...field, section }) as FieldSpec);

/**
 * Position (x forward, y up, z right), then for a part that can be turned any
 * way its rotation, then size (length, width, height), then color: in the
 * builder's order.
 */
export function shapeFields(color: string, turns = false): FieldSpec[] {
  const section = SHAPE_SECTION;
  const step = 0.01;
  const at = (part: string) => ({ row: { name: 'Position', part }, section });
  const size = (part: string) => ({ row: { name: 'Shape', part }, section });
  return [
    { key: 'x', label: 'Position, back to front', kind: 'number', default: 0, min: -1, max: 1, step, unit: 'm', ...at('x') },
    { key: 'bottom', label: 'Height off the floor', kind: 'number', default: 0.3, min: 0, max: 1.6, step, unit: 'm', ...at('y') },
    { key: 'z', label: 'Position, left to right', kind: 'number', default: 0, min: -1, max: 1, step, unit: 'm', ...at('z') },
    ...(turns ? turnFields() : []),
    { key: 'sizeX', label: 'Length', kind: 'number', default: 0.3, min: 0.02, max: 1.2, step, unit: 'm', ...size('length') },
    { key: 'sizeZ', label: 'Width', kind: 'number', default: 0.3, min: 0.02, max: 1.2, step, unit: 'm', ...size('width') },
    { key: 'sizeY', label: 'Height', kind: 'number', default: 0.3, min: 0.02, max: 1.4, step, unit: 'm', ...size('height') },
    { key: 'color', label: 'Color', kind: 'color', default: color, section },
  ];
}

/**
 * How a part is turned, in degrees. As if it faced forward, its front is
 * tilted up and then its left side tipped up, both about the robot's own axes,
 * and then it is turned about the up axis. So a part tilted to point straight
 * down still leans to the side.
 */
export interface Turn {
  yaw: number;
  pitch: number;
  roll: number;
}

/** Fields that turn a part any way at all, for parts that only sit there (lights, structures). */
export function turnFields(): FieldSpec[] {
  const angle = { kind: 'number' as const, default: 0, min: -180, max: 180, step: 1, unit: '°', section: SHAPE_SECTION };
  const row = (part: string) => ({ row: { name: 'Rotation', part } });
  return [
    { key: 'yaw', label: 'Turn (about the up axis)', ...angle, ...row('vertical') },
    { key: 'pitch', label: 'Tilt (front up or down)', ...angle, ...row('front') },
    { key: 'roll', label: 'Roll (side up or down)', ...angle, ...row('side') },
  ];
}

const RAD = Math.PI / 180;

/** A point in a part's own space, turned the way the part is (tilt, then side, then turn, as the renderer draws it). */
export function turnPoint(p: Vec3, turn: Turn): Vec3 {
  const [y, z, x] = [turn.yaw * RAD, turn.pitch * RAD, turn.roll * RAD];
  // Pitch about z, then roll about x, then yaw about y.
  const a = v3(p.x * Math.cos(z) - p.y * Math.sin(z), p.x * Math.sin(z) + p.y * Math.cos(z), p.z);
  const b = v3(a.x, a.y * Math.cos(x) - a.z * Math.sin(x), a.y * Math.sin(x) + a.z * Math.cos(x));
  return v3(b.x * Math.cos(y) + b.z * Math.sin(y), b.y, -b.x * Math.sin(y) + b.z * Math.cos(y));
}

/**
 * The same turn as a quaternion, for physics. With rollAlong, the roll is
 * instead about the part's own length after it is turned and tilted: how a
 * climb's end turn has always been set.
 */
export function turnQuat(turn: Turn, rollAlong = false): { x: number; y: number; z: number; w: number } {
  type Q = [number, number, number, number];
  const mul = (a: Q, b: Q): Q => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const half = (deg: number) => (deg * RAD) / 2;
  const qy: Q = [0, Math.sin(half(turn.yaw)), 0, Math.cos(half(turn.yaw))];
  const qz: Q = [0, 0, Math.sin(half(turn.pitch)), Math.cos(half(turn.pitch))];
  const qx: Q = [Math.sin(half(turn.roll)), 0, 0, Math.cos(half(turn.roll))];
  const [x, y, z, w] = rollAlong ? mul(mul(qy, qz), qx) : mul(mul(qy, qx), qz);
  return { x, y, z, w };
}

/**
 * The same turn as Three.js Euler angles (roll about x, yaw about y, pitch
 * about z) need this order. Only a side tipped straight up (±90°) makes tilt
 * and turn the same spin, which parts rarely need; tilted straight down or
 * turned a quarter, all three still do different things.
 */
export const TURN_ORDER = 'YXZ';

/** How far a turned box reaches above (and below) its centre. */
export function turnedHalfHeight(size: [number, number, number], turn: Turn): number {
  return (
    Math.abs(turnPoint(v3(size[0] / 2, 0, 0), turn).y) +
    Math.abs(turnPoint(v3(0, size[1] / 2, 0), turn).y) +
    Math.abs(turnPoint(v3(0, 0, size[2] / 2), turn).y)
  );
}

/** A box the renderer draws for a subsystem. The subsystem moves and shows or hides it. */
export interface PartView {
  /** A box, or an upright drum whose two diameters are the first and last sizes. */
  shape?: 'box' | 'cylinder' | 'sphere' | 'gear';
  /**
   * A box with its corners cut: its outline seen from above, scaled to a box
   * of size 1, so it stretches with the part's size like any box.
   */
  outline?: { x: number; z: number }[];
  /** Lights: drawn glowing in their color, which can change from moment to moment. */
  glow?: boolean;
  /** Netting: drawn see-through, with a diamond grid that stretches with the part. */
  pattern?: 'net';
  /** For netting: the grid's color, and the color and strength (0 to 1) of the see-through panels. */
  netColors?: { line: string; tint: string; opacity: number };
  /**
   * A shape that changes with the part's size, such as a net stretching out
   * of a hopper with cut corners: its outline seen from above, for a size,
   * scaled to a box of size 1. Worked out wherever the part is drawn, so it
   * follows the size on every player's screen.
   */
  shapeAt?: (size: [number, number, number]) => { x: number; z: number }[];
  size: [number, number, number];
  color: string;
  opacity?: number;
  /** Centre, in the robot's own space. */
  position: Vec3;
  /** Radians, as a Turn: pitch front up, then roll left side up, then yaw about the robot's up axis. */
  yaw: number;
  pitch: number;
  roll?: number;
  visible: boolean;
  /** A game piece shown held, or a marker: not part of the mechanism, so it does not blink with it in the builder. */
  notMechanism?: boolean;
  /** A hopper's fuel level, left out in games that draw each held ball instead. */
  level?: boolean;
}

export interface SubsystemContext {
  sim: SimWorld;
  robot: SimRobot;
  input: DriverInput;
  dt: number;
}

export interface Subsystem {
  readonly type: string;
  readonly parts: PartView[];
  step(ctx: SubsystemContext): void;
  /** Returns the mechanism to its starting position. */
  reset(): void;
  /** How many game pieces this subsystem lets the robot hold right now. */
  capacity?(): number;
  /** For mechanisms that lift weight, such as an elevator: how far they raise the robot's centre of mass right now, in metres. */
  comLift?(): number;
  /** For mechanisms that pick pieces up: whether it is asking for a piece of this shape right now, such as from a human player. */
  wantsPiece?(shape: PieceShape): boolean;
  /** For gear holders: takes a gear handed to it, as by a human player. False when it cannot. */
  giveGear?(sim: SimWorld, piece: number): boolean;
  /** For gear holders: where the slot opens, in the world, and the way it faces. */
  slot?(): { mouth: Vec3; facing: Vec3 };
  /** For intakes: one of two or more used in turn, which the switch-intake key swaps between. */
  readonly switchable?: boolean;
  /** For intakes: the side of the robot it takes pieces in on, judged from where it is. */
  readonly intakeSide?: Side;
  /** For hoppers that grow toward the intake in use: how far out the extension is on this side, 0 to 1. Read from its parts. */
  outToward?(side: Side): number;
  /** For hoppers: the share, 0 to 1, by which the weight of the fuel in it slows the robot's intakes. */
  intakeDrag?(): number;
  /** Whether a deployable mechanism is currently out. */
  readonly deployed?: boolean;
  /** For mechanisms that come out: how far out they are right now, from 0 (put away) to 1 (all the way out). Read from its parts, so it holds on a player's copy too. */
  deployFraction?(): number;
  /** For hoppers that keep their fuel loose: true. */
  readonly physical?: boolean;
  /** For hoppers that keep their fuel loose: the space inside it right now, in the robot's own space. Read from its parts. */
  container?(): { center: Vec3; size: Vec3 } | null;
  /** For hoppers that keep their fuel loose: puts a piece the robot has just taken in at the top. */
  dropIn?(sim: SimWorld, piece: number): void;
  /**
   * For mechanisms the whole robot has to point: the turn rate they want, in
   * radians per second counter-clockwise, or null when they have no say.
   * Asked only while the shoot button is held.
   */
  chassisTurn?(ctx: SubsystemContext): number | null;
  /** For hoppers: open on top, so fuel falling onto it drops straight in. */
  readonly openTop?: boolean;
  /** For shooters: whether it is firing right now, and whether at a spot to pass to rather than its goal. */
  readonly shooting?: boolean;
  readonly passing?: boolean;
  /** For climbers: the tower level currently reached, 0 when not climbing. */
  readonly climbLevel?: number;
  /**
   * For mechanisms an intake passes pieces on to, such as an end effector:
   * whether it takes a piece of this shape from an intake right now. On a
   * robot with one, its intakes pick up only the pieces it takes.
   */
  receives?(shape: PieceShape, pieces: PieceSet): boolean;
  /** Takes a piece an intake has just caught, at `from` in the robot's own space, with its length along `axis` there (for a coral). */
  receive?(piece: number, from: Vec3, axis: Vec3): void;
  /** For intakes: where pieces come in, in the robot's own space. */
  readonly mouth?: Vec3;
  /**
   * For mechanisms that rise or come out, such as an elevator: how high off
   * the carpet any part of it can ever reach, all the way out. Others reach
   * as high as their parts do as they start.
   */
  fullHeight?(): number;
}

export interface SubsystemEnv {
  world: World;
  robot: SimRobot;
  /** Shown in the builder: mechanisms show what they do, such as the path a piece takes, even with nothing to do it with. */
  showcase?: boolean;
  /** The game keeps the fuel in hoppers loose, as real balls that can spill out. */
  physicalHoppers?: boolean;
}

export interface SubsystemSpec {
  type: string;
  label: string;
  description: string;
  fields: FieldSpec[];
  /**
   * Fills in settings a robot file leaves out with values that suit its
   * chassis, and converts files written before subsystems were free boxes.
   */
  upgrade(def: SubsystemDef, chassis: ChassisDef): SubsystemDef;
  create(def: SubsystemDef, env: SubsystemEnv): Subsystem;
}

const SIDE_NAMES: Side[] = ['front', 'back', 'left', 'right'];

/** Reads a subsystem's settings from robot data, filling defaults and clamping to each field's limits. */
export function resolveSettings<T>(spec: SubsystemSpec, def: SubsystemDef, chassis: ChassisDef): T {
  return resolveFields<T>(spec.fields, spec.upgrade(def, chassis));
}

/** Reads a set of fields from untrusted data, filling defaults and clamping numbers to their limits. */
export function resolveFields<T>(fields: FieldSpec[], data: Record<string, unknown>): T {
  const settings: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = data[field.key];
    if (field.kind === 'number') {
      const value = typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, field.min, field.max) : field.default;
      settings[field.key] = field.step === 1 ? Math.round(value) : value;
    } else if (field.kind === 'boolean') {
      settings[field.key] = typeof raw === 'boolean' ? raw : field.default;
    } else if (field.kind === 'choice') {
      settings[field.key] = field.options.some((option) => option.value === raw) ? raw : field.default;
    } else if (field.kind === 'points') {
      settings[field.key] = pathPoints(raw, field.max) ?? field.default.map((point) => ({ ...point }));
    } else if (field.kind === 'table') {
      settings[field.key] = tableRows(field, raw);
    } else if (field.kind === 'conditions') {
      settings[field.key] = conditionRows(field, raw);
    } else {
      settings[field.key] = isHex(raw) ? raw : field.default;
    }
  }
  return settings as T;
}

/** A number from untrusted data, or a fallback. */
export const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** A side name from an older robot file, or a fallback. */
export const sideOr = (value: unknown, fallback: Side): Side =>
  SIDE_NAMES.includes(value as Side) ? (value as Side) : fallback;

/**
 * Footprint of a box mounted on one side of the robot: it starts `start`
 * metres from the robot's centre, runs `depth` further out and is `width` across.
 */
export function sideShape(
  side: Side,
  start: number,
  depth: number,
  width: number,
): Pick<Shape, 'x' | 'z' | 'sizeX' | 'sizeZ'> {
  const mid = start + depth / 2;
  if (side === 'front') return { x: mid, z: 0, sizeX: depth, sizeZ: width };
  if (side === 'back') return { x: -mid, z: 0, sizeX: depth, sizeZ: width };
  if (side === 'left') return { x: 0, z: -mid, sizeX: width, sizeZ: depth };
  return { x: 0, z: mid, sizeX: width, sizeZ: depth };
}

/** Centre of a shape in the robot's own space, whose origin is the middle of the frame. */
export function shapeCenter(shape: Shape, robot: SimRobot): Vec3 {
  return v3(shape.x, shape.bottom + shape.sizeY / 2 - robot.rig.rideHeight, shape.z);
}

/** The box the renderer draws for a shape. */
export function shapePart(
  shape: Shape,
  robot: SimRobot,
  options: { opacity?: number; visible?: boolean } = {},
): PartView {
  return {
    size: [shape.sizeX, shape.sizeY, shape.sizeZ],
    color: shape.color,
    opacity: options.opacity,
    position: shapeCenter(shape, robot),
    yaw: 0,
    pitch: 0,
    visible: options.visible ?? true,
  };
}

/** Turns a held button into an on/off switch that flips on each press. */
export class Toggle {
  on = false;
  private wasPressed = false;

  /** Returns true when the switch flipped this step. */
  update(pressed: boolean, allowed = true): boolean {
    const flipped = pressed && !this.wasPressed && allowed;
    this.wasPressed = pressed;
    if (flipped) this.on = !this.on;
    return flipped;
  }

  reset(): void {
    this.on = false;
    this.wasPressed = false;
  }
}
