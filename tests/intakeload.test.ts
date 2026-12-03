import { beforeAll, describe, expect, it } from 'vitest';
import type { PieceGroup } from '../src/games/types';
import { sanitizeRobot } from '../src/robots/custom';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input, testField } from './helpers';

const COUNT = 140;

function field() {
  const positions = Array.from({ length: COUNT }, (_, i): [number, number] => [2 + (i % 10) * 0.3, -3 + Math.floor(i / 10) * 0.3]);
  const pieces: PieceGroup[] = [{ shape: 'ball', radius: 0.075, mass: 0.2, color: '#ffffff', positions }];
  return testField({ pieces });
}

const bot = (intakeSlowdown?: number) =>
  sanitizeRobot({
    chassis: {},
    drivetrain: { type: 'swerve' },
    subsystems: [
      { type: 'intake', x: 0.4, z: 0, bottom: 0.02, sizeX: 0.15, sizeZ: 0.6, sizeY: 0.2, rate: 10, reach: 0.1 },
      { type: 'hopper', capacity: 120, ...(intakeSlowdown === undefined ? {} : { intakeSlowdown }) },
    ],
  })!;

/** How many pieces the intake takes in 2 seconds, starting with `held` in the hopper, with a piece always waiting at it. */
function pickedUp(held: number, intakeSlowdown?: number): number {
  const sim = new SimWorld(field());
  const robot = sim.addRobot(bot(intakeSlowdown));
  for (let i = 0; i < held; i++) robot.store(sim, i);
  let next = held;
  for (let step = 0; step < 120; step++) {
    // Keep one loose piece right at the intake.
    const waiting = next > held && sim.pieces.heldBy[next - 1] === -1;
    if (!waiting && next < COUNT) {
      const at = robot.position();
      sim.pieces.release(next, { x: at.x + 0.5, y: 0.08, z: at.z }, { x: 0, y: 0, z: 0 });
      next++;
    }
    sim.step([input({ intake: true })]);
  }
  const taken = robot.held.length - held;
  sim.dispose();
  return taken;
}

describe('fuel in the hopper slows the intake', () => {
  beforeAll(() => initPhysics());

  it('takes away the same share of the rate for every piece held, down to a tenth', () => {
    const sim = new SimWorld(field());
    const robot = sim.addRobot(bot(0.005));
    expect(robot.intakeLoad()).toBe(1);
    for (let i = 0; i < 40; i++) robot.store(sim, i);
    expect(robot.intakeLoad()).toBeCloseTo(0.8, 5);
    sim.dispose();

    const heavy = new SimWorld(field());
    const loaded = heavy.addRobot(bot(0.05));
    for (let i = 0; i < 100; i++) loaded.store(heavy, i);
    expect(loaded.intakeLoad()).toBe(0.1);
    heavy.dispose();

    const none = new SimWorld(field());
    const free = none.addRobot(bot(0));
    for (let i = 0; i < 100; i++) free.store(none, i);
    expect(free.intakeLoad()).toBe(1);
    none.dispose();
  });

  it('is on by default, at 0.3% a piece', () => {
    const sim = new SimWorld(field());
    const robot = sim.addRobot(bot());
    for (let i = 0; i < 60; i++) robot.store(sim, i);
    expect(robot.intakeLoad()).toBeCloseTo(0.82, 5);
    sim.dispose();
  });

  it('really takes fuel in slower with a fuller hopper', () => {
    const empty = pickedUp(0, 0.01);
    const half = pickedUp(50, 0.01);
    // At 10 a second the empty hopper takes in about 20; half way slower, about 10 to 14.
    expect(empty).toBeGreaterThanOrEqual(15);
    expect(half).toBeLessThan(empty * 0.8);
    expect(half).toBeGreaterThan(empty * 0.4);
  });
});
