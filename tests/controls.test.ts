import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configuredGame } from '../src/games';
import { InputManager } from '../src/input/manager';
import { DEFAULT_SETTINGS, readSettings } from '../src/settings';

/** A stand-in for the browser window that lets a test press and lift keys. */
function fakeKeyboard() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const globals = globalThis as Record<string, unknown>;
  globals.window = {
    addEventListener: (type: string, handler: (event: unknown) => void) => (handlers[type] = handler),
    removeEventListener: () => {},
  };
  globals.HTMLInputElement ??= class {};
  globals.HTMLTextAreaElement ??= class {};
  return {
    press: (code: string) => handlers.keydown({ code, repeat: false, target: null, preventDefault: () => {} }),
    lift: (code: string) => handlers.keyup({ code }),
  };
}

describe('game controls', () => {
  let keyboard: ReturnType<typeof fakeKeyboard>;
  let input: InputManager;
  beforeEach(() => {
    keyboard = fakeKeyboard();
    input = new InputManager(() => {}, () => DEFAULT_SETTINGS, () => true);
  });
  afterEach(() => input.dispose());

  it('in REEFSCAPE, K and Space let go of pieces and V climbs; K no longer climbs', () => {
    const controls = configuredGame('reefscape-2025').controls;
    for (const key of ['KeyK', 'Space']) {
      keyboard.press(key);
      const read = input.read(false, controls);
      expect(read.shoot, key).toBe(true);
      expect(read.climbUp, key).toBe(false);
      keyboard.lift(key);
      expect(input.read(false, controls).shoot, key).toBe(false);
    }
    keyboard.press('KeyV');
    const read = input.read(false, controls);
    expect(read.climbUp).toBe(true);
    expect(read.shoot).toBe(false);
  });

  it('other games keep Space to shoot and K to climb, and V does nothing', () => {
    const controls = configuredGame('rebuilt-2026').controls;
    keyboard.press('KeyV');
    expect(input.read(false, controls)).toMatchObject({ shoot: false, climbUp: false });
    keyboard.lift('KeyV');
    keyboard.press('KeyK');
    expect(input.read(false, controls)).toMatchObject({ shoot: false, climbUp: true });
    keyboard.lift('KeyK');
    keyboard.press('Space');
    expect(input.read(false, controls)).toMatchObject({ shoot: true, climbUp: false });
  });

  it('saved settings from before the REEFSCAPE keys get them, without losing their own choices', () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    delete saved.keys.reefScore;
    delete saved.keys.reefScore2;
    delete saved.keys.reefClimb;
    saved.keys.shoot = 'KeyX';
    const settings = readSettings(saved);
    expect(settings.keys).toMatchObject({ shoot: 'KeyX', reefScore: 'KeyK', reefScore2: 'Space', reefClimb: 'KeyV' });
  });

  it('X switches intake sides, a press at a time', () => {
    const controls = configuredGame('steamworks-2017').controls;
    expect(input.read(false, controls).switchIntake).toBe(false);
    keyboard.press('KeyX');
    expect(input.read(false, controls).switchIntake).toBe(true);
    keyboard.lift('KeyX');
    expect(input.read(false, controls).switchIntake).toBe(false);
  });

  it('saved settings from before the switch-intake key get X for it, unless they put something else on X', () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    delete saved.keys.switchIntake;
    expect(readSettings(saved).keys.switchIntake).toBe('KeyX');
    saved.keys.shoot = 'KeyX';
    const settings = readSettings(saved);
    expect(settings.keys.shoot).toBe('KeyX');
    expect(settings.keys.switchIntake).toBe('');
  });
});
