import { beforeAll, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import { sanitizeRobot } from '../src/robots/custom';
import type { RobotDefinition, SubsystemDef } from '../src/robots/types';
import type { SimRobot } from '../src/sim/robot';
import { ledConditionsFor } from '../src/sim/subsystems/led';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input, run, testRobot } from './helpers';

const IDLE = '#0000ff';
const solid = (when: string, color: string) => ({ when, color, pattern: 'solid', accent: '#ffffff' });

/** A robot with an LED strip added: solid blue while idling, and the conditions given. */
function withLights(base: RobotDefinition, conditions: ReturnType<typeof solid>[]): RobotDefinition {
  const led = { type: 'led', idleColor: IDLE, idlePattern: 'solid', conditions };
  return sanitizeRobot({ ...base, subsystems: [...base.subsystems, led] })!;
}

const light = (robot: SimRobot) => robot.subsystems.find((subsystem) => subsystem.type === 'led')!.parts[0].color;

describe('LED strips', () => {
  beforeAll(() => initPhysics());

  it('a strip saved before conditions were added one by one keeps its colors as conditions, leaving out any shown just as it idles', () => {
    const base = testRobot('swerve-shooter');
    const old = { type: 'led', idleColor: IDLE, idlePattern: 'solid', shootingColor: '#00ff00', shootingPattern: 'solid', passingColor: IDLE, passingPattern: 'solid' };
    const def = sanitizeRobot({ ...base, subsystems: [...base.subsystems, old, { type: 'led' }] })!;
    const [converted, fresh] = def.subsystems.filter((part) => part.type === 'led');
    const conditions = converted.conditions as { when: string; color: string }[];
    // Passing looked just like idling; the rest kept their colors, the ones never set at their old defaults.
    expect(conditions.map((row) => row.when)).toEqual(['climbing', 'blocking', 'moving', 'shooting']);
    expect(conditions.find((row) => row.when === 'shooting')!.color).toBe('#00ff00');
    expect(converted).not.toHaveProperty('shootingColor');
    // A new strip starts with none: each is added by hand.
    expect(fresh.conditions).toEqual([]);
  });

  it('offers only the conditions the robot can bring about: its mechanisms, then its game', () => {
    const conditions = (game: string | undefined, subsystems: SubsystemDef[]) => [...ledConditionsFor({ game, subsystems })];
    expect(conditions(undefined, [{ type: 'shooter' }, { type: 'intake' }])).toEqual(['passing', 'moving', 'shooting', 'intaking', 'auto', 'endgame', 'inactive']);
    expect(conditions(undefined, [{ type: 'shooter', canPass: false }, { type: 'blocker' }])).toEqual(['blocking', 'moving', 'shooting', 'auto', 'endgame', 'inactive']);
    expect(conditions('reefscape-2025', [{ type: 'manipulator', algae: false }, { type: 'climber' }])).toEqual([
      'climbing',
      'intaking',
      'holdingCoral',
      'auto',
      'endgame',
    ]);
    expect(conditions('reefscape-2025', [{ type: 'manipulator' }])).toEqual(['intaking', 'holdingAlgae', 'holdingCoral', 'auto', 'endgame']);
  });

  it('what the robot is doing wins over the match time, which shows otherwise; neither shows outside a timed match', () => {
    const def = withLights(testRobot('swerve-shooter'), [solid('intaking', '#00ff00'), solid('auto', '#ff0000'), solid('endgame', '#ffff00')]);
    const sim = new SimWorld(configuredGame('rebuilt-2026', { outpost: false }), { mode: 'match' });
    const robot = sim.addRobot(def);
    run(sim, input(), 0.1);
    expect(light(robot)).toBe('#ff0000');
    run(sim, input({ intake: true }), 0.1);
    expect(light(robot)).toBe('#00ff00');
    // The end game.
    sim.match!.phaseIndex = sim.match!.phases.findIndex((phase) => phase.id === 'endgame');
    run(sim, input(), 0.1);
    expect(light(robot)).toBe('#ffff00');
    sim.dispose();

    const practice = new SimWorld(configuredGame('rebuilt-2026', { outpost: false }), { mode: 'practice' });
    const free = practice.addRobot(def);
    run(practice, input(), 0.1);
    expect(light(free)).toBe(IDLE);
    practice.dispose();
  });

  it('during a shift its own hub is inactive, the inactive color shows, and in the other shift it idles', () => {
    const def = withLights(testRobot('swerve-shooter'), [solid('inactive', '#ff00ff')]);
    const sim = new SimWorld(configuredGame('rebuilt-2026', { outpost: false }), { mode: 'match' });
    const robot = sim.addRobot(def);
    const shown = (shift: string) => {
      sim.match!.phaseIndex = sim.match!.phases.findIndex((phase) => phase.id === shift);
      sim.match!.phaseElapsed = 5;
      run(sim, input(), 0.1);
      return light(robot);
    };
    // Which hub goes dark first is drawn at random on a tie in auto; the two shifts take turns.
    expect([shown('shift1'), shown('shift2')].sort()).toEqual(['#0000ff', '#ff00ff']);
    sim.dispose();
  });

  it('holding coral or algae shows its color in REEFSCAPE; a condition the robot cannot bring about never shows', () => {
    const def = withLights(testRobot('elevator-2025'), [solid('holdingAlgae', '#00ffff'), solid('holdingCoral', '#ffffff')]);
    const sim = new SimWorld(configuredGame('reefscape-2025'), { mode: 'practice' });
    const robot = sim.addRobot(def);
    run(sim, input(), 0.1);
    // It starts with a coral.
    expect(robot.held.some((piece) => sim.pieces.shapes[piece] === 'tube')).toBe(true);
    expect(light(robot)).toBe('#ffffff');
    for (const piece of robot.held.splice(0)) sim.pieces.release(piece, { x: -6, y: 0.1, z: 3.5 }, { x: 0, y: 0, z: 0 });
    const algae = sim.pieces.shapes.findIndex((shape, i) => shape === 'ball' && sim.pieces.heldBy[i] === -1 && !sim.pieces.fixed.has(i));
    sim.pieces.hold(algae, robot.index);
    robot.held.push(algae);
    run(sim, input(), 0.1);
    expect(light(robot)).toBe('#00ffff');
    sim.dispose();

    // With no intake, holding intake does nothing to its lights.
    const bare = withLights({ ...testRobot('swerve-shooter'), subsystems: [] }, [solid('intaking', '#00ff00')]);
    const plain = new SimWorld(configuredGame('rebuilt-2026', { outpost: false }), { mode: 'practice' });
    const lone = plain.addRobot(bare);
    run(plain, input({ intake: true }), 0.1);
    expect(light(lone)).toBe(IDLE);
    plain.dispose();
  });
});
