import type { FieldSpec } from '../sim/subsystems/types';

// The settings a player may change on a custom robot, with their limits.
// The builder draws its form from these lists, and loading a robot clamps
// every value to them, so a hand-edited file cannot exceed the limits.

/** Cutting the corners off a box, straight across or rounded. Hidden for round shapes. */
export const CORNER_FIELDS: FieldSpec[] = [
  {
    key: 'cornerStyle',
    label: 'Corner cuts',
    kind: 'choice',
    default: 'chamfer',
    options: [
      { value: 'chamfer', label: 'Chamfered: straight across' },
      { value: 'round', label: 'Rounded' },
    ],
    hideIf: 'round',
  },
  ...(
    [
      ['cornerFL', 'Front-left', 'front left'],
      ['cornerFR', 'Front-right', 'front right'],
      ['cornerBL', 'Back-left', 'back left'],
      ['cornerBR', 'Back-right', 'back right'],
    ] as const
  ).map(
    ([key, corner, part]): FieldSpec => ({
      key,
      label: `${corner} corner cut`,
      kind: 'number',
      default: 0,
      min: 0,
      max: 0.4,
      step: 0.01,
      unit: 'm',
      row: { name: 'Corner cut sizes', part },
      hideIf: 'round',
    }),
  ),
];

/** The frame's size, as one row in the builder. */
const frameSize = (part: string) => ({ row: { name: 'Shape', part } });

export const FRAME_FIELDS: FieldSpec[] = [
  { key: 'round', label: 'Round frame (the length is its diameter)', kind: 'boolean', default: false },
  { key: 'length', label: 'Length', kind: 'number', default: 0.7, min: 0.4, max: 0.9, step: 0.01, unit: 'm', ...frameSize('length') },
  { key: 'width', label: 'Width', kind: 'number', default: 0.7, min: 0.4, max: 0.9, step: 0.01, unit: 'm', hideIf: 'round', ...frameSize('width') },
  { key: 'height', label: 'Height', kind: 'number', default: 0.24, min: 0.1, max: 0.45, step: 0.01, unit: 'm', ...frameSize('height') },
  ...CORNER_FIELDS,
  {
    key: 'cornerAngle',
    label: 'Corner cut angle, from the front and back (45° cuts as far along the sides as across them)',
    kind: 'number',
    default: 45,
    min: 15,
    max: 75,
    step: 1,
    unit: '°',
    hideIf: 'round',
  },
  { key: 'groundClearance', label: 'Ground clearance', kind: 'number', default: 0.07, min: 0.03, max: 0.12, step: 0.01, unit: 'm' },
  { key: 'mass', label: 'Weight', kind: 'number', default: 55, min: 20, max: 70, step: 1, unit: 'kg' },
];

/** The most openings a side of the bumper may have. */
export const MAX_BUMPER_GAPS = 3;

/** How far the bumper sticks out on each side, as one row in the builder. */
const bumperSide = (part: string) => ({ row: { name: 'Sticks out', part } });

/** How far the bumper sticks out on each side (0 leaves the side bare) and how tall the band is. */
export const BUMPER_FIELDS: FieldSpec[] = [
  { key: 'bumperFront', label: 'Front', kind: 'number', default: 0.08, min: 0, max: 0.3, step: 0.01, unit: 'm', ...bumperSide('front') },
  { key: 'bumperBack', label: 'Back', kind: 'number', default: 0.08, min: 0, max: 0.3, step: 0.01, unit: 'm', hideIf: 'round', ...bumperSide('back') },
  { key: 'bumperLeft', label: 'Left', kind: 'number', default: 0.08, min: 0, max: 0.3, step: 0.01, unit: 'm', hideIf: 'round', ...bumperSide('left') },
  { key: 'bumperRight', label: 'Right', kind: 'number', default: 0.08, min: 0, max: 0.3, step: 0.01, unit: 'm', hideIf: 'round', ...bumperSide('right') },
  { key: 'bumperHeight', label: 'Band height', kind: 'number', default: 0.13, min: 0.03, max: 0.3, step: 0.01, unit: 'm' },
  {
    key: 'bumperCorners',
    label: 'Outside corners',
    kind: 'choice',
    default: 'square',
    options: [
      { value: 'square', label: 'Square' },
      { value: 'round', label: 'Rounded' },
    ],
    hideIf: 'round',
  },
  {
    key: 'bumperFace',
    label: 'Outside face',
    kind: 'choice',
    default: 'flat',
    options: [
      { value: 'flat', label: 'Flat' },
      { value: 'round', label: 'Rounded, like fabric over pool noodles' },
    ],
  },
  ...(
    [
      ['bumperGapsFront', 'front', 'right'],
      ['bumperGapsBack', 'back', 'right'],
      ['bumperGapsLeft', 'left', 'front'],
      ['bumperGapsRight', 'right', 'front'],
    ] as const
  ).map(
    ([key, side, toward]): FieldSpec => ({
      key,
      label: `Gaps in the ${side}`,
      kind: 'table',
      columns: [
        { key: 'at', label: 'Middle (m)', min: -0.6, max: 0.6, digits: 2, default: 0 },
        { key: 'width', label: 'Width (m)', min: 0.05, max: 1.2, digits: 2, default: 0.3 },
      ],
      max: MAX_BUMPER_GAPS,
      default: [],
      addLabel: 'Add a gap',
      addStep: { at: 0.1 },
      hint: `Where the opening's middle is, from the middle of the ${side}: positive toward the ${toward}.`,
    }),
  ),
  {
    key: 'bumperNumbers',
    label: 'Team number where a gap splits a side in two',
    kind: 'choice',
    default: 'split',
    options: [
      { value: 'split', label: 'Half on each piece, like 16 | 78' },
      { value: 'repeat', label: 'The whole number on each piece' },
    ],
    hideIf: 'round',
  },
  { key: 'bumperAngledNumbers', label: 'Team number on angled faces too, such as across cut corners', kind: 'boolean', default: false, hideIf: 'round' },
];

export const CHASSIS_FIELDS: FieldSpec[] = [...FRAME_FIELDS, ...BUMPER_FIELDS];

export const DRIVE_FIELDS: Record<'swerve' | 'tank', FieldSpec[]> = {
  swerve: [
    { key: 'maxSpeed', label: 'Top speed', kind: 'number', default: 4.5, min: 1, max: 8, step: 0.1, unit: 'm/s' },
    { key: 'maxAccel', label: 'Acceleration', kind: 'number', default: 10, min: 2, max: 20, step: 0.5, unit: 'm/s²' },
    { key: 'grip', label: 'Tyre grip', kind: 'number', default: 1.15, min: 0.6, max: 1.6 },
    { key: 'maxAngularSpeed', label: 'Turn speed', kind: 'number', default: 6, min: 2, max: 16, step: 0.5, unit: 'rad/s' },
    { key: 'mecanum', label: 'Mecanum wheels (nothing to steer, but slower sideways)', kind: 'boolean', default: false },
  ],
  tank: [
    { key: 'maxSpeed', label: 'Top speed', kind: 'number', default: 3.9, min: 1, max: 8, step: 0.1, unit: 'm/s' },
    { key: 'maxAccel', label: 'Acceleration', kind: 'number', default: 8, min: 2, max: 20, step: 0.5, unit: 'm/s²' },
    { key: 'grip', label: 'Tyre grip', kind: 'number', default: 1.1, min: 0.6, max: 1.6 },
    { key: 'lateralGrip', label: 'Sideways grip', kind: 'number', default: 0.35, min: 0.1, max: 1 },
    { key: 'turnScale', label: 'Turn sensitivity', kind: 'number', default: 0.39, min: 0.3, max: 1 },
  ],
};

/** How far the wheels sit inside the frame edge. */
export const WHEEL_INSET = 0.07;
export const WHEEL_RADIUS = 0.05;
export const MAX_SUBSYSTEMS = 8;
/** How many parts that are only for looks (LED strips, see-through structures) a robot may have, on top of its subsystems. */
export const MAX_DECORATIONS = 20;

/** Whether a part is only for looks: an LED strip or a see-through structure. These do not count as subsystems. */
export const isDecoration = (part: { type: string; solid?: unknown }): boolean =>
  part.type === 'led' || (part.type === 'structure' && part.solid === false);
