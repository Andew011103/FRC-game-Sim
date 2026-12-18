import type { DriverInput } from '../../input/types';
import type { SwerveDef } from '../../robots/types';
import { conjugate, normalize, rotate, v3, type Quat, type Vec3 } from '../math';
import type { WheelCommand } from './wheels';

export interface SwerveContext {
  rot: Quat;
  mounts: Vec3[];
  fieldCentric: boolean;
  /** +1 for a driver looking along +X (blue), -1 for red. */
  driverSign: number;
  /** Where each wheel points now, in robot space; turned toward the command a little each step. */
  lastDirs: Vec3[];
  /** Seconds in this step, for how far the wheels can turn. */
  dt: number;
}

/**
 * How fast a swerve module swings its wheel round, in radians per second. A
 * real module takes about a tenth of a second to turn 90 degrees, so a robot
 * hesitates for a moment when its direction changes sharply.
 */
export const STEER_RATE = 15;
/** A module drives once its wheel points within this of the way it should go. */
const ALIGNED = (25 * Math.PI) / 180;
/** How fast mecanum wheels drive the robot sideways, as a share of forward: their rollers slip. */
export const MECANUM_STRAFE = 0.7;

/** Turns stick input into a direction and speed for each swerve module. */
export function swerveCommands(def: SwerveDef, input: DriverInput, ctx: SwerveContext): WheelCommand[] {
  let { driveX, driveY } = input;
  const magnitude = Math.hypot(driveX, driveY);
  if (magnitude > 1) {
    driveX /= magnitude;
    driveY /= magnitude;
  }

  let vx: number;
  let vz: number;
  if (ctx.fieldCentric) {
    vx = driveY * ctx.driverSign;
    vz = driveX * ctx.driverSign;
  } else {
    const forward = flatten(rotate(ctx.rot, v3(1, 0, 0)));
    const right = flatten(rotate(ctx.rot, v3(0, 0, 1)));
    vx = forward.x * driveY + right.x * driveX;
    vz = forward.z * driveY + right.z * driveX;
  }
  vx *= def.maxSpeed;
  vz *= def.maxSpeed;
  if (def.mecanum) {
    // Mecanum wheels go sideways slower than forward.
    const right = flatten(rotate(ctx.rot, v3(0, 0, 1)));
    const side = (vx * right.x + vz * right.z) * (1 - MECANUM_STRAFE);
    vx -= right.x * side;
    vz -= right.z * side;
  }
  const omega = -input.turn * def.maxAngularSpeed;

  // Each module's velocity is the chassis velocity plus its share of the spin.
  const velocities = ctx.mounts.map((mount) => {
    const arm = rotate(ctx.rot, mount);
    return v3(vx + omega * arm.z, 0, vz - omega * arm.x);
  });
  const fastest = Math.max(...velocities.map((v) => Math.hypot(v.x, v.z)));
  const limit = fastest > def.maxSpeed ? def.maxSpeed / fastest : 1;

  const inverseRot = conjugate(ctx.rot);
  return velocities.map((velocity, i) => {
    const speed = Math.hypot(velocity.x, velocity.z) * limit;
    const current = ctx.lastDirs[i];
    if (speed < 0.01) {
      // No command: hold the last steering angle and brake.
      return { dir: rotate(ctx.rot, current), speed: 0, lateralGrip: 1 };
    }
    // Where the wheel should point, in robot space. A wheel more than a quarter turn away
    // points the opposite way and drives backward instead, as real modules do.
    let want = rotate(inverseRot, normalize(velocity));
    let sign = 1;
    if (want.x * current.x + want.z * current.z < 0) {
      want = v3(-want.x, 0, -want.z);
      sign = -1;
    }
    // It swings toward that at the module's own rate. Mecanum wheels push any way at once, with nothing to steer.
    const now = Math.atan2(current.z, current.x);
    const error = Math.atan2(want.z, want.x) - now;
    const wrapped = Math.atan2(Math.sin(error), Math.cos(error));
    const turnLimit = def.mecanum ? Infinity : STEER_RATE * ctx.dt;
    const step = Math.max(-turnLimit, Math.min(turnLimit, wrapped));
    const angle = now + step;
    const pointing = v3(Math.cos(angle), 0, Math.sin(angle));
    ctx.lastDirs[i] = pointing;
    // Until it is nearly there it holds still, then drives as much as points the right way, as
    // modules are usually programmed to: driving while still swinging would twist the robot.
    const left = Math.abs(wrapped - step);
    const along = left > ALIGNED ? 0 : Math.cos(left);
    return { dir: rotate(ctx.rot, pointing), speed: sign * speed * along, lateralGrip: 1 };
  });
}

function flatten(v: Vec3): Vec3 {
  return normalize(v3(v.x, 0, v.z));
}
