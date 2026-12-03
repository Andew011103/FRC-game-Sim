import { beforeAll, describe, expect, it } from 'vitest';
import type { PieceGroup } from '../src/games/types';
import { sanitizeRobot } from '../src/robots/custom';
import { fullnessScale } from '../src/sim/subsystems/shooter';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input, run, testField } from './helpers';

const COUNT = 100;
const FUEL_MASS = 0.215;

function field() {
  const positions = Array.from({ length: COUNT }, (_, i): [number, number] => [2 + (i % 10) * 0.3, -3 + Math.floor(i / 10) * 0.3]);
  const pieces: PieceGroup[] = [{ shape: 'ball', radius: 0.075, mass: FUEL_MASS, color: '#ffffff', positions }];
  return testField({ pieces, targets: [{ alliance: 'blue', position: [-2, 1, 0] }] });
}

const bot = (shooter: Record<string, unknown> = {}) =>
  sanitizeRobot({
    chassis: { mass: 55 },
    drivetrain: { type: 'swerve' },
    subsystems: [
      { type: 'hopper', capacity: 100 },
      { type: 'shooter', autoRange: true, speed: 14, spread: 0, timingJitter: 0, rate: 4, ...shooter },
    ],
  })!;

describe('fuel weighs the robot down', () => {
  beforeAll(() => initPhysics());

  it('adds each piece held to the robot, and takes it off again', () => {
    const sim = new SimWorld(field());
    const robot = sim.addRobot(bot());
    run(sim, input(), 0.1);
    const empty = robot.body.mass();
    for (let i = 0; i < 60; i++) robot.store(sim, i);
    run(sim, input(), 0.05);
    expect(robot.body.mass() - empty).toBeCloseTo(60 * FUEL_MASS, 2);
    for (let i = 0; i < 60; i++) robot.takePiece();
    run(sim, input(), 0.05);
    expect(robot.body.mass()).toBeCloseTo(empty, 2);
    sim.dispose();
  });

  it('a loaded robot speeds up more slowly and is harder to push', () => {
    const measure = (held: number) => {
      const sim = new SimWorld(field());
      const robot = sim.addRobot(bot());
      for (let i = 0; i < held; i++) robot.store(sim, i);
      run(sim, input(), 0.2);
      run(sim, input({ driveY: 1 }), 0.25);
      const speed = robot.speed();
      // The same shove from the side, while standing still.
      run(sim, input(), 1);
      robot.body.applyImpulse({ x: 0, y: 0, z: 40 }, true);
      sim.step([input()]);
      const shoved = Math.abs(robot.body.linvel().z);
      sim.dispose();
      return { speed, shoved };
    };
    const empty = measure(0);
    const loaded = measure(80);
    // 80 pieces is about 17 kg on a 55 kg robot.
    expect(loaded.speed).toBeLessThan(empty.speed * 0.9);
    expect(loaded.shoved).toBeLessThan(empty.shoved * 0.85);
  });
});

describe('fire rate that changes with fullness', () => {
  beforeAll(() => initPhysics());

  it('is the multiplier when full, the usual rate half full, and divided by it when empty', () => {
    const on = { rateByFullness: true, fullRateMultiplier: 2 };
    expect(fullnessScale(on, 1)).toBeCloseTo(2, 5);
    expect(fullnessScale(on, 0.5)).toBeCloseTo(1, 5);
    expect(fullnessScale(on, 0)).toBeCloseTo(0.5, 5);
    expect(fullnessScale(on, 0.75)).toBeCloseTo(Math.SQRT2, 5);
    // Off by default, and a multiplier below 1 makes a fuller robot slower instead.
    expect(fullnessScale({ fullRateMultiplier: 2 }, 1)).toBe(1);
    expect(fullnessScale({ rateByFullness: true, fullRateMultiplier: 0.5 }, 1)).toBeCloseTo(0.5, 5);
  });

  it('fires faster from a full robot than a nearly empty one', () => {
    /** Seconds between the first shots, starting with `held` pieces. */
    const gap = (held: number) => {
      const sim = new SimWorld(field());
      const robot = sim.addRobot(bot({ rateByFullness: true, fullRateMultiplier: 2 }));
      for (let i = 0; i < held; i++) robot.store(sim, i);
      run(sim, input(), 0.3);
      const times: number[] = [];
      let count = robot.held.length;
      let clock = 0;
      run(sim, input({ shoot: true }), 1.5, () => {
        clock += 1 / 60;
        for (; count > robot.held.length; count--) times.push(clock);
      });
      sim.dispose();
      return (times[3] - times[1]) / 2;
    };
    // Full: 4 x 2 = 8 a second. Nearly empty (5 of 100): close to 4 / 2 = 2 a second.
    expect(gap(100)).toBeCloseTo(1 / 8, 1);
    expect(gap(5)).toBeGreaterThan(0.4);
  });
});
