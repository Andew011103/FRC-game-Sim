import { beforeAll, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import type { PieceGroup } from '../src/games/types';
import { sanitizeRobot } from '../src/robots/custom';
import { robotStats, robotTags } from '../src/robots/stats';
import type { SimRobot } from '../src/sim/robot';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input, run, testField } from './helpers';

function netBot(hopper: Record<string, unknown> = {}) {
  return sanitizeRobot({
    chassis: {},
    drivetrain: { type: 'swerve' },
    subsystems: [
      {
        type: 'hopper',
        capacity: 10,
        expandable: true,
        extensionType: 'net',
        expandedCapacity: 20,
        expandDirection: 'back',
        expandDistance: 0.4,
        expandTime: 0.2,
        ...hopper,
      },
    ],
  })!;
}

/** The netting part and its fuel level. */
const netOf = (robot: SimRobot) => {
  const [, net, , level] = robot.subsystems[0].parts;
  return { net, level };
};

function field(count: number) {
  const positions = Array.from({ length: count }, (_, i): [number, number] => [2 + (i % 10) * 0.3, -3 + Math.floor(i / 10) * 0.3]);
  const pieces: PieceGroup[] = [{ shape: 'ball', radius: 0.075, mass: 0.2, color: '#ffffff', positions }];
  return testField({ pieces });
}

describe('hopper net', () => {
  beforeAll(() => initPhysics());

  it('lies flat until the hopper is full, then stretches with each extra piece, and shrinks as they leave', () => {
    const sim = new SimWorld(field(20));
    const robot = sim.addRobot(netBot());
    // It always has room for the extra: the net stretches to make it.
    expect(robot.capacity()).toBe(20);
    const fill = (count: number) => {
      while (robot.held.length < count) robot.store(sim, robot.held.length);
      run(sim, input(), 0.5);
    };
    const length = () => netOf(robot).net.size[0];

    fill(10);
    expect(netOf(robot).net.visible).toBe(true);
    expect(length()).toBeLessThan(0.02);
    // A full hopper with an empty net shows no fuel in the net.
    expect(netOf(robot).level.visible).toBe(false);

    fill(15);
    expect(length()).toBeCloseTo(0.2, 2);
    // What is in the net is shown full, as one yellow shape with the hopper.
    expect(netOf(robot).level.visible).toBe(true);
    expect(netOf(robot).level.size[0]).toBeCloseTo(0.2 - 0.012, 2);

    fill(20);
    expect(length()).toBeCloseTo(0.4, 2);

    for (let i = 0; i < 10; i++) robot.takePiece();
    run(sim, input(), 0.5);
    expect(length()).toBeLessThan(0.02);
    sim.dispose();
  });

  it('pressing the expand key does nothing to a net', () => {
    const sim = new SimWorld(field(0));
    const robot = sim.addRobot(netBot());
    run(sim, input({ deploy: true }), 0.5);
    expect(netOf(robot).net.size[0]).toBeLessThan(0.02);
    sim.dispose();
  });

  it('is solid: a net stretched up too far stops the robot under the trench bar', () => {
    const attempt = (extra: number): number => {
      const sim = new SimWorld(configuredGame('rebuilt-2026'), { mode: 'practice' });
      const robot = sim.addRobot(
        netBot({ capacity: 8, expandedCapacity: 16, expandDirection: 'up', expandDistance: 0.35, bottom: 0.25, sizeY: 0.2 }),
        0,
        { x: -5.3, z: 3.39, yaw: 0 },
      );
      // Its preload fills the hopper; any more goes in the net.
      const loose = Array.from({ length: sim.pieces.count }, (_, i) => i).filter((i) => sim.pieces.heldBy[i] === -1);
      for (let i = 0; i < extra; i++) robot.store(sim, loose[i]);
      run(sim, input(), 0.5);
      run(sim, input({ driveY: 1 }), 2);
      const x = robot.position().x;
      sim.dispose();
      return x;
    };
    expect(attempt(0)).toBeGreaterThan(-2.5);
    expect(attempt(8)).toBeLessThan(-3.6);
  });

  it('takes the shape of a chamfered or round hopper, carrying its cut end out as it stretches', () => {
    const sim = new SimWorld(field(20));
    // Back corners cut 0.1 m on a 0.5 m square hopper; the net comes out of the back.
    const robot = sim.addRobot(netBot({ sizeX: 0.5, sizeZ: 0.5, cornerStyle: 'chamfer', cornerBL: 0.1, cornerBR: 0.1 }));
    while (robot.held.length < 20) robot.store(sim, robot.held.length);
    run(sim, input(), 0.5);
    const { net, level } = netOf(robot);
    expect(net.shapeAt).toBeDefined();
    expect(level.shapeAt).toBeDefined();
    // 0.4 m of net plus the 0.1 m cut end it carries.
    expect(net.size[0]).toBeCloseTo(0.5, 2);
    const outline = net.shapeAt!(net.size).map((p) => ({ x: p.x * net.size[0] + net.position.x, z: p.z * net.size[2] }));
    const hopperBack = robot.subsystems[0].parts[0].position.x - 0.25;
    // The far end is cut like the hopper's: narrower at the very end than where the cuts begin.
    const farthest = Math.min(...outline.map((p) => p.x));
    expect(farthest).toBeCloseTo(hopperBack - 0.4, 2);
    const atEnd = outline.filter((p) => Math.abs(p.x - farthest) < 1e-3);
    expect(Math.max(...atEnd.map((p) => Math.abs(p.z)))).toBeCloseTo(0.15, 2);
    expect(Math.max(...outline.map((p) => Math.abs(p.z)))).toBeCloseTo(0.25, 2);
    sim.dispose();

    // A round hopper's net is rounded too; a square one stays a plain box.
    expect(netOf(new SimWorld(field(0)).addRobot(netBot({ round: true }))).net.shapeAt).toBeDefined();
    expect(netOf(new SimWorld(field(0)).addRobot(netBot())).net.shapeAt).toBeUndefined();
  });

  it('draws in the colors chosen for it', () => {
    const sim = new SimWorld(field(0));
    const robot = sim.addRobot(netBot({ netColor: '#ff0000', netTint: '#00ff00', netTintStrength: 50 }));
    expect(netOf(robot).net.netColors).toEqual({ line: '#ff0000', tint: '#00ff00', opacity: 0.5 });
    sim.dispose();
  });

  it('counts its full capacity, and has its own tag', () => {
    expect(robotStats(netBot()).find((stat) => stat.label === 'Capacity')!.text).toBe('20 fuel');
    expect(robotTags(netBot(), 0)).toContain('Hopper net');
    expect(robotTags(netBot(), 0)).not.toContain('Expanding hopper');
    expect(robotTags(netBot({ extensionType: 'slide' }), 0)).toContain('Expanding hopper');
  });
});
