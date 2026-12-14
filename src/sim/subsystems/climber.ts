import RAPIER from '@dimforge/rapier3d-compat';
import type { CageSpot, Tower } from '../../games/types';
import { frameTop, outlineOf } from '../../robots/chassis';
import type { SubsystemDef } from '../../robots/types';
import { add, length, quatFromYaw, quatMul, quatSlerp, rotate, scale, sub, v3, type Quat, type Vec3 } from '../math';
import {
  inSection,
  resolveSettings,
  turnQuat,
  shapeFields,
  shapePart,
  type PartView,
  type Shape,
  type Subsystem,
  type SubsystemContext,
  type SubsystemEnv,
  type SubsystemSpec,
} from './types';

interface ClimberSettings extends Shape {
  maxLevel: number;
  speed: number;
  /** Seconds to go from the floor to the top; 0 climbs at the speed instead. */
  climbTime: number;
  /** In games with cages: which kind it can climb. */
  cages: 'both' | 'shallow' | 'deep';
  /** How the robot is turned at the top of its climb, in degrees: turned left, front tilted up, and left side rolled up. */
  endYaw: number;
  endPitch: number;
  endRoll: number;
}

/** How close the robot's centre must be to its tower to grab on. */
const GRAB_RANGE_X = 0.8;
const GRAB_RANGE_Z = 0.9;
/** How far the bumpers must clear a rung to count as above it. */
const RUNG_CLEARANCE = 0.06;
const LEVEL_1_LIFT = 0.12;
/** A climber this close to a deep cage snaps to it; a shallow cage must be within the shorter reach. */
const DEEP_SNAP = 0.6;
const SHALLOW_REACH = 0.25;
/** How far a robot on a cage is lifted: clear of the carpet. */
const CAGE_LIFT = 0.15;
/** The shortest a climb takes, however little it moves the robot. */
const MIN_CLIMB_TIME = 0.25;

/** About how long a climb onto a cage takes: the time it is set to, or else lifting the robot clear of the carpet at its speed. */
export function cageClimbTime(s: { climbTime: number; speed: number }): number {
  return Math.max(MIN_CLIMB_TIME, s.climbTime > 0 ? s.climbTime : CAGE_LIFT / Math.max(0.01, s.speed));
}

/**
 * A climb, from where the robot grabbed on to the top: where its centre is and
 * how it is turned at each end, how far between them it is (0 to 1), and how
 * long the whole way takes.
 */
interface Climb {
  from: Vec3;
  fromRot: Quat;
  to: Vec3;
  toRot: Quat;
  progress: number;
  duration: number;
}

/**
 * Lifts the robot up its alliance's tower. While climbing, the robot is
 * carried by the climber and cannot drive: from wherever it grabbed on to the
 * top, moving and turning to its final pose together, so every part of the
 * movement arrives at once.
 */
class Climber implements Subsystem {
  readonly type = 'climber';
  readonly parts: PartView[];
  climbLevel = 0;
  private tower: Tower | null = null;
  private cage: CageSpot | null = null;
  private climb: Climb | null = null;
  /** Where the robot is carried right now. */
  private pose: { at: Vec3; rot: Quat } | null = null;

  constructor(
    private readonly settings: ClimberSettings,
    private readonly env: SubsystemEnv,
  ) {
    this.parts = [shapePart(settings, env.robot)];
  }

  step({ sim, robot, input, dt }: SubsystemContext): void {
    const rest = robot.rig.rideHeight;

    const cages = sim.game.cages ?? [];
    if (cages.length > 0) {
      this.stepCage(cages, input, dt, rest);
      return;
    }

    if (!this.climb) {
      if (!input.climbUp) return;
      const tower = this.towerInReach(sim.game.towers ?? []);
      if (!tower) return;
      this.tower = tower;
      // Climbs straight up from where it stands, turning to its final pose on the way.
      const toRot = this.endRotation();
      const at = robot.position();
      this.grab(v3(at.x, this.topHeight(tower, rest, toRot), at.z), toRot);
    }
    this.move(input, dt);
    this.climbLevel = this.levelAt(this.tower!, rest);
    if (input.climbDown && this.climb!.progress <= 0) this.letGo();
  }

  /**
   * Climbing a cage: grab one in reach, then lift the robot clear of the
   * carpet, moving onto a deep cage as it goes; climb down to let go.
   */
  private stepCage(cages: CageSpot[], input: SubsystemContext['input'], dt: number, rest: number): void {
    const { robot } = this.env;
    if (!this.climb) {
      if (!input.climbUp) return;
      const cage = this.cageInReach(cages);
      if (!cage) return;
      const toRot = this.endRotation();
      const at = robot.position();
      const to = v3(at.x, rest - robot.half.y + CAGE_LIFT + this.below(toRot), at.z);
      if (cage.kind === 'deep') {
        // Ends with the top of the climber right at the cage.
        const s = this.settings;
        const mount = rotate(toRot, v3(s.x, s.bottom + s.sizeY - rest, s.z));
        to.x = cage.x - mount.x;
        to.z = cage.z - mount.z;
      }
      this.cage = cage;
      this.grab(to, toRot);
    }
    this.move(input, dt);
    // Off the carpet on a deep cage counts as 3, on a shallow one as 2.
    const off = this.climb!.progress >= 0.9;
    this.climbLevel = off ? (this.cage!.kind === 'deep' ? 3 : 2) : 0;
    if (input.climbDown && this.climb!.progress <= 0) this.letGo();
  }

  /** How the robot is turned at the top: facing as it does now, then turned, tilted and rolled as set. */
  private endRotation(): Quat {
    const s = this.settings;
    return quatMul(quatFromYaw(this.env.robot.heading()), turnQuat({ yaw: s.endYaw, pitch: s.endPitch, roll: s.endRoll }, true));
  }

  /** How far the robot's frame reaches below its centre, turned `rot`. */
  private below(rot: Quat): number {
    const { half } = this.env.robot;
    return Math.abs(rotate(rot, v3(half.x, 0, 0)).y) + Math.abs(rotate(rot, v3(0, half.y, 0)).y) + Math.abs(rotate(rot, v3(0, 0, half.z)).y);
  }

  /** Takes hold of the robot where it is, to carry it to `to`, turned `toRot`. */
  private grab(to: Vec3, toRot: Quat): void {
    const { robot } = this.env;
    const from = robot.position();
    const fromRot = robot.rotation();
    const s = this.settings;
    const duration = Math.max(MIN_CLIMB_TIME, s.climbTime > 0 ? s.climbTime : length(sub(to, from)) / s.speed);
    this.climb = { from, fromRot, to, toRot, progress: 0, duration };
    this.pose = { at: from, rot: fromRot };
    robot.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    robot.climbing = true;
  }

  /**
   * Climbs on while climb up is held, or back down while climb down is: the
   * robot's position and turn both go the same share of the way, so they
   * start and finish together.
   */
  private move(input: SubsystemContext['input'], dt: number): void {
    const climb = this.climb!;
    const step = dt / climb.duration;
    if (input.climbUp) climb.progress = Math.min(1, climb.progress + step);
    else if (input.climbDown) climb.progress = Math.max(0, climb.progress - step);
    const t = climb.progress;
    this.pose = { at: add(climb.from, scale(sub(climb.to, climb.from), t)), rot: quatSlerp(climb.fromRot, climb.toRot, t) };
    this.env.robot.body.setNextKinematicTranslation(this.pose.at);
    this.env.robot.body.setNextKinematicRotation(this.pose.rot);
  }

  /** The nearest of its alliance's cages this climber can climb and reach, if any. */
  private cageInReach(cages: CageSpot[]): CageSpot | null {
    const { robot } = this.env;
    const kinds = this.settings.cages;
    const mount = rotate(robot.rotation(), v3(this.settings.x, 0, this.settings.z));
    const at = robot.position();
    let best: CageSpot | null = null;
    let bestGap = Infinity;
    for (const cage of cages) {
      if (cage.alliance !== robot.alliance) continue;
      if (kinds !== 'both' && kinds !== cage.kind) continue;
      const gap = Math.hypot(at.x + mount.x - cage.x, at.z + mount.z - cage.z);
      if (gap > (cage.kind === 'deep' ? DEEP_SNAP : SHALLOW_REACH) || gap >= bestGap) continue;
      best = cage;
      bestGap = gap;
    }
    return best;
  }

  reset(): void {
    this.letGo();
  }

  private letGo(): void {
    if (!this.climb) return;
    const { robot } = this.env;
    robot.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    robot.climbing = false;
    this.climb = null;
    this.pose = null;
    this.tower = null;
    this.cage = null;
    this.climbLevel = 0;
  }

  private towerInReach(towers: Tower[]): Tower | null {
    const { robot } = this.env;
    const position = robot.position();
    return (
      towers.find(
        (tower) =>
          tower.alliance === robot.alliance &&
          Math.abs(position.x - tower.x) <= GRAB_RANGE_X &&
          Math.abs(position.z - tower.z) <= GRAB_RANGE_Z,
      ) ?? null
    );
  }

  /** Height of the robot's centre when it is as high as this climber goes, turned `rot`: its lowest point clear of the floor, or of its top rung. */
  private topHeight(tower: Tower, rest: number, rot: Quat): number {
    const { robot } = this.env;
    const level = Math.round(this.settings.maxLevel);
    if (level <= 1) return rest - robot.half.y + LEVEL_1_LIFT + this.below(rot);
    return tower.rungs[level - 2] + RUNG_CLEARANCE + this.below(rot);
  }

  /** Level 1 is off the floor; levels 2 and 3 need the bumpers fully above the low and mid rungs. */
  private levelAt(tower: Tower, rest: number): number {
    const { at, rot } = this.pose!;
    const bumperBottom = at.y - this.below(rot);
    if (bumperBottom > tower.rungs[1] + 0.03) return 3;
    if (bumperBottom > tower.rungs[0] + 0.03) return 2;
    return bumperBottom - (rest - this.env.robot.half.y) > 0.04 ? 1 : 0;
  }
}

/** The robot's rotation at the top of a climb, as one row in the builder. */
const atTop = (part: string) => ({ name: 'Rotation at the top', part });

export const climberSpec: SubsystemSpec = {
  type: 'climber',
  label: 'Climber',
  description:
    'Lifts the robot up its alliance tower, or onto a cage. Hold the climb control next to the tower to go up; let go and hold it again to come down. On the way up the robot moves and turns from where it grabbed on to its final pose, all arriving together.',
  fields: [
    ...shapeFields('#a3e635'),
    ...inSection('Climbing', [
    { key: 'maxLevel', label: 'Highest level', kind: 'number', default: 1, min: 1, max: 3, step: 1 },
    { key: 'speed', label: 'Climb speed', kind: 'number', default: 0.5, min: 0.1, max: 2, unit: 'm/s' },
    { key: 'climbTime', label: 'Time to climb to the top (0 = use the speed)', kind: 'number', default: 0, min: 0, max: 10, step: 0.1, unit: 's' },
    {
      key: 'cages',
      label: 'Cages it can climb (REEFSCAPE; it snaps onto a deep cage when close)',
      kind: 'choice',
      default: 'both',
      options: [
        { value: 'both', label: 'Shallow and deep' },
        { value: 'shallow', label: 'Shallow only' },
        { value: 'deep', label: 'Deep only' },
      ],
    },
    { key: 'endYaw', label: 'Turn at the top (+ turns left)', kind: 'number', default: 0, min: -180, max: 180, step: 1, unit: '°', row: atTop('vertical') },
    { key: 'endPitch', label: 'Tilt at the top (+ front up)', kind: 'number', default: 0, min: -90, max: 90, step: 1, unit: '°', row: atTop('front') },
    { key: 'endRoll', label: 'Roll at the top (+ left side up)', kind: 'number', default: 0, min: -90, max: 90, step: 1, unit: '°', row: atTop('side') },
    ]),
  ],
  upgrade: (def, chassis) => ({
    x: -outlineOf(chassis).back * 0.5,
    z: 0,
    bottom: frameTop(chassis),
    sizeX: 0.07,
    sizeZ: 0.07,
    sizeY: 0.5,
    ...def,
  }),
  create: (def: SubsystemDef, env) =>
    new Climber(resolveSettings<ClimberSettings>(climberSpec, def, env.robot.def.chassis), env),
};
