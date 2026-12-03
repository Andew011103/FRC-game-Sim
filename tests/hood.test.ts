import { beforeAll, describe, expect, it } from 'vitest';
import type { PieceGroup } from '../src/games/types';
import { sanitizeRobot } from '../src/robots/custom';
import { robotTags } from '../src/robots/stats';
import { fixedHoodLaunch } from '../src/sim/subsystems/shooter';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input, run, testField } from './helpers';

const TARGET: [number, number, number] = [-2, 1.0, 0];
const HOOD = 50;

function hoodBot(shooter: Record<string, unknown> = {}) {
  return sanitizeRobot({
    chassis: {},
    drivetrain: { type: 'swerve' },
    subsystems: [
      { type: 'hopper', capacity: 10 },
      { type: 'shooter', fixedHood: true, pitch: HOOD, speed: 14, spread: 0, ...shooter },
    ],
  })!;
}

/** Fires one piece from `x` metres along the field, straight at the target, and returns its launch angle and closest pass. */
function shot(x: number): { pitch: number; speed: number; miss: number } {
  const pieces: PieceGroup[] = [{ shape: 'ball', radius: 0.075, mass: 0.2, color: '#ffffff', positions: [[6, 3]] }];
  const sim = new SimWorld(testField({ pieces, targets: [{ alliance: 'blue', position: TARGET }], spawns: [{ x, z: 0, yaw: 0, alliance: 'blue' }] }));
  const robot = sim.addRobot(hoodBot());
  robot.store(sim, 0);
  run(sim, input(), 0.3);
  let launch: { pitch: number; speed: number } | null = null;
  let miss = Infinity;
  run(sim, input({ shoot: true }), 2.5, () => {
    if (sim.pieces.heldBy[0] !== -1) return;
    const v = sim.pieces.bodies[0].linvel();
    launch ??= { pitch: Math.atan2(v.y, Math.hypot(v.x, v.z)) / (Math.PI / 180), speed: Math.hypot(v.x, v.y, v.z) };
    const p = sim.pieces.position(0);
    miss = Math.min(miss, Math.hypot(p.x - TARGET[0], p.y - TARGET[1], p.z - TARGET[2]));
  });
  sim.dispose();
  return { ...launch!, miss };
}

describe('fixed hood', () => {
  beforeAll(() => initPhysics());

  it('fires every shot at the same angle, faster from further away, and lands them', () => {
    const near = shot(-4.5);
    const far = shot(-7.5);
    for (const { pitch, miss } of [near, far]) {
      expect(pitch).toBeCloseTo(HOOD, 0);
      expect(miss).toBeLessThan(0.3);
    }
    expect(far.speed).toBeGreaterThan(near.speed + 1);
  });

  it('caps the speed at the top speed, so a shot too far falls short', () => {
    expect(fixedHoodLaunch(3, 1, HOOD * (Math.PI / 180), 14).speed).toBeLessThan(14);
    expect(fixedHoodLaunch(40, 1, HOOD * (Math.PI / 180), 14).speed).toBe(14);
    // Too steep a rise for the angle: it fires as hard as it can.
    expect(fixedHoodLaunch(0.5, 3, 20 * (Math.PI / 180), 14).speed).toBe(14);
  });

  it('is tagged Fixed hood', () => {
    expect(robotTags(hoodBot(), 0)).toContain('Fixed hood');
    expect(robotTags(hoodBot({ fixedHood: false }), 0)).not.toContain('Fixed hood');
  });
});
