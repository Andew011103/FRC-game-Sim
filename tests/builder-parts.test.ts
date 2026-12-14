import { SRGBColorSpace } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { garage } from '../src/games/garage';
import { oppositeColor } from '../src/render/blink';
import { findRobot } from '../src/robots';
import { MAX_NICKNAME, sanitizeRobot } from '../src/robots/custom';
import { robotTags } from '../src/robots/stats';
import { SimWorld, initPhysics } from '../src/sim/world';
import { input } from './helpers';

beforeAll(async () => {
  await initPhysics();
});

const hue = (color: string) => {
  const hsl = { h: 0, s: 0, l: 0 };
  oppositeColor(color).getHSL(hsl, SRGBColorSpace);
  return { ...hsl, h: hsl.h * 360 };
};
/** How far apart two hues are around the wheel, in degrees. */
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('builder parts', () => {
  it('a part keeps the nickname it is given, on one line and cut short, and one left empty is not saved', () => {
    const base = findRobot('elevator-2025');
    const named = (nickname: unknown) =>
      sanitizeRobot({ ...base, id: undefined, subsystems: base.subsystems.map((sub, i) => (i === 0 ? { ...sub, nickname } : sub)) })!.subsystems[0];
    expect(named('Left  intake').nickname).toBe('Left intake');
    // A space typed between words stays while it is typed.
    expect(named('Left ').nickname).toBe('Left ');
    expect(named('  Left').nickname).toBe('Left');
    expect((named('x'.repeat(50)).nickname as string).length).toBe(MAX_NICKNAME);
    expect('nickname' in named('')).toBe(false);
    expect('nickname' in named(42)).toBe(false);
    // The rest of the part is as it was.
    expect(named('Main').type).toBe(base.subsystems[0].type);
  });

  it('a part blinks in the color opposite its own, as on a painter’s wheel: green red, blue orange, yellow violet', () => {
    expect(apart(hue('#22c55e').h, 0)).toBeLessThan(15);
    expect(apart(hue('#ef4444').h, 120)).toBeLessThan(15);
    expect(apart(hue('#2563eb').h, 30)).toBeLessThan(20);
    expect(apart(hue('#facc15').h, 280)).toBeLessThan(20);
    // Strong enough to stand out, even from a dull color.
    expect(hue('#4d7c5a').s).toBeGreaterThan(0.7);
    // A grey flashes light if dark, and dark if light.
    expect(hue('#1f2937').l).toBeGreaterThan(0.7);
    expect(hue('#e5e7eb').l).toBeLessThan(0.3);
  });

  it('in the builder, the coral or the algae an end effector holds can be hidden', () => {
    const shown = new SimWorld(garage, { showcase: true });
    const robot = shown.addRobot(findRobot('arm-2025'));
    const [, coral, algae] = robot.subsystems.find((s) => s.type === 'manipulator')!.parts;
    shown.step([input()]);
    expect(coral.visible && algae.visible).toBe(true);
    shown.previewPieces = { coral: false, algae: true };
    shown.step([input()]);
    expect(coral.visible).toBe(false);
    expect(algae.visible).toBe(true);
    shown.previewPieces = { coral: true, algae: false };
    shown.step([input()]);
    expect(coral.visible).toBe(true);
    expect(algae.visible).toBe(false);
    // Neither is a part of the mechanism, so neither blinks with it.
    expect(coral.notMechanism && algae.notMechanism).toBe(true);
    shown.dispose();
  });

  it('a telescoping end effector can grow by up to 2.5 m longer, wider and taller, and no more', () => {
    const arm = findRobot('arm-2025');
    const effector = arm.subsystems.find((sub) => sub.type === 'manipulator')!;
    // As saved from the builder.
    const grown = (size: number) => {
      const changed = { ...effector, telescoping: true, effectorSizesBack: [{ length: size, width: size, height: size }] };
      const saved = sanitizeRobot({ ...arm, id: undefined, subsystems: arm.subsystems.map((sub) => (sub === effector ? changed : sub)) })!;
      const part = saved.subsystems.find((sub) => sub.type === 'manipulator')!;
      return (part.effectorSizesBack as { length: number; width: number; height: number }[])[0];
    };
    expect(grown(2.2)).toEqual({ length: 2.2, width: 2.2, height: 2.2 });
    expect(grown(4)).toEqual({ length: 2.5, width: 2.5, height: 2.5 });
  });

  it('in REEFSCAPE, a robot that shoots algae is tagged so', () => {
    expect(robotTags(findRobot('arm-2025'), 0)).toContain('Shoots Algae');
    expect(robotTags(findRobot('arm-2025'), 0)).not.toContain('Shooter');
  });
});
