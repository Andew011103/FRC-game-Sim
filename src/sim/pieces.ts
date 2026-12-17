import RAPIER, { type RigidBody, type World } from '@dimforge/rapier3d-compat';
import type { PieceGroup, PieceShape } from '../games/types';
import { CORE_GROUPS, PIECE_GROUPS } from './groups';
import { quatFromEuler, v3, type Quat, type Vec3 } from './math';

/** heldBy value for a piece that is loose on the field. */
const LOOSE = -1;
/** heldBy value for a piece that has left the field, for example into a human player's hands. */
export const OFF_FIELD = -3;
/** heldBy value for a spare piece waiting to be preloaded into a robot. */
const RESERVE = -2;
/** Steps after which a shot piece that never reached the floor stops showing its effect. */
const LAUNCH_STEPS = 360;
/** A tube is built as this many flat walls round an open middle, so it can slide over a post. */
const TUBE_SIDES = 8;
/** How thick a tube's walls are: thicker than real pipe, so fast pieces cannot pass through them. */
const TUBE_WALL = 0.012;
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

/**
 * Every game piece in a match. A piece is either loose (a live physics
 * body) or held inside a robot (its body is switched off until it is released).
 */
export class PieceSet {
  readonly bodies: RigidBody[] = [];
  readonly radii: number[] = [];
  /** Each piece's mass in kilograms, which a robot carries when it holds the piece. */
  readonly masses: number[] = [];
  readonly colors: string[] = [];
  /** Each piece's shape, and a tube's length or a gear's thickness (0 for a ball). */
  readonly shapes: PieceShape[] = [];
  readonly lengths: number[] = [];
  /** Index of the robot holding each piece, -1 when loose, -2 when in reserve. */
  readonly heldBy: number[] = [];
  /** The robot that last had each piece inside it, or -1. Says whose score a piece is when it lands in a goal. */
  readonly lastRobot: number[] = [];
  /**
   * The robot that shot each piece, while it is still in the air, or -1. Only
   * for drawing: a shot piece shows its shooter's game piece effect until it lands.
   */
  readonly launchedBy: number[] = [];
  private readonly launchAge: number[] = [];
  /** Positions before and after the latest step, three numbers per piece. */
  readonly prev: Float32Array;
  readonly cur: Float32Array;
  /** Pieces fixed where they were set out, such as algae wedged in a reef, until a robot reaches them. */
  readonly fixed = new Set<number>();
  /** Pieces hung where a robot put them, such as a gear on a peg: held still there, whatever touches them, until taken or let go. */
  readonly pinned = new Set<number>();
  /** Rotations before and after the latest step, four numbers (x, y, z, w) per piece. */
  readonly prevRot: Float32Array;
  readonly curRot: Float32Array;

  /** reserve is how many spare pieces to create for robots to start with. */
  constructor(world: World, groups: PieceGroup[], reserve = 0) {
    for (const group of groups) {
      for (const [x, z] of group.positions) this.create(world, group, v3(x, group.radius, z), IDENTITY, LOOSE, false);
      for (const { at, rotation, held } of group.placed ?? []) {
        this.create(world, group, v3(...at), rotation ? quatFromEuler(...rotation) : IDENTITY, LOOSE, true);
        if (held) {
          this.fixed.add(this.count - 1);
          this.bodies[this.count - 1].setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, false);
        }
      }
      for (let i = 0; i < (group.stock ?? 0); i++) this.create(world, group, v3(0, -5, 0), IDENTITY, OFF_FIELD, false);
    }
    if (groups.length > 0) {
      for (let i = 0; i < reserve; i++) this.create(world, groups[0], v3(0, groups[0].radius, 0), IDENTITY, RESERVE, false);
    }
    this.prev = new Float32Array(this.count * 3);
    this.cur = new Float32Array(this.count * 3);
    this.prevRot = new Float32Array(this.count * 4);
    this.curRot = new Float32Array(this.count * 4);
    this.capture();
    this.prev.set(this.cur);
    this.prevRot.set(this.curRot);
  }

  get count(): number {
    return this.bodies.length;
  }

  /** Call after each physics step to record where every loose piece is. */
  capture(): void {
    this.prev.set(this.cur);
    this.prevRot.set(this.curRot);
    for (let i = 0; i < this.count; i++) {
      if (this.heldBy[i] !== LOOSE) continue;
      const t = this.bodies[i].translation();
      this.cur[i * 3] = t.x;
      this.cur[i * 3 + 1] = t.y;
      this.cur[i * 3 + 2] = t.z;
      const r = this.bodies[i].rotation();
      this.curRot[i * 4] = r.x;
      this.curRot[i * 4 + 1] = r.y;
      this.curRot[i * 4 + 2] = r.z;
      this.curRot[i * 4 + 3] = r.w;
      // A shot is over once it reaches the floor, or after a few seconds caught on something.
      if (this.launchedBy[i] >= 0 && (t.y <= this.radii[i] + 0.03 || ++this.launchAge[i] > LAUNCH_STEPS)) this.launchedBy[i] = -1;
    }
  }

  position(i: number): Vec3 {
    return v3(this.cur[i * 3], this.cur[i * 3 + 1], this.cur[i * 3 + 2]);
  }

  rotation(i: number): Quat {
    return { x: this.curRot[i * 4], y: this.curRot[i * 4 + 1], z: this.curRot[i * 4 + 2], w: this.curRot[i * 4 + 3] };
  }

  /** Lets a piece fixed where it was set out move freely, as when a robot knocks it. */
  free(i: number): void {
    if (!this.fixed.delete(i) && !this.pinned.delete(i)) return;
    const body = this.bodies[i];
    for (let c = 0; c < body.numColliders(); c++) body.collider(c).setSensor(false);
    body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
  }

  /** Hangs a piece still at a position, turned as given, as a gear a robot has put on a peg. */
  pin(i: number, position: Vec3, rotation: Quat): void {
    this.release(i, position, v3(), rotation);
    this.pinned.add(i);
    this.bodies[i].setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
  }

  /** Slides a pinned piece to a new position by the next step, as a gear lifted up the airship. */
  moveTo(i: number, position: Vec3): void {
    if (!this.pinned.has(i)) return;
    const body = this.bodies[i];
    // On its way up it passes through whatever is in the way rather than shoving it.
    for (let c = 0; c < body.numColliders(); c++) body.collider(c).setSensor(true);
    body.setNextKinematicTranslation(position);
  }

  /** Takes a loose piece off the field and into a robot. */
  hold(i: number, robotIndex: number): void {
    this.free(i);
    this.bodies[i].setEnabled(false);
    this.heldBy[i] = robotIndex;
    this.launchedBy[i] = -1;
    if (robotIndex >= 0) this.lastRobot[i] = robotIndex;
  }

  /** Hands a spare piece to a robot. Returns its index, or undefined when none are left. */
  takeReserve(robotIndex: number): number | undefined {
    const i = this.heldBy.indexOf(RESERVE);
    if (i === -1) return undefined;
    this.heldBy[i] = robotIndex;
    this.lastRobot[i] = robotIndex;
    return i;
  }

  /** Puts a piece on the field at a position, moving at a velocity, and turned as given (a tube's length along its x axis). */
  release(i: number, position: Vec3, velocity: Vec3, rotation?: Quat): void {
    this.free(i);
    const body = this.bodies[i];
    body.setEnabled(true);
    body.setTranslation(position, true);
    if (rotation) body.setRotation(rotation, true);
    body.setLinvel(velocity, true);
    body.setAngvel(v3(), true);
    // A piece set out at the start rests asleep; once let go again it moves like any other.
    body.wakeUp();
    this.heldBy[i] = LOOSE;
    this.cur[i * 3] = position.x;
    this.cur[i * 3 + 1] = position.y;
    this.cur[i * 3 + 2] = position.z;
    const r = rotation ?? body.rotation();
    this.curRot.set([r.x, r.y, r.z, r.w], i * 4);
    // Appears where it is let go, not sliding in from where it was before.
    this.prev.set(this.cur.subarray(i * 3, i * 3 + 3), i * 3);
    this.prevRot.set(this.curRot.subarray(i * 4, i * 4 + 4), i * 4);
  }

  /** Marks a piece just released as shot by a robot, so it is drawn with that robot's effect until it lands. */
  launch(i: number, robotIndex: number): void {
    this.launchedBy[i] = robotIndex;
    this.launchAge[i] = 0;
  }

  private create(world: World, group: PieceGroup, at: Vec3, rotation: Quat, state: number, resting: boolean): void {
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(at.x, at.y, at.z)
      .setRotation(rotation)
      // Stands in for rolling resistance on carpet: a ball rolled at 3 m/s stops after about 2 m.
      .setAngularDamping(4)
      // Stops fast shots passing through thin walls. Not for tubes: it would catch a tube's thin walls
      // on a post it is sliding over, and tubes are placed and dropped, not shot hard.
      .setCcdEnabled(group.shape !== 'tube');
    // A piece set on a structure stays put until something touches it.
    if (resting) desc.setSleeping(true);
    const body = world.createRigidBody(desc);
    const bounce = group.bounce ?? 0.45;
    if (group.shape === 'tube') {
      // Flat walls round an open middle, along the tube's x axis: hollow, so it can slide over a branch.
      const length = group.length ?? group.radius * 4;
      const middle = group.radius - TUBE_WALL / 2;
      const width = 2 * group.radius * Math.tan(Math.PI / TUBE_SIDES);
      for (let side = 0; side < TUBE_SIDES; side++) {
        const angle = (side / TUBE_SIDES) * Math.PI * 2;
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(length / 2, TUBE_WALL / 2, width / 2)
            .setTranslation(0, Math.cos(angle) * middle, Math.sin(angle) * middle)
            .setRotation(quatFromEuler(angle, 0, 0))
            .setMass(group.mass / TUBE_SIDES)
            .setRestitution(bounce)
            .setFriction(0.5)
            .setCollisionGroups(PIECE_GROUPS),
          body,
        );
      }
      // A solid core that only other tubes' cores touch: two tubes cannot slide into each other,
      // though each still slides over a branch, which the core passes through.
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(length / 2, group.radius)
          .setRotation(quatFromEuler(0, 0, Math.PI / 2))
          .setDensity(0)
          .setRestitution(bounce)
          .setFriction(0.5)
          .setCollisionGroups(CORE_GROUPS),
        body,
      );
    } else if (group.shape === 'gear') {
      // A flat disc about its own y axis, a little inside the tips of its teeth.
      world.createCollider(
        RAPIER.ColliderDesc.cylinder((group.length ?? group.radius * 0.36) / 2, group.radius * 0.94)
          .setMass(group.mass)
          .setRestitution(bounce)
          .setFriction(0.45)
          .setCollisionGroups(PIECE_GROUPS),
        body,
      );
    } else {
      world.createCollider(
        RAPIER.ColliderDesc.ball(group.radius)
          .setMass(group.mass)
          .setRestitution(bounce)
          .setFriction(0.5)
          .setCollisionGroups(PIECE_GROUPS),
        body,
      );
    }
    if (state !== LOOSE) body.setEnabled(false);
    this.bodies.push(body);
    this.radii.push(group.radius);
    this.masses.push(group.mass);
    this.shapes.push(group.shape);
    this.lengths.push(group.shape === 'tube' ? (group.length ?? group.radius * 4) : group.shape === 'gear' ? (group.length ?? group.radius * 0.36) : 0);
    this.colors.push(group.color);
    this.heldBy.push(state);
    this.lastRobot.push(-1);
    this.launchedBy.push(-1);
    this.launchAge.push(0);
  }
}
