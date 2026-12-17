import { beforeAll, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import { BASE_LINE, HALF_LENGTH, boilerGoals } from '../src/games/steamworks-2017/field';
import { NEUTRAL_INPUT } from '../src/input/types';
import { findRobot } from '../src/robots';
import { v3 } from '../src/sim/math';
import { OFF_FIELD } from '../src/sim/pieces';
import { SIM_DT, SimWorld, initPhysics } from '../src/sim/world';
import { clock2017 } from '../src/ui/clock2017';

describe('2017 clock', () => {
  const at = (change: Partial<Parameters<typeof clock2017>[0]>) =>
    clock2017({ mode: 'match', phaseId: 'teleop', phaseRemaining: 0, remaining: 0, clockLength: 135, holdReason: null, ...change });

  it('counts whole seconds down through auto, filling its bar over the 15 seconds', () => {
    expect(at({ phaseId: 'auto', phaseRemaining: 15, remaining: 150, clockLength: 15, holdReason: 'start' })).toEqual({ seconds: 15, fill: 0, color: 'green' });
    const auto = at({ phaseId: 'auto', phaseRemaining: 9.6, remaining: 144.6, clockLength: 15 });
    expect(auto.seconds).toBe(10);
    expect(auto.fill).toBeCloseTo(5.4 / 15, 6);
    expect(auto.color).toBe('green');
  });

  it('shows auto run out through the pause after it', () => {
    expect(at({ phaseRemaining: 105, remaining: 135, holdReason: 'pause' })).toEqual({ seconds: 0, fill: 1, color: 'done' });
  });

  it('fills over the whole of teleop: green, yellow from 30 seconds left, full and orange at 0', () => {
    const early = at({ remaining: 126 });
    expect(early.seconds).toBe(126);
    expect(early.fill).toBeCloseTo(9 / 135, 6);
    expect(early.color).toBe('green');
    expect(at({ remaining: 30.2 })).toMatchObject({ seconds: 31, color: 'green' });
    expect(at({ remaining: 29.95 })).toMatchObject({ seconds: 30, color: 'yellow' });
    expect(at({ remaining: 0.3 })).toMatchObject({ seconds: 1, color: 'yellow' });
    expect(at({ remaining: 0 })).toEqual({ seconds: 0, fill: 1, color: 'done' });
  });

  it('has no time in free practice', () => {
    expect(at({ mode: 'practice', phaseId: 'practice', phaseRemaining: Infinity, remaining: Infinity, clockLength: Infinity })).toEqual({
      seconds: null,
      fill: 0,
      color: 'green',
    });
  });
});

const game = () => configuredGame('steamworks-2017');

/** A spare fuel off the field, to drop somewhere by hand. */
const spareFuel = (sim: SimWorld, skip = 0): number =>
  sim.pieces.heldBy.map((holder, i) => (holder === OFF_FIELD && sim.pieces.shapes[i] === 'ball' ? i : -1)).filter((i) => i >= 0)[skip];

/** Drops fuel into blue's high goal, side by side and in rows above it. */
function dropInHigh(sim: SimWorld, count: number, first = 0): void {
  const { high } = boilerGoals('blue');
  for (let n = 0; n < count; n++) {
    sim.pieces.release(spareFuel(sim, first + n), v3(high.x + ((n % 3) - 1) * 0.08, high.top + 0.3 + Math.floor(n / 3) * 0.15, high.z), v3());
  }
}

function runUntil(sim: SimWorld, done: () => boolean, most = 30): void {
  for (let i = 0; i < Math.round(most / SIM_DT) && !done(); i++) sim.step(sim.robots.map(() => NEUTRAL_INPUT));
}

describe('STEAMWORKS score bar counts', () => {
  beforeAll(() => initPhysics());

  it('counts pressure toward the next kPa in ninths: a high-goal fuel is 3 in teleop, a low-goal one 1', () => {
    const sim = new SimWorld(game(), { mode: 'practice' });
    dropInHigh(sim, 1);
    const { low } = boilerGoals('blue');
    const mid = [(low.a[0] + low.b[0]) / 2, (low.a[1] + low.b[1]) / 2];
    sim.pieces.release(spareFuel(sim, 1), v3(mid[0] + low.out[0] * 0.3, (low.bottom + low.top) / 2, mid[1] + low.out[1] * 0.3), v3(-low.out[0] * 2, 0, -low.out[1] * 2));
    runUntil(sim, () => false, 3);
    expect(sim.match!.counted('blue', 'highFuel')).toBe(1);
    expect(sim.match!.counted('blue', 'lowFuel')).toBe(1);
    expect(sim.rules!.status(sim, 'blue').steamworks).toMatchObject({ kpa: 0, ninths: 4 });
    expect(sim.rules!.status(sim, 'red').steamworks).toMatchObject({ kpa: 0, ninths: 0, touchpads: 0 });
    sim.dispose();
  });

  it('pauses after auto, still giving mobility and counting fuel shot in auto as auto kPa', () => {
    const sim = new SimWorld(game(), { mode: 'match', pauses: true });
    sim.addRobot(findRobot('citrus-circuits-steamworks-2017'), 0, { x: -HALF_LENGTH + BASE_LINE + 1, z: 0.5, yaw: 0 });
    const match = sim.match!;
    runUntil(sim, () => match.elapsed >= 14);
    // Six fuel take the boiler more than a second to count, so some are counted in the pause.
    dropInHigh(sim, 6);
    runUntil(sim, () => match.holdReason === 'pause');
    expect(match.phase.id).toBe('teleop');
    expect(match.points.blue.Mobility).toBe(5);
    expect(match.counted('blue', 'highFuel')).toBeLessThan(6);
    runUntil(sim, () => !match.holding);
    expect(match.phaseElapsed).toBeLessThan(0.1);
    expect(match.counted('blue', 'highFuel')).toBe(6);
    expect(match.points.blue['Auto fuel']).toBe(6);
    expect(match.points.blue['Teleop fuel']).toBeUndefined();
    expect(sim.rules!.status(sim, 'blue').steamworks).toMatchObject({ kpa: 6, ninths: 0 });
    sim.dispose();
  });
});
