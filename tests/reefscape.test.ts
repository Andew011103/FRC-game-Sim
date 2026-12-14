import { beforeAll, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import { garage } from '../src/games/garage';
import { ALGAE, CAGES, CORAL, CORAL_STATIONS, REEF, branchRuns, netArea, processorAt } from '../src/games/reefscape-2025/field';
import { robotStats, robotTags } from '../src/robots/stats';
import type { RobotDefinition } from '../src/robots/types';
import type { SimRobot } from '../src/sim/robot';
import { add, dot, quatBetween, quatFromEuler, quatFromYaw, rotate, scale, v3, wrapAngle, type Vec3 } from '../src/sim/math';
import { manipulatorSpec } from '../src/sim/subsystems/manipulator';
import { turnPoint, type PartView } from '../src/sim/subsystems/types';
import { findRobot } from '../src/robots';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input, run } from './helpers';

const game = () => configuredGame('reefscape-2025');
const coralIndex = (sim: SimWorld) => sim.pieces.shapes.findIndex((shape, i) => shape === 'tube' && sim.pieces.heldBy[i] === -1);

/** A robot with some of its end effector's settings changed. */
function withManipulator(id: string, settings: Record<string, unknown>): RobotDefinition {
  const def = findRobot(id);
  return { ...def, subsystems: def.subsystems.map((sub) => (sub.type === 'manipulator' ? { ...sub, ...settings } : sub)) };
}

/** A robot with some of its climber's settings changed. */
function withClimber(id: string, settings: Record<string, unknown>): RobotDefinition {
  const def = findRobot(id);
  return { ...def, subsystems: def.subsystems.map((sub) => (sub.type === 'climber' ? { ...sub, ...settings } : sub)) };
}

/** The line a drawn coral (or a path marker) runs along, in the robot's own space: a drawn cylinder's length is its own y axis. */
function drawnAxis(part: PartView): Vec3 {
  const deg = 180 / Math.PI;
  return turnPoint(v3(0, 1, 0), { yaw: part.yaw * deg, pitch: part.pitch * deg, roll: (part.roll ?? 0) * deg });
}

/** Swaps the coral a robot starts with for a loose algae, so it holds only algae. */
function holdOnlyAlgae(sim: SimWorld, robot: SimRobot): void {
  for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
  const algae = sim.pieces.shapes.findIndex((shape, i) => shape === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
  sim.pieces.hold(algae, robot.index);
  robot.held.push(algae);
}

/** Where a robot waits at blue's coral station on the -z side, facing it, its bumpers `gap` from the face. */
function atStation(gap: number): { x: number; z: number; yaw: number } {
  const station = CORAL_STATIONS.find((spot) => spot.alliance === 'blue' && spot.z < 0)!;
  const back = 0.35 + 0.08 + gap;
  // Facing the station: its forward, (cos yaw, -sin yaw), is the reverse of the station's.
  return {
    x: station.x + station.facing.x * back,
    z: station.z + station.facing.z * back,
    yaw: Math.atan2(station.facing.z, -station.facing.x),
  };
}

/** The last run of pipe of the branch nearest a point, at a level. */
function nearestRun(level: 2 | 3 | 4, at: Vec3) {
  const gap = (p: Vec3) => Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z);
  return branchRuns(level).reduce((best, run) => (gap(run.tip) < gap(best.tip) ? run : best));
}

/**
 * How far a coral may lean off its branch's line, in degrees: the hole through
 * a coral is wider than the pipe, so on L4's short upright run it leans a little.
 */
const LEAN = { 2: 8, 3: 8, 4: 16 } as const;
/** The way each of a reef's six faces looks out, as an angle in the floor's plane: flat faces toward each end. */
const REEF_FACES = [0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3);

/** How far a coral's length is turned from the line of the nearest branch at a level, in degrees. */
function offBranch(sim: SimWorld, piece: number, level: 2 | 3 | 4): number {
  const axis = rotate(sim.pieces.rotation(piece), v3(1, 0, 0));
  const { down } = nearestRun(level, sim.pieces.position(piece));
  return (Math.acos(Math.min(1, Math.abs(dot(axis, down)))) * 180) / Math.PI;
}

/** Puts a coral on a blue branch's tip, lined up with the pipe, as an end effector lined up on it lets go: face 0 (facing +x), on the given side. */
function seatOnBranch(sim: SimWorld, piece: number, level: 2 | 3 | 4, side: -1 | 1): void {
  const { tip, down } = nearestRun(level, v3(-REEF.x + 0.8, 1, -side * REEF.branchOffset));
  sim.pieces.release(piece, add(tip, scale(down, 0.04)), v3(), quatBetween(v3(1, 0, 0), scale(down, -1)));
}

/** Lets a coral go near a blue branch's tip, not lined up with it: face 0 (facing +x), on the given side, tipped up like the branch. */
function dropOnBranch(sim: SimWorld, piece: number, level: 2 | 3 | 4, side: -1 | 1, miss = 0): void {
  const reef = -REEF.x;
  const tips = { 2: [0.775, 0.791], 3: [0.775, 1.194], 4: [0.779, 1.826] } as const;
  const [reach, height] = tips[level];
  const tilt = level === 4 ? Math.PI / 2 : (35 * Math.PI) / 180;
  const clear = CORAL.length / 2 - 0.04;
  // The branch's right is -z for a face looking along +x.
  const z = -side * REEF.branchOffset + miss;
  sim.pieces.release(
    piece,
    { x: reef + reach + Math.cos(tilt) * clear, y: height + Math.sin(tilt) * clear, z },
    { x: 0, y: 0, z: 0 },
    quatFromEuler(0, 0, tilt),
  );
}

describe('REEFSCAPE', () => {
  beforeAll(() => initPhysics());

  it('builds, and its starting pieces stay where they are put', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const before = Array.from({ length: sim.pieces.count }, (_, i) => sim.pieces.position(i));
    run(sim, input(), 2);
    let moved = 0;
    for (let i = 0; i < sim.pieces.count; i++) {
      if (sim.pieces.heldBy[i] !== -1) continue;
      const p = sim.pieces.position(i);
      if (Math.hypot(p.x - before[i].x, p.y - before[i].y, p.z - before[i].z) > 0.05) moved++;
    }
    expect(moved).toBe(0);
    expect(sim.pieces.shapes.filter((shape) => shape === 'ball').length).toBe(18);
    sim.dispose();
  });

  for (const level of [2, 3, 4] as const) {
    it(`a coral put on an L${level} branch slides down it, lined up with the pipe, and scores`, () => {
      const sim = new SimWorld(game(), { mode: 'match' });
      run(sim, input(), 3.5);
      // As in the real game, algae resting in the reef has to be cleared before the low branches can be used.
      [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: -1 - i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
      const piece = coralIndex(sim);
      seatOnBranch(sim, piece, level, 1);
      run(sim, input(), 2.5);
      const p = sim.pieces.position(piece);
      expect(p.y, `L${level} height`).toBeGreaterThan(0.55);
      expect(offBranch(sim, piece, level), `L${level} angle off the branch`).toBeLessThan(LEAN[level]);
      expect(sim.match!.counted('blue', `coralL${level}`), `L${level} counted at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`).toBe(1);
      sim.dispose();
    });
  }

  it('a robot lines up on a branch, lifts, and places its coral on it', () => {
    for (const [level, key] of [[2, 'level2'], [3, 'level3'], [4, 'level4']] as const) {
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -2.6, z: 0.8, yaw: Math.PI });
      run(sim, input(), 3.5);
      [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: 1 + i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
      // It starts holding its coral.
      expect(robot.held.length).toBe(1);
      // Hold right-align until it settles, then pick the level, then place.
      run(sim, input({ alignRight: true }), 3);
      sim.step([input({ alignRight: true, [key]: true })]);
      run(sim, input({ alignRight: true }), 1.5);
      const coral = robot.held[0];
      sim.step([input({ alignRight: true, shoot: true })]);
      run(sim, input(), 2.5);
      expect(robot.held.length, `L${level}`).toBe(0);
      expect(sim.match!.counted('blue', `coralL${level}`), `L${level}`).toBe(1);
      // It goes on along the branch, at the branch's own angle, not hanging across it.
      expect(offBranch(sim, coral, level), `L${level} angle off the branch`).toBeLessThan(LEAN[level]);
      sim.dispose();
    }
  });

  it('lined up at L1, either side, and turned or not, the coral lands in the middle of the trough, not on its lip, and stays', () => {
    const cases = [
      { sideL1: 'back', l1Turn: 0 },
      { sideL1: 'front', l1Turn: 0 },
      { sideL1: 'back', l1Turn: 90 },
    ];
    /** For each case, how far the coral's length runs straight out from the reef, 0 lying along the face to 1 pointing into it. */
    const pointing: number[] = [];
    for (const settings of cases) {
      const label = `${settings.sideL1}, turned ${settings.l1Turn}`;
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(withManipulator('elevator-2025', settings), 0, { x: -2.6, z: 0.8, yaw: Math.PI });
      run(sim, input(), 3.5);
      [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: 1 + i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
      run(sim, input({ alignRight: true }), 3);
      sim.step([input({ alignRight: true, level1: true })]);
      run(sim, input({ alignRight: true }), 1.5);
      const coral = robot.held[0];
      sim.step([input({ alignRight: true, shoot: true })]);
      run(sim, input({ alignRight: true }), 3);
      const at = sim.pieces.position(coral);
      // Its middle, from the reef's centre across the face it is on: well inside the lip, over the trough's floor.
      const outFrom = (angle: number) => (at.x + REEF.x) * Math.cos(angle) + at.z * Math.sin(angle);
      const face = REEF_FACES.reduce((best, angle) => (outFrom(angle) > outFrom(best) ? angle : best));
      const reach = outFrom(face);
      expect(sim.match!.counted('blue', 'coralL1'), `${label}: at ${at.x.toFixed(3)}, ${at.y.toFixed(3)}, ${at.z.toFixed(3)}, ${reach.toFixed(3)} out`).toBe(1);
      expect(reach, label).toBeLessThan(0.75);
      expect(reach, label).toBeGreaterThan(0.5);
      const along = rotate(sim.pieces.rotation(coral), v3(1, 0, 0));
      pointing.push(Math.abs(along.x * Math.cos(face) + along.z * Math.sin(face)));
      sim.dispose();
    }
    // Turned a quarter, it lies the other way round from how it is held: pointing into the reef instead of along the face, or the reverse.
    expect(Math.abs(pointing[2] - pointing[0])).toBeGreaterThan(0.5);
  });

  it('a second coral on a branch that already has one bumps off it instead of stacking on it', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -2.6, z: 0.8, yaw: Math.PI });
    run(sim, input(), 3.5);
    [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: 1 + i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
    run(sim, input({ alignRight: true }), 3);
    sim.step([input({ alignRight: true, level3: true })]);
    run(sim, input({ alignRight: true }), 1.5);
    sim.step([input({ alignRight: true, shoot: true })]);
    run(sim, input({ alignRight: true }), 1.5);
    expect(sim.match!.counted('blue', 'coralL3')).toBe(1);
    // A second coral, handed straight to the end effector, let go on the same branch.
    const second = coralIndex(sim);
    sim.pieces.hold(second, robot.index);
    robot.held.push(second);
    run(sim, input({ alignRight: true }), 0.5);
    sim.step([input({ alignRight: true, shoot: true })]);
    run(sim, input(), 2.5);
    const p = sim.pieces.position(second);
    expect(sim.match!.counted('blue', 'coralL3')).toBe(1);
    expect(p.y, `second coral at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`).toBeLessThan(0.9);
    sim.dispose();
  });

  it('algae resting on a reef blocks the branches under it: coral bumps off, and the algae stays wedged', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    // Blue's face toward the middle of the field has its algae low, on its two L2 branches.
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -2.6, z: 0.8, yaw: Math.PI });
    run(sim, input(), 3.5);
    const algae = [...sim.pieces.fixed].filter((piece) => sim.pieces.position(piece).x < 0).reduce((best, piece) => (sim.pieces.position(piece).x > sim.pieces.position(best).x ? piece : best));
    const before = sim.pieces.position(algae);
    expect(before.y).toBeLessThan(1);
    run(sim, input({ alignRight: true }), 3);
    sim.step([input({ alignRight: true, level2: true })]);
    run(sim, input({ alignRight: true }), 1.5);
    sim.step([input({ alignRight: true, shoot: true })]);
    run(sim, input(), 2.5);
    expect(robot.held.length).toBe(0);
    expect(sim.match!.counted('blue', 'coralL2')).toBe(0);
    const after = sim.pieces.position(algae);
    expect(sim.pieces.fixed.has(algae)).toBe(true);
    expect(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z)).toBeLessThan(0.01);
    sim.dispose();
  });

  it('an elevator only goes to the levels it is set to reach', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('kitbot-2025'));
    const carriage = () => robot.subsystems.find((s) => s.type === 'manipulator')!.parts[0].position.y;
    run(sim, input(), 0.2);
    const stowed = carriage();
    sim.step([input({ level4: true })]);
    run(sim, input(), 1);
    expect(carriage()).toBeCloseTo(stowed, 3);
    sim.step([input({ level1: true })]);
    run(sim, input(), 1);
    expect(carriage()).toBeGreaterThan(stowed);
    sim.dispose();
  });

  it('a climber snaps onto a deep cage it is near, and lifts the robot off the carpet', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    // Blue's deep cage nearest the middle hangs at z = -1.053 on the centre line.
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -0.5, z: -1.2, yaw: Math.PI });
    run(sim, input(), 0.5);
    run(sim, input({ climbUp: true }), 3);
    expect(robot.climbLevel()).toBe(3);
    const climber = robot.subsystems.find((s) => s.type === 'climber')!;
    const mount = robot.position();
    expect(Math.abs(mount.z + 1.053)).toBeLessThan(0.15);
    void climber;
    sim.dispose();
  });

  it('a climber ends in its set pose, moving and turning there gradually, with everything arriving together', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(withClimber('elevator-2025', { endPitch: 30, climbTime: 2 }), 0, { x: -0.5, z: -1.2, yaw: Math.PI });
    run(sim, input(), 0.5);
    const tilt = () => (Math.asin(rotate(robot.rotation(), v3(1, 0, 0)).y) * 180) / Math.PI;
    const start = robot.position();
    // Halfway through its climb time, it is halfway up and halfway tilted.
    run(sim, input({ climbUp: true }), 1);
    const half = { at: robot.position(), tilt: tilt() };
    expect(half.tilt).toBeGreaterThan(12);
    expect(half.tilt).toBeLessThan(18);
    // Just before the end, neither has quite arrived.
    run(sim, input({ climbUp: true }), 0.8);
    const nearly = { at: robot.position(), tilt: tilt() };
    expect(nearly.tilt).toBeLessThan(29.5);
    run(sim, input({ climbUp: true }), 0.5);
    const end = { at: robot.position(), tilt: tilt() };
    expect(end.tilt).toBeCloseTo(30, 0);
    expect(Math.hypot(end.at.x - nearly.at.x, end.at.y - nearly.at.y, end.at.z - nearly.at.z)).toBeGreaterThan(0.005);
    expect((half.at.y - start.y) / (end.at.y - start.y)).toBeCloseTo(0.5, 1);
    expect(robot.climbLevel()).toBe(3);
    // Holding on, it stays put.
    run(sim, input({ climbUp: true }), 0.5);
    expect(Math.hypot(robot.position().x - end.at.x, robot.position().y - end.at.y, robot.position().z - end.at.z)).toBeLessThan(1e-4);
    // Climbing down goes back the same way, level again, and lets go.
    run(sim, input({ climbDown: true }), 2.5);
    expect(robot.climbing).toBe(false);
    expect(Math.abs(tilt())).toBeLessThan(3);
    sim.dispose();
  });

  it('a climber set to shallow cages only will not take a deep one', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('arm-2025'), 0, { x: -0.5, z: -1.2, yaw: Math.PI });
    run(sim, input(), 0.5);
    run(sim, input({ climbUp: true }), 3);
    expect(robot.climbLevel()).toBe(0);
    sim.dispose();
  });

  it("algae in a processor goes to the other alliance's human player, who throws it into their net, where it stays", () => {
    const sim = new SimWorld(configuredGame('reefscape-2025', { humanPlayer: 'fourth' }), { mode: 'match' });
    run(sim, input(), 3.5);
    const algae = sim.pieces.shapes.map((_, i) => i).filter((i) => sim.pieces.shapes[i] === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
    // Blue's processor is in the wall on blue's half, on red's side of the barge: pushed in, one after another.
    for (const [n, piece] of algae.slice(0, 3).entries()) {
      sim.pieces.release(piece, { x: -2.787, y: 0.25, z: 3.95 }, { x: 0, y: 0, z: 1 });
      run(sim, input(), 1.2 + n * 0);
    }
    run(sim, input(), 4);
    expect(sim.match!.counted('blue', 'processorAlgae')).toBe(3);
    // Red's very good human player lands most of them in red's net, and they stay there.
    const inNet = sim.match!.counted('red', 'netAlgae');
    expect(inNet).toBeGreaterThanOrEqual(2);
    expect(sim.match!.counted('blue', 'netAlgae')).toBe(0);
    run(sim, input(), 3);
    expect(sim.match!.counted('red', 'netAlgae')).toBe(inNet);
    sim.dispose();
  });

  it('a placing end effector lifts algae over the net, and drops it in once held over it', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    // Facing the barge on blue's side, in line with blue's net.
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -1.9, z: -1.6, yaw: 0 });
    run(sim, input(), 3.5);
    holdOnlyAlgae(sim, robot);
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    // Up over the rim: let go short of the net, it falls outside.
    const effector = robot.subsystems.find((s) => s.type === 'manipulator')!;
    expect(effector.parts[2].position.y + robot.position().y).toBeGreaterThan(2.159 + 0.2);
    // Drive in under the net until the elevator stops against it, then let go.
    run(sim, input({ driveY: 0.3 }), 3);
    run(sim, input(), 0.5);
    expect(robot.position().x).toBeGreaterThan(-0.8);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 3);
    expect(sim.match!.counted('blue', 'netAlgae')).toBe(1);
    sim.dispose();
  });

  it('holding intake while letting algae go over the net, the end effector does not take it back, nor take it out of the net', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -1.9, z: -1.6, yaw: 0 });
    run(sim, input(), 3.5);
    holdOnlyAlgae(sim, robot);
    const algae = robot.held[0];
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    run(sim, input({ driveY: 0.3 }), 3);
    run(sim, input(), 0.5);
    sim.step([input({ intake: true, shoot: true })]);
    run(sim, input({ intake: true }), 3);
    expect(robot.held).not.toContain(algae);
    expect(sim.match!.counted('blue', 'netAlgae')).toBe(1);
    sim.dispose();
  });

  it('holding intake while pushing algae out, the end effector does not take it straight back', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    holdOnlyAlgae(sim, robot);
    const algae = robot.held[0];
    sim.step([input({ intake: true, shoot: true })]);
    run(sim, input({ intake: true }), 1);
    expect(robot.held).not.toContain(algae);
    sim.dispose();
  });

  it('the end effector reaches only a little way for algae: it takes algae against its bumpers, not a hand-width off them', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const algae = sim.pieces.shapes.findIndex((shape, i) => shape === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
    // The bumpers' front is 0.43 m ahead of the robot's middle.
    sim.pieces.release(algae, { x: -2 + 0.43 + 0.37, y: ALGAE.radius, z: 2 }, { x: 0, y: 0, z: 0 });
    run(sim, input({ intake: true }), 0.5);
    expect(robot.held).not.toContain(algae);
    sim.pieces.release(algae, { x: -2 + 0.43 + 0.25, y: ALGAE.radius, z: 2 }, { x: 0, y: 0, z: 0 });
    run(sim, input({ intake: true }), 0.5);
    expect(robot.held).toContain(algae);
    sim.dispose();
  });

  /** Algae moves for lowered and L1 to L4: none, but those given by row (0 for lowered). */
  const algaeMoves = (moves: Record<number, { forward?: number; right?: number; height?: number }>) =>
    [0, 1, 2, 3, 4].map((row) => ({ forward: 0, right: 0, height: 0, ...moves[row] }));

  /** A loose algae, set on the floor at a spot. */
  const algaeAt = (sim: SimWorld, x: number, z: number): number => {
    const algae = sim.pieces.shapes.findIndex((shape, i) => shape === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
    sim.pieces.release(algae, { x, y: ALGAE.radius, z }, { x: 0, y: 0, z: 0 });
    return algae;
  };

  /** A robot by itself on the practice field at (-2, 2), facing +x, holding nothing. */
  const alone = (def: RobotDefinition, mode: 'practice' | 'match' = 'practice') => {
    const sim = new SimWorld(game(), { mode });
    const robot = sim.addRobot(def, 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    return { sim, robot, drawnAlgae: robot.subsystems.find((s) => s.type === 'manipulator')!.parts[2] };
  };

  it('algae is grabbed and held where its moves for lowered and each level put it', () => {
    // Lowered, moved 0.3 m out, it grabs algae that far beyond where it otherwise reaches.
    const grabbed = (settings: Record<string, unknown>) => {
      const { sim, robot } = alone(withManipulator('elevator-2025', settings));
      const algae = algaeAt(sim, -2 + 0.43 + 0.25 + 0.3, 2);
      run(sim, input({ intake: true }), 0.5);
      const held = robot.held.includes(algae);
      sim.dispose();
      return held;
    };
    expect(grabbed({})).toBe(false);
    expect(grabbed({ algaeLevelsFront: algaeMoves({ 0: { forward: 0.3 } }) })).toBe(true);
    // At L2, it is held where it is moved to there.
    const heldAtL2 = (settings: Record<string, unknown>) => {
      const { sim, robot, drawnAlgae } = alone(withManipulator('elevator-2025', settings));
      holdOnlyAlgae(sim, robot);
      sim.step([input({ level2: true })]);
      run(sim, input(), 1.5);
      const at = { ...drawnAlgae.position };
      sim.dispose();
      return at;
    };
    const usual = heldAtL2({});
    const moved = heldAtL2({ algaeLevelsFront: algaeMoves({ 2: { forward: -0.1, right: 0.2, height: 0.1 } }) });
    expect(moved.x - usual.x).toBeCloseTo(-0.1, 2);
    expect(moved.z - usual.z).toBeCloseTo(0.2, 2);
    expect(moved.y - usual.y).toBeCloseTo(0.1, 2);
  });

  it('an end effector set to grab algae behind grabs it there, and takes it through to the side it lets go out of', () => {
    /** Whether algae on the floor just in front of the bumpers (`ahead`) or just behind them is grabbed, and where it is then held. */
    const grabs = (settings: Record<string, unknown>, ahead: boolean) => {
      const { sim, robot, drawnAlgae } = alone(withManipulator('elevator-2025', settings));
      const algae = algaeAt(sim, ahead ? -2 + 0.43 + 0.24 : -2 - 0.43 - 0.24, 2);
      run(sim, input({ intake: true }), 0.5);
      const result = { held: robot.held.includes(algae), x: drawnAlgae.position.x };
      sim.dispose();
      return result;
    };
    expect(grabs({ algaeGrab: 'front' }, false).held).toBe(false);
    const both = grabs({ algaeGrab: 'both' }, false);
    expect(both.held).toBe(true);
    // Let go only out of the front, it is held in front.
    expect(both.x).toBeGreaterThan(0.3);
    // Behind only: not in front.
    expect(grabs({ algaeGrab: 'back' }, true).held).toBe(false);
    const behind = grabs({ algaeGrab: 'back', algaeRelease: 'back' }, false);
    expect(behind.held).toBe(true);
    expect(behind.x).toBeLessThan(-0.3);
  });

  it('an end effector set to let algae go out the back holds it behind, and pushes it out behind', () => {
    const { sim, robot, drawnAlgae } = alone(withManipulator('elevator-2025', { algaeRelease: 'back' }));
    holdOnlyAlgae(sim, robot);
    const algae = robot.held[0];
    run(sim, input(), 0.2);
    expect(drawnAlgae.position.x).toBeLessThan(-0.3);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 0.3);
    expect(robot.held).not.toContain(algae);
    expect(sim.pieces.position(algae).x).toBeLessThan(-2 - 0.43);
    sim.dispose();
  });

  it('a shooter set to let algae go out either side shoots out of whichever faces the barge', () => {
    /** How many algae land in blue's net, shot with the robot's back to the barge. */
    const shoot = (algaeRelease: string) => {
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(withManipulator('arm-2025', { algaeSpread: 0, algaeRelease }), 0, { x: -3.4, z: -2.1, yaw: Math.PI });
      run(sim, input(), 3.5);
      holdOnlyAlgae(sim, robot);
      sim.step([input({ shoot: true })]);
      run(sim, input(), 3);
      const scored = sim.match!.counted('blue', 'netAlgae');
      sim.dispose();
      return scored;
    };
    expect(shoot('front')).toBe(0);
    expect(shoot('both')).toBe(1);
    expect(shoot('back')).toBe(1);
  });

  it('in the builder, algae is shown held, moved as set for the level shown, on the side picked there', () => {
    const shown = new SimWorld(garage, { showcase: true });
    shown.previewSide = 'back';
    const settings = { algaeGrab: 'both', algaeLevelsBack: algaeMoves({ 0: { height: 0.2 } }) };
    const robot = shown.addRobot(withManipulator('elevator-2025', settings));
    const algae = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[2];
    shown.step([input({ intake: true })]);
    expect(algae.visible).toBe(true);
    expect(algae.position.x).toBeLessThan(-0.3);
    const behind = algae.position.y;
    // Picked in front, it crosses over in the swap time.
    shown.previewSide = 'front';
    run(shown, input({ intake: true }), 1);
    expect(algae.position.x).toBeGreaterThan(0.3);
    expect(behind - algae.position.y).toBeCloseTo(0.2, 2);
    shown.dispose();
  });

  /** An end effector move that only tilts it. */
  const tilted = (pitch: number) => ({ forward: 0, right: 0, height: 0, yaw: 0, pitch, roll: 0 });
  const degrees = (radians: number) => (radians * 180) / Math.PI;

  it('near the barge at L4, letting algae go out either side, the algae is held on the side facing the barge, crossing over smoothly', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    // Facing the barge, on blue's side.
    const robot = sim.addRobot(withManipulator('elevator-2025', { algaeRelease: 'both', flipTime: 0.5 }), 0, { x: -1.9, z: -1.6, yaw: 0 });
    run(sim, input(), 0.5);
    holdOnlyAlgae(sim, robot);
    const algae = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[2];
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    const front = algae.position.x;
    expect(front).toBeGreaterThan(0.3);
    // Turned right round, its back to the barge, the algae crosses over to the back.
    robot.body.setRotation(quatFromYaw(Math.PI), true);
    run(sim, input(), 0.25);
    const partway = algae.position.x;
    run(sim, input(), 0.5);
    const back = algae.position.x;
    expect(back).toBeLessThan(-0.3);
    expect(partway).toBeLessThan(front - 0.1);
    expect(partway).toBeGreaterThan(back + 0.1);
    // Side on to the barge, it stays where it is.
    robot.body.setRotation(quatFromYaw(Math.PI / 2), true);
    run(sim, input(), 0.5);
    expect(algae.position.x).toBeCloseTo(back, 2);
    sim.dispose();
  });

  it('a placing end effector letting algae go out either side scores it in the net with its back to the barge', () => {
    /** How many algae land in blue's net, let go at L4 with the robot's back to the barge, just short of the net. */
    const score = (algaeRelease: string) => {
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(withManipulator('elevator-2025', { algaeRelease }), 0, { x: -0.8, z: -1.6, yaw: Math.PI });
      run(sim, input(), 3.5);
      holdOnlyAlgae(sim, robot);
      sim.step([input({ level4: true })]);
      run(sim, input(), 1.5);
      sim.step([input({ shoot: true })]);
      run(sim, input(), 3);
      const scored = sim.match!.counted('blue', 'netAlgae');
      sim.dispose();
      return scored;
    };
    expect(score('front')).toBe(0);
    expect(score('both')).toBe(1);
  });

  it('at L4 holding only algae, the end effector takes its net pose for scoring it, out the front or out the back', () => {
    // L1 to L4, then the net.
    const settings = {
      algaeRelease: 'both',
      flipTime: 0.5,
      effectorLevelsFront: [0, 0, 0, 10, 30].map(tilted),
      effectorLevelsBack: [0, 0, 0, 10, -40].map(tilted),
    };
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(withManipulator('elevator-2025', settings), 0, { x: -1.9, z: 1.6, yaw: 0 });
    run(sim, input(), 0.5);
    const carriage = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[0];
    const lowered = degrees(carriage.pitch);
    // Holding coral, it is as set for placing it in L4.
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    expect(degrees(carriage.pitch) - lowered).toBeCloseTo(10, 1);
    // Holding only algae, facing the barge, it turns to score it out the front.
    holdOnlyAlgae(sim, robot);
    run(sim, input(), 1);
    expect(degrees(carriage.pitch) - lowered).toBeCloseTo(30, 1);
    // Its back to the barge, out the back.
    robot.body.setRotation(quatFromYaw(Math.PI), true);
    run(sim, input(), 1);
    expect(degrees(carriage.pitch) - lowered).toBeCloseTo(-40, 1);
    // Once it lets the algae go, it lowers by itself, back as it is lowered.
    sim.step([input({ shoot: true })]);
    run(sim, input(), 1.5);
    expect(robot.held).toHaveLength(0);
    expect(degrees(carriage.pitch) - lowered).toBeCloseTo(0, 1);
    sim.dispose();
  });

  it('robots saved before the end effector had net poses keep their L4 move for them, and ones saved with them apart keep those', () => {
    const chassis = findRobot('elevator-2025').chassis;
    const levels = { effectorLevelsFront: [0, 0, 0, 20].map(tilted), effectorLevelsBack: [0, 0, 0, -20].map(tilted) };
    /** The net rows of the front and back tables, once brought up to date. */
    const net = (def: Record<string, unknown>) => {
      const upgraded = manipulatorSpec.upgrade({ type: 'manipulator', ...def }, chassis);
      return [upgraded.effectorLevelsFront, upgraded.effectorLevelsBack].map((rows) => (rows as unknown[] | undefined)?.[4]);
    };
    // Placing in L4 toward the back, as robots did unless set otherwise; toward the front; toward either, each its own side's.
    expect(net(levels)).toEqual([tilted(-20), tilted(-20)]);
    expect(net({ ...levels, sideL4: 'front' })).toEqual([tilted(20), tilted(20)]);
    expect(net({ ...levels, sideL4: 'either' })).toEqual([tilted(20), tilted(-20)]);
    // Net poses saved in a table of their own, out the front then out the back, go into each side's table.
    expect(net({ ...levels, effectorNet: [tilted(5), tilted(6)] })).toEqual([tilted(5), tilted(6)]);
    // With no moves set there is nothing to keep, and net rows already in the tables stay.
    expect(net({})).toEqual([undefined, undefined]);
    const set = { effectorLevelsFront: [0, 0, 0, 20, 7].map(tilted), effectorLevelsBack: [0, 0, 0, -20, 8].map(tilted) };
    expect(net({ ...set, effectorNet: [tilted(5), tilted(6)] })).toEqual([tilted(7), tilted(8)]);
  });

  it('robots that can reach 1.75 m are tall: an elevator reaching L4 or the net, not one stopping at L3, nor a kitbot', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const height = (def: RobotDefinition) => sim.addRobot(def).fullHeight;
    expect(height(findRobot('elevator-2025'))).toBeGreaterThan(1.75);
    expect(height(findRobot('op-robotics-reefscape-2025'))).toBeGreaterThan(1.75);
    expect(height(withManipulator('elevator-2025', { levelL4: false, algae: false }))).toBeLessThan(1.75);
    expect(height(findRobot('kitbot-2025'))).toBeLessThan(1.75);
    sim.dispose();
  });

  it('in the builder, the elevator is shown scoring algae in the net: posed for it, on the side picked there, with no coral', () => {
    const shown = new SimWorld(garage, { showcase: true });
    shown.previewLevel = 5;
    shown.previewSide = 'back';
    const net = { effectorLevelsFront: [0, 0, 0, 0, 30].map(tilted), effectorLevelsBack: [0, 0, 0, 0, -40].map(tilted) };
    const robot = shown.addRobot(withManipulator('elevator-2025', { algaeRelease: 'both', flipTime: 0.5, ...net }));
    const [carriage, coral, algae] = robot.subsystems.find((s) => s.type === 'manipulator')!.parts;
    shown.step([input()]);
    expect(coral.visible).toBe(false);
    expect(algae.visible).toBe(true);
    expect(algae.position.x).toBeLessThan(-0.3);
    const back = degrees(carriage.pitch);
    shown.previewSide = 'front';
    run(shown, input(), 1);
    expect(algae.position.x).toBeGreaterThan(0.3);
    expect(degrees(carriage.pitch) - back).toBeCloseTo(70, 1);
    // At L4 for coral, the coral is shown again.
    shown.previewLevel = 4;
    run(shown, input(), 1);
    expect(coral.visible).toBe(true);
    shown.dispose();
  });

  it('a shooting end effector shoots algae into the net from a distance, and can lead for its motion', () => {
    /** How many algae land in blue's net, shot from `x` while driving sideways at `strafe`. */
    const shoot = (x: number, strafe: number, lead: number) => {
      const def = withManipulator('arm-2025', { algaeSpread: 0, algaeMoveAccuracy: lead });
      const sim = new SimWorld(game(), { mode: 'match' });
      // Driving sideways, it starts further along so it shoots from in line with the net.
      const robot = sim.addRobot(def, 0, { x, z: strafe ? -2.6 : -2.1, yaw: 0 });
      run(sim, input(), 3.5);
      holdOnlyAlgae(sim, robot);
      run(sim, input({ driveX: strafe }), 0.6);
      sim.step([input({ driveX: strafe, shoot: true })]);
      run(sim, input(), 3);
      const scored = sim.match!.counted('blue', 'netAlgae');
      sim.dispose();
      return scored;
    };
    // Standing still, from near and far.
    expect(shoot(-3.4, 0, 0)).toBe(1);
    expect(shoot(-4.2, 0, 0)).toBe(1);
    // Driving along the barge: a shot that leads for it lands, one that does not drifts off the end of the net.
    expect(shoot(-3.6, 0.5, 100)).toBe(1);
    expect(shoot(-3.6, 0.5, 0)).toBe(0);
  });

  it('a coral station throws coral out and down: a raised intake catches it, a floor intake picks it up once it lands, even a way out', () => {
    // The last waits further out than a coral station used to feed.
    for (const [id, gap] of [['kitbot-2025', 0.02], ['elevator-2025', 0.6], ['elevator-2025', 1.3]] as const) {
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(findRobot(id), 0, atStation(gap));
      run(sim, input(), 3.5);
      for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
      let caught = -1;
      for (let t = 0; t < 3 * 60 && caught < 0; t++) {
        sim.step([input({ intake: true })]);
        if (robot.held.length > 0) caught = t / 60;
      }
      const label = `${id} ${gap}`;
      expect(caught, label).toBeGreaterThanOrEqual(0);
      // Caught on the way down, a raised intake has it sooner than a floor intake waiting for it to land.
      if (id === 'kitbot-2025') expect(caught, label).toBeLessThan(0.3);
      else expect(caught, label).toBeGreaterThan(0.3);
      sim.dispose();
    }
  });

  it('a coral station throws coral out, not just dropping it at the chute', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const station = CORAL_STATIONS.find((spot) => spot.alliance === 'blue' && spot.z < 0)!;
    // A robot with a floor intake waiting well out, so the coral lands clear of it.
    const robot = sim.addRobot(findRobot('elevator-2025'), 0, atStation(1.5));
    run(sim, input(), 3.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const loose = new Set(sim.pieces.shapes.map((_, i) => i).filter((i) => sim.pieces.heldBy[i] === -1));
    let thrown = -1;
    for (let t = 0; t < 2 * 60 && thrown < 0; t++) {
      sim.step([input({ intake: true })]);
      thrown = sim.pieces.shapes.findIndex((shape, i) => shape === 'tube' && sim.pieces.heldBy[i] === -1 && !loose.has(i));
    }
    expect(thrown).toBeGreaterThanOrEqual(0);
    const { x, y, z } = sim.pieces.bodies[thrown].linvel();
    // Out from the face, faster than it falls, and downward.
    const out = x * station.facing.x + z * station.facing.z;
    expect(out).toBeGreaterThan(1.5);
    expect(y).toBeLessThan(-0.8);
    sim.dispose();
  });

  it('coral comes in through an intake, along the coral path, and is placed only once it has reached the end effector and been secured', () => {
    const def = withManipulator('elevator-2025', { processTime: 0.5 });
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(def, 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const piece = coralIndex(sim);
    // A coral lying across just in front of the bumpers.
    sim.pieces.release(piece, { x: -2 + 0.43 + 0.1, y: CORAL.radius, z: 2 }, { x: 0, y: 0, z: 0 }, quatFromEuler(0, Math.PI / 2, 0));
    sim.step([input({ intake: true })]);
    expect(robot.held).toContain(piece);
    const effector = robot.subsystems.find((s) => s.type === 'manipulator')!;
    const drawn = () => effector.parts[1].position;
    // On its way along the path it is shown, and cannot be let go yet.
    const start = drawn();
    expect(effector.parts[1].visible).toBe(true);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 0.15);
    expect(robot.held).toContain(piece);
    expect(drawn().x).toBeLessThan(start.x);
    expect(drawn().y).toBeGreaterThan(start.y);
    // At the end effector, a shot while it is being secured waits for it.
    run(sim, input(), 0.3);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 0.2);
    expect(robot.held).toContain(piece);
    run(sim, input(), 0.5);
    expect(robot.held).not.toContain(piece);
    sim.dispose();
  });

  it('an end effector never picks coral up itself: without an intake, a robot cannot take it in', () => {
    const def = findRobot('elevator-2025');
    const noIntake = { ...def, subsystems: def.subsystems.filter((sub) => sub.type !== 'intake') };
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(noIntake, 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const piece = coralIndex(sim);
    sim.pieces.release(piece, { x: -2 + 0.43 + 0.08, y: CORAL.radius, z: 2 }, { x: 0, y: 0, z: 0 }, quatFromEuler(0, Math.PI / 2, 0));
    run(sim, input({ intake: true }), 1);
    expect(robot.held).not.toContain(piece);
    expect(robot.subsystems.some((s) => s.wantsPiece?.('tube'))).toBe(false);
    sim.dispose();
  });

  it('an end effector holds as many pieces at once as it is set to: one unless set otherwise, so holding coral it grabs no algae', () => {
    const holding = (settings: Record<string, unknown>) => {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(withManipulator('elevator-2025', settings), 0, { x: -2, z: 2, yaw: 0 });
      run(sim, input(), 0.5);
      const coral = robot.held.find((piece) => sim.pieces.shapes[piece] === 'tube');
      expect(coral).toBeDefined();
      const algae = sim.pieces.shapes.findIndex((shape, i) => shape === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
      sim.pieces.release(algae, { x: -2 + 0.43 + 0.25, y: ALGAE.radius, z: 2 }, { x: 0, y: 0, z: 0 });
      run(sim, input({ intake: true }), 0.5);
      const result = { coral: robot.held.includes(coral!), algae: robot.held.includes(algae) };
      sim.dispose();
      return result;
    };
    expect(manipulatorSpec.fields.find((field) => field.key === 'maxPieces')?.default).toBe(1);
    expect(holding({})).toEqual({ coral: true, algae: false });
    expect(holding({ maxPieces: 2 })).toEqual({ coral: true, algae: true });
  });

  it('holding algae in an end effector that holds one piece, coral still comes in through the intake, waiting below the elevator until the algae is let go', () => {
    const { sim, robot } = alone(findRobot('elevator-2025'));
    const effector = robot.subsystems.find((s) => s.type === 'manipulator')!;
    const drawnCoral = () => ({ ...effector.parts[1].position });
    const algae = algaeAt(sim, -2 + 0.43 + 0.25, 2);
    run(sim, input({ intake: true }), 0.5);
    expect(robot.held).toEqual([algae]);
    // A coral lying across just in front of the bumpers.
    const coral = coralIndex(sim);
    sim.pieces.release(coral, { x: -2 + 0.43 + 0.1, y: CORAL.radius, z: 2 }, { x: 0, y: 0, z: 0 }, quatFromEuler(0, Math.PI / 2, 0));
    sim.step([input({ intake: true })]);
    expect(robot.held).toContain(coral);
    // It runs along the coral path, then waits at its end.
    run(sim, input(), 1.5);
    const waiting = drawnCoral();
    run(sim, input(), 0.5);
    expect(drawnCoral()).toEqual(waiting);
    // The first press lets the algae go, not the waiting coral; then the coral goes on into the end effector.
    sim.step([input({ shoot: true })]);
    run(sim, input(), 0.2);
    expect(robot.held).toEqual([coral]);
    run(sim, input(), 1);
    expect(drawnCoral()).not.toEqual(waiting);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 0.2);
    expect(robot.held).toEqual([]);
    sim.dispose();
  });

  it('in the builder, the coral path is marked, and a coral runs along it from the intake to the end effector', () => {
    const shown = new SimWorld(garage, { showcase: true });
    const effector = shown.addRobot(findRobot('elevator-2025')).subsystems.find((s) => s.type === 'manipulator')!;
    // Its two path points, as short rods lying the way the coral lies there: across the robot.
    const markers = effector.parts.slice(4);
    expect(markers.length).toBe(2);
    expect(markers.every((marker) => marker.visible && marker.shape === 'cylinder' && Math.abs(drawnAxis(marker).z) > 0.99)).toBe(true);
    const coral = effector.parts[1];
    const along: number[] = [];
    for (let i = 0; i < 30; i++) {
      shown.step([input({ intake: true })]);
      along.push(coral.position.x);
    }
    expect(coral.visible).toBe(true);
    expect(Math.max(...along) - Math.min(...along)).toBeGreaterThan(0.1);
    shown.dispose();
    // Anywhere else, neither is shown.
    const plain = new SimWorld(garage);
    const other = plain.addRobot(findRobot('elevator-2025')).subsystems.find((s) => s.type === 'manipulator')!;
    plain.step([input({ intake: true })]);
    expect(other.parts.length).toBe(4);
    expect(other.parts[1].visible).toBe(false);
    plain.dispose();
  });

  it('a coral turns as the coral path says on its way in: caught lengthwise, turned across at the elevator', () => {
    const path = [
      { forward: 0.42, right: 0, height: 0.24, yaw: 90, pitch: 0 },
      { forward: 0.28, right: 0, height: 0.32, yaw: 0, pitch: 0 },
    ];
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(withManipulator('elevator-2025', { coralPath: path }), 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const piece = coralIndex(sim);
    // Lying front to back, just in front of the intake.
    sim.pieces.release(piece, { x: -2 + 0.6, y: CORAL.radius, z: 2 }, { x: 0, y: 0, z: 0 }, quatFromEuler(0, 0, 0));
    sim.step([input({ intake: true })]);
    expect(robot.held).toContain(piece);
    const coral = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[1];
    expect(Math.abs(drawnAxis(coral).x)).toBeGreaterThan(0.95);
    // It turns steadily on the way, not all at once.
    let turning = false;
    for (let i = 0; i < 60; i++) {
      sim.step([input()]);
      const axis = drawnAxis(coral);
      if (Math.abs(axis.x) > 0.3 && Math.abs(axis.z) > 0.3) turning = true;
    }
    expect(turning).toBe(true);
    expect(Math.abs(drawnAxis(coral).z)).toBeGreaterThan(0.95);
    sim.dispose();
  });

  it('a coral is placed in L1 turned as at the last point of the coral path', () => {
    /** The line a coral placed in L1 runs along, in the field's space, for a robot facing +x. */
    const placed = (yaw: number) => {
      const path = [{ forward: 0.28, right: 0, height: 0.32, yaw, pitch: 0 }];
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(withManipulator('elevator-2025', { coralPath: path }), 0, { x: -2, z: 2, yaw: 0 });
      run(sim, input(), 0.5);
      const coral = robot.held.find((piece) => sim.pieces.shapes[piece] === 'tube')!;
      sim.step([input({ level1: true })]);
      run(sim, input(), 1.5);
      sim.step([input({ shoot: true })]);
      expect(robot.held).not.toContain(coral);
      const axis = rotate(sim.pieces.rotation(coral), v3(1, 0, 0));
      sim.dispose();
      return axis;
    };
    expect(Math.abs(placed(0).z)).toBeGreaterThan(0.95);
    expect(Math.abs(placed(90).x)).toBeGreaterThan(0.95);
  });

  it('elevators have their own sizes, places and color, and all stretch up as the end effector rises', () => {
    const ladder = [
      { forward: -0.2, right: -0.15, bottom: 0.1, length: 0.05, width: 0.04, height: 0.5 },
      { forward: -0.2, right: 0.15, bottom: 0.1, length: 0.05, width: 0.04, height: 0.4 },
    ];
    const def = withManipulator('elevator-2025', { elevators: ladder, elevatorColor: '#123456', sizeY: 0.2, yaw: 30 });
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(def);
    const rest = robot.rig.rideHeight;
    const parts = robot.subsystems.find((s) => s.type === 'manipulator')!.parts;
    const carriage = parts[0];
    const elevators = parts.slice(3);
    expect(elevators.length).toBe(2);
    expect(elevators.every((elevator) => elevator.color === '#123456')).toBe(true);
    expect(elevators[0].position.z).toBeCloseTo(-0.15);
    expect(elevators[1].position.z).toBeCloseTo(0.15);
    expect(elevators[0].size[0]).toBeCloseTo(0.05);
    expect(elevators[0].size[1]).toBeCloseTo(0.5);
    expect(elevators[0].size[2]).toBeCloseTo(0.04);
    expect(carriage.size[1]).toBeCloseTo(0.2);
    expect(carriage.yaw).toBeCloseTo(Math.PI / 6);
    // Lifted, every elevator stretches up by as much as the end effector rose, standing where it did.
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    const lift = elevators[0].size[1] - 0.5;
    expect(lift).toBeGreaterThan(0.5);
    expect(elevators[1].size[1] - 0.4).toBeCloseTo(lift, 5);
    expect(elevators[1].position.y - elevators[1].size[1] / 2 + rest).toBeCloseTo(0.1);
    sim.dispose();

    // A robot saved with one elevator set apart from the end effector keeps it.
    const single = new SimWorld(game(), { mode: 'practice' });
    const one = withManipulator('elevator-2025', { elevatorX: -0.2, elevatorZ: 0.05, elevatorLength: 0.08, elevatorWidth: 0.1, elevatorHeight: 0.5, elevatorColor: '#654321' });
    const [kept, ...more] = single.addRobot(one).subsystems.find((s) => s.type === 'manipulator')!.parts.slice(3);
    expect(more.length).toBe(0);
    expect(kept.color).toBe('#654321');
    expect(kept.position.x).toBeCloseTo(-0.2);
    expect(kept.position.z).toBeCloseTo(0.05);
    expect(kept.size[0]).toBeCloseTo(0.08);
    expect(kept.size[2]).toBeCloseTo(0.1);
    single.dispose();

    // One saved before the elevator had its own settings keeps its slim grey mast just behind the end effector.
    const old = new SimWorld(game(), { mode: 'practice' });
    const saved = findRobot('elevator-2025').subsystems.find((s) => s.type === 'manipulator')!;
    const oldParts = old.addRobot(findRobot('elevator-2025')).subsystems.find((s) => s.type === 'manipulator')!.parts;
    const [oldCarriage, oldMast] = [oldParts[0], oldParts[3]];
    expect(saved.elevators).toBeUndefined();
    expect(oldMast.color).toBe('#6b7280');
    expect(oldMast.position.x).toBeCloseTo(oldCarriage.position.x - oldCarriage.size[0] / 2 - 0.03);
    old.dispose();
  });

  it('the end effector moves and turns as set for each level, getting there just as the elevator does', () => {
    const still = { forward: 0, right: 0, height: 0, yaw: 0, pitch: 0, roll: 0 };
    const levels = [still, still, still, { forward: 0.1, right: 0, height: 0.05, yaw: 0, pitch: 40, roll: 0 }];
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(withManipulator('elevator-2025', { effectorLevels: levels, liftTime: 1 }));
    run(sim, input(), 0.2);
    const carriage = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[0];
    const lowered = { x: carriage.position.x, pitch: carriage.pitch };
    const tilted = () => ((carriage.pitch - lowered.pitch) * 180) / Math.PI;
    sim.step([input({ level4: true })]);
    run(sim, input(), 0.5);
    // About halfway up, it has moved and tilted about halfway, both the same share.
    expect(tilted() / 40).toBeGreaterThan(0.3);
    expect(tilted() / 40).toBeLessThan(0.7);
    expect((carriage.position.x - lowered.x) / 0.1).toBeCloseTo(tilted() / 40, 2);
    run(sim, input(), 1);
    expect(tilted()).toBeCloseTo(40, 1);
    expect(carriage.position.x - lowered.x).toBeCloseTo(0.1, 3);
    // Lowered again, it is back as it was.
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    expect(tilted()).toBeCloseTo(0, 1);
    expect(carriage.position.x).toBeCloseTo(lowered.x, 3);
    sim.dispose();
  });

  it('a coral moved at a level still lands on its branch: the robot lines up further back and aside, and the elevator lifts less', () => {
    /** Lines up on a branch, lifts to L3 and places: whether it scored, where the robot stood, and how high the end effector was. */
    const place = (coralLevels?: Record<string, number>[]) => {
      const def = coralLevels ? withManipulator('elevator-2025', { coralLevels }) : findRobot('elevator-2025');
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(def, 0, { x: -2.6, z: 0.8, yaw: Math.PI });
      run(sim, input(), 3.5);
      [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: 1 + i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
      run(sim, input({ alignRight: true }), 3);
      sim.step([input({ alignRight: true, level3: true })]);
      run(sim, input({ alignRight: true }), 2);
      const stood = robot.position();
      const carriage = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[0].position.y;
      sim.step([input({ alignRight: true, shoot: true })]);
      run(sim, input(), 2.5);
      const scored = sim.match!.counted('blue', 'coralL3');
      sim.dispose();
      return { scored, stood, carriage };
    };
    const still = { forward: 0, right: 0, height: 0 };
    const plain = place();
    const moved = place([still, still, { forward: 0.12, right: 0.05, height: 0.1 }, still]);
    expect(plain.scored).toBe(1);
    expect(moved.scored).toBe(1);
    // Facing -x, further back is further toward +x, and its right is toward -z, so lining up further left is toward +z.
    expect(moved.stood.x - plain.stood.x).toBeCloseTo(0.12, 1);
    expect(moved.stood.z - plain.stood.z).toBeCloseTo(0.05, 1);
    expect(plain.carriage - moved.carriage).toBeCloseTo(0.1, 2);
  });

  /** Lines up on blue's branch from a robot starting near it, lifts to L3 and places: whether it scored, which way the robot faced, and how far off the branch the coral lies. */
  const placeL3 = (settings: Record<string, unknown>, yaw: number) => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const robot = sim.addRobot(withManipulator('elevator-2025', settings), 0, { x: -2.6, z: 0.8, yaw });
    run(sim, input(), 3.5);
    [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: 1 + i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
    const coral = robot.held[0];
    run(sim, input({ alignRight: true }), 4);
    sim.step([input({ alignRight: true, level3: true })]);
    run(sim, input({ alignRight: true }), 2);
    const heading = robot.heading();
    sim.step([input({ alignRight: true, shoot: true })]);
    run(sim, input(), 2.5);
    const result = { scored: sim.match!.counted('blue', 'coralL3'), heading, off: offBranch(sim, coral, 3) };
    sim.dispose();
    return result;
  };
  const sides = (side: string) => ({ sideL1: side, sideL2: side, sideL3: side, sideL4: side });

  it('a robot that places coral toward its back turns its back to the reef to line up, and scores', () => {
    // It starts facing the reef, which is toward -x, and turns right round.
    const placed = placeL3(sides('back'), Math.PI);
    expect(placed.scored).toBe(1);
    expect(Math.abs(wrapAngle(placed.heading))).toBeLessThan(0.1);
    expect(placed.off).toBeLessThan(LEAN[3]);
  });

  it('a robot that places coral toward either side lines up with whichever needs the smaller turn, and scores', () => {
    const facing = placeL3(sides('either'), Math.PI - 0.3);
    expect(facing.scored).toBe(1);
    expect(Math.abs(wrapAngle(facing.heading - Math.PI))).toBeLessThan(0.1);
    const backing = placeL3(sides('either'), 0.3);
    expect(backing.scored).toBe(1);
    expect(Math.abs(wrapAngle(backing.heading))).toBeLessThan(0.1);
    expect(backing.off).toBeLessThan(LEAN[3]);
  });

  it('an end effector turning between levels takes time to, even where the elevator hardly moves', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    // Lowered above the trough, so L1 needs no lift; at L1 it tips a quarter turn, and half a turn takes 0.4 s.
    const moves = Array.from({ length: 5 }, (_, i) => ({ forward: 0, right: 0, height: 0, yaw: 0, pitch: i === 0 ? 90 : 0, roll: 0 }));
    const def = withManipulator('elevator-2025', { bottom: 0.66, flipTime: 0.4, effectorLevelsFront: moves, effectorLevelsBack: moves });
    const robot = sim.addRobot(def, 0, { x: -6, z: 0, yaw: 0 });
    run(sim, input(), 0.3);
    const carriage = robot.subsystems.find((subsystem) => subsystem.type === 'manipulator')!.parts[0];
    const start = carriage.pitch;
    const turned = () => ((carriage.pitch - start) * 180) / Math.PI;
    sim.step([input({ level1: true })]);
    run(sim, input(), 0.1);
    // Part of the way round after a tenth of a second, and all of it by 0.2 s.
    expect(turned()).toBeGreaterThan(20);
    expect(turned()).toBeLessThan(70);
    run(sim, input(), 0.15);
    expect(turned()).toBeCloseTo(90, 1);
  });

  it('placing toward either side, turning about at a level swaps the coral to the other side, smoothly', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(withManipulator('elevator-2025', { ...sides('either'), flipTime: 0.5 }), 0, { x: -2.6, z: 0.8, yaw: Math.PI });
    run(sim, input(), 0.5);
    const coral = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[1];
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    // Facing the reef, it holds the coral out in front.
    const front = coral.position.x;
    expect(front).toBeGreaterThan(0.2);
    // Turned right round, its back to the reef, it swings the coral over the back.
    robot.body.setRotation(quatFromYaw(0), true);
    run(sim, input(), 0.25);
    const partway = coral.position.x;
    run(sim, input(), 0.5);
    const back = coral.position.x;
    expect(back).toBeLessThan(-0.2);
    expect(partway).toBeLessThan(front - 0.05);
    expect(partway).toBeGreaterThan(back + 0.05);
    sim.dispose();
  });

  it('placing toward either side, holding only algae, the end effector points the way the algae is held, not at the reef', () => {
    const tilt = (front: number, back: number) => ({
      effectorLevelsFront: [0, front, 0, 0, 0].map((pitch) => ({ forward: 0, right: 0, height: 0, yaw: 0, pitch, roll: 0 })),
      effectorLevelsBack: [0, back, 0, 0, 0].map((pitch) => ({ forward: 0, right: 0, height: 0, yaw: 0, pitch, roll: 0 })),
    });
    /** The end effector's tilt at L2, facing the reef, holding its coral or only algae (held behind). */
    const tiltAtL2 = (onlyAlgae: boolean) => {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const def = withManipulator('elevator-2025', { ...sides('either'), ...tilt(30, -40), algaeRelease: 'back', flipTime: 0.5 });
      const robot = sim.addRobot(def, 0, { x: -2.6, z: 0.8, yaw: Math.PI });
      run(sim, input(), 0.5);
      if (onlyAlgae) holdOnlyAlgae(sim, robot);
      const carriage = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[0];
      sim.step([input({ level2: true })]);
      run(sim, input(), 1.5);
      const pitch = (carriage.pitch * 180) / Math.PI;
      sim.dispose();
      return pitch;
    };
    expect(tiltAtL2(false)).toBeCloseTo(30, 1);
    expect(tiltAtL2(true)).toBeCloseTo(-40, 1);
  });

  it('at L4 holding only algae, anywhere on the field, it holds it on the side facing the barge, carried round as the end effector swings over', () => {
    const net = (pitch: number) => [0, 0, 0, 0, pitch].map((tilt) => ({ forward: 0, right: 0, height: 0, yaw: 0, pitch: tilt, roll: 0 }));
    const def = withManipulator('elevator-2025', { algaeRelease: 'both', flipTime: 0.5, effectorLevelsFront: net(-90), effectorLevelsBack: net(90) });
    const sim = new SimWorld(game(), { mode: 'practice' });
    // Far from the barge, facing it.
    const robot = sim.addRobot(def, 0, { x: -6, z: -2.5, yaw: 0 });
    run(sim, input(), 0.5);
    holdOnlyAlgae(sim, robot);
    const algae = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[2];
    sim.step([input({ level4: true })]);
    run(sim, input(), 1.5);
    const front = { ...algae.position };
    expect(front.x).toBeGreaterThan(0.3);
    // Turned right round, its back to the barge: the algae swings up over the top to the back, as the end effector does.
    robot.body.setRotation(quatFromYaw(Math.PI), true);
    run(sim, input(), 0.25);
    const partway = { ...algae.position };
    run(sim, input(), 0.5);
    const back = { ...algae.position };
    expect(back.x).toBeLessThan(-0.3);
    expect(partway.y).toBeGreaterThan(Math.max(front.y, back.y) + 0.2);
    expect(Math.abs(partway.x)).toBeLessThan(0.3);
    sim.dispose();
  });

  it('an algae shooter facing the net from beyond its range holds on, and shoots once in range while shoot is held', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const def = withManipulator('elevator-2025', { algaeEffector: 'shoot', algaeRelease: 'front', algaeRange: 3 });
    // Facing the barge, about 5.5 m off.
    const robot = sim.addRobot(def, 0, { x: -6, z: -2.5, yaw: 0 });
    run(sim, input(), 0.5);
    holdOnlyAlgae(sim, robot);
    const algae = robot.held[0];
    sim.step([input({ shoot: true })]);
    run(sim, input({ shoot: true }), 0.5);
    expect(robot.held).toContain(algae);
    // Let go of shoot and press it again from as far: still held.
    run(sim, input(), 0.2);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 0.2);
    expect(robot.held).toContain(algae);
    // Pressed far off, then carried within range with shoot still held, it shoots.
    sim.step([input({ shoot: true })]);
    const at = robot.position();
    robot.body.setTranslation({ x: -2.2, y: at.y, z: at.z }, true);
    run(sim, input({ shoot: true }), 0.2);
    expect(robot.held).not.toContain(algae);
    sim.dispose();
  });

  it('holding algae, the same level key does not lower it; let go into the processor, it lowers by itself', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    // Facing blue's processor in the side wall, just off it.
    const robot = sim.addRobot(withManipulator('elevator-2025', { algaeRelease: 'front' }), 0, { x: -2.787, z: 3.45, yaw: -Math.PI / 2 });
    run(sim, input(), 3.5);
    holdOnlyAlgae(sim, robot);
    const carriage = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[0];
    const lowered = carriage.position.y;
    sim.step([input({ level1: true })]);
    run(sim, input(), 1);
    const raised = carriage.position.y;
    expect(raised).toBeGreaterThan(lowered + 0.05);
    sim.step([input({ level1: true })]);
    run(sim, input(), 1);
    expect(carriage.position.y).toBeCloseTo(raised, 3);
    sim.step([input({ shoot: true })]);
    run(sim, input(), 1.5);
    expect(sim.match!.counted('blue', 'processorAlgae')).toBe(1);
    expect(carriage.position.y).toBeCloseTo(lowered, 3);
    sim.dispose();
  });

  it('a telescoping end effector grows as set at each level; with no elevators it is only moved, not lifted, while its coral still reaches the level', () => {
    const rows = (row: Record<string, number>, blank: Record<string, number>) => [0, 1, 2, 3, 4].map((i) => (i === 3 ? { ...blank, ...row } : blank));
    const sizes = rows({ length: 1 }, { length: 0, width: 0, height: 0 });
    const moves = rows({ height: 0.5 }, { forward: 0, right: 0, height: 0, yaw: 0, pitch: 0, roll: 0 });
    /** The end effector at L4: its length, how far its middle rose, and how high its coral is; and its collider's half length. */
    const atL4 = (settings: Record<string, unknown>) => {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const def = withManipulator('elevator-2025', { effectorSizesFront: sizes, effectorSizesBack: sizes, effectorLevelsFront: moves, effectorLevelsBack: moves, ...settings });
      const robot = sim.addRobot(def, 0, { x: -6, z: -2.5, yaw: 0 });
      run(sim, input(), 0.5);
      const m = robot.subsystems.find((s) => s.type === 'manipulator')!;
      const [carriage, coral] = m.parts;
      const lowered = carriage.position.y;
      sim.step([input({ level4: true })]);
      run(sim, input(), 1.5);
      const result = {
        length: carriage.size[0],
        rose: carriage.position.y - lowered,
        coral: coral.position.y,
        collider: (m as unknown as { carriageBody: { halfExtents(): { x: number } } }).carriageBody.halfExtents().x,
      };
      sim.dispose();
      return result;
    };
    const plain = atL4({});
    const telescoping = atL4({ telescoping: true });
    const noElevators = atL4({ telescoping: true, elevators: [] });
    expect(plain.length).toBeCloseTo(0.22, 3);
    expect(telescoping.length).toBeCloseTo(1.22, 3);
    expect(telescoping.collider).toBeCloseTo(0.61, 3);
    expect(telescoping.rose).toBeGreaterThan(1);
    expect(noElevators.rose).toBeCloseTo(0.5, 3);
    expect(noElevators.coral).toBeCloseTo(telescoping.coral, 3);
  });

  it('in the builder, a level placing toward either side shows the side picked there, swapping smoothly', () => {
    const shown = new SimWorld(garage, { showcase: true });
    shown.previewLevel = 4;
    shown.previewSide = 'front';
    const robot = shown.addRobot(withManipulator('elevator-2025', { sideL4: 'either', flipTime: 0.5 }));
    const coral = robot.subsystems.find((s) => s.type === 'manipulator')!.parts[1];
    shown.step([input({ intake: true })]);
    const front = coral.position.x;
    expect(front).toBeGreaterThan(0.2);
    shown.previewSide = 'back';
    run(shown, input({ intake: true }), 0.25);
    const partway = coral.position.x;
    run(shown, input({ intake: true }), 0.5);
    const back = coral.position.x;
    expect(back).toBeLessThan(-0.2);
    expect(partway).toBeCloseTo((front + back) / 2, 1);
    shown.dispose();
  });

  it('robots saved before coral could be placed toward the back place it there, keeping their end effector moves for both sides', () => {
    const effectorLevels = [{ forward: -0.1, right: 0, height: 0, yaw: 0, pitch: 90, roll: 0 }];
    const coralLevels = [{ forward: -0.6, right: 0, height: 0 }];
    const upgraded = manipulatorSpec.upgrade({ type: 'manipulator', effectorLevels, coralLevels }, findRobot('elevator-2025').chassis);
    expect([upgraded.sideL1, upgraded.sideL2, upgraded.sideL3, upgraded.sideL4]).toEqual(['back', 'back', 'back', 'back']);
    expect(upgraded.effectorLevelsBack).toEqual(effectorLevels);
    expect(upgraded.effectorLevelsFront).toEqual(effectorLevels);
    // The coral's moves were from where it was placed in front.
    expect(upgraded.coralLevelsFront).toEqual(coralLevels);
    expect(upgraded.coralLevelsBack).toBeUndefined();
  });

  it('in the builder, the elevator is shown at the level picked there', () => {
    const shown = new SimWorld(garage, { showcase: true });
    shown.previewLevel = 4;
    const robot = shown.addRobot(findRobot('elevator-2025'));
    const rest = robot.rig.rideHeight;
    const [carriage, coral] = robot.subsystems.find((s) => s.type === 'manipulator')!.parts;
    shown.step([input({ intake: true })]);
    // Up at once, holding a coral where it places it at L4.
    expect(carriage.position.y + rest).toBeGreaterThan(1.5);
    expect(coral.visible).toBe(true);
    expect(coral.position.y + rest).toBeGreaterThan(1.7);
    // Picked back to lowered, it comes down.
    shown.previewLevel = 0;
    run(shown, input({ intake: true }), 1.5);
    expect(carriage.position.y + rest).toBeLessThan(0.6);
    shown.dispose();
  });

  it('an intake on a robot with an end effector leaves algae for the end effector to grab', () => {
    const def = withManipulator('elevator-2025', { algae: false });
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(def, 0, { x: -2, z: 2, yaw: 0 });
    run(sim, input(), 0.5);
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const algae = sim.pieces.shapes.findIndex((shape, i) => shape === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
    sim.pieces.release(algae, { x: -2 + 0.43 + 0.25, y: 0.25, z: 2 }, { x: 0, y: 0, z: 0 });
    run(sim, input({ intake: true }), 1);
    expect(robot.held).not.toContain(algae);
    sim.dispose();
  });

  it('a coral dropped on top of the reef slides down its sloped top into the trough, and counts as L1', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    run(sim, input(), 3.5);
    [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: -1 - i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
    const piece = coralIndex(sim);
    // Lying across, a little off the reef's middle, over its top.
    sim.pieces.release(piece, { x: -REEF.x + 0.15, y: 1.3, z: 0.05 }, { x: 0, y: 0, z: 0 }, quatFromEuler(0, Math.PI / 2, 0));
    run(sim, input(), 4);
    const p = sim.pieces.position(piece);
    expect(sim.match!.counted('blue', 'coralL1'), `at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`).toBe(1);
    sim.dispose();
  });

  it('a raised elevator catches on the barge: a slow bump stops the robot, a fast one tips it', () => {
    /** The robot's lean from upright, in degrees, after driving at the barge at L4 and letting go on impact. */
    const lean = (speed: number) => {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(findRobot('elevator-2025'), 0, { x: -4.6, z: -1.6, yaw: 0 });
      run(sim, input(), 0.3);
      sim.step([input({ level4: true })]);
      run(sim, input(), 1.2);
      let hit = false;
      for (let i = 0; i < 360; i++) {
        sim.step([input(hit ? {} : { driveY: speed })]);
        if (robot.position().x > -1.0) hit = true;
      }
      const up = rotate(robot.rotation(), v3(0, 1, 0)).y;
      sim.dispose();
      return (Math.acos(Math.min(1, up)) * 180) / Math.PI;
    };
    expect(lean(0.5)).toBeLessThan(8);
    expect(lean(1)).toBeGreaterThan(25);
  });

  it('a coral let go well off a branch falls instead', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    run(sim, input(), 3.5);
    [...sim.pieces.fixed].forEach((algae, i) => sim.pieces.release(algae, { x: -1 - i * 0.5, y: 0.25, z: 3 }, { x: 0, y: 0, z: 0 }));
    const piece = coralIndex(sim);
    dropOnBranch(sim, piece, 2, 1, 0.09);
    run(sim, input(), 2.5);
    expect(sim.match!.counted('blue', 'coralL2')).toBe(0);
    sim.dispose();
  });

  it("as on the official field, each processor is on its own half, by the other alliance's net; each net is over its own cages", () => {
    for (const alliance of ['blue', 'red'] as const) {
      const processor = processorAt(alliance);
      const net = netArea(alliance);
      const cages = CAGES.filter((cage) => cage.alliance === alliance);
      expect(Math.sign(processor.x)).toBe(alliance === 'blue' ? -1 : 1);
      expect(Math.abs(processor.x)).toBeCloseTo(2.787, 3);
      expect(cages.every((cage) => Math.sign(cage.z) === Math.sign(net.minZ + net.maxZ))).toBe(true);
      expect(Math.sign(processor.z)).toBe(-Math.sign(net.minZ + net.maxZ));
    }
  });

  it('the robot selector shows REEFSCAPE robots their own figures, and marks the one that shoots', () => {
    const stats = (id: string) => Object.fromEntries(robotStats(findRobot(id)).map((stat) => [stat.label, stat.applies ? stat.text : `(${stat.text})`]));
    const elevator = stats('elevator-2025');
    expect(Object.keys(elevator)).toEqual(['Speed', 'Acceleration', 'Weight', 'Indexing time', 'Stowed to L4', 'Algae range', 'Climb time']);
    expect(elevator['Stowed to L4']).toBe('0.80 s');
    // A placer has no shot range; a shooter's is set, 5 m unless changed.
    expect(elevator['Algae range']).toBe('(No shooter)');
    expect(stats('arm-2025')['Algae range']).toBe('5.0 m');
    expect(elevator['Climb time']).toBe('Deep, 1.5 s');
    expect(parseFloat(elevator['Indexing time'])).toBeGreaterThan(0.2);
    expect(parseFloat(elevator['Indexing time'])).toBeLessThan(1.5);
    expect(stats('arm-2025')['Stowed to L4']).toBe('(No L4)');
    expect(stats('arm-2025')['Climb time']).toBe('Shallow, 1.5 s');
    expect(stats('kitbot-2025')['Climb time']).toBe('(No Climb)');
    expect(robotTags(findRobot('arm-2025'), 0)).toContain('Shoots Algae');
    for (const id of ['elevator-2025', 'kitbot-2025']) {
      expect(robotTags(findRobot(id), 0)).not.toContain('Shoots Algae');
      expect(robotTags(findRobot(id), 0)).not.toContain('No shooter');
    }
  });
});
