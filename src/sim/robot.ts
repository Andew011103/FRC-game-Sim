import { bumperOutline, frameOutline, hasShapedCorners, type Point } from '../robots/outline';
import RAPIER, { type RigidBody, type World } from '@dimforge/rapier3d-compat';
import type { Alliance, Spawn } from '../games/types';
import type { DriverInput } from '../input/types';
import { bumpersOf, outlineOf } from '../robots/chassis';
import { bumperPieces, hasBumperGaps, roundBumperCorners } from '../robots/bumpers';
import type { DrivetrainDef, RobotDefinition } from '../robots/types';
import { NO_BOOST, boostsOf, cleanPowerUp, freshPowerState, type Boosts, type PowerState, type PowerUp } from '../pass/powerups';
import { swerveCommands } from './drivetrain/swerve';
import { tankCommands } from './drivetrain/tank';
import { applyWheelForces, buildRig, type WheelRig, type WheelState } from './drivetrain/wheels';
import { add, clamp, conjugate, cross, quatFromYaw, rotate, scale, sub, v3, wrapAngle, yawOf, type Quat, type Vec3 } from './math';
import { REEF_GAP } from './subsystems/manipulator';
import { createSubsystems } from './subsystems';
import type { PartView, Subsystem } from './subsystems/types';
import { FIELD_ONLY_GROUPS, LOOSE_ONLY_GROUPS, LOW_BAR_ONLY_GROUPS, MOVING_GROUPS, underLowBars } from './groups';
import type { SimWorld } from './world';

/** How far above the carpet the skirt under the frame stops. */
const SKIRT_GAP = 0.015;

/** How tall a robot labelled as a bump robot counts as, for low bars only. */
const BUMP_ROBOT_HEIGHT = 1.0;

/** However full the hopper, the intakes keep at least this share of their rate. */
const MIN_INTAKE_LOAD = 0.1;

/** Lining up on a branch: how hard the robot heads for the spot, the share of top speed it may use, and how hard it turns. */
const ALIGN_GAIN = 5;
const ALIGN_SPEED_SHARE = 0.7;
const ALIGN_TURN_GAIN = 6;

export class SimRobot {
  readonly body: RigidBody;
  readonly rig: WheelRig;
  readonly wheels: WheelState[];
  readonly alliance: Alliance;
  /** Half the outside size of the robot, bumpers included. */
  readonly half: Vec3;
  readonly subsystems: Subsystem[];
  /** How high off the carpet the robot can ever reach, with everything raised or out as far as it goes. */
  readonly fullHeight: number;
  /** Indices of the game pieces currently inside the robot. */
  readonly held: number[] = [];
  /**
   * Hoppers whose fuel stays loose inside them, tumbling and spilling out when
   * overfull, rather than being taken off the field. Their fuel is what lies inside them.
   */
  readonly physicalHoppers: Subsystem[];
  fieldCentric = true;
  /** Whether a fixed shooter may turn the robot toward its target while shooting. */
  autoAim = true;
  /** Collision groups for this robot's solid parts, and for parts only the field can feel. */
  readonly movingGroups: number;
  readonly fieldOnlyGroups: number;
  /** True while a climber is holding the robot on a tower; the wheels do nothing. */
  climbing = false;
  /** In the builder: one of its parts, by its place in the robot's list, blinking so it can be told apart, and when it started (performance.now()). */
  blink: { subsystem: number; started: number } | null = null;
  /** The power-up its driver equipped from the Shop, if any. */
  readonly powerUp: PowerUp | null;
  /** The robot's own mass, centre of mass and inertia, before any fuel it carries. */
  private readonly emptyMass: { mass: number; com: Vec3; inertia: Vec3 };
  /** How many pieces the robot's mass was last worked out with, and how far its centre of mass was raised. */
  private massFor = 0;
  private liftFor = 0;

  /** Set when this robot's driver presses the human player's drop key, until the game's rules take it. */
  humanDropAsked = false;
  private humanDropHeld = false;
  /** Of the intakes used in turn, the one in use, by its place among them: the first listed to start with. */
  private intakeTurn = 0;
  private switchHeld = false;
  /** Where that power-up stands: on, recharging, and uses left this match. */
  power: PowerState;
  /** Each stat's multiplier right now: all 1 unless a power-up is on. */
  boost: Boosts = NO_BOOST;
  private powerHeld = false;
  private boostedRig: WheelRig;

  /** Pose before the latest step, so the renderer can blend between steps. */
  prevPos: Vec3;
  prevRot: Quat;

  private readonly lastDirs: Vec3[];

  constructor(
    world: World,
    readonly def: RobotDefinition,
    private readonly spawn: Spawn,
    private readonly dt: number,
    /** Position of this robot in the world's robot list. */
    readonly index: number,
    /** Shown in the builder, where its mechanisms show what they do. */
    showcase = false,
    /** The game keeps the fuel in hoppers loose, as real balls. */
    physicalHoppers = false,
  ) {
    const { chassis } = def;
    this.alliance = spawn.alliance;
    this.rig = buildRig(def, dt);
    this.boostedRig = this.rig;
    this.powerUp = cleanPowerUp(def.powerUp) ?? null;
    this.power = freshPowerState(this.powerUp);
    this.wheels = this.rig.mounts.map((localPos) => ({ localPos, steer: 0, grounded: false }));
    this.lastDirs = this.rig.mounts.map(() => v3(1, 0, 0));

    const outline = outlineOf(chassis);
    const bumpers = bumpersOf(chassis);
    const hx = (outline.front + outline.back) / 2;
    const hy = chassis.height / 2;
    const hz = (outline.left + outline.right) / 2;
    this.half = v3(hx, hy, hz);
    const comHeight = chassis.comHeight ?? this.rig.rideHeight - hy * 0.5;
    const m = chassis.mass / 12;
    const inertia = v3(
      m * (4 * hy * hy + 4 * hz * hz),
      m * (4 * hx * hx + 4 * hz * hz),
      m * (4 * hx * hx + 4 * hy * hy),
    );
    this.emptyMass = { mass: chassis.mass, com: v3(0, comHeight - this.rig.rideHeight, 0), inertia };

    // A robot labelled as a trench robot ignores low bars altogether.
    const underBars = def.traversal === 'trench';
    this.movingGroups = underBars ? underLowBars(MOVING_GROUPS) : MOVING_GROUPS;
    this.fieldOnlyGroups = underBars ? underLowBars(FIELD_ONLY_GROUPS) : FIELD_ONLY_GROUPS;

    const start = this.startPose();
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(start.pos.x, start.pos.y, start.pos.z)
        .setRotation(start.rot)
        .setCanSleep(false)
        .setAdditionalMassProperties(
          chassis.mass,
          v3(0, comHeight - this.rig.rideHeight, 0),
          inertia,
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    );
    // Mass comes from the definition, not from the collider's volume.
    const solid = (halfX: number, halfY: number, halfZ: number) =>
      RAPIER.ColliderDesc.cuboid(halfX, halfY, halfZ)
        .setDensity(0)
        .setFriction(0.25)
        .setRestitution(0.05)
        .setCollisionGroups(this.movingGroups);
    const round = chassis.round === true;
    // A frame with cut corners is its true shape, made solid from its outline.
    const shaped = hasShapedCorners(chassis);
    const prism = (points: Point[], bottom: number, top: number) => {
      const vertices = new Float32Array(points.length * 6);
      points.forEach((point, i) => {
        vertices.set([point.x, bottom, point.z, point.x, top, point.z], i * 6);
      });
      return RAPIER.ColliderDesc.convexHull(vertices)!;
    };
    // A round frame is a disc; its bumper is a wider disc around the bottom of it.
    const disc = (radius: number, halfY: number) =>
      RAPIER.ColliderDesc.cylinder(halfY, radius)
        .setDensity(0)
        .setFriction(0.25)
        .setRestitution(0.05)
        .setCollisionGroups(this.movingGroups);
    const surface = (desc: RAPIER.ColliderDesc) => desc.setDensity(0).setFriction(0.25).setRestitution(0.05).setCollisionGroups(this.movingGroups);
    // A bumper with gaps is a solid for each piece between them; one with rounded corners is solid from its outline.
    const gapped = hasBumperGaps(chassis);
    const pieces = gapped ? bumperPieces(chassis) : [];
    const outlined = !gapped && (shaped || roundBumperCorners(chassis));
    if (shaped) {
      world.createCollider(surface(prism(frameOutline(chassis), -hy, hy)), this.body);
    } else if (round) {
      world.createCollider(disc(chassis.length / 2, hy), this.body);
      if (!gapped && hx > chassis.length / 2) {
        world.createCollider(disc(hx, bumpers.height / 2).setTranslation(0, -hy + bumpers.height / 2, 0), this.body);
      }
    } else {
      world.createCollider(solid(chassis.length / 2, hy, chassis.width / 2), this.body);
    }
    for (const piece of pieces) world.createCollider(surface(prism(piece, -hy, -hy + bumpers.height)), this.body);
    if (outlined) world.createCollider(surface(prism(bumperOutline(chassis), -hy, -hy + bumpers.height)), this.body);
    // The bumpers are a band around the bottom of the frame, and can differ on each side.
    if (!round && !shaped && !gapped && !outlined && (hx > chassis.length / 2 || hz > chassis.width / 2)) {
      world.createCollider(
        solid(hx, bumpers.height / 2, hz).setTranslation(
          (outline.front - outline.back) / 2,
          -hy + bumpers.height / 2,
          (outline.right - outline.left) / 2,
        ),
        this.body,
      );
    }

    // A robot labelled as a bump robot is stopped by low bars even if it is short enough.
    if (def.traversal === 'bump') {
      const tall = BUMP_ROBOT_HEIGHT - chassis.groundClearance;
      world.createCollider(
        (shaped
          ? prism(frameOutline(chassis), -tall / 2, tall / 2)
          : round
            ? RAPIER.ColliderDesc.cylinder(tall / 2, chassis.length / 2)
            : RAPIER.ColliderDesc.cuboid(chassis.length / 2, tall / 2, chassis.width / 2))
          .setTranslation(0, -hy + tall / 2, 0)
          .setDensity(0)
          .setCollisionGroups(LOW_BAR_ONLY_GROUPS),
        this.body,
      );
    }

    // A skirt from the frame down to just above the carpet, which only loose
    // objects can touch. Without it a ball can wedge under a bare frame edge
    // and jack the robot off its wheels.
    const skirtHeight = Math.max(0, chassis.groundClearance - SKIRT_GAP);
    const skirt = (desc: RAPIER.ColliderDesc) => desc.setDensity(0).setFriction(0.1).setCollisionGroups(LOOSE_ONLY_GROUPS);
    if (skirtHeight > 0.005 && gapped) {
      // Under the frame, and under each piece of bumper, leaving the gaps open down to the frame.
      const frameSkirt = shaped
        ? prism(frameOutline(chassis), -skirtHeight / 2, skirtHeight / 2)
        : round
          ? RAPIER.ColliderDesc.cylinder(skirtHeight / 2, chassis.length / 2)
          : RAPIER.ColliderDesc.cuboid(chassis.length / 2, skirtHeight / 2, chassis.width / 2);
      world.createCollider(skirt(frameSkirt.setTranslation(0, -hy - skirtHeight / 2, 0)), this.body);
      for (const piece of pieces) world.createCollider(skirt(prism(piece, -hy - skirtHeight, -hy)), this.body);
    } else if (skirtHeight > 0.005) {
      world.createCollider(
        (shaped || outlined
          ? prism(bumperOutline(chassis), -skirtHeight / 2, skirtHeight / 2)
          : round
            ? RAPIER.ColliderDesc.cylinder(skirtHeight / 2, hx)
            : RAPIER.ColliderDesc.cuboid(hx, skirtHeight / 2, hz))
          .setTranslation(shaped || outlined ? 0 : (outline.front - outline.back) / 2, -hy - skirtHeight / 2, shaped || outlined ? 0 : (outline.right - outline.left) / 2)
          .setDensity(0)
          .setFriction(0.1)
          .setCollisionGroups(LOOSE_ONLY_GROUPS),
        this.body,
      );
    }

    this.prevPos = start.pos;
    this.prevRot = start.rot;
    this.subsystems = createSubsystems(def.subsystems, { world, robot: this, showcase, physicalHoppers });
    this.physicalHoppers = this.subsystems.filter((subsystem) => subsystem.physical === true);
    // A part turned any way reaches up as far as half its diagonal.
    const partTop = (part: PartView) =>
      part.position.y + this.rig.rideHeight + (part.yaw || part.pitch || part.roll ? Math.hypot(...part.size) / 2 : part.size[1] / 2);
    this.fullHeight = Math.max(
      this.rig.rideHeight + hy,
      ...this.subsystems.map((subsystem) => subsystem.fullHeight?.() ?? Math.max(0, ...subsystem.parts.map(partTop))),
    );
  }

  /** Remembers the current pose, then applies this step's drive forces and runs the subsystems. */
  step(sim: SimWorld, input: DriverInput): void {
    this.prevPos = this.position();
    this.prevRot = this.rotation();
    this.collectHeld(sim);
    this.carry(sim);

    this.stepPower(input);
    // A press asks the alliance's human player to drop their chute; the game's rules answer it.
    if (input.humanDrop && !this.humanDropHeld && sim.humanDrops) this.humanDropAsked = true;
    this.humanDropHeld = input.humanDrop;
    // A press swaps to the next of the intakes used in turn.
    if (input.switchIntake && !this.switchHeld) this.intakeTurn = (this.intakeTurn + 1) % Math.max(1, this.switchableIntakes().length);
    this.switchHeld = input.switchIntake;
    const rot = this.rotation();
    const drivetrain = this.drivetrain();
    const drive = this.alignedInput(sim, this.aimedInput(sim, input));
    const commands =
      drivetrain.type === 'swerve'
        ? swerveCommands(drivetrain, drive, {
            rot,
            mounts: this.rig.mounts,
            fieldCentric: this.fieldCentric,
            driverSign: this.alliance === 'blue' ? 1 : -1,
            lastDirs: this.lastDirs,
            dt: this.dt,
          })
        : tankCommands(drivetrain, drive, rot, this.rig.mounts);
    if (!this.climbing) applyWheelForces(sim.world, this.body, this.boostedRig, commands, this.wheels, this.dt);

    for (const subsystem of this.subsystems) subsystem.step({ sim, robot: this, input, dt: this.dt });
  }

  /**
   * While the shoot button is held, a fixed shooter steers the robot toward
   * its target in place of the driver's turn stick. Driving is unchanged.
   */
  private aimedInput(sim: SimWorld, input: DriverInput): DriverInput {
    if (!input.shoot || this.climbing || !this.autoAim) return input;
    for (const subsystem of this.subsystems) {
      const rate = subsystem.chassisTurn?.({ sim, robot: this, input, dt: this.dt });
      if (rate === null || rate === undefined) continue;
      const drivetrain = this.drivetrain();
      if (drivetrain.type === 'swerve') {
        return { ...input, turn: clamp(-rate / drivetrain.maxAngularSpeed, -1, 1) };
      }
      // A tank drive turns by running its sides at different speeds.
      const fastest = (2 * (drivetrain.turnScale ?? 0.6) * drivetrain.maxSpeed) / drivetrain.trackWidth;
      return { ...input, driveX: 0, turn: clamp(-rate / fastest, -1, 1) };
    }
    return input;
  }

  /**
   * Where the robot should be to place coral on the nearest face of its own
   * reef: turned so the side it places coral toward faces the face (or when
   * it can place toward either, whichever needs the smaller turn), its bumpers
   * on that side just off the trough (or further off, when its coral is held
   * further out at the chosen level), and sideways so its coral is in line
   * with the face's left or right branch. Null when the game has no reef or
   * the robot has no end effector.
   */
  alignTarget(sim: SimWorld, side: -1 | 1): { x: number; z: number; yaw: number } | null {
    const faces = (sim.game.reefFaces ?? []).filter((face) => face.alliance === this.alliance);
    const effector = this.subsystems.find((subsystem) => subsystem.type === 'manipulator') as
      | { lateral?: number; standoff?: number; branchShift?: number; alignSide?: 'front' | 'back' | null }
      | undefined;
    if (faces.length === 0 || !effector) return null;
    const at = this.position();
    const face = faces.reduce((best, other) =>
      Math.hypot(other.x - at.x, other.z - at.z) < Math.hypot(best.x - at.x, best.z - at.z) ? other : best,
    );
    // The face's right, as seen facing it.
    const right = { x: face.out.z, z: -face.out.x };
    // Facing the reef, forward, (cos yaw, -sin yaw), points back along the face's outward direction; backing onto it, along it.
    const facingYaw = Math.atan2(face.out.z, -face.out.x);
    const backingYaw = Math.atan2(-face.out.z, face.out.x);
    const closer = Math.abs(wrapAngle(backingYaw - this.heading())) < Math.abs(wrapAngle(facingYaw - this.heading())) ? 'back' : 'front';
    const toward = effector.alignSide === undefined ? 'front' : (effector.alignSide ?? closer);
    const outline = outlineOf(this.def.chassis);
    const lateral = effector.lateral ?? 0;
    const off = REEF_GAP + (toward === 'front' ? outline.front : outline.back) + (effector.standoff ?? 0);
    // Backing onto the face, the robot's right is the face's left. At L1 a coral that would hit the branch's post goes down beside it.
    const across = side * (face.branchOffset + (effector.branchShift ?? 0)) + (toward === 'front' ? -lateral : lateral);
    return {
      x: face.x + face.out.x * off + right.x * across,
      z: face.z + face.out.z * off + right.z * across,
      yaw: toward === 'front' ? facingYaw : backingYaw,
    };
  }

  /**
   * While an align key is held, the robot drives itself to line up on the
   * nearest left or right branch, in place of the driver's sticks, whether or
   * not that branch already has coral on it. A tank drive only turns to face the reef.
   */
  private alignedInput(sim: SimWorld, input: DriverInput): DriverInput {
    if (this.climbing || input.alignLeft === input.alignRight) return input;
    const target = this.alignTarget(sim, input.alignLeft ? -1 : 1);
    if (!target) return input;
    const drivetrain = this.drivetrain();
    const at = this.position();
    const turnError = wrapAngle(target.yaw - this.heading());
    if (drivetrain.type !== 'swerve') {
      const fastest = (2 * (drivetrain.turnScale ?? 0.6) * drivetrain.maxSpeed) / drivetrain.trackWidth;
      return { ...input, turn: clamp((-ALIGN_TURN_GAIN * turnError) / fastest, -1, 1) };
    }
    // Head straight for the spot, slowing as it gets close.
    const top = drivetrain.maxSpeed * ALIGN_SPEED_SHARE;
    let vx = (target.x - at.x) * ALIGN_GAIN;
    let vz = (target.z - at.z) * ALIGN_GAIN;
    const speed = Math.hypot(vx, vz);
    if (speed > top) {
      vx *= top / speed;
      vz *= top / speed;
    }
    const turn = clamp((-ALIGN_TURN_GAIN * turnError) / drivetrain.maxAngularSpeed, -1, 1);
    if (this.fieldCentric) {
      const sign = this.alliance === 'blue' ? 1 : -1;
      return { ...input, driveY: vx / (sign * drivetrain.maxSpeed), driveX: vz / (sign * drivetrain.maxSpeed), turn };
    }
    const forward = rotate(this.rotation(), v3(1, 0, 0));
    const right = rotate(this.rotation(), v3(0, 0, 1));
    return {
      ...input,
      driveY: (vx * forward.x + vz * forward.z) / drivetrain.maxSpeed,
      driveX: (vx * right.x + vz * right.z) / drivetrain.maxSpeed,
      turn,
    };
  }

  /** The drivetrain as it drives right now: faster or quicker to turn while a power-up boosts it. */
  drivetrain(): DrivetrainDef {
    const drivetrain = this.def.drivetrain;
    const boost = this.boost;
    if (boost === NO_BOOST) return drivetrain;
    return drivetrain.type === 'swerve'
      ? { ...drivetrain, maxSpeed: drivetrain.maxSpeed * boost.driveSpeed, maxAngularSpeed: drivetrain.maxAngularSpeed * boost.turnSpeed }
      : { ...drivetrain, maxSpeed: drivetrain.maxSpeed * boost.driveSpeed, turnScale: (drivetrain.turnScale ?? 0.6) * boost.turnSpeed };
  }

  /**
   * Counts the power-up's time down, and switches it on when its key is newly
   * pressed while it is ready: not on, recharged, and with uses left.
   */
  private stepPower(input: DriverInput): void {
    const power = this.power;
    if (power.active > 0) {
      power.active = Math.max(0, power.active - this.dt);
      if (power.active === 0) {
        power.cooldown = this.powerUp?.cooldown ?? 0;
        this.setBoost(NO_BOOST);
      }
    } else {
      power.cooldown = Math.max(0, power.cooldown - this.dt);
    }
    const pressed = input.powerUp && !this.powerHeld;
    this.powerHeld = input.powerUp;
    if (pressed && this.powerUp && power.active === 0 && power.cooldown === 0 && power.usesLeft > 0) {
      power.active = this.powerUp.duration;
      power.usesLeft -= 1;
      this.setBoost(boostsOf(this.powerUp));
    }
  }

  private setBoost(boost: Boosts): void {
    this.boost = boost;
    // Stronger motors, a higher top speed and more grip, for the wheels.
    this.boostedRig =
      boost === NO_BOOST
        ? this.rig
        : {
            ...this.rig,
            stallForce: this.rig.stallForce * boost.acceleration,
            freeSpeed: this.rig.freeSpeed * boost.driveSpeed,
            grip: this.rig.grip * boost.traction,
          };
  }

  /** Puts the robot back on its starting spot, upright and stopped. Held pieces stay held: loose fuel in its hoppers goes with it. */
  reset(sim?: SimWorld): void {
    const carried = sim ? this.held.map((piece) => ({ piece, local: this.toLocal(sim.pieces.position(piece)) })) : [];
    this.power = freshPowerState(this.powerUp);
    this.powerHeld = false;
    this.setBoost(NO_BOOST);
    for (const subsystem of this.subsystems) subsystem.reset();
    this.intakeTurn = 0;
    this.switchHeld = false;
    const start = this.startPose();
    this.body.setTranslation(start.pos, true);
    this.body.setRotation(start.rot, true);
    this.body.setLinvel(v3(), true);
    this.body.setAngvel(v3(), true);
    this.prevPos = start.pos;
    this.prevRot = start.rot;
    if (sim && this.physicalHoppers.length > 0) {
      for (const { piece, local } of carried) sim.pieces.release(piece, add(start.pos, rotate(start.rot, local)), v3());
    }
  }

  /** The intakes used in turn, in the order the robot lists them. */
  private switchableIntakes(): Subsystem[] {
    return this.subsystems.filter((subsystem) => subsystem.switchable === true);
  }

  /** Of the intakes used in turn, the one in use right now; null on a robot without any. */
  intakeInUse(): Subsystem | null {
    return this.switchableIntakes()[this.intakeTurn] ?? null;
  }

  /** The highest tower level any of this robot's climbers has reached (0 when on the floor). */
  climbLevel(): number {
    return Math.max(0, ...this.subsystems.map((subsystem) => subsystem.climbLevel ?? 0));
  }

  /**
   * The share of their full rate the intakes work at: the fuel already held
   * weighs on them, so each piece slows them a little, never below a tenth.
   */
  intakeLoad(): number {
    const drag = this.subsystems.reduce((total, subsystem) => total + (subsystem.intakeDrag?.() ?? 0), 0);
    return Math.max(MIN_INTAKE_LOAD, 1 - drag);
  }

  /**
   * The fuel a robot holds adds to its weight: a full robot is heavier, so
   * it speeds up and turns more slowly and is harder to push. Worked out again
   * whenever the number of pieces held changes.
   */
  private carry(sim: SimWorld): void {
    // A raised elevator lifts the centre of mass, making the robot top-heavy and easier to tip.
    const lift = this.subsystems.reduce((total, subsystem) => total + (subsystem.comLift?.() ?? 0), 0);
    if (this.held.length === this.massFor && Math.abs(lift - this.liftFor) < 0.01) return;
    this.massFor = this.held.length;
    this.liftFor = lift;
    const { mass, com, inertia } = this.emptyMass;
    // Loose fuel in a hopper weighs on it by itself.
    const load = this.physicalHoppers.length > 0 ? 0 : this.held.reduce((total, piece) => total + (sim.pieces.masses[piece] ?? 0), 0);
    // The fuel is spread through the robot much as its own weight is, so it adds inertia in the same proportion.
    const grow = (mass + load) / mass;
    this.body.setAdditionalMassProperties(mass + load, v3(com.x, com.y + lift, com.z), scale(inertia, grow), { x: 0, y: 0, z: 0, w: 1 }, true);
  }

  /** A point in the field, in the robot's own space: x forward, y up, z to its right. */
  toLocal(point: Vec3): Vec3 {
    return rotate(conjugate(this.rotation()), sub(point, this.position()));
  }

  /** How high above its centre the robot's highest part reaches right now. */
  reachHeight(): number {
    let top = this.half.y;
    for (const subsystem of this.subsystems) {
      for (const part of subsystem.parts) if (part.visible) top = Math.max(top, part.position.y + part.size[1] / 2);
    }
    return top;
  }

  /** How many game pieces the robot can hold right now. */
  capacity(): number {
    return this.subsystems.reduce((total, subsystem) => total + (subsystem.capacity?.() ?? 0), 0);
  }

  /** Takes a loose piece into the robot. Returns false when it is full. */
  store(sim: SimWorld, piece: number): boolean {
    if (this.held.length >= this.capacity()) return false;
    const hopper = this.physicalHoppers[0];
    if (hopper?.dropIn && sim.pieces.shapes[piece] === 'ball') {
      // Fed up into the hopper, where it drops in on top of what is already there.
      hopper.dropIn(sim, piece);
    } else {
      sim.pieces.hold(piece, this.index);
    }
    this.held.push(piece);
    return true;
  }

  /** Removes one held piece so a subsystem can release it: from a hopper of loose fuel, the one lowest down, which the feeder reaches first. */
  takePiece(sim?: SimWorld): number | undefined {
    if (this.physicalHoppers.length === 0 || !sim) return this.held.pop();
    let lowest = -1;
    for (let n = 0; n < this.held.length; n++) {
      if (lowest < 0 || sim.pieces.cur[this.held[n] * 3 + 1] < sim.pieces.cur[this.held[lowest] * 3 + 1]) lowest = n;
    }
    return lowest < 0 ? undefined : this.held.splice(lowest, 1)[0];
  }

  /**
   * For hoppers of loose fuel: the fuel inside the robot is whatever lies in
   * its hoppers right now, so fuel that spills out is no longer held and fuel
   * that falls in is. Fuel still flying from a shot does not count.
   */
  collectHeld(sim: SimWorld): void {
    if (this.physicalHoppers.length === 0) return;
    const { pieces } = sim;
    const boxes = this.physicalHoppers.map((hopper) => hopper.container?.()).filter((box) => box !== undefined && box !== null);
    this.held.length = 0;
    const position = this.position();
    const unturn = conjugate(this.rotation());
    const reach = 1.5;
    for (let i = 0; i < pieces.count; i++) {
      if (pieces.heldBy[i] !== -1 || pieces.launchedBy[i] >= 0 || pieces.shapes[i] !== 'ball') continue;
      const k = i * 3;
      if (Math.abs(pieces.cur[k] - position.x) > reach || Math.abs(pieces.cur[k + 2] - position.z) > reach) continue;
      const local = rotate(unturn, v3(pieces.cur[k] - position.x, pieces.cur[k + 1] - position.y, pieces.cur[k + 2] - position.z));
      const radius = pieces.radii[i];
      const inside = boxes.some(
        ({ center, size }) =>
          Math.abs(local.x - center.x) <= size.x / 2 &&
          Math.abs(local.z - center.z) <= size.z / 2 &&
          local.y >= center.y - size.y / 2 &&
          // A heap a little over the rim still counts, until it rolls off.
          local.y <= center.y + size.y / 2 + radius,
      );
      if (inside) this.held.push(i);
    }
  }

  position(): Vec3 {
    const t = this.body.translation();
    return v3(t.x, t.y, t.z);
  }

  rotation(): Quat {
    const r = this.body.rotation();
    return { x: r.x, y: r.y, z: r.z, w: r.w };
  }

  /** Velocity of a point that moves with the robot, given in world space. */
  pointVelocity(worldPoint: Vec3): Vec3 {
    return add(this.body.linvel(), cross(this.body.angvel(), sub(worldPoint, this.body.worldCom())));
  }

  /** Ground speed in metres per second. */
  speed(): number {
    const v = this.body.linvel();
    return Math.hypot(v.x, v.z);
  }

  /** Heading in radians, counter-clockwise from +X. */
  heading(): number {
    return yawOf(this.rotation());
  }

  private startPose(): { pos: Vec3; rot: Quat } {
    return {
      pos: v3(this.spawn.x, this.rig.rideHeight + 0.01, this.spawn.z),
      rot: quatFromYaw(this.spawn.yaw),
    };
  }
}
