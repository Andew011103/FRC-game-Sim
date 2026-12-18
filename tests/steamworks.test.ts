import RAPIER from '@dimforge/rapier3d-compat';
import { beforeAll, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import { garage } from '../src/games/garage';
import { shapeHulls } from '../src/games/shapes';
import {
  AIRSHIP,
  BASE_LINE,
  HALF_LENGTH,
  HALF_WIDTH,
  HOPPER_BINS,
  PEGS,
  ROPES,
  airshipAt,
  boilerGoals,
  loadingStation,
  TOUCHPAD_UNDERSIDE,
  startAreas,
} from '../src/games/steamworks-2017/field';
import { RETRIEVE_DELAY, RETRIEVE_LOAD, SETTLE_SECONDS } from '../src/games/steamworks-2017/rules';
import { NEUTRAL_INPUT, type DriverInput } from '../src/input/types';
import { OFFICIAL_ROBOTS, findRobot, robotsForGame } from '../src/robots';
import { bumperFaces, bumperGaps } from '../src/robots/bumpers';
import { bumperOutline } from '../src/robots/outline';
import { robotStats, robotTags } from '../src/robots/stats';
import { add, rotate, v3 } from '../src/sim/math';
import { OFF_FIELD } from '../src/sim/pieces';
import type { SimRobot } from '../src/sim/robot';
import type { Subsystem } from '../src/sim/subsystems/types';
import { SIM_DT, SimWorld, initPhysics } from '../src/sim/world';

const game = () => configuredGame('steamworks-2017');

/** How high the field is felt straight down from far above a spot, or null if nothing is there. */
function groundAt(sim: SimWorld, x: number, z: number): number | null {
  const ray = new RAPIER.Ray({ x, y: 10, z }, { x: 0, y: -1, z: 0 });
  const hit = sim.world.castRay(ray, 20, true);
  return hit ? 10 - hit.timeOfImpact : null;
}

describe('STEAMWORKS field', () => {
  beforeAll(() => initPhysics());

  it('is 54 ft 4 in by 27 ft, with each airship 114.3 in from its wall', () => {
    expect(HALF_LENGTH * 2).toBeCloseTo(16.56, 2);
    expect(HALF_WIDTH * 2).toBeCloseTo(8.23, 2);
    const [blueX] = airshipAt('blue');
    expect(blueX - AIRSHIP.deckApothem + HALF_LENGTH).toBeCloseTo(2.903, 3);
    expect(airshipAt('red')[0]).toBeCloseTo(-blueX, 6);
  });

  it('feels its shaped parts as built: the deck, the steam tank and the boiler in its corner', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const [x, z] = airshipAt('blue');
    sim.world.step();
    // Out on the deck, clear of the tank, under the rail: the deck.
    expect(groundAt(sim, x + 0.6, z)).toBeCloseTo(AIRSHIP.deck, 2);
    // The tank's top in the middle.
    expect(groundAt(sim, x, z)).toBeCloseTo(AIRSHIP.deck + AIRSHIP.tankHeight, 2);
    // Just inside the boiler's corner, its body; in front of its face, carpet.
    expect(groundAt(sim, -HALF_LENGTH + 0.15, HALF_WIDTH - 0.15)).toBeGreaterThan(1.5);
    expect(groundAt(sim, -HALF_LENGTH + 1.2, HALF_WIDTH - 1.2)).toBeLessThan(0.01);
    sim.dispose();
  });

  it('makes hollow parts of one slab per side, leaning out as they rise', () => {
    const hulls = shapeHulls({
      size: [2, 1, 2],
      position: [0, 0, 0],
      color: '#fff',
      shape: { kind: 'prism', outline: [[-1, -1], [1, -1], [1, 1], [-1, 1]], taper: 1.5, hollow: 0.05 },
    });
    expect(hulls).toHaveLength(4);
    // Each slab's top corners reach further out than its bottom ones.
    for (const slab of hulls) {
      const reach = (y: number) => Math.max(...slab.filter((p) => p[1] === y).map((p) => Math.hypot(p[0], p[2])));
      expect(reach(0.5)).toBeGreaterThan(reach(-0.5));
    }
  });

  it('starts robots in their launchpad, inside the base line', () => {
    const [area] = startAreas('red');
    expect(area.maxX).toBeCloseTo(HALF_LENGTH, 6);
    expect(area.minX).toBeCloseTo(HALF_LENGTH - BASE_LINE, 6);
  });
});

/** Runs the field for some seconds, every robot driven by the same input. */
function run(sim: SimWorld, seconds: number, input: DriverInput = NEUTRAL_INPUT): void {
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) sim.step(sim.robots.map(() => input));
}

/** The yaw that points a robot's front along a direction on the floor. */
const yawAlong = (x: number, z: number): number => Math.atan2(-z, x);

/** The gear holder on a robot. */
const holderOf = (robot: SimRobot) => robot.subsystems.find((subsystem) => subsystem.type === 'gear') as Subsystem & { gear: number | null };

/** A spare fuel off the field, to drop somewhere by hand. */
const spareFuel = (sim: SimWorld, skip = 0): number =>
  sim.pieces.heldBy.map((holder, i) => (holder === OFF_FIELD && sim.pieces.shapes[i] === 'ball' ? i : -1)).filter((i) => i >= 0)[skip];

/** A spare gear off the field, to drop somewhere by hand. */
const spareGear = (sim: SimWorld): number => sim.pieces.heldBy.findIndex((holder, i) => holder === OFF_FIELD && sim.pieces.shapes[i] === 'gear');

describe('STEAMWORKS game', () => {
  beforeAll(() => initPhysics());

  it('offers only the 2017 robots, and only in STEAMWORKS', () => {
    const offered = robotsForGame(OFFICIAL_ROBOTS, 'steamworks-2017');
    expect(offered.map((robot) => robot.id)).toEqual(
      expect.arrayContaining(['citrus-circuits-steamworks-2017', 'paly-robotics-steamworks-2017', 'robonauts-steamworks-2017']),
    );
    // Others saved as official while building, such as copies, may be there too, but only ones for 2017.
    for (const robot of offered) expect(robot.game).toBe('steamworks-2017');
    const rebuilt = robotsForGame(OFFICIAL_ROBOTS, 'rebuilt-2026').map((robot) => robot.id);
    expect(rebuilt).not.toContain('citrus-circuits-steamworks-2017');
    expect(rebuilt).toContain('citrus-circuits');
  });

  it('starts each robot with 10 fuel and a gear', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const citrus = sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0);
    const robonauts = sim.addRobot(findRobot('robonauts-steamworks-2017'), 1);
    run(sim, 0.1);
    for (const robot of [citrus, robonauts]) {
      expect(robot.held).toHaveLength(10);
      expect(holderOf(robot).gear).not.toBeNull();
    }
    sim.dispose();
  });

  it('hangs a gear driven onto a lift peg, and the pilots start a rotor with it and the reserve gear', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const peg = PEGS.find((p) => p.alliance === 'blue')!;
    // The slot is in the front wall, 0.33 m ahead of the middle: driven up until the peg is through the gear.
    const robot = sim.addRobot(findRobot('robonauts-steamworks-2017'), 0, {
      x: peg.x + peg.out.x * 0.3,
      z: peg.z + peg.out.z * 0.3,
      yaw: yawAlong(-peg.out.x, -peg.out.z),
    });
    run(sim, 0.6);
    expect(holderOf(robot).gear).toBeNull();
    const hung = [...sim.pieces.pinned].find((i) => sim.pieces.shapes[i] === 'gear')!;
    expect(hung).toBeDefined();
    // A moment later the pilot is pulling it up the lift, still in sight.
    run(sim, 0.9);
    expect(sim.pieces.pinned.has(hung)).toBe(true);
    expect(sim.pieces.position(hung).y).toBeGreaterThan(peg.y + 0.3);
    expect(sim.match!.counted('blue', 'gears')).toBe(0);
    run(sim, 3.5);
    expect(sim.match!.counted('blue', 'gears')).toBe(1);
    // One gear from the peg and the reserve: rotor 1 turns, rotor 2 still needs 2 more.
    expect(sim.match!.counted('blue', 'rotors')).toBe(1);
    expect(sim.match!.points.blue['Teleop rotors']).toBe(40);
    sim.dispose();
  });

  it('turns fuel in the boiler into pressure: 3 in the high goal is 1 kPa in teleop', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const { high, low } = boilerGoals('blue');
    for (let n = 0; n < 3; n++) sim.pieces.release(spareFuel(sim, n), v3(high.x + (n - 1) * 0.08, high.top + 0.3, high.z), v3());
    // One against the low goal's slot.
    const mid = [(low.a[0] + low.b[0]) / 2, (low.a[1] + low.b[1]) / 2];
    sim.pieces.release(spareFuel(sim, 3), v3(mid[0] + low.out[0] * 0.3, (low.bottom + low.top) / 2, mid[1] + low.out[1] * 0.3), v3(-low.out[0] * 2, 0, -low.out[1] * 2));
    run(sim, 3);
    expect(sim.match!.counted('blue', 'highFuel')).toBe(3);
    expect(sim.match!.counted('blue', 'lowFuel')).toBe(1);
    expect(sim.match!.points.blue['Teleop fuel']).toBe(1);
    expect(sim.rules!.status(sim, 'blue').progress).toEqual({ value: 1, goal: 40, unit: 'kPa' });
    sim.dispose();
  });

  it('gives mobility points to a robot past its base line at the end of auto', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0, { x: -HALF_LENGTH + BASE_LINE + 1, z: 0.5, yaw: 0 });
    run(sim, 15.2);
    expect(sim.match!.points.blue.Mobility).toBe(5);
    sim.dispose();
  });

  it('lights a touchpad for a robot on its rope at the end, worth 50 points', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const rope = ROPES.find((r) => r.alliance === 'blue' && r.k === 3)!;
    // Climber 0.32 m behind the middle and 0.15 m to the right: stood with it right under the rope.
    const robot = sim.addRobot(findRobot('robonauts-steamworks-2017'), 0, { x: rope.x + 0.32, z: rope.z - 0.15, yaw: 0 });
    run(sim, 0.2);
    const match = sim.match!;
    match.phaseIndex = 2;
    match.phaseElapsed = 22;
    run(sim, 8.5 + SETTLE_SECONDS, { ...NEUTRAL_INPUT, climbUp: true });
    expect(robot.climbLevel()).toBeGreaterThanOrEqual(2);
    expect(match.finished).toBe(true);
    expect(match.points.blue['Ready for takeoff']).toBe(50);
    expect(sim.rules!.status(sim, 'blue').lights?.[`dome-blue-${rope.k}`]).toBe('on');
    sim.dispose();
  });

  it('dumps a hopper bin onto the field when a robot pushes its panel', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const bin = HOPPER_BINS[0];
    // Off to the side away from the hopper's other bin, so only this bin's panel is pushed.
    const robot = sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0, { x: bin.x - 0.12, z: bin.side * (HALF_WIDTH - 0.48), yaw: 0 });
    const loose = () => sim.pieces.heldBy.filter((holder, i) => holder === -1 && sim.pieces.shapes[i] === 'ball').length;
    const before = loose() + robot.held.length;
    // Pushed sideways into the rail.
    run(sim, 2.5, { ...NEUTRAL_INPUT, driveY: bin.side });
    expect(loose() + robot.held.length - before).toBe(50);
    sim.dispose();
  });

  it('has the pilot drop a gear into an empty holder waiting at the loading station, and pour in fuel', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const station = loadingStation('blue');
    const [ox, oz] = station.openings[0];
    const robot = sim.addRobot(findRobot('robonauts-steamworks-2017'), 0, {
      x: ox + station.out[0] * 0.5,
      z: oz + station.out[1] * 0.5,
      // Facing the wall, as its slot is in its front.
      yaw: yawAlong(-station.out[0], -station.out[1]),
    });
    run(sim, 0.1);
    run(sim, 0.05, { ...NEUTRAL_INPUT, outtake: true });
    expect(holderOf(robot).gear).toBeNull();
    run(sim, 1.5);
    expect(holderOf(robot).gear).not.toBeNull();
    expect(robot.held.length).toBeGreaterThan(10);
    sim.dispose();
  });

  it('drops fuel that flies past the high goal off the net behind it and back onto the field', () => {
    for (const alliance of ['blue', 'red'] as const) {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const { high, low } = boilerGoals(alliance);
      const out = low.out;
      // Fuel going over the goal, away from the field, to either side of the middle and straight over it.
      const fuel = [-0.3, 0, 0.3].map((side, n) => {
        const piece = spareFuel(sim, n);
        sim.pieces.release(piece, v3(high.x + out[0] * 0.6 - out[1] * side, high.top + 0.5, high.z + out[1] * 0.6 + out[0] * side), v3(-out[0] * 3, 1, -out[1] * 3));
        return piece;
      });
      run(sim, 6);
      // Most of it comes back out rather than falling into the goal off the net.
      expect(fuel.filter((piece) => sim.pieces.heldBy[piece] === -1).length).toBeGreaterThanOrEqual(2);
      for (const piece of fuel) {
        // Either it dropped into the goal, or it is back on the carpet inside the field.
        if (sim.pieces.heldBy[piece] !== -1) continue;
        const p = sim.pieces.position(piece);
        expect(p.y).toBeLessThan(0.2);
        expect(Math.abs(p.x)).toBeLessThan(HALF_LENGTH);
        expect(Math.abs(p.z)).toBeLessThan(HALF_WIDTH);
      }
      sim.dispose();
    }
  });

  it('lets fuel roll back in past the end of the field, where there are no driver station walls, but holds robots in', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const piece = spareFuel(sim);
    sim.pieces.release(piece, v3(-HALF_LENGTH - 0.8, 0.07, 0), v3(2, 0, 0));
    const robot = sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0, { x: -HALF_LENGTH + 1.5, z: 1.5, yaw: Math.PI });
    run(sim, 3, { ...NEUTRAL_INPUT, driveY: 1 });
    expect(sim.pieces.position(piece).x).toBeGreaterThan(-HALF_LENGTH + 0.2);
    expect(robot.position().x).toBeGreaterThan(-HALF_LENGTH);
    sim.dispose();
  });
});

describe('STEAMWORKS hoppers of loose fuel', () => {
  beforeAll(() => initPhysics());

  const ROBOTS = ['citrus-circuits-steamworks-2017', 'robonauts-steamworks-2017'];
  const hopperOf = (robot: SimRobot) => robot.subsystems.find((subsystem) => subsystem.type === 'hopper')!;
  /** Where a piece is in the robot's own space. */
  const local = (sim: SimWorld, robot: SimRobot, piece: number) => robot.toLocal(sim.pieces.position(piece));

  it('keeps the preloaded fuel as real balls lying in the hopper', () => {
    for (const id of ROBOTS) {
      const sim = new SimWorld(game(), { mode: 'match' });
      const robot = sim.addRobot(findRobot(id), 0);
      run(sim, 1);
      expect(robot.held).toHaveLength(10);
      const box = hopperOf(robot).container!()!;
      for (const piece of robot.held) {
        // On the field, not taken off it, and settled inside the hopper's box.
        expect(sim.pieces.heldBy[piece]).toBe(-1);
        const at = local(sim, robot, piece);
        expect(Math.abs(at.x - box.center.x)).toBeLessThan(box.size.x / 2);
        expect(Math.abs(at.z - box.center.z)).toBeLessThan(box.size.z / 2);
        expect(at.y).toBeLessThan(box.center.y);
      }
      sim.dispose();
    }
  });

  it('unfolds the hopper the first time the robot intakes, keeps it out, and folds it back on the expand key', () => {
    for (const id of ROBOTS) {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(findRobot(id), 0, { x: -2, z: 1, yaw: 0 });
      const hopper = hopperOf(robot);
      run(sim, 0.2);
      expect(hopper.deployFraction!()).toBe(0);
      const before = hopper.container!()!.size.x;
      run(sim, 0.1, { ...NEUTRAL_INPUT, intake: true });
      run(sim, 0.6);
      expect(hopper.deployFraction!()).toBe(1);
      expect(hopper.container!()!.size.x).toBeGreaterThan(before + 0.15);
      run(sim, 0.05, { ...NEUTRAL_INPUT, deploy: true });
      run(sim, 0.6);
      expect(hopper.deployFraction!()).toBe(0);
      sim.dispose();
    }
  });

  it('keeps its fuel in through a hard start and stop', () => {
    for (const id of ROBOTS) {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(findRobot(id), 0, { x: -3, z: 0, yaw: 0 });
      for (let n = 0; n < 20; n++) robot.store(sim, spareFuel(sim));
      run(sim, 1);
      // On top of its 10 preloaded.
      expect(robot.held).toHaveLength(30);
      run(sim, 0.8, { ...NEUTRAL_INPUT, driveY: 1 });
      run(sim, 1.5);
      expect(robot.held.length).toBeGreaterThanOrEqual(28);
      sim.dispose();
    }
  });

  it('spills fuel poured in past the brim onto the floor around the robot', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0, { x: -3, z: 0, yaw: 0 });
    run(sim, 0.5);
    const box = hopperOf(robot).container!()!;
    const poured: number[] = [];
    // The same scatter every run.
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // Far more than it holds, rained down onto it a few at a time.
    for (let wave = 0; wave < 40; wave++) {
      for (let n = 0; n < 5; n++) {
        const piece = spareFuel(sim);
        if (piece === undefined) break;
        const above = v3(box.center.x + (random() - 0.5) * box.size.x * 0.8, box.center.y + box.size.y / 2 + 0.3, box.center.z + (random() - 0.5) * box.size.z * 0.8);
        const spot = add(robot.position(), rotate(robot.rotation(), above));
        sim.pieces.release(piece, spot, v3());
        poured.push(piece);
      }
      run(sim, 0.12);
    }
    run(sim, 3);
    const inside = poured.filter((piece) => robot.held.includes(piece)).length;
    const onFloor = poured.filter((piece) => !robot.held.includes(piece) && sim.pieces.position(piece).y < 0.1).length;
    expect(inside).toBeGreaterThan(40);
    expect(onFloor).toBeGreaterThan(20);
    sim.dispose();
  });

  it('shoots fuel out of the hopper', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('robonauts-steamworks-2017'), 0, { x: -5, z: 2, yaw: 0 });
    run(sim, 1);
    expect(robot.held).toHaveLength(10);
    run(sim, 3, { ...NEUTRAL_INPUT, shoot: true });
    expect(robot.held.length).toBeLessThan(5);
    sim.dispose();
  });
});

describe('Paly Robotics, 2017', () => {
  beforeAll(() => initPhysics());

  const PALY = 'paly-robotics-steamworks-2017';

  it('has a hexagonal frame and bumper, cut 60° at the corners as in its CAD, open in front for its gear forklift', () => {
    const { chassis } = findRobot(PALY);
    expect(bumperGaps(chassis).front).toHaveLength(1);
    expect(bumperGaps(chassis).front[0].at).toBe(0);
    // The CAD's bumper: its front and back 0.400 m out, ending 0.359 m to each side, where it turns to run to 0.143, 0.509.
    const outline = bumperOutline(chassis);
    const has = (x: number, z: number) => outline.some((p) => Math.abs(p.x - x) < 0.004 && Math.abs(p.z - z) < 0.004);
    for (const [x, z] of [[0.4, 0.359], [0.143, 0.509], [-0.4, -0.359], [-0.143, -0.509]]) expect(has(x, z), `${x}, ${z}`).toBe(true);
    // A face cut across each corner, as well as the sides and back.
    expect(bumperFaces(chassis).filter((face) => face.side === null)).toHaveLength(4);
  });

  it('reaches its top speed across the field and stops at the end wall without going through it', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const def = findRobot(PALY);
    const robot = sim.addRobot(def, 0, { x: -HALF_LENGTH + 1, z: 2.4, yaw: 0 });
    let top = 0;
    for (let t = 0; t < 6; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, driveY: 1 }]);
      const v = robot.body.linvel();
      top = Math.max(top, Math.hypot(v.x, v.z));
    }
    expect(top).toBeGreaterThan(def.drivetrain.maxSpeed * 0.95);
    expect(robot.position().x).toBeLessThan(HALF_LENGTH);
    expect(robot.position().y).toBeLessThan(0.2);
    sim.dispose();
  });

  it('climbs its rope in about 2.2 s', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const rope = ROPES.find((r) => r.alliance === 'blue' && r.k === 3)!;
    // Its winch is 0.25 m behind the middle: stood with it under the rope.
    const robot = sim.addRobot(findRobot(PALY), 0, { x: rope.x + 0.25, z: rope.z, yaw: 0 });
    run(sim, 0.2);
    let up = 0;
    for (let t = 0; t < 4 && !up; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, climbUp: true }]);
      if (robot.climbLevel() >= 2) up = t;
    }
    expect(up).toBeGreaterThan(1.8);
    expect(up).toBeLessThan(2.6);
    sim.dispose();
  });

  /** Paly on its own, its starting gear put away, with a spare gear lying on the carpet ahead of it. */
  const withGearAhead = (ahead: number) => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(PALY), 0, { x: 0, z: 2.4, yaw: 0 });
    run(sim, 0.1);
    const holder = holderOf(robot) as ReturnType<typeof holderOf> & { deployFraction(): number };
    if (holder.gear !== null) sim.pieces.release(holder.gear, v3(0, -5, 0), v3(0, 0, 0));
    const gear = spareGear(sim);
    sim.pieces.release(gear, add(robot.position(), v3(ahead, 0, 0)), v3(0, 0, 0));
    run(sim, 0.5);
    return { sim, robot, holder, gear };
  };

  it('keeps its spatula up until the intake button is held, then lowers it to pick a gear off the carpet and stands back up with it', () => {
    const { sim, holder, gear } = withGearAhead(0.6);
    expect(holder.gear).toBeNull();
    // Driven onto the gear without the intake button: it stays up and the gear is pushed along.
    run(sim, 1.2, { ...NEUTRAL_INPUT, driveY: 0.15 });
    expect(holder.deployFraction()).toBe(0);
    expect(holder.gear).toBeNull();
    // Held: down it comes, and picks the gear up.
    run(sim, 0.15, { ...NEUTRAL_INPUT, intake: true });
    expect(holder.deployFraction()).toBeGreaterThan(0.3);
    run(sim, 1, { ...NEUTRAL_INPUT, intake: true, driveY: 0.15 });
    expect(holder.gear).toBe(gear);
    // With a gear it stands back up, even with the button still held.
    run(sim, 0.4, { ...NEUTRAL_INPUT, intake: true });
    expect(holder.deployFraction()).toBe(0);
    sim.dispose();
  });

  it('stays up when shown in the builder or the robot selector', () => {
    const sim = new SimWorld(garage);
    const robot = sim.addRobot(findRobot(PALY), 0);
    run(sim, 1, { ...NEUTRAL_INPUT, intake: true });
    expect((holderOf(robot) as ReturnType<typeof holderOf> & { deployFraction(): number }).deployFraction()).toBe(0);
    sim.dispose();
  });

  it('hangs its gear on a peg it drives onto', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const peg = PEGS.find((p) => p.alliance === 'blue')!;
    const robot = sim.addRobot(findRobot(PALY), 0, {
      x: peg.x + peg.out.x * 0.9,
      z: peg.z + peg.out.z * 0.9,
      yaw: yawAlong(-peg.out.x, -peg.out.z),
    });
    run(sim, 0.1);
    expect(holderOf(robot).gear).not.toBeNull();
    let hung = false;
    for (let t = 0; t < 2.5 && !hung; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, driveY: 0.2 }]);
      hung = [...sim.pieces.pinned].some((i) => sim.pieces.shapes[i] === 'gear');
    }
    expect(hung).toBe(true);
    expect(holderOf(robot).gear).toBeNull();
    sim.dispose();
  });

  it('takes a gear from the pilot at the loading station', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const station = loadingStation('blue');
    const [ox, oz] = station.openings[0];
    const robot = sim.addRobot(findRobot(PALY), 0, {
      x: ox + station.out[0] * 0.55,
      z: oz + station.out[1] * 0.55,
      yaw: yawAlong(-station.out[0], -station.out[1]),
    });
    run(sim, 0.1);
    run(sim, 0.05, { ...NEUTRAL_INPUT, outtake: true });
    expect(holderOf(robot).gear).toBeNull();
    run(sim, 1.5);
    expect(holderOf(robot).gear).not.toBeNull();
    sim.dispose();
  });
});

describe('MadTown Robotics, 2017', () => {
  beforeAll(() => initPhysics());

  const MADTOWN = 'madtown-robotics-steamworks-2017';
  const hopperOf = (robot: SimRobot) => robot.subsystems.find((subsystem) => subsystem.type === 'hopper')!;
  const intakes = (robot: SimRobot) => robot.subsystems.filter((subsystem) => subsystem.type === 'intake');
  const press = (sim: SimWorld, button: Partial<DriverInput>) => {
    run(sim, 2 * SIM_DT, { ...NEUTRAL_INPUT, ...button });
    run(sim, 2 * SIM_DT);
  };

  it('has 1323 split round the gaps in its front, left and right bumpers, and whole across the back', () => {
    const { chassis, team, epa } = findRobot(MADTOWN);
    expect(team).toBe('1323');
    expect(epa).toBe(61.3);
    const gaps = bumperGaps(chassis);
    expect(gaps.front).toHaveLength(1);
    expect(gaps.left).toHaveLength(1);
    expect(gaps.right).toHaveLength(1);
    expect(gaps.back).toHaveLength(0);
    expect(chassis.bumperNumbers).toBe('split');
  });

  it('starts with a gear and 10 fuel, its turret facing the field and its left intake in use', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const robot = sim.addRobot(findRobot(MADTOWN), 0);
    // Facing the field, the way the robot does; from then on it turns to follow the boiler.
    expect(robot.subsystems.find((subsystem) => subsystem.type === 'shooter')!.parts[0].yaw).toBe(0);
    run(sim, 0.1);
    expect(robot.held).toHaveLength(10);
    expect(holderOf(robot).gear).not.toBeNull();
    expect(robot.intakeInUse()?.intakeSide).toBe('left');
    expect(robot.capacity()).toBe(65);
    sim.dispose();
  });

  it('opens its hopper 0.15 m toward the intake in use, to 80, and on the switch key closes that side before opening the other', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(MADTOWN), 0, { x: -2, z: 1, yaw: 0 });
    const hopper = hopperOf(robot);
    const [left, right] = intakes(robot);
    run(sim, 0.2);
    const width = hopper.container!()!.size.z;
    run(sim, 0.6, { ...NEUTRAL_INPUT, intake: true });
    expect(hopper.outToward!('left')).toBe(1);
    expect(hopper.outToward!('right')).toBe(0);
    expect(left.deployFraction!()).toBe(1);
    expect(right.deployFraction!()).toBe(0);
    expect(hopper.container!()!.size.z).toBeCloseTo(width + 0.15, 2);
    expect(robot.capacity()).toBe(80);
    // Switched: the left side closes first; the right one only starts once it is in.
    press(sim, { switchIntake: true, intake: true });
    expect(robot.intakeInUse()).toBe(right);
    run(sim, 0.15, { ...NEUTRAL_INPUT, intake: true });
    expect(hopper.outToward!('left')).toBeGreaterThan(0);
    expect(hopper.outToward!('left')).toBeLessThan(1);
    expect(hopper.outToward!('right')).toBe(0);
    run(sim, 1, { ...NEUTRAL_INPUT, intake: true });
    expect(hopper.outToward!('left')).toBe(0);
    expect(hopper.outToward!('right')).toBe(1);
    expect(right.deployFraction!()).toBe(1);
    expect(robot.capacity()).toBe(80);
    // The expand key closes it again, back to 65.
    press(sim, { deploy: true });
    run(sim, 0.6);
    expect(hopper.deployFraction!()).toBe(0);
    expect(robot.capacity()).toBe(65);
    // Pressed again, the switch goes back round to the left.
    press(sim, { switchIntake: true });
    expect(robot.intakeInUse()).toBe(left);
    sim.dispose();
  });

  it('takes fuel in only through the intake in use', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(MADTOWN), 0, { x: -2, z: 1, yaw: 0 });
    run(sim, 0.1);
    // A ball just off the right side, where the right intake reaches once out.
    const ball = spareFuel(sim);
    const rightOf = (out: number) => add(robot.position(), rotate(robot.rotation(), v3(0, 0, out)));
    sim.pieces.release(ball, { ...rightOf(0.62), y: 0.07 }, v3(0, 0, 0));
    run(sim, 1, { ...NEUTRAL_INPUT, intake: true });
    expect(robot.held).not.toContain(ball);
    press(sim, { switchIntake: true });
    run(sim, 1.5, { ...NEUTRAL_INPUT, intake: true });
    expect(robot.held).toContain(ball);
    sim.dispose();
  });

  it('sweeps up fuel lying beside it, driven sideways into it with its hopper open toward the intake', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(MADTOWN), 0, { x: -2, z: 1, yaw: 0 });
    run(sim, 0.1);
    // A row of fuel along its left side, 0.9 m out; its swerve drives left as the driver sees it.
    const balls = Array.from({ length: 7 }, (_, n) => spareFuel(sim, n));
    balls.forEach((ball, n) => sim.pieces.release(ball, v3(-2.36 + n * 0.12, 0.07, 0.1), v3(0, 0, 0)));
    run(sim, 3, { ...NEUTRAL_INPUT, intake: true, driveX: -0.15 });
    expect(hopperOf(robot).outToward!('left')).toBe(1);
    expect(balls.filter((ball) => robot.held.includes(ball)).length).toBeGreaterThanOrEqual(6);
    sim.dispose();
  });

  it('fires in bursts, each about its set length, as often as set', () => {
    const settings = findRobot(MADTOWN).subsystems.find((part) => part.type === 'shooter')!;
    const [every, length] = [1 / (settings.burstFrequency as number), settings.burstLength as number];
    const steady = settings.burstSteady === true;
    const sim = new SimWorld(game(), { mode: 'practice' });
    // In its launchpad, in range of its boiler.
    const robot = sim.addRobot(findRobot(MADTOWN), 0);
    const shooter = robot.subsystems.find((subsystem) => subsystem.type === 'shooter') as Subsystem & { bursting: boolean };
    run(sim, 0.2);
    const starts: number[] = [];
    const lengths: number[] = [];
    let was = false;
    let began = 0;
    for (let t = 0; t < (steady ? 6 : 30); t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, shoot: true }]);
      if (shooter.bursting && !was) {
        starts.push(t);
        began = t;
      }
      if (!shooter.bursting && was) lengths.push(t - began);
      was = shooter.bursting;
    }
    expect(starts.length).toBeGreaterThanOrEqual(3);
    if (steady) {
      // On a beat, each the same length.
      for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeCloseTo(every, 1);
      for (const burst of lengths) expect(burst).toBeCloseTo(length, 1);
    } else {
      // At random, each from half to one and a half times its length, about as often as set, counting the time each burst takes.
      for (const burst of lengths) {
        expect(burst).toBeGreaterThanOrEqual(length * 0.5 - SIM_DT);
        expect(burst).toBeLessThanOrEqual(length * 1.5 + SIM_DT);
      }
      const gap = (starts[starts.length - 1] - starts[0]) / (starts.length - 1);
      expect(gap).toBeGreaterThan((every + length) * 0.6);
      expect(gap).toBeLessThan((every + length) * 1.5);
    }
    sim.dispose();
  });

  it('climbs its rope in about 6 s', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const rope = ROPES.find((r) => r.alliance === 'blue' && r.k === 3)!;
    // Its pipe is across the back, 0.37 m behind the middle: stood with it under the rope.
    const robot = sim.addRobot(findRobot(MADTOWN), 0, { x: rope.x + 0.37, z: rope.z, yaw: 0 });
    run(sim, 0.2);
    let up = 0;
    for (let t = 0; t < 9 && !up; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, climbUp: true }]);
      if (robot.climbLevel() >= 2) up = t;
    }
    expect(up).toBeGreaterThan(5.4);
    expect(up).toBeLessThan(6.8);
    sim.dispose();
  });

  it('holds its gear in its scoop out in front, leaning out 70° up from flat, and hangs it on a peg it drives onto', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const peg = PEGS.find((p) => p.alliance === 'blue')!;
    const robot = sim.addRobot(findRobot(MADTOWN), 0, {
      x: peg.x + peg.out.x * 0.9,
      z: peg.z + peg.out.z * 0.9,
      yaw: yawAlong(-peg.out.x, -peg.out.z),
    });
    run(sim, 0.1);
    const holder = holderOf(robot);
    expect(holder.gear).not.toBeNull();
    const shown = holder.parts.find((part) => part.notMechanism)!;
    // Out past the frame (0.405 m to the front), its top leaning forward over the scoop.
    expect(shown.pitch).toBeCloseTo((70 * Math.PI) / 180, 6);
    expect(shown.position.x).toBeGreaterThan(0.43);
    let hung = false;
    // Its swerve drives as the driver sees the field: straight in along the peg, on the blue side.
    expect(robot.fieldCentric).toBe(true);
    for (let t = 0; t < 2.5 && !hung; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, driveY: -peg.out.x * 0.2, driveX: -peg.out.z * 0.2 }]);
      hung = [...sim.pieces.pinned].some((i) => sim.pieces.shapes[i] === 'gear');
    }
    expect(hung).toBe(true);
    expect(holder.gear).toBeNull();
    sim.dispose();
  });

  it('counts one intake, steady bursts and its climb in its stats', () => {
    const def = findRobot(MADTOWN);
    const stats = Object.fromEntries(robotStats(def).map((stat) => [stat.label, stat]));
    const climbTime = def.subsystems.find((part) => part.type === 'climber')!.climbTime as number;
    expect(stats['Climb time'].text).toBe(`${climbTime.toFixed(1)} s`);
    // Its steady rate, but its burst rate for each burst's length, so many times a second.
    const shooter = def.subsystems.find((part) => part.type === 'shooter')!;
    const [rate, burstRate, often, length] = ['rate', 'burstRate', 'burstFrequency', 'burstLength'].map((key) => shooter[key] as number);
    // The share of the time spent bursting: on a steady beat, each burst's length so many times a second; at random, a burst after each wait.
    const share = shooter.burstSteady === true ? length * often : length / (length + 1 / often);
    expect(stats['Fire rate'].text).toBe(`${(rate + (burstRate - rate) * share).toFixed(1)} per s`);
  });

  it('drives swerve, tagged so as few did in 2017, and never tagged for tank drive that year', () => {
    const def = findRobot(MADTOWN);
    expect(def.drivetrain.type).toBe('swerve');
    const tags = robotTags(def, 0);
    expect(tags).toContain('Swerve drive');
    expect(tags).toContain('Turret');
    // Nearly every hopper that year grew and was open on top.
    expect(tags).not.toContain('Expanding hopper');
    expect(tags).not.toContain('Open top');
    for (const id of ['citrus-circuits-steamworks-2017', 'robonauts-steamworks-2017', 'paly-robotics-steamworks-2017']) {
      expect(robotTags(findRobot(id), 0)).not.toContain('Tank drive');
    }
    // Swerve is no news in the other games; tank drive is.
    const swerve2026 = OFFICIAL_ROBOTS.find((robot) => robot.game !== 'steamworks-2017' && robot.drivetrain.type === 'swerve')!;
    const tank2026 = OFFICIAL_ROBOTS.find((robot) => robot.game !== 'steamworks-2017' && robot.drivetrain.type === 'tank')!;
    expect(robotTags(swerve2026, 0)).not.toContain('Swerve drive');
    expect(robotTags(tank2026, 0)).toContain('Tank drive');
  });

  it('winds its turret up to 200° either way, then turns it back the long way round, not shooting as it goes', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(MADTOWN), 0, { x: -2, z: 1, yaw: 0 });
    const shooter = robot.subsystems.find((subsystem) => subsystem.type === 'shooter') as Subsystem & { wound: number; linedUp: boolean };
    run(sim, 0.5);
    // Spun on the spot, one way, the turret winds the other way to keep on the boiler.
    let most = 0;
    let least = 0;
    let unwound = false;
    let last = shooter.wound;
    for (let t = 0; t < 6; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, turn: 0.6 }]);
      most = Math.max(most, shooter.wound);
      least = Math.min(least, shooter.wound);
      // Swinging back: moving with the spin, the way it was not winding, at full speed.
      if (Math.abs(shooter.wound - last) > 0.03 && !shooter.linedUp) unwound = true;
      last = shooter.wound;
    }
    const limit = (200 * Math.PI) / 180 + 1e-6;
    expect(most).toBeLessThanOrEqual(limit);
    expect(least).toBeGreaterThanOrEqual(-limit);
    // It went past half a turn one way and came back past half a turn the other.
    expect(most - least).toBeGreaterThan(1.5 * Math.PI);
    expect(unwound).toBe(true);
    sim.dispose();
  });

  it('swings its scoop down to the carpet for a gear while the intake button is held, and up again', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(MADTOWN), 0, { x: 0, z: 2.4, yaw: 0 });
    run(sim, 0.1);
    const holder = holderOf(robot);
    if (holder.gear !== null) sim.pieces.release(holder.gear, v3(0, -5, 0), v3(0, 0, 0));
    run(sim, 0.1);
    expect(holder.deployFraction!()).toBe(0);
    run(sim, 0.4, { ...NEUTRAL_INPUT, intake: true });
    expect(holder.deployFraction!()).toBe(1);
    run(sim, 0.4);
    expect(holder.deployFraction!()).toBe(0);
    sim.dispose();
  });
});

describe('STEAMWORKS floor pickups', () => {
  beforeAll(() => initPhysics());

  it('only take a gear off the carpet while the intake button is held', () => {
    const pickers = robotsForGame(OFFICIAL_ROBOTS, 'steamworks-2017').filter((robot) =>
      robot.subsystems.some((part) => part.type === 'gear' && part.floorPickup === true),
    );
    expect(pickers.map((robot) => robot.id)).toEqual(
      expect.arrayContaining(['citrus-circuits-steamworks-2017', 'paly-robotics-steamworks-2017', 'madtown-robotics-steamworks-2017']),
    );
    for (const def of pickers) {
      const id = def.id;
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(def, 0, { x: 0, z: 2.4, yaw: 0 });
      // Up to the gear with the side its slot opens toward.
      const way = def.subsystems.find((part) => part.type === 'gear')?.face === 'back' ? -1 : 1;
      run(sim, 0.1);
      const holder = holderOf(robot);
      if (holder.gear !== null) sim.pieces.release(holder.gear, v3(0, -5, 0), v3(0, 0, 0));
      const gear = spareGear(sim);
      sim.pieces.release(gear, add(robot.position(), v3(0.75 * way, 0, 0)), v3(0, 0, 0));
      run(sim, 0.5);
      run(sim, 1.5, { ...NEUTRAL_INPUT, driveY: 0.15 * way });
      expect(holder.gear, id).toBeNull();
      run(sim, 1.5, { ...NEUTRAL_INPUT, intake: true, driveY: 0.15 * way });
      expect(holder.gear, id).toBe(gear);
      sim.dispose();
    }
  });
});

describe('STEAMWORKS rope climbs', () => {
  beforeAll(() => initPhysics());

  const ROPE = ROPES.find((r) => r.alliance === 'blue' && r.k === 3)!;

  /** A robot stood with the top of its climber right under the rope, and where that is in its own frame. */
  const underRope = (sim: SimWorld, id: string) => {
    const def = findRobot(id);
    const climber = def.subsystems.find((part) => part.type === 'climber')!;
    const robot = sim.addRobot(def, 0, { x: ROPE.x - (climber.x as number), z: ROPE.z - (climber.z as number), yaw: 0 });
    run(sim, 0.2);
    const grip = v3(climber.x as number, (climber.bottom as number) + (climber.sizeY as number) - robot.rig.rideHeight, climber.z as number);
    const gripAt = () => add(robot.position(), rotate(robot.rotation(), grip));
    return { robot, gripAt };
  };

  it('keeps the top of the climber on the rope all the way up, the robot hanging from it and never into the carpet', () => {
    for (const id of ['paly-robotics-steamworks-2017', 'madtown-robotics-steamworks-2017', 'robonauts-steamworks-2017']) {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const { robot, gripAt } = underRope(sim, id);
      const lift = [gripAt().y];
      for (let t = 0; t < 8 && robot.climbLevel() < 2; t += SIM_DT) {
        sim.step([{ ...NEUTRAL_INPUT, climbUp: true }]);
        const at = gripAt();
        expect(Math.hypot(at.x - ROPE.x, at.z - ROPE.z), id).toBeLessThan(0.01);
        lift.push(at.y);
        // Its lowest corner, turned as it is.
        const low = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => add(robot.position(), rotate(robot.rotation(), v3(x * robot.half.x, y * robot.half.y, z * robot.half.z))).y)));
        expect(Math.min(...low), id).toBeGreaterThan(-0.01);
      }
      // Up at a steady pace, pulled along the rope.
      for (let i = 1; i < lift.length; i++) expect(lift[i]).toBeGreaterThanOrEqual(lift[i - 1] - 1e-6);
      expect(robot.climbLevel()).toBe(2);
      sim.dispose();
    }
  });

  it('presses the touchpad once the top of the climber is within an inch of it, and stops against it', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const { robot, gripAt } = underRope(sim, 'paly-robotics-steamworks-2017');
    for (let t = 0; t < 4 && robot.climbLevel() < 2; t += SIM_DT) sim.step([{ ...NEUTRAL_INPUT, climbUp: true }]);
    const gap = TOUCHPAD_UNDERSIDE - gripAt().y;
    expect(gap).toBeGreaterThan(0.01);
    expect(gap).toBeLessThanOrEqual(0.0254 + 1e-6);
    // Held on, it goes no further than the touchpad.
    run(sim, 2, { ...NEUTRAL_INPUT, climbUp: true });
    expect(gripAt().y).toBeCloseTo(TOUCHPAD_UNDERSIDE, 3);
    sim.dispose();
  });

  it('stops dead when the driver lets go in the match', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const { gripAt } = underRope(sim, 'paly-robotics-steamworks-2017');
    run(sim, 1, { ...NEUTRAL_INPUT, climbUp: true });
    const held = gripAt().y;
    run(sim, 1);
    expect(gripAt().y).toBeCloseTo(held, 4);
    sim.dispose();
  });

  it('after the buzzer, slows a climb to a stop with the field still in play, and counts a touchpad it presses then', () => {
    const sim = new SimWorld(game(), { mode: 'match' });
    const { robot, gripAt } = underRope(sim, 'paly-robotics-steamworks-2017');
    const match = sim.match!;
    match.phaseIndex = 2;
    // It starts climbing 1.9 s before the buzzer: short of the touchpad when time is up.
    match.phaseElapsed = 30 - 1.9 + 0.02;
    run(sim, 1.9, { ...NEUTRAL_INPUT, climbUp: true });
    expect(match.phase.id).toBe('settling');
    expect(robot.climbLevel()).toBeLessThan(2);
    const atBuzzer = gripAt().y;
    // Still going up a moment after, the driver's controls cut off.
    run(sim, 0.2, { ...NEUTRAL_INPUT, climbUp: true });
    const climbed = gripAt().y - atBuzzer;
    expect(climbed).toBeGreaterThan(0.02);
    run(sim, 0.2, { ...NEUTRAL_INPUT, climbUp: true });
    // Slower now.
    expect(gripAt().y - atBuzzer - climbed).toBeLessThan(climbed);
    expect(match.finished).toBe(false);
    run(sim, SETTLE_SECONDS);
    expect(robot.climbLevel()).toBe(2);
    expect(match.finished).toBe(true);
    expect(match.points.blue['Ready for takeoff']).toBe(50);
    sim.dispose();
  });
});

describe('Spartan Robotics (971), 2017', () => {
  beforeAll(() => initPhysics());
  const SPARTAN = 'spartan-robotics-steamworks-2017';
  const spares = (sim: SimWorld) => sim.pieces.heldBy.flatMap((holder, i) => (holder === OFF_FIELD && sim.pieces.shapes[i] === 'ball' ? [i] : []));

  it('takes a row of fuel across its over-the-bumper intake as it drives over it', () => {
    for (const speed of [0.15, 0.4]) {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = sim.addRobot(findRobot(SPARTAN), 0, { x: -2, z: 1, yaw: 0 });
      run(sim, 0.1);
      const row = spares(sim).slice(-7);
      row.forEach((ball, n) => sim.pieces.release(ball, v3(-1.0, 0.07, 1 + (n - 3) * 0.12), v3()));
      run(sim, 3, { ...NEUTRAL_INPUT, intake: true, driveY: speed });
      expect(row.filter((ball) => robot.held.includes(ball)), `at ${speed}`).toHaveLength(7);
      sim.dispose();
    }
  });

  it('holds 70 fuel in its hopper over the dye rotor', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(SPARTAN), 0, { x: -2, z: 1, yaw: 0 });
    run(sim, 0.1);
    for (const ball of spares(sim).slice(-90)) robot.store(sim, ball);
    run(sim, 2);
    expect(robot.capacity()).toBe(70);
    expect(robot.held).toHaveLength(70);
    sim.dispose();
  });

  it('hangs the gear in its mail slot on a peg it drives onto, in a moment', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const peg = PEGS.find((p) => p.alliance === 'blue')!;
    const robot = sim.addRobot(findRobot(SPARTAN), 0, { x: peg.x + peg.out.x * 0.9, z: peg.z + peg.out.z * 0.9, yaw: yawAlong(-peg.out.x, -peg.out.z) });
    run(sim, 0.1);
    expect(holderOf(robot).gear).not.toBeNull();
    let hung = false;
    for (let t = 0; t < 2.5 && !hung; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, driveY: 0.25 }]);
      hung = [...sim.pieces.pinned].some((i) => sim.pieces.shapes[i] === 'gear');
    }
    expect(hung).toBe(true);
    sim.dispose();
  });

  it('climbs with the hanger tube on its intake in its 3.2 s, hanging front up', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const rope = ROPES.find((r) => r.alliance === 'blue' && r.k === 3)!;
    const climber = findRobot(SPARTAN).subsystems.find((part) => part.type === 'climber')!;
    const robot = sim.addRobot(findRobot(SPARTAN), 0, { x: rope.x - (climber.x as number), z: rope.z - (climber.z as number), yaw: 0 });
    run(sim, 0.2);
    let up = 0;
    for (let t = 0; t < 5 && !up; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, climbUp: true }]);
      if (robot.climbLevel() >= 2) up = t;
    }
    expect(up).toBeGreaterThan(2.8);
    expect(up).toBeLessThan(3.3);
    // Its front, where the hanger is, is up.
    expect(rotate(robot.rotation(), v3(1, 0, 0)).y).toBeGreaterThan(0.9);
    sim.dispose();
  });

  it('shoots from a turret on its dye rotor, climbs in 3.2 s and has its EPA', () => {
    const def = findRobot(SPARTAN);
    const shooter = def.subsystems.find((part) => part.type === 'shooter')!;
    expect(shooter.turret).toBe(true);
    const stats = Object.fromEntries(robotStats(def).map((stat) => [stat.label, stat]));
    expect(stats['Climb time'].text).toBe('3.2 s');
    // Its true EPA, 148.2, on the scale where 1986 (196.6) is 100.
    expect(def.epa).toBe(Math.round((148.2 / 196.6) * 1000) / 10);
    expect(robotTags(def, 0)).toContain('Turret');
  });
});

describe('Surf City Vikings (4276), 2017', () => {
  beforeAll(() => initPhysics());
  const VIKINGS = 'surf-city-vikings-steamworks-2017';
  const spares = (sim: SimWorld) => sim.pieces.heldBy.flatMap((holder, i) => (holder === OFF_FIELD && sim.pieces.shapes[i] === 'ball' ? [i] : []));

  /** The robot backed up to the blue boiler's face, `back` from it, slid `slide` along it from the middle. */
  const atBoiler = (sim: SimWorld, back: number, slide: number) => {
    const { low } = boilerGoals('blue');
    const along = v3(low.b[0] - low.a[0], 0, low.b[1] - low.a[1]);
    const length = Math.hypot(along.x, along.z);
    const x = (low.a[0] + low.b[0]) / 2 + low.out[0] * back + (along.x / length) * slide;
    const z = (low.a[1] + low.b[1]) / 2 + low.out[1] * back + (along.z / length) * slide;
    return sim.addRobot(findRobot(VIKINGS), 0, { x, z, yaw: yawAlong(low.out[0], low.out[1]) });
  };

  /** Fuel shot into the high goal and fuel fired, over `runs` loads of 30 shot for 6 s from a spot by the boiler. */
  const shootFrom = (back: number, slide: number, runs: number) => {
    let made = 0;
    let fired = 0;
    for (let k = 0; k < runs; k++) {
      const sim = new SimWorld(game(), { mode: 'practice' });
      const robot = atBoiler(sim, back, slide);
      run(sim, 0.2 + k * 0.37);
      for (const ball of spares(sim).slice(-30)) robot.store(sim, ball);
      run(sim, 0.5);
      const start = robot.held.length;
      run(sim, 6, { ...NEUTRAL_INPUT, shoot: true });
      run(sim, 4);
      made += sim.match!.counted('blue', 'highFuel');
      fired += start - robot.held.length;
      sim.dispose();
    }
    return { made, fired };
  };

  it('fires four a second and makes about 70% backed flush against the middle of the boiler', () => {
    const { made, fired } = shootFrom(0.51, 0, 8);
    // Four a second for the 6 s, eight times over.
    expect(fired / 8 / 6).toBeCloseTo(4, 0);
    expect(made / fired).toBeGreaterThan(0.6);
    expect(made / fired).toBeLessThan(0.8);
  });

  it('holds its fire away from the boiler wall or off toward its ends', () => {
    expect(shootFrom(0.65, 0, 1).fired).toBe(0);
    expect(shootFrom(1.5, 0, 1).fired).toBe(0);
    expect(shootFrom(0.51, 0.4, 1).fired).toBe(0);
    expect(shootFrom(0.51, -0.4, 1).fired).toBe(0);
  });

  it('drives on mecanum wheels: at once in any direction, but slower sideways', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot(VIKINGS), 0, { x: 0, z: -2.5, yaw: 0 });
    run(sim, 0.2);
    /** Metres a second over the last part of a run with the sticks held. */
    const speed = (input: Partial<DriverInput>) => {
      run(sim, 0.8, { ...NEUTRAL_INPUT, ...input });
      const from = robot.position();
      run(sim, 0.3, { ...NEUTRAL_INPUT, ...input });
      return Math.hypot(robot.position().x - from.x, robot.position().z - from.z) / 0.3;
    };
    // Moving almost straight away, with no modules to swing round first.
    const start = robot.position();
    run(sim, 0.1, { ...NEUTRAL_INPUT, driveX: 1 });
    expect(Math.abs(robot.position().z - start.z)).toBeGreaterThan(0.005);
    const side = speed({ driveX: 1 });
    run(sim, 1.5);
    const forward = speed({ driveY: 1 });
    expect(side / forward).toBeGreaterThan(0.6);
    expect(side / forward).toBeLessThan(0.8);
    sim.dispose();
  });

  it('hangs a gear on a peg it drives onto', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const peg = PEGS.find((p) => p.alliance === 'blue')!;
    const robot = sim.addRobot(findRobot(VIKINGS), 0, { x: peg.x + peg.out.x * 0.9, z: peg.z + peg.out.z * 0.9, yaw: yawAlong(-peg.out.x, -peg.out.z) });
    run(sim, 0.1);
    expect(holderOf(robot).gear).not.toBeNull();
    let hung = false;
    // Its mecanum drive is driven field-centric, so the stick points toward the peg.
    for (let t = 0; t < 3 && !hung; t += SIM_DT) {
      sim.step([{ ...NEUTRAL_INPUT, driveY: -peg.out.x * 0.25, driveX: -peg.out.z * 0.25 }]);
      hung = [...sim.pieces.pinned].some((i) => sim.pieces.shapes[i] === 'gear');
    }
    expect(hung).toBe(true);
    sim.dispose();
  });

  it('places a gear in its 0.3 s, fires four a second, picks gears off the floor, drives mecanum and has its EPA', () => {
    const def = findRobot(VIKINGS);
    const gear = def.subsystems.find((part) => part.type === 'gear')!;
    const stats = Object.fromEntries(robotStats(def).map((stat) => [stat.label, stat]));
    expect(stats['Gear placement'].text).toBe(`${(gear.placeTime as number).toFixed(2)} s`);
    expect(stats['Fire rate'].text).toBe('4.0 per s');
    // Its true EPA, 97.9, on the scale where 1986 (196.6) is 100.
    expect(def.epa).toBe(Math.round((97.9 / 196.6) * 1000) / 10);
    expect(robotTags(def, 0)).toEqual(expect.arrayContaining(['Mecanum drive', 'Ground gear intake']));
    expect(robotTags(def, 0)).not.toContain('Swerve drive');
  });
});

describe('STEAMWORKS front intakes', () => {
  beforeAll(() => initPhysics());

  it('take fuel lying ahead as the robot drives into it, with the hopper opening out over the intake', () => {
    for (const id of ['citrus-circuits-steamworks-2017', 'robonauts-steamworks-2017']) {
      for (const speed of [0.15, 0.4]) {
        const sim = new SimWorld(game(), { mode: 'practice' });
        const robot = sim.addRobot(findRobot(id), 0, { x: -2, z: 1, yaw: 0 });
        run(sim, 0.1);
        // A row across the intake's width, 0.9 m ahead.
        const spares = sim.pieces.heldBy.flatMap((holder, i) => (holder === OFF_FIELD && sim.pieces.shapes[i] === 'ball' ? [i] : []));
        const row = spares.slice(-5);
        row.forEach((ball, n) => sim.pieces.release(ball, v3(-1.1, 0.07, 1 + (n - 2) * 0.12), v3(0, 0, 0)));
        run(sim, 3, { ...NEUTRAL_INPUT, intake: true, driveY: speed });
        expect(robot.subsystems.find((subsystem) => subsystem.type === 'hopper')!.deployFraction!(), id).toBe(1);
        expect(row.filter((ball) => robot.held.includes(ball)), `${id} at ${speed}`).toHaveLength(5);
        sim.dispose();
      }
    }
  });
});

describe('STEAMWORKS fuel retriever', () => {
  beforeAll(() => initPhysics());

  /**
   * Drops 40 spare fuel into the blue boiler's high goal, a few at a time, and runs until it has
   * counted them all. They are taken from the far end of the spares, out of a hopper bin nobody
   * tips, so the rules' own stock in the loading lanes is left alone.
   */
  const scoreLoad = (sim: SimWorld): number[] => {
    const spares = sim.pieces.heldBy.flatMap((holder, i) => (holder === OFF_FIELD && sim.pieces.shapes[i] === 'ball' ? [i] : []));
    const load = spares.slice(-RETRIEVE_LOAD);
    const { high } = boilerGoals('blue');
    load.forEach((piece, n) => {
      sim.pieces.release(piece, v3(high.x + ((n % 3) - 1) * 0.08, high.top + 0.3, high.z), v3());
      run(sim, 0.1);
    });
    for (let t = 0; t < 15 && sim.match!.counted('blue', 'highFuel') < RETRIEVE_LOAD; t += SIM_DT) sim.step(sim.robots.map(() => NEUTRAL_INPUT));
    expect(sim.match!.counted('blue', 'highFuel')).toBe(RETRIEVE_LOAD);
    return load;
  };

  /** Puts a robot in the blue retrieval zone, in front of the loading station, facing it. */
  const toStation = (robot: SimRobot): void => {
    const station = loadingStation('blue');
    const [[ax, az], [bx, bz]] = station.openings;
    const body = (robot as unknown as { body: RAPIER.RigidBody }).body;
    const yaw = yawAlong(-station.out[0], -station.out[1]);
    body.setTranslation({ x: (ax + bx) / 2 + station.out[0] * 0.75, y: body.translation().y, z: (az + bz) / 2 + station.out[1] * 0.75 }, true);
    body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  };

  it('brings each 40 fuel the boiler counts back 10 s later, into a robot waiting at the loading station', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    const robot = sim.addRobot(findRobot('madtown-robotics-steamworks-2017'), 0);
    const load = scoreLoad(sim);
    toStation(robot);
    run(sim, RETRIEVE_DELAY - 0.5);
    expect(load.every((piece) => sim.pieces.heldBy[piece] === OFF_FIELD)).toBe(true);
    run(sim, 3);
    // All back, and with room for them, all in the robot.
    expect(load.filter((piece) => robot.held.includes(piece))).toHaveLength(RETRIEVE_LOAD);
    sim.dispose();
  });

  it('waits for a robot of its alliance to come to the station, and drops what no robot has room for onto the field', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    // A robot with no hopper.
    const robot = sim.addRobot(findRobot('paly-robotics-steamworks-2017'), 0);
    const load = scoreLoad(sim);
    run(sim, RETRIEVE_DELAY + 2);
    expect(load.every((piece) => sim.pieces.heldBy[piece] === OFF_FIELD)).toBe(true);
    toStation(robot);
    run(sim, 4);
    const station = loadingStation('blue');
    const [ax, az] = station.openings[0];
    for (const piece of load) {
      expect(sim.pieces.heldBy[piece]).toBe(-1);
      // Rolled out in front of the station, not far.
      const at = sim.pieces.position(piece);
      expect(Math.hypot(at.x - ax, at.z - az)).toBeLessThan(4);
    }
    sim.dispose();
  });
});

describe('STEAMWORKS robot stats', () => {
  it('shows climb and gear placement times instead of shooting on the move', () => {
    for (const id of ['citrus-circuits-steamworks-2017', 'robonauts-steamworks-2017', 'paly-robotics-steamworks-2017', 'madtown-robotics-steamworks-2017']) {
      const labels = robotStats(findRobot(id)).map((stat) => stat.label);
      expect(labels).toContain('Climb time');
      expect(labels).toContain('Gear placement');
      expect(labels).toContain('Fire rate');
      expect(labels).not.toContain('Shoot on move');
    }
    const paly = Object.fromEntries(robotStats(findRobot('paly-robotics-steamworks-2017')).map((stat) => [stat.label, stat]));
    expect(paly['Climb time'].text).toBe('2.2 s');
    expect(paly['Gear placement'].text).toBe('0.10 s');
    expect(paly['Fire rate'].applies).toBe(false);
    // Still shown for the 2026 robots.
    expect(robotStats(findRobot('citrus-circuits')).map((stat) => stat.label)).toContain('Shoot on move');
  });
});
