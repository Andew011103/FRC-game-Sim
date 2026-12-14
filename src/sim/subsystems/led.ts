import { frameTop, outlineOf } from '../../robots/chassis';
import type { RobotDefinition, SubsystemDef } from '../../robots/types';
import { v3 } from '../math';
import {
  resolveSettings,
  shapeCenter,
  inSection,
  shapeFields,
  turnPoint,
  type ConditionRow,
  type FieldSpec,
  type Turn,
  type PartView,
  type Shape,
  type Subsystem,
  type SubsystemContext,
  type SubsystemEnv,
  type SubsystemSpec,
} from './types';

/**
 * What the lights can show a color for, besides idling: first what the robot
 * is doing, then the time in the match. Earlier ones win when several apply,
 * so the match-time ones only show when the robot is doing none of the others.
 */
export const LED_CONDITIONS = [
  { value: 'climbing', label: 'Climbing' },
  { value: 'blocking', label: 'Shot blocker up' },
  { value: 'passing', label: 'Passing' },
  { value: 'moving', label: 'Shooting on the move' },
  { value: 'shooting', label: 'Shooting' },
  { value: 'intaking', label: 'Intaking' },
  { value: 'holdingAlgae', label: 'Holding algae' },
  { value: 'holdingCoral', label: 'Holding coral' },
  { value: 'auto', label: 'During auto' },
  { value: 'endgame', label: 'During endgame' },
  { value: 'inactive', label: 'During inactive (its hub is off)' },
] as const;
export type LedCondition = (typeof LED_CONDITIONS)[number]['value'];

/**
 * The conditions a robot's lights can use: those its mechanisms can bring
 * about, and those of the game it is built for. The match-time ones only
 * come in a timed match.
 */
export function ledConditionsFor(robot: Pick<RobotDefinition, 'game' | 'subsystems'>): Set<LedCondition> {
  const parts = robot.subsystems;
  const has = (type: string) => parts.some((part) => part.type === type);
  const game = robot.game ?? 'rebuilt-2026';
  const manipulators = parts.filter((part) => part.type === 'manipulator');
  const uses: Record<LedCondition, boolean> = {
    climbing: has('climber'),
    blocking: has('blocker'),
    passing: parts.some((part) => part.type === 'shooter' && part.canPass !== false),
    moving: has('shooter'),
    shooting: has('shooter'),
    intaking: has('intake') || manipulators.length > 0,
    holdingAlgae: game === 'reefscape-2025' && manipulators.some((part) => part.algae !== false),
    holdingCoral: game === 'reefscape-2025' && manipulators.some((part) => part.coral !== false),
    auto: true,
    endgame: true,
    inactive: game === 'rebuilt-2026',
  };
  return new Set(LED_CONDITIONS.map(({ value }) => value).filter((value) => uses[value]));
}

/** Patterns that use the accent color: for what moves, or the second color. */
export const ACCENT_PATTERNS = ['chase', 'bounce', 'police'];

/**
 * How the lights show a color. The free ones come with every robot; the rest
 * are LED effects unlocked in the Drive Pass. Patterns that move use the
 * state's accent color for what moves.
 */
export const LED_PATTERNS: { value: string; label: string; free: boolean }[] = [
  { value: 'solid', label: 'Solid', free: true },
  { value: 'flash', label: 'Flash on and off', free: true },
  { value: 'pulse', label: 'Pulse', free: true },
  { value: 'off', label: 'Off', free: true },
  { value: 'blink', label: 'Blink: two quick flashes when it starts', free: false },
  { value: 'chase', label: 'Chase: the accent color runs along, with a fading tail', free: false },
  { value: 'bounce', label: 'Bounce: a blip of the accent color bounces end to end', free: false },
  { value: 'strobe', label: 'Strobe', free: false },
  { value: 'breathe', label: 'Breathe', free: false },
  { value: 'rainbow', label: 'Rainbow', free: false },
  { value: 'police', label: 'Two-tone flash', free: false },
];

/** The color the lights show when they are dark. */
const DARK = '#111111';
/** A strip is lit in segments about this long, so light can move along it. */
const SEGMENT_LENGTH = 0.04;
const MAX_SEGMENTS = 16;

type LedSettings = Shape &
  Turn & {
    idleColor: string;
    idlePattern: string;
    idleAccent: string;
    /** The conditions added, in the order they win: each with the color and pattern shown while it applies. */
    conditions: (ConditionRow & { when: LedCondition })[];
  };

/** A color as red, green and blue from 0 to 1, and back. */
const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const toHex = (rgb: number[]): string =>
  `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`;
const dim = (hex: string, level: number): string => toHex(channels(hex).map((c) => c * level));
const mix = (from: string, to: string, t: number): string => {
  const a = channels(from);
  const b = channels(to);
  return toHex(a.map((c, i) => c + (b[i] - c) * t));
};

function hue(turns: number): string {
  const h = ((turns % 1) + 1) % 1;
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return 1 - Math.max(0, Math.min(k, 4 - k, 1));
  };
  return toHex([f(5), f(3), f(1)]);
}

/** How long a chase's light takes to run the length of the strip, and how many segments its tail fades over. */
const CHASE_SECONDS = 1.2;
const CHASE_TAIL = 4;
/** How long a bounce's blip takes to cross the strip one way. */
const BOUNCE_SECONDS = 0.8;

/**
 * The color one segment shows at a moment, `time` seconds into the state.
 * `index` counts the segments from one end of the strip, of `count`.
 */
export function patternColor(pattern: string, color: string, time: number, accent = '#ffffff', index = 0, count = 1): string {
  switch (pattern) {
    case 'off':
      return DARK;
    case 'flash':
      return time % 0.5 < 0.25 ? color : DARK;
    case 'blink':
      // Dark, but for two quick flashes as the state begins.
      return (time >= 0 && time < 0.08) || (time >= 0.16 && time < 0.24) ? color : DARK;
    case 'pulse':
      return dim(color, 0.25 + 0.75 * (0.5 + 0.5 * Math.cos(time * Math.PI * 2)));
    case 'chase': {
      // The head runs along and wraps round; behind it the accent fades back into the background.
      const head = Math.floor(((time % CHASE_SECONDS) / CHASE_SECONDS) * count);
      const behind = (head - index + count) % count;
      if (behind === 0) return accent;
      if (behind <= CHASE_TAIL) return mix(accent, color, behind / (CHASE_TAIL + 1));
      return color;
    }
    case 'bounce': {
      // One blip going back and forth between the ends; the rest of the strip stays dark.
      const phase = (time % (2 * BOUNCE_SECONDS)) / BOUNCE_SECONDS;
      const along = phase <= 1 ? phase : 2 - phase;
      const at = Math.round(along * (count - 1));
      return Math.abs(index - at) === 0 ? accent : Math.abs(index - at) === 1 ? dim(accent, 0.3) : color === accent ? DARK : dim(color, 0.25);
    }
    case 'strobe':
      return time % 0.1 < 0.04 ? '#ffffff' : color;
    case 'breathe':
      return dim(color, 0.1 + 0.9 * Math.sin(((time % 2.5) / 2.5) * Math.PI) ** 2);
    case 'rainbow':
      return hue(time * 0.6 + index / Math.max(1, count) / 2);
    case 'police':
      return time % 0.4 < 0.2 ? color : accent;
    default:
      return color;
  }
}

/** What the strip shows: idling, or one of the conditions added. */
type Shown = LedCondition | 'idle';

/**
 * A strip of lights, lit in segments. It shows a color and a pattern while
 * idling, and another for each condition added, such as shooting, holding a
 * piece or the end game.
 */
class Led implements Subsystem {
  readonly type = 'led';
  readonly parts: PartView[];
  private state: Shown = 'idle';
  private time = 0;
  /** The conditions added that this robot and its game can bring about, in the order they win. */
  private readonly conditions: LedSettings['conditions'];

  constructor(
    private readonly settings: LedSettings,
    env: SubsystemEnv,
  ) {
    const usable = ledConditionsFor(env.robot.def);
    this.conditions = settings.conditions.filter((row) => usable.has(row.when));
    // The strip is cut into segments along its longer side, and the whole strip turned as set.
    const center = shapeCenter(settings, env.robot);
    const RAD = Math.PI / 180;
    const alongX = settings.sizeX >= settings.sizeZ;
    const length = alongX ? settings.sizeX : settings.sizeZ;
    const count = Math.max(1, Math.min(MAX_SEGMENTS, Math.round(length / SEGMENT_LENGTH)));
    const piece = length / count;
    this.parts = Array.from({ length: count }, (_, i) => {
      const offset = -length / 2 + piece * (i + 0.5);
      const along = turnPoint(v3(alongX ? offset : 0, 0, alongX ? 0 : offset), settings);
      return {
        size: alongX ? [piece, settings.sizeY, settings.sizeZ] : [settings.sizeX, settings.sizeY, piece],
        color: settings.idleColor,
        position: v3(center.x + along.x, center.y + along.y, center.z + along.z),
        yaw: settings.yaw * RAD,
        pitch: settings.pitch * RAD,
        roll: settings.roll * RAD,
        visible: true,
        glow: true,
      } satisfies PartView;
    });
  }

  step(ctx: SubsystemContext): void {
    // The first condition added that applies right now, in the order they win.
    const state = this.conditions.find((row) => applies(row.when, ctx))?.when ?? 'idle';
    // Each state's pattern starts from its beginning.
    if (state !== this.state) {
      this.state = state;
      this.time = 0;
    }
    this.time += ctx.dt;
    this.show();
  }

  private show(): void {
    const s = this.settings;
    const row = this.conditions.find((condition) => condition.when === this.state);
    const { color, pattern, accent } = row ?? { color: s.idleColor, pattern: s.idlePattern, accent: s.idleAccent };
    this.parts.forEach((part, i) => (part.color = patternColor(pattern, color, this.time, accent, i, this.parts.length)));
  }

  reset(): void {
    this.state = 'idle';
    this.time = 0;
    this.show();
  }
}

/** Whether a condition applies to a robot right now. */
function applies(condition: LedCondition, { sim, robot, input }: SubsystemContext): boolean {
  const others = robot.subsystems;
  const shooting = others.some((subsystem) => subsystem.shooting);
  const match = sim.match;
  const timed = match !== null && match.mode === 'match' && !match.finished;
  const holding = (shape: 'ball' | 'tube') => robot.held.some((piece) => sim.pieces.shapes[piece] === shape);
  switch (condition) {
    case 'climbing':
      return robot.climbing;
    case 'blocking':
      return others.some((subsystem) => subsystem.type === 'blocker' && subsystem.deployed);
    case 'passing':
      return shooting && others.some((subsystem) => subsystem.passing);
    case 'moving':
      return shooting && robot.speed() > 0.5;
    case 'shooting':
      return shooting;
    case 'intaking':
      return input.intake;
    case 'holdingAlgae':
      return holding('ball');
    case 'holdingCoral':
      return holding('tube');
    case 'auto':
    case 'endgame':
      return timed && match.phase.id === condition;
    case 'inactive':
      return timed && sim.rules !== null && !sim.rules.status(sim, robot.alliance).goalActive;
  }
}

/** The color, pattern and accent color a condition starts with when added, and idling's. */
export const LED_DEFAULTS: Record<Shown, { color: string; pattern: string; accent: string }> = {
  idle: { color: '#2563eb', pattern: 'pulse', accent: '#ffffff' },
  climbing: { color: '#a855f7', pattern: 'pulse', accent: '#ffffff' },
  blocking: { color: '#ef4444', pattern: 'flash', accent: '#ffffff' },
  passing: { color: '#f59e0b', pattern: 'flash', accent: '#ffffff' },
  moving: { color: '#a3e635', pattern: 'flash', accent: '#ffffff' },
  shooting: { color: '#22c55e', pattern: 'solid', accent: '#ffffff' },
  intaking: { color: '#f97316', pattern: 'solid', accent: '#ffffff' },
  holdingAlgae: { color: '#14b8a6', pattern: 'solid', accent: '#ffffff' },
  holdingCoral: { color: '#f8fafc', pattern: 'solid', accent: '#ffffff' },
  auto: { color: '#eab308', pattern: 'pulse', accent: '#ffffff' },
  endgame: { color: '#ec4899', pattern: 'pulse', accent: '#ffffff' },
  inactive: { color: '#64748b', pattern: 'solid', accent: '#ffffff' },
};

/** What strips saved before conditions were added one by one showed a color for, besides idling: always all of them. */
const OLD_STATES = ['climbing', 'blocking', 'passing', 'moving', 'shooting'] as const;

/**
 * A strip saved before conditions were added one by one: its color for each
 * thing the robot did, as conditions. Any it showed just as it idles are left
 * out, as they changed nothing.
 */
function oldConditions(def: SubsystemDef): ConditionRow[] | null {
  if (!OLD_STATES.some((state) => ['Color', 'Pattern', 'Accent'].some((part) => `${state}${part}` in def))) return null;
  const look = (state: Shown) => {
    const text = (part: 'Color' | 'Pattern' | 'Accent', fallback: string) => {
      const value = def[`${state}${part}`];
      return typeof value === 'string' ? value : fallback;
    };
    return { color: text('Color', LED_DEFAULTS[state].color), pattern: text('Pattern', LED_DEFAULTS[state].pattern), accent: text('Accent', LED_DEFAULTS[state].accent) };
  };
  const idle = look('idle');
  return OLD_STATES.map((state) => ({ when: state, ...look(state) })).filter(
    (row) => row.color !== idle.color || row.pattern !== idle.pattern || (ACCENT_PATTERNS.includes(row.pattern) && row.accent !== idle.accent),
  );
}

const PATTERN_OPTIONS = LED_PATTERNS.map(({ value, label }) => ({ value, label }));

const lightFields: FieldSpec[] = [
  { key: 'idleColor', label: 'Idle color', kind: 'color', default: LED_DEFAULTS.idle.color },
  { key: 'idlePattern', label: 'Idle pattern', kind: 'choice', default: LED_DEFAULTS.idle.pattern, options: PATTERN_OPTIONS },
  {
    key: 'idleAccent',
    label: 'Idle accent color',
    kind: 'color',
    default: LED_DEFAULTS.idle.accent,
    showWhenAny: { keys: ['idlePattern'], values: ACCENT_PATTERNS },
  },
  {
    key: 'conditions',
    label: 'Conditions: while one applies, it shows its own color and pattern in place of idling',
    kind: 'conditions',
    default: [],
    conditions: LED_CONDITIONS,
    patterns: PATTERN_OPTIONS,
    hint: 'Listed in the order they win when more than one applies. The match-time ones (auto, endgame, inactive) come last, so they only show when the robot is doing none of the others. Only conditions this robot can bring about are offered.',
  },
];

export const ledSpec: SubsystemSpec = {
  type: 'led',
  label: 'LED strip',
  description:
    'A strip of lights that shows what the robot is doing: a color and a pattern while idling, and another for each condition added, such as shooting, intaking or the end game. Purely for show.',
  fields: [...shapeFields('#2563eb', true), ...inSection('Lights', lightFields)],
  upgrade: (def, chassis) => ({
    // A thin strip along the top of the frame's front.
    x: outlineOf(chassis).front - 0.03,
    z: 0,
    bottom: frameTop(chassis),
    sizeX: 0.03,
    sizeZ: Math.max(0.1, chassis.width - 0.1),
    sizeY: 0.03,
    ...def,
    ...(Array.isArray(def.conditions) ? {} : { conditions: oldConditions(def) ?? [] }),
  }),
  create: (def: SubsystemDef, env) => new Led(resolveSettings<LedSettings>(ledSpec, def, env.robot.def.chassis), env),
};