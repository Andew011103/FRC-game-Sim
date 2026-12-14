import RAPIER, { type Collider } from '@dimforge/rapier3d-compat';
import { frameTop, outlineOf } from '../../robots/chassis';
import { boxOutline, hasCuts, type Point } from '../../robots/outline';
import { CORNER_FIELDS } from '../../robots/spec';
import type { SubsystemDef } from '../../robots/types';
import { add, conjugate, rotate, scale, v3, type Vec3 } from '../math';
import {
  Toggle,
  SHAPE_SECTION,
  inSection,
  numberOr,
  resolveSettings,
  shapeCenter,
  shapeFields,
  shapePart,
  sideOr,
  type PartView,
  type Shape,
  type Subsystem,
  type SubsystemContext,
  type SubsystemEnv,
  type SubsystemSpec,
} from './types';

type Direction = 'front' | 'back' | 'left' | 'right' | 'up';
type Axis = 'x' | 'y' | 'z';

interface HopperSettings extends Shape {
  round: boolean;
  openTop: boolean;
  cornerStyle: 'chamfer' | 'round';
  cornerFL: number;
  cornerFR: number;
  cornerBR: number;
  cornerBL: number;
  capacity: number;
  expandable: boolean;
  /**
   * A slide comes out when the driver presses the key. A net stretches out on
   * its own as fuel comes in past the hopper's capacity, as far as the extra
   * fuel needs, and shrinks back as it leaves.
   */
  extensionType: 'slide' | 'net';
  expandDirection: Direction;
  expandDistance: number;
  expandTime: number;
  extWidth: number;
  extHeight: number;
  extShift: number;
  extLift: number;
  expandedCapacity: number;
  /**
   * How much each piece in the hopper slows the intakes, as a share of their
   * rate: the fuel's weight bears down on what is coming in. Added up for
   * every piece, so 0.003 makes a hopper holding 40 pieces 12% slower to take more.
   */
  intakeSlowdown: number;
  netColor: string;
  netTint: string;
  /** Percent: how strongly the net's see-through panels are tinted. */
  netTintStrength: number;
}

/**
 * For each direction: the axis the extension grows along, and the two axes
 * its own "width" and "height" settings run along.
 */
const DIRECTIONS: Record<Direction, { axis: Axis; sign: number; width: Axis; height: Axis }> = {
  front: { axis: 'x', sign: 1, width: 'z', height: 'y' },
  back: { axis: 'x', sign: -1, width: 'z', height: 'y' },
  left: { axis: 'z', sign: -1, width: 'x', height: 'y' },
  right: { axis: 'z', sign: 1, width: 'x', height: 'y' },
  up: { axis: 'y', sign: 1, width: 'z', height: 'x' },
};

const FILL_COLOR = '#facc15';
/**
 * The fill level is drawn this much larger than the box it fills, on every
 * side, so none of its faces lie in the same plane as the box's (which flickers).
 */
const FILL_MARGIN = 0.012;
/** Points around a round hopper's outline, for a net that follows it. */
const DRUM_POINTS = 32;
/** A net this close to flat is drawn flat against the hopper and is not solid. */
const FLAT_NET = 0.01;
/** The most pieces that can spill out of a closing extension in one simulation step. */
const SPILL_PER_STEP = 3;

/**
 * Stores game pieces. An expanding hopper slides an extension out of one
 * face to hold more; the extension can be a different size from the hopper.
 * A yellow level shows how full it is: the hopper's own box fills first,
 * then the extension. Closing the extension spills whatever was in it.
 */
class Hopper implements Subsystem {
  readonly type = 'hopper';
  readonly parts: PartView[];
  private readonly toggle = new Toggle();
  private readonly extension: Collider | null = null;
  private readonly extensionPart: PartView | null = null;
  private readonly fill: PartView;
  private readonly extensionFill: PartView | null = null;
  /** How far out the extension is, from 0 (retracted) to 1 (fully out). */
  private extent = 0;
  /** Size and centre of the hopper's own box, in the robot's own space. */
  private readonly size: Vec3;
  private readonly center: Vec3;
  /** Size and centre of the extension as it is right now. */
  private extensionSize: Vec3;
  private extensionCenter: Vec3;
  /** Whether the extension is a net, which stretches with the fuel in it instead of sliding out. */
  private readonly net: boolean;
  private readonly robot: SubsystemEnv['robot'];
  /**
   * For a net coming out of the side of a hopper with cut corners, or of a
   * round one: the hopper's outline on that side, which the net carries out
   * with it, and how deep that rounded or cut end is. Null for a plain box.
   */
  private readonly netEnd: { points: Point[]; depth: number } | null;

  constructor(
    private readonly settings: HopperSettings,
    env: SubsystemEnv,
  ) {
    const { robot, world } = env;
    this.robot = robot;
    const shape: PartView['shape'] = settings.round ? 'cylinder' : 'box';
    // A hopper with cut corners is drawn, and fills, in its own shape.
    const outline =
      !settings.round && hasCuts(settings.sizeX, settings.sizeZ, settings)
        ? boxOutline(settings.sizeX, settings.sizeZ, settings).map((p) => ({ x: p.x / settings.sizeX, z: p.z / settings.sizeZ }))
        : undefined;
    this.size = v3(settings.sizeX, settings.sizeY, settings.sizeZ);
    this.center = shapeCenter(settings, robot);
    this.extensionSize = this.size;
    this.extensionCenter = this.center;
    this.net = settings.expandable && settings.extensionType === 'net';
    // A net the same size as the hopper takes the hopper's shape: a prism of its outline going up,
    // or its end, cut or rounded, carried out to the side.
    const sameSize = settings.extWidth === 0 && settings.extHeight === 0 && settings.extShift === 0 && settings.extLift === 0;
    const up = settings.expandDirection === 'up';
    this.netEnd = this.net && sameSize && !up ? netEndOf(settings) : null;
    const netLook: Pick<PartView, 'shape' | 'outline'> = this.net && sameSize && up ? { shape, outline } : {};
    this.parts = [{ ...shapePart(settings, robot, { opacity: 0.55 }), shape, outline }];
    const level = (): PartView => ({
      size: [this.size.x, this.size.y, this.size.z],
      color: FILL_COLOR,
      position: this.center,
      yaw: 0,
      pitch: 0,
      visible: false,
      notMechanism: true,
    });

    if (settings.expandable) {
      const shapeAt = this.netEnd ? (size: [number, number, number]) => this.netOutline(size) : undefined;
      this.extensionPart = this.net
        ? // Netting: see-through, with its own grid. It lies flat against the hopper until fuel stretches it.
          {
            ...shapePart(settings, robot, { visible: true }),
            ...netLook,
            color: '#ffffff',
            pattern: 'net',
            netColors: { line: settings.netColor, tint: settings.netTint, opacity: settings.netTintStrength / 100 },
            shapeAt,
          }
        : { ...shapePart(settings, robot, { opacity: 0.8, visible: false }) };
      this.parts.push(this.extensionPart);
      // The extension is solid, so an expanded robot really is bigger.
      this.extension = world.createCollider(
        RAPIER.ColliderDesc.cuboid(settings.sizeX / 2, settings.sizeY / 2, settings.sizeZ / 2)
          .setDensity(0)
          .setFriction(0.25)
          .setCollisionGroups(robot.movingGroups),
        robot.body,
      );
      this.apply();
    }

    this.fill = { ...level(), shape, outline };
    this.parts.push(this.fill);
    if (settings.expandable) {
      // The fuel in a shaped net takes the net's shape, just inside it.
      const netEnd = this.netEnd;
      this.extensionFill = {
        ...level(),
        ...(this.net ? netLook : {}),
        ...(netEnd ? { shapeAt: (size: [number, number, number]) => this.netOutline(size, FILL_MARGIN) } : {}),
      };
      this.parts.push(this.extensionFill);
    }
  }

  /**
   * The outline of a net carrying a cut or rounded hopper end out with it,
   * seen from above and scaled to its size: the hopper's own end, then the
   * same end moved out by the net's length. `grow` is added back to the size
   * first, for the fuel level, which is drawn a little smaller than the net.
   */
  private netOutline(size: [number, number, number], grow = 0): { x: number; z: number }[] {
    const end = this.netEnd!;
    // Only ever to the side: a net going up keeps the hopper's own outline.
    const { sign } = DIRECTIONS[this.settings.expandDirection];
    const axis = DIRECTIONS[this.settings.expandDirection].axis as 'x' | 'z';
    const across = axis === 'x' ? 'z' : 'x';
    const box = { x: size[0] + grow, z: size[2] + grow };
    const length = Math.max(0, box[axis] - end.depth);
    // The net's middle, along the way it grows, from the hopper's middle.
    const middle = sign * (this.size[axis] / 2 - end.depth + box[axis] / 2);
    const moved = end.points.map((point) => ({ ...point, [axis]: point[axis] + sign * length }));
    return [...end.points, ...moved.reverse()].map((point) => ({
      [axis]: (point[axis] - middle) / box[axis],
      [across]: point[across] / box[across],
    })) as { x: number; z: number }[];
  }

  get deployed(): boolean {
    return this.toggle.on;
  }

  get openTop(): boolean {
    return this.settings.openTop;
  }

  /** An open top catches loose fuel resting on or falling onto it, as long as the robot has room. */
  private catchFromAbove({ sim, robot }: SubsystemContext): void {
    const { pieces } = sim;
    if (robot.held.length >= robot.capacity()) return;
    const s = this.settings;
    const position = robot.position();
    const unturn = conjugate(robot.rotation());
    const top = this.center.y + s.sizeY / 2;
    for (let i = 0; i < pieces.count && robot.held.length < robot.capacity(); i++) {
      if (pieces.heldBy[i] !== -1) continue;
      const k = i * 3;
      // Quick check first: only pieces near the robot are worth turning into its own space.
      if (Math.abs(pieces.cur[k] - position.x) > 1.5 || Math.abs(pieces.cur[k + 2] - position.z) > 1.5) continue;
      const local = rotate(unturn, v3(pieces.cur[k] - position.x, pieces.cur[k + 1] - position.y, pieces.cur[k + 2] - position.z));
      const radius = pieces.radii[i];
      const over = s.round
        ? ((local.x - this.center.x) / (s.sizeX / 2)) ** 2 + ((local.z - this.center.z) / (s.sizeZ / 2)) ** 2 <= 1
        : Math.abs(local.x - this.center.x) <= s.sizeX / 2 && Math.abs(local.z - this.center.z) <= s.sizeZ / 2;
      const atTop = local.y >= top - radius && local.y <= top + radius * 1.5;
      // Not a piece being thrown up and away past it.
      if (over && atTop && pieces.bodies[i].linvel().y <= 0.5) robot.store(sim, i);
    }
  }

  /** How much the fuel in this hopper slows the intakes: its share of what the robot holds, times the slowdown for each piece. */
  intakeDrag(): number {
    const robot = this.robot;
    const mine = robot.held.length * (this.capacity() / Math.max(1, robot.capacity()));
    return this.settings.intakeSlowdown * mine;
  }

  /** The extra room only counts once the hopper is all the way out. A net always has it: it stretches to make room. */
  capacity(): number {
    return this.net || this.extent >= 1 ? this.settings.expandedCapacity : this.settings.capacity;
  }

  step(ctx: SubsystemContext): void {
    if (this.settings.openTop) this.catchFromAbove(ctx);
    const { robot, input, dt } = ctx;
    const s = this.settings;
    const extra = Math.max(0, s.expandedCapacity - s.capacity);
    // This hopper's share of what the robot holds. Its own box fills first, then its extension.
    const mine = robot.held.length * (this.capacity() / Math.max(1, robot.capacity()));
    if (this.net) {
      // A net stretches as far as the fuel past the hopper's capacity needs, easing there in its expand time.
      const goal = extra > 0 ? Math.min(1, Math.max(0, mine - s.capacity) / extra) : 0;
      if (this.extent !== goal) {
        const change = dt / s.expandTime;
        this.extent = goal > this.extent ? Math.min(goal, this.extent + change) : Math.max(goal, this.extent - change);
        this.apply();
      }
    } else if (this.extension) {
      this.toggle.update(input.deploy);
      const goal = this.toggle.on ? 1 : 0;
      if (this.extent !== goal) {
        const change = dt / s.expandTime;
        this.extent = goal > this.extent ? Math.min(1, this.extent + change) : Math.max(0, this.extent - change);
        this.apply();
      }
      // As the extension closes, whatever no longer fits spills out of it. The hopper itself stays full.
      if (!this.toggle.on) {
        const room = robot.capacity() - this.capacity() + s.capacity + Math.round(extra * this.extent);
        for (let i = 0; i < SPILL_PER_STEP && robot.held.length > room; i++) this.spill(ctx);
      }
    }

    showLevel(this.fill, this.size, this.center, Math.min(1, mine / s.capacity));
    if (this.extensionFill && this.net) {
      // A net only holds what stretched it, so whatever of it is out is full: one yellow shape with the hopper.
      // The level sits just inside the netting, so the grid shows over it.
      showLevel(this.extensionFill, this.extensionSize, this.extensionCenter, this.extent > 0.01 ? 1 : 0, -FILL_MARGIN);
    } else if (this.extensionFill) {
      const over = this.extent > 0 && extra > 0 ? Math.min(1, Math.max(0, mine - s.capacity) / extra) : 0;
      showLevel(this.extensionFill, this.extensionSize, this.extensionCenter, over);
    }
  }

  /** Drops one held piece out of the open end of the extension (or of the hopper, once that has closed). */
  private spill({ sim, robot }: SubsystemContext): void {
    const piece = robot.takePiece();
    if (piece === undefined) return;
    const { axis, sign, width, height } = DIRECTIONS[this.settings.expandDirection];
    const open = this.extent > 0;
    const size = open ? this.extensionSize : this.size;
    const local = { ...(open ? this.extensionCenter : this.center) };
    const radius = sim.pieces.radii[piece];
    const scatter = (span: number): number => (sim.random() - 0.5) * Math.max(0, span - 2 * radius);
    local[axis] += sign * (size[axis] / 2 + radius + 0.03);
    local[width] += scatter(size[width]);
    local[height] += scatter(size[height]);
    // Tipped out along the way the extension points, a little to either side. Upward ones are tossed clear.
    const push = v3();
    push[axis] = sign * (axis === 'y' ? 2 : 1 + sim.random());
    push[width] = (sim.random() - 0.5) * (axis === 'y' ? 3 : 1);
    push[height] = (sim.random() - 0.5) * (axis === 'y' ? 3 : 1);
    const rot = robot.rotation();
    const from = add(robot.position(), rotate(rot, local));
    sim.pieces.release(piece, from, add(robot.pointVelocity(from), rotate(rot, push)));
  }

  reset(): void {
    this.toggle.reset();
    this.extent = 0;
    this.apply();
  }

  /** Sizes and places the extension for how far out it currently is. */
  private apply(): void {
    const part = this.extensionPart;
    if (!this.extension || !part) return;
    const s = this.settings;
    const length = Math.max(FLAT_NET, s.expandDistance * this.extent);
    // A net is always there, lying flat on the hopper when empty; it is only solid once it holds something.
    const out = this.net || this.extent > 0;
    part.visible = out;
    this.extension.setEnabled(this.net ? length > FLAT_NET * 2 : out);
    if (!out) return;

    const { axis, sign, width, height } = DIRECTIONS[s.expandDirection];
    const size = { ...this.size };
    const center = { ...this.center };
    // Zero means "the same as the hopper" for the extension's own width and height.
    if (s.extWidth > 0) size[width] = s.extWidth;
    if (s.extHeight > 0) size[height] = s.extHeight;
    // A net carrying a cut or rounded end starts where that end begins, inside the hopper's box.
    const depth = this.netEnd?.depth ?? 0;
    size[axis] = length + depth;
    center[axis] += sign * (this.size[axis] / 2 - depth + (length + depth) / 2);
    center[width] += s.extShift;
    center[height] += s.extLift;

    this.extensionSize = size;
    this.extensionCenter = center;
    part.size = [size.x, size.y, size.z];
    part.position = center;
    this.extension.setHalfExtents(scale(size, 0.5));
    this.extension.setTranslationWrtParent(center);
  }
}

/**
 * Draws a fill level on a box: a thin line along the bottom when nearly
 * empty, the whole box when full, and nothing at all when empty.
 */
function showLevel(part: PartView, box: Vec3, center: Vec3, fraction: number, margin = FILL_MARGIN): void {
  const full = box.y + margin;
  const height = Math.max(0.012, fraction * full);
  part.visible = fraction > 0;
  part.size = [Math.max(0.002, box.x + margin), height, Math.max(0.002, box.z + margin)];
  part.position = v3(center.x, center.y - full / 2 + height / 2, center.z);
}

/**
 * A hopper's end on the side a net comes out of, when that end is cut or
 * rounded: its outline points there, in order from one side to the other, and
 * how deep the cut or rounded part is. Null when that end is square.
 */
function netEndOf(s: HopperSettings): { points: Point[]; depth: number } | null {
  const { sign } = DIRECTIONS[s.expandDirection];
  const axis = DIRECTIONS[s.expandDirection].axis as 'x' | 'z';
  const across = axis === 'x' ? 'z' : 'x';
  const half = (axis === 'x' ? s.sizeX : s.sizeZ) / 2;
  const halfAcross = (axis === 'x' ? s.sizeZ : s.sizeX) / 2;
  let points: Point[];
  let depth: number;
  if (s.round) {
    // A drum: its whole far half is round.
    points = Array.from({ length: DRUM_POINTS }, (_, i) => {
      const angle = (i / DRUM_POINTS) * Math.PI * 2;
      return { x: (Math.cos(angle) * s.sizeX) / 2, z: (Math.sin(angle) * s.sizeZ) / 2 };
    });
    depth = half;
  } else {
    if (!hasCuts(s.sizeX, s.sizeZ, s)) return null;
    points = boxOutline(s.sizeX, s.sizeZ, s);
    // How far back from the end the cuts start, going by where the outline leaves the sides.
    const onSides = points.filter((point) => Math.abs(point[across]) >= halfAcross - 1e-6 && sign * point[axis] > 0);
    depth = half - Math.min(half, ...onSides.map((point) => sign * point[axis]));
  }
  if (depth < 1e-4) return null;
  // The points at that end, in order, starting just after the outline comes round onto it.
  const far = points.map((point) => sign * point[axis] >= half - depth - 1e-6);
  const start = far.findIndex((isFar, i) => isFar && !far[(i - 1 + far.length) % far.length]);
  if (start < 0) return null;
  const end: Point[] = [];
  for (let i = 0; i < points.length && far[(start + i) % points.length]; i++) end.push(points[(start + i) % points.length]);
  return end.length >= 2 ? { points: end, depth } : null;
}

const whenExpandable = { showIf: 'expandable' } as const;
const whenNet = { showIf: 'expandable', showWhen: { key: 'extensionType', value: 'net' } } as const;
/** The extension's size, as one row in the builder: 0 keeps the hopper's own. */
const EXTENSION_SIZE = "Extension size, 0 keeps the hopper's";

export const hopperSpec: SubsystemSpec = {
  type: 'hopper',
  label: 'Hopper',
  description:
    'Holds collected game pieces and shows how full the robot is. Can optionally slide out an extension, of any size, for extra room.',
  fields: [
    ...shapeFields('#475569'),
    ...inSection(SHAPE_SECTION, [
      { key: 'round', label: 'Round (a drum; length and width are its two diameters)', kind: 'boolean', default: false },
      {
        key: 'openTop',
        label: 'Open top: fuel falling onto it drops straight in (and taking fuel from the hub before it lands is a foul)',
        kind: 'boolean',
        default: false,
      },
      ...CORNER_FIELDS,
    ]),
    ...inSection('Capacity', [
      { key: 'capacity', label: 'Capacity', kind: 'number', default: 20, min: 1, max: 200, step: 1, unit: 'pieces' },
      {
        key: 'intakeSlowdown',
        label: 'Intake slowdown for each piece held (0.003 = each one makes the intake 0.3% slower)',
        kind: 'number',
        default: 0.003,
        min: 0,
        max: 0.05,
        step: 0.001,
      },
    ]),
    ...inSection('Expansion', [
    { key: 'expandable', label: 'Expands', kind: 'boolean', default: false },
    {
      key: 'extensionType',
      label: 'Extension',
      kind: 'choice',
      default: 'slide',
      options: [
        { value: 'slide', label: 'Slides out with the expand key' },
        { value: 'net', label: 'Net: stretches by itself as fuel comes in past capacity' },
      ],
      ...whenExpandable,
    },
    {
      key: 'expandDirection',
      label: 'Expands toward',
      kind: 'choice',
      default: 'back',
      options: [
        { value: 'front', label: 'Front' },
        { value: 'back', label: 'Back' },
        { value: 'left', label: 'Left' },
        { value: 'right', label: 'Right' },
        { value: 'up', label: 'Up' },
      ],
      ...whenExpandable,
    },
    { key: 'expandDistance', label: 'Grows by (a net, when full)', kind: 'number', default: 0.3, min: 0.02, max: 0.8, step: 0.01, unit: 'm', ...whenExpandable },
    { key: 'expandTime', label: 'Time to expand (a net, to catch up with the fuel)', kind: 'number', default: 0.4, min: 0.05, max: 2, step: 0.05, unit: 's', ...whenExpandable },
    {
      key: 'extWidth',
      label: 'Extension width (0 = as hopper)',
      kind: 'number',
      default: 0,
      min: 0,
      max: 1.2,
      step: 0.01,
      unit: 'm',
      row: { name: EXTENSION_SIZE, part: 'width' },
      ...whenExpandable,
    },
    {
      key: 'extHeight',
      label: 'Extension height (0 = as hopper)',
      kind: 'number',
      default: 0,
      min: 0,
      max: 1.4,
      step: 0.01,
      unit: 'm',
      row: { name: EXTENSION_SIZE, part: 'height' },
      ...whenExpandable,
    },
    {
      key: 'extShift',
      label: 'Extension moved sideways',
      kind: 'number',
      default: 0,
      min: -0.6,
      max: 0.6,
      step: 0.01,
      unit: 'm',
      row: { name: 'Extension moved', part: 'sideways' },
      ...whenExpandable,
    },
    { key: 'extLift', label: 'Extension moved up', kind: 'number', default: 0, min: -0.6, max: 0.6, step: 0.01, unit: 'm', row: { name: 'Extension moved', part: 'up' }, ...whenExpandable },
    { key: 'expandedCapacity', label: 'Capacity when expanded', kind: 'number', default: 40, min: 1, max: 200, step: 1, unit: 'pieces', ...whenExpandable },
    { key: 'netColor', label: 'Net color', kind: 'color', default: '#111111', ...whenNet },
    { key: 'netTint', label: 'Net tint', kind: 'color', default: '#e5e7eb', ...whenNet },
    { key: 'netTintStrength', label: 'Net tint strength', kind: 'number', default: 28, min: 0, max: 90, step: 1, unit: '%', ...whenNet },
    ]),
  ],
  upgrade: (def, chassis) => {
    const upgraded: SubsystemDef = {
      x: 0,
      z: 0,
      bottom: frameTop(chassis),
      sizeX: chassis.length * 0.86,
      sizeY: 0.16,
      sizeZ: chassis.width * 0.86,
      ...def,
    };
    // Older files measured the expansion from the outside of the bumper on a named side.
    if (def.expandDirection === undefined && def.expandSide !== undefined) {
      const side = sideOr(def.expandSide, 'back');
      const { axis, sign } = DIRECTIONS[side];
      const face = sign * numberOr(upgraded[axis], 0) + numberOr(upgraded[axis === 'x' ? 'sizeX' : 'sizeZ'], 0) / 2;
      upgraded.expandDirection = side;
      upgraded.expandDistance = Math.max(0, outlineOf(chassis)[side] - face) + numberOr(def.expandDistance, 0.25);
    }
    return upgraded;
  },
  create: (def: SubsystemDef, env) =>
    new Hopper(resolveSettings<HopperSettings>(hopperSpec, def, env.robot.def.chassis), env),
};
