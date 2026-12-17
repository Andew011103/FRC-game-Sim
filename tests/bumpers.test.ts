import RAPIER from '@dimforge/rapier3d-compat';
import { beforeAll, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import { bumperFaces, bumperGaps, bumperPieces, bumperRuns } from '../src/robots/bumpers';
import { sanitizeRobot } from '../src/robots/custom';
import { findRobot } from '../src/robots';
import { bumperOutline } from '../src/robots/outline';
import type { ChassisDef } from '../src/robots/types';
import { add, rotate, scale, v3 } from '../src/sim/math';
import { SimWorld, initPhysics } from '../src/sim/world';

const box: ChassisDef = {
  length: 0.8,
  width: 0.7,
  height: 0.2,
  mass: 50,
  groundClearance: 0.05,
  bumperFront: 0.08,
  bumperBack: 0.08,
  bumperLeft: 0.08,
  bumperRight: 0.08,
  bumperHeight: 0.13,
};

/** Whether a point seen from above lies inside a convex outline. */
function inside(points: { x: number; z: number }[], x: number, z: number): boolean {
  let sign = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const cross = (b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

describe('bumper shapes', () => {
  it('goes all the way round when it has no gaps', () => {
    const runs = bumperRuns(box);
    expect(runs).toHaveLength(1);
    expect(runs[0].closed).toBe(true);
    // The front face spans the whole outside width, corners included.
    const front = bumperFaces(box).filter((face) => face.side === 'front');
    expect(front).toHaveLength(1);
    expect(front[0].length).toBeCloseTo(0.86, 6);
  });

  it('leaves a gap open down to the frame, and keeps the rest', () => {
    const chassis = { ...box, bumperGapsFront: [{ at: 0.1, width: 0.3 }] };
    const runs = bumperRuns(chassis);
    expect(runs).toHaveLength(1);
    expect(runs[0].closed).toBe(false);
    const pieces = bumperPieces(chassis);
    const covered = (x: number, z: number) => pieces.some((piece) => inside(piece, x, z));
    // In the gap, in front of the frame: open.
    expect(covered(0.44, 0.1)).toBe(false);
    expect(covered(0.44, -0.04)).toBe(false);
    expect(covered(0.44, 0.24)).toBe(false);
    // Either side of it, and round the other sides: bumper.
    expect(covered(0.44, -0.1)).toBe(true);
    expect(covered(0.44, 0.3)).toBe(true);
    expect(covered(-0.44, 0.1)).toBe(true);
    expect(covered(0, 0.39)).toBe(true);
    // The front face is two stretches either side of the gap.
    const front = bumperFaces(chassis)
      .filter((face) => face.side === 'front')
      .sort((a, b) => a.middle.z - b.middle.z);
    expect(front.map((face) => face.length)).toEqual([expect.closeTo(0.38, 5), expect.closeTo(0.18, 5)]);
  });

  it('can open a side altogether, taking the front half of each corner with it', () => {
    const chassis = { ...box, bumperGapsFront: [{ at: 0, width: 1.2 }] };
    const pieces = bumperPieces(chassis);
    expect(pieces.some((piece) => inside(piece, 0.47, 0.4))).toBe(false);
    expect(pieces.some((piece) => inside(piece, 0.3, 0.42))).toBe(true);
    expect(bumperFaces(chassis).some((face) => face.side === 'front')).toBe(false);
  });

  it('rounds the outside corners by the thinner side', () => {
    const corner = (outline: { x: number; z: number }[]) => Math.max(...outline.map((p) => Math.hypot(p.x, p.z)));
    const square = corner(bumperOutline(box));
    const rounded = bumperOutline({ ...box, bumperCorners: 'round' });
    expect(rounded.length).toBeGreaterThan(4);
    // A corner rounded by 8 cm sits 8 cm x (√2 - 1) in from the square corner, along the diagonal.
    const fromCentre = { x: 0.48 - 0.08, z: 0.43 - 0.08 };
    expect(corner(rounded)).toBeLessThan(square - 0.02);
    for (const point of rounded) {
      expect(Math.abs(point.x)).toBeLessThanOrEqual(0.48 + 1e-9);
      expect(Math.abs(point.z)).toBeLessThanOrEqual(0.43 + 1e-9);
      if (Math.abs(point.x) > fromCentre.x && Math.abs(point.z) > fromCentre.z) {
        expect(Math.hypot(Math.abs(point.x) - fromCentre.x, Math.abs(point.z) - fromCentre.z)).toBeCloseTo(0.08, 6);
      }
    }
  });

  it('keeps gaps from a saved robot within limits, and drops broken ones', () => {
    const robot = sanitizeRobot({
      chassis: {
        ...box,
        bumperFace: 'round',
        bumperCorners: 'oval',
        bumperGapsFront: [{ at: 5, width: 0.3 }, { at: 'x' }, { at: 0, width: 0.2 }, { at: 0.1, width: 0.1 }, { at: 0.2, width: 0.1 }],
        bumperGapsLeft: 'nope',
      },
      drivetrain: { type: 'swerve' },
      subsystems: [],
    })!;
    expect(robot.chassis.bumperFace).toBe('round');
    expect(robot.chassis.bumperCorners).toBe('square');
    expect(robot.chassis.bumperGapsFront).toEqual([
      { at: 0.6, width: 0.3 },
      { at: 0, width: 0.3 },
      { at: 0, width: 0.2 },
    ]);
    expect(robot.chassis.bumperGapsLeft).toEqual([]);
  });

  it('gives 1678 gaps for its intake and its gear holder, and 118 one for its intake', () => {
    const citrus = bumperGaps(findRobot('citrus-circuits-steamworks-2017')!.chassis);
    expect(citrus.front).toHaveLength(1);
    expect(citrus.back).toHaveLength(1);
    const robonauts = bumperGaps(findRobot('robonauts-steamworks-2017')!.chassis);
    expect(robonauts.front).toHaveLength(1);
    expect(robonauts.back).toHaveLength(0);
  });
});

describe('bumper gaps in the simulation', () => {
  beforeAll(() => initPhysics());

  it('lets a piece reach the frame through the gap, but not past the bumper beside it', () => {
    const sim = new SimWorld(configuredGame('steamworks-2017'), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0, { x: 0, z: -2, yaw: 0.4 });
    sim.world.step();
    const { chassis } = robot.def;
    const rot = robot.rotation();
    const forward = rotate(rot, v3(1, 0, 0));
    const right = rotate(rot, v3(0, 0, 1));
    const low = add(robot.position(), v3(0, -chassis.height / 2 + 0.03, 0));
    const reach = (across: number) => {
      const from = add(low, add(scale(forward, 2), scale(right, across)));
      const hit = sim.world.castRay(
        new RAPIER.Ray(from, scale(forward, -1)),
        4,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (collider) => collider.parent()?.handle === robot.body.handle,
      );
      return hit ? 2 - hit.timeOfImpact : null;
    };
    // In the gap: the frame. Beside it: the bumper's outside.
    expect(reach(0)).toBeCloseTo(chassis.length / 2, 2);
    expect(reach(0.34)).toBeCloseTo(chassis.length / 2 + 0.08, 2);
    sim.dispose();
  });
});
