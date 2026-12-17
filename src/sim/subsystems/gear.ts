import type { Peg } from '../../games/types';
import { frameTop, outlineOf } from '../../robots/chassis';
import type { SubsystemDef } from '../../robots/types';
import { add, conjugate, dot, quatBetween, quatMul, rotate, scale, sub, v3, type Quat, type Vec3 } from '../math';
import type { SimWorld } from '../world';
import {
  inSection,
  resolveSettings,
  shapeCenter,
  shapeFields,
  shapePart,
  type PartView,
  type Shape,
  type Subsystem,
  type SubsystemContext,
  type SubsystemEnv,
  type SubsystemSpec,
} from './types';

interface GearSettings extends Shape {
  /** The side the slot opens toward: where the peg comes in, and where a dropped gear goes out. */
  face: 'front' | 'back';
  /** Picks gears up off the carpet while the intake button is held, as well as from the human player. */
  floorPickup: boolean;
  /** How far past the slot's open side a floor pickup reaches out along the carpet, as a flap or spatula that swings down in front of it. */
  floorReach: number;
  /** How long the gear takes to come off once the peg is through it, in seconds. */
  placeTime: number;
  /** How steeply the gear stands, in degrees from lying flat: 90 is straight up on its edge. */
  standAngle: number;
  /** Which way a gear standing less than straight up leans its top: back into the robot, or out past the slot, resting on a forklift in front of it. */
  standLean: 'back' | 'out';
}

/** How far off the middle of the slot a peg can be and still find the gear's hole: the spring peg gives a little. */
const PEG_SLOP = 0.075;
/**
 * How far the peg's tip can be past the middle of the gear and still count: once through the hole,
 * the rest of its 10½ in follows it into the robot until the bumpers meet the airship.
 */
const PEG_DEPTH = 0.3;
/** How square on to the peg the slot must face: the cosine of the largest angle between them. */
const PEG_SQUARE = Math.cos((25 * Math.PI) / 180);
/** How far from the slot a gear on the carpet can be and still be picked up. */
const FLOOR_REACH = 0.05;
/** How fast a dropped gear is pushed out of the slot. */
const DROP_SPEED = 1.2;
/** How long a floor pickup takes to swing down to the carpet, or back up. */
const LOWER_TIME = 0.25;
/** The turn that stands a gear on its edge with its axle along the robot's front-to-back line. */
const AXLE_ALONG_X: Quat = quatBetween(v3(0, 1, 0), v3(1, 0, 0));

/**
 * A gear holder: a slot that holds one gear on its edge, its axle pointing
 * out of the slot's open side. A human player drops a gear into it at the
 * loading station, or, set to, it picks one up off the carpet. Driving its open
 * side onto one of the alliance's lift pegs pushes the peg through the gear's
 * hole, and the gear stays on the peg as the robot backs away. The outtake
 * button drops the gear back onto the carpet.
 */
class GearHolder implements Subsystem {
  readonly type = 'gear';
  readonly parts: PartView[];
  /** The gear it holds, by piece index, or null. */
  gear: number | null = null;
  /** How long the peg has been through the gear's hole. */
  private seated = 0;
  /** How far a floor pickup has swung down to the carpet: 0 up, 1 down. */
  private lowered = 0;
  private readonly center: Vec3;
  private readonly facing: Vec3;
  private readonly half: Vec3;

  constructor(
    private readonly settings: GearSettings,
    private readonly env: SubsystemEnv,
  ) {
    this.center = shapeCenter(settings, env.robot);
    this.facing = v3(settings.face === 'front' ? 1 : -1, 0, 0);
    this.half = v3(settings.sizeX / 2, settings.sizeY / 2, settings.sizeZ / 2);
    // The slot, see-through so the gear shows inside it, and the gear itself: 11 in across its teeth, 2 in thick, on its edge.
    const gear: PartView = {
      shape: 'gear',
      size: [0.28, 0.05, 0.28],
      color: '#e8a90c',
      position: this.center,
      yaw: this.facing.x > 0 ? 0 : Math.PI,
      // Up on its edge, leaning back into the robot or out over the slot as the holder has it.
      pitch: settings.standLean === 'out' ? (settings.standAngle * Math.PI) / 180 : Math.PI - (settings.standAngle * Math.PI) / 180,
      visible: env.showcase === true,
      notMechanism: true,
    };
    this.parts = [shapePart(settings, env.robot, { opacity: 0.45 }), gear];
  }

  /** Where the slot opens, in the world, and the way it faces. */
  slot(): { mouth: Vec3; facing: Vec3 } {
    const { robot } = this.env;
    const rot = robot.rotation();
    const mouth = add(this.center, scale(this.facing, this.half.x));
    return { mouth: add(robot.position(), rotate(rot, mouth)), facing: rotate(rot, this.facing) };
  }

  wantsPiece(shape: string): boolean {
    return shape === 'gear' && this.gear === null;
  }

  /** Takes a gear handed to it, as by a human player. False if it already has one. */
  giveGear(sim: SimWorld, piece: number): boolean {
    if (this.gear !== null) return false;
    sim.pieces.hold(piece, this.env.robot.index);
    this.gear = piece;
    this.seated = 0;
    return true;
  }

  step({ sim, robot, input, dt }: SubsystemContext): void {
    const { pieces } = sim;
    // A gear taken away by something else, such as the field being reset, is no longer held.
    if (this.gear !== null && pieces.heldBy[this.gear] !== robot.index) this.gear = null;
    this.parts[1].visible = this.gear !== null || this.env.showcase === true;
    // A floor pickup swings down only while the intake button is held with no gear, and back up with one.
    // Shown in the builder or the robot selector, it stays up, as the robot drives with it most of the time.
    const down = this.settings.floorPickup && input.intake && this.gear === null && sim.game.id !== 'garage';
    this.lowered = Math.min(1, Math.max(0, this.lowered + (down ? dt : -dt) / LOWER_TIME));

    if (this.gear === null) {
      // It takes a gear only once it has swung all the way down to the carpet.
      if (this.settings.floorPickup && input.intake && this.lowered >= 1) this.pickUp(sim);
      return;
    }
    if (input.outtake) {
      this.drop(sim);
      return;
    }
    const peg = this.pegThrough(sim.game.pegs ?? []);
    this.seated = peg ? this.seated + dt : 0;
    if (peg && this.seated >= this.settings.placeTime) this.hang(sim, peg);
  }

  /** The alliance's peg that has gone through the gear's hole right now, if any. */
  private pegThrough(pegs: Peg[]): Peg | null {
    const { robot } = this.env;
    const unturn = conjugate(robot.rotation());
    const origin = robot.position();
    const facing = rotate(robot.rotation(), this.facing);
    for (const peg of pegs) {
      if (peg.alliance !== robot.alliance) continue;
      // The slot must face back along the peg.
      if (-(facing.x * peg.out.x + facing.z * peg.out.z) < PEG_SQUARE) continue;
      const tip = rotate(unturn, sub(v3(peg.x, peg.y, peg.z), origin));
      const offset = sub(tip, this.center);
      // Its tip has reached the middle of the gear, and is close enough to the hole to have found it.
      const along = dot(offset, this.facing);
      if (along > 0.02 || along < -this.half.x - PEG_DEPTH) continue;
      if (Math.abs(offset.y) > PEG_SLOP || Math.abs(offset.z) > PEG_SLOP) continue;
      return peg;
    }
    return null;
  }

  /** Leaves the gear on a peg, part way along it, standing on its edge. */
  private hang(sim: SimWorld, peg: Peg): void {
    const piece = this.gear!;
    const at = v3(peg.x - peg.out.x * peg.length * 0.4, peg.y, peg.z - peg.out.z * peg.length * 0.4);
    sim.pieces.pin(piece, at, quatBetween(v3(0, 1, 0), v3(peg.out.x, 0, peg.out.z)));
    sim.pieces.lastRobot[piece] = this.env.robot.index;
    this.gear = null;
    this.seated = 0;
  }

  /** Lets the gear fall out of the open side of the slot. */
  private drop(sim: SimWorld): void {
    const { robot } = this.env;
    const piece = this.gear!;
    const rot = robot.rotation();
    const radius = sim.pieces.radii[piece];
    const from = add(robot.position(), rotate(rot, add(this.center, scale(this.facing, this.half.x + radius * 0.6))));
    const push = scale(rotate(rot, this.facing), DROP_SPEED);
    sim.pieces.release(piece, from, add(robot.pointVelocity(from), push), quatMul(rot, AXLE_ALONG_X));
    this.gear = null;
    this.seated = 0;
  }

  /** Takes a loose gear touching the slot. */
  private pickUp(sim: SimWorld): void {
    const { pieces } = sim;
    const { robot } = this.env;
    const origin = robot.position();
    const unturn = conjugate(robot.rotation());
    for (let i = 0; i < pieces.count; i++) {
      if (pieces.shapes[i] !== 'gear' || pieces.heldBy[i] !== -1 || pieces.pinned.has(i)) continue;
      const k = i * 3;
      if (Math.abs(pieces.cur[k] - origin.x) > 1.5 || Math.abs(pieces.cur[k + 2] - origin.z) > 1.5) continue;
      const local = rotate(unturn, sub(v3(pieces.cur[k], pieces.cur[k + 1], pieces.cur[k + 2]), origin));
      // A floor pickup swings down to the carpet, so anything under the slot, or under what reaches out past its open side, is in reach.
      const back = this.center.x - this.half.x - (this.facing.x < 0 ? this.settings.floorReach : 0);
      const front = this.center.x + this.half.x + (this.facing.x > 0 ? this.settings.floorReach : 0);
      const gapX = Math.max(0, back - local.x, local.x - front);
      const gapZ = Math.max(0, Math.abs(local.z - this.center.z) - this.half.z);
      const above = Math.max(0, local.y - (this.center.y + this.half.y));
      const reach = pieces.radii[i] * 0.5 + FLOOR_REACH;
      if (gapX ** 2 + above ** 2 + gapZ ** 2 > reach * reach) continue;
      this.giveGear(sim, i);
      return;
    }
  }

  /** How far a floor pickup has swung down to the carpet, for drawing it: 0 up, 1 down. */
  deployFraction(): number {
    return this.lowered;
  }

  reset(): void {
    this.seated = 0;
    this.lowered = 0;
  }
}

export const gearSpec: SubsystemSpec = {
  type: 'gear',
  label: 'Gear holder',
  description:
    'STEAMWORKS: holds one gear on its edge in a slot. The human player drops a gear in at the loading station; drive the open side onto your airship\'s lift peg to hang the gear on it. Outtake drops the gear. It can also pick gears off the carpet while the intake button is held.',
  fields: [
    ...shapeFields('#e8a90c'),
    ...inSection('Gears', [
      {
        key: 'face',
        label: 'Slot opens toward',
        kind: 'choice',
        default: 'front',
        options: [
          { value: 'front', label: 'Front' },
          { value: 'back', label: 'Back' },
        ],
      },
      { key: 'floorPickup', label: 'Picks gears up off the carpet', kind: 'boolean', default: false },
      {
        key: 'floorReach',
        label: 'How far the floor pickup reaches out past the slot',
        kind: 'number',
        default: 0,
        min: 0,
        max: 0.6,
        step: 0.01,
        unit: 'm',
        showIf: 'floorPickup',
      },
      { key: 'placeTime', label: 'Time to let go onto a peg', kind: 'number', default: 0.2, min: 0, max: 2, step: 0.05, unit: 's' },
      {
        key: 'standAngle',
        label: 'How steeply the gear stands, from lying flat (90° is straight up)',
        kind: 'number',
        default: 90,
        min: 45,
        max: 90,
        step: 1,
        unit: '°',
      },
      {
        key: 'standLean',
        label: 'Leaning its top',
        kind: 'choice',
        default: 'back',
        options: [
          { value: 'back', label: 'Back into the robot' },
          { value: 'out', label: 'Out, resting on a forklift in front of it' },
        ],
      },
    ]),
  ],
  upgrade: (def, chassis) => ({
    x: outlineOf(chassis).front - 0.12,
    z: 0,
    bottom: Math.max(0.18, frameTop(chassis) - 0.05),
    sizeX: 0.2,
    sizeZ: 0.32,
    sizeY: 0.32,
    ...def,
  }),
  create: (def: SubsystemDef, env) => new GearHolder(resolveSettings<GearSettings>(gearSpec, def, env.robot.def.chassis), env),
};
