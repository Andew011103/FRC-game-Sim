import type { Alliance, Area, BoxElement, MapMark, PieceGroup, Spawn } from '../types';

// The REEFSCAPE (2025) field, simplified from the official CAD to plain
// boxes, as the REBUILT field is. Lengths in metres. The field's long axis is
// x (blue at -x, red at +x), up is y, and z runs across. Red's half is blue's
// turned half a turn about the centre.

export const FIELD = { length: 17.548, width: 8.052, wallHeight: 0.5 };
export const HALF_LENGTH = FIELD.length / 2;
export const HALF_WIDTH = FIELD.width / 2;

/** +1 for red's end of the field, -1 for blue's. */
export const end = (alliance: Alliance): number => (alliance === 'red' ? 1 : -1);

export const COLORS: Record<Alliance, string> = { blue: '#2563eb', red: '#dc2626' };
const DARK: Record<Alliance, string> = { blue: '#1e3a8a', red: '#7f1d1d' };
const REEF_GREY = '#9ca3af';
const BRANCH_PURPLE = '#a855f7';

/** Each reef: a hexagon with flat faces toward each end, 4.285 m from the centre. */
export const REEF = {
  x: 4.285,
  /** The L1 trough: its outside reaches this far from the centre, and its top is this high. */
  troughApothem: 0.838,
  troughHeight: 0.457,
  /** The core the branches stand round. */
  coreApothem: 0.48,
  /** The core rises a little above the trough, then slopes up to a point in the middle on all six sides, so coral dropped on it slides off into the trough. */
  coreHeight: 0.62,
  coreApex: 1.0,
  /** Branches stand in pairs on each face, this far either side of the face's middle. */
  branchOffset: 0.164,
  /** The 1.66 in pipe the branches are made of. */
  pipe: 0.042,
};

/** A branch's pipe as straight runs, each from [reach from the reef's centre, height] to the next. */
const POST: [number, number][] = [[0.525, REEF.troughHeight], [0.525, 1.369]];
/** How far from a reef's centre each branch's upright post stands, over the trough. */
export const POST_REACH = POST[0][0];
const L2_ARM: [number, number][] = [[0.525, 0.616], [0.775, 0.791]];
const L3_ARM: [number, number][] = [[0.525, 1.019], [0.775, 1.194]];
const L4_ARM: [number, number][] = [[0.525, 1.369], [0.736, 1.57], [0.779, 1.653], [0.779, 1.826]];

/**
 * Where a coral sits once placed on each level: the run of pipe it slides
 * onto, as [reach, height] at each end. Used to tell what is scored.
 */
export const LEVEL_RUNS: Record<2 | 3 | 4, [[number, number], [number, number]]> = {
  2: [L2_ARM[0], L2_ARM[1]],
  3: [L3_ARM[0], L3_ARM[1]],
  4: [L4_ARM[2], L4_ARM[3]],
};

/** The tip of each level's branch, as [reach from the reef's centre, height], and how steeply that last run of pipe rises. */
export const BRANCH_TIPS: Record<2 | 3 | 4, { reach: number; height: number; angle: number }> = {
  2: { reach: L2_ARM[1][0], height: L2_ARM[1][1], angle: Math.atan2(L2_ARM[1][1] - L2_ARM[0][1], L2_ARM[1][0] - L2_ARM[0][0]) },
  3: { reach: L3_ARM[1][0], height: L3_ARM[1][1], angle: Math.atan2(L3_ARM[1][1] - L3_ARM[0][1], L3_ARM[1][0] - L3_ARM[0][0]) },
  4: { reach: L4_ARM[3][0], height: L4_ARM[3][1], angle: Math.PI / 2 },
};

/** The six faces of a reef: the direction each faces, as an angle about the vertical from +x. */
export const FACE_ANGLES = [0, 1, 2, 3, 4, 5].map((k) => (k * Math.PI) / 3);

export const reefX = (alliance: Alliance): number => end(alliance) * REEF.x;

/** A point on a reef, given as how far out along a face, how high, and how far to the right of a robot facing that face. */
function onReef(alliance: Alliance, face: number, reach: number, height: number, across: number): { x: number; y: number; z: number } {
  const out = { x: Math.cos(face), z: Math.sin(face) };
  const right = { x: Math.sin(face), z: -Math.cos(face) };
  return { x: reefX(alliance) + out.x * reach + right.x * across, y: height, z: out.z * reach + right.z * across };
}

/**
 * Every branch's last run of pipe at a level, on both reefs, where a coral
 * goes on: its outer tip, and the way down the pipe from there toward the reef.
 */
export function branchRuns(level: 2 | 3 | 4): { tip: { x: number; y: number; z: number }; down: { x: number; y: number; z: number } }[] {
  const [base, tip] = LEVEL_RUNS[level];
  return (['blue', 'red'] as Alliance[]).flatMap((alliance) =>
    FACE_ANGLES.flatMap((face) =>
      [-1, 1].map((side) => {
        const top = onReef(alliance, face, tip[0], tip[1], side * REEF.branchOffset);
        const foot = onReef(alliance, face, base[0], base[1], side * REEF.branchOffset);
        const length = Math.hypot(foot.x - top.x, foot.y - top.y, foot.z - top.z);
        return { tip: top, down: { x: (foot.x - top.x) / length, y: (foot.y - top.y) / length, z: (foot.z - top.z) / length } };
      }),
    ),
  );
}

/**
 * The barge across the middle: a centre post, a beam overhead, a net on top
 * for each alliance, and three cages hanging from the beam on each side.
 */
export const BARGE = {
  post: 0.305,
  beamBottom: 1.576,
  beamTop: 1.881,
  /** The nets' rim stands this far above the beam (10.96 in), and their rounded bottom hangs down to the CAD's 1.602 m. */
  netRise: 0.2784,
  netBottom: 1.602,
  /** The radius of the rounding along the nets' underside. */
  netFillet: 0.3,
  netHalfX: 0.546,
  /** The top of the nets' sides. */
  netTop: 1.881 + 0.2784,
  /** Each alliance's net spans this far across, on its side of the centre post. */
  netInner: 0.6,
  netOuter: 3.63,
};

export type CageKind = 'deep' | 'shallow';

export interface Cage {
  alliance: Alliance;
  x: number;
  z: number;
  kind: CageKind;
  /** How high its bottom hangs above the carpet. */
  bottom: number;
}

/** How thick the nets' sides are drawn and felt. */
const NET_WALL = 0.03;
/** Straight runs each rounded edge of a net's underside is made of. */
const FILLET_PIECES = 4;

/**
 * A net's trough from one end to the other: a flat floor, a rounded edge up
 * each side, straight sides to the rim, and a closed end at each end.
 */
function netTrough(minZ: number, maxZ: number, color: string): BoxElement[] {
  const span = maxZ - minZ;
  const middle = (minZ + maxZ) / 2;
  const half = BARGE.netHalfX;
  const radius = BARGE.netFillet;
  const bottom = BARGE.netBottom;
  const top = BARGE.netTop;
  const netting = { color, net: true };
  const elements: BoxElement[] = [
    // The flat floor between the rounded edges.
    { size: [2 * (half - radius), NET_WALL, span], position: [0, bottom - NET_WALL / 2, middle], ...netting },
  ];
  for (const side of [-1, 1]) {
    // The rounded edge: a quarter circle from the floor up to the side, in a few straight runs.
    const center = { x: side * (half - radius), y: bottom + radius };
    for (let i = 0; i < FILLET_PIECES; i++) {
      const a0 = -Math.PI / 2 + (i / FILLET_PIECES) * (Math.PI / 2);
      const a1 = -Math.PI / 2 + ((i + 1) / FILLET_PIECES) * (Math.PI / 2);
      const p0 = { x: center.x + side * Math.cos(a0) * radius, y: center.y + Math.sin(a0) * radius };
      const p1 = { x: center.x + side * Math.cos(a1) * radius, y: center.y + Math.sin(a1) * radius };
      const length = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      elements.push({
        size: [length + NET_WALL / 2, NET_WALL, span],
        position: [(p0.x + p1.x) / 2, (p0.y + p1.y) / 2, middle],
        rotation: [0, 0, Math.atan2(p1.y - p0.y, p1.x - p0.x)],
        ...netting,
      });
    }
    // The straight side up to the rim.
    elements.push({
      size: [NET_WALL, top - (bottom + radius), span],
      position: [side * half, (top + bottom + radius) / 2, middle],
      ...netting,
    });
  }
  // The two ends.
  for (const z of [minZ, maxZ]) {
    elements.push({ size: [2 * half, top - bottom, NET_WALL], position: [0, (top + bottom) / 2, z], ...netting });
  }
  return elements;
}

/**
 * A six-sided pyramid on a hexagon with flat faces toward each end: one
 * sloped plate up each face, from the hexagon's edge to the point in the middle.
 */
function pyramid(x: number, apothem: number, base: number, apex: number, color: string): BoxElement[] {
  const slant = Math.hypot(apothem, apex - base);
  const tilt = Math.atan2(apex - base, apothem);
  // Half as wide as a face's edge, so neighbouring plates do not poke through each other near the point.
  const width = apothem * Math.tan(Math.PI / 6);
  return FACE_ANGLES.map((face) => ({
    size: [slant, 0.04, width],
    position: [x + (Math.cos(face) * apothem) / 2, (base + apex) / 2, (Math.sin(face) * apothem) / 2],
    // Facing out over this face, sloping down toward it.
    rotation: [0, -face, -tilt],
    color,
  }));
}

/** A cage is 0.186 m square and 0.64 m tall; a deep cage hangs almost to the carpet, a shallow one higher. */
const CAGE = { size: 0.186, height: 0.64, deepBottom: 0.06, shallowBottom: 0.746 };

/** Blue's cages hang on one side of the centre post, red's on the other; the middle one of each three is shallow. */
export const CAGES: Cage[] = (['blue', 'red'] as Alliance[]).flatMap((alliance) =>
  ([
    [1.053, 'deep'],
    [2.143, 'shallow'],
    [3.234, 'deep'],
  ] as [number, CageKind][]).map(([offset, kind]) => ({
    alliance,
    x: 0,
    z: end(alliance) * offset,
    kind,
    bottom: kind === 'deep' ? CAGE.deepBottom : CAGE.shallowBottom,
  })),
);

/** Each alliance's net, the space above the beam on its side of the centre, over its own cages. */
export const netArea = (alliance: Alliance) => ({
  minX: -BARGE.netHalfX,
  maxX: BARGE.netHalfX,
  minZ: Math.min(end(alliance) * BARGE.netInner, end(alliance) * BARGE.netOuter),
  maxZ: Math.max(end(alliance) * BARGE.netInner, end(alliance) * BARGE.netOuter),
  bottom: BARGE.netBottom,
});

/**
 * Each alliance's processor: an opening in the side wall on its own half,
 * 2.787 m from the centre line, where the official field's processor tags
 * are. Algae pushed into it scores.
 */
export const PROCESSOR = { x: 2.787, halfWidth: 0.36, height: 0.65 };
/**
 * Each alliance's processor is in the side wall on its own half, on the other
 * alliance's side of the centre: algae out of it goes to the other alliance's
 * human player, by their net.
 */
export const processorAt = (alliance: Alliance) => ({ x: end(alliance) * PROCESSOR.x, z: -end(alliance) * HALF_WIDTH });

/**
 * The coral stations: a slanted face across each corner at an alliance's
 * end, where its human player feeds coral. From [x, z] on the end wall to [x, z] on the side wall.
 */
export const STATION = {
  wallZ: 2.75,
  sideX: 7.06,
  height: 1.0,
  depth: 0.5,
  /** How long the face is, along the corner. */
  length: 2.2,
  /** Coral rolls out of the chute just in front of the face, this high, into the field. */
  chuteHeight: 0.95,
  chuteOut: 0.1,
};

export interface CoralStation {
  alliance: Alliance;
  /** The middle of the slanted face, and the direction it faces into the field. */
  x: number;
  z: number;
  facing: { x: number; z: number };
}

export const CORAL_STATIONS: CoralStation[] = (['blue', 'red'] as Alliance[]).flatMap((alliance) =>
  [-1, 1].map((side) => {
    const e = end(alliance);
    const a = { x: e * HALF_LENGTH, z: side * STATION.wallZ };
    const b = { x: e * STATION.sideX, z: side * HALF_WIDTH };
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    // The face's normal pointing away from the corner, into the field.
    let facing = { x: -(b.z - a.z) / length, z: (b.x - a.x) / length };
    if (facing.x * -e < 0) facing = { x: -facing.x, z: -facing.z };
    return { alliance, x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, facing };
  }),
);

/** The starting line on each side, 1.194 m from the centre: robots start on it. */
export const STARTING_LINE = 1.194;

/** Three boxes turned a sixth of a turn apart make a hexagonal prism with flat faces toward each end. */
function hexagon(x: number, z: number, apothem: number, bottom: number, top: number, color: string): BoxElement[] {
  const side = 2 * apothem * Math.tan(Math.PI / 6);
  return [0, 1, 2].map((k) => ({
    size: [2 * apothem, top - bottom, side],
    position: [x, (bottom + top) / 2, z],
    rotation: [0, (k * Math.PI) / 3, 0],
    color,
  }));
}

/** A straight run of pipe between two points of a branch, given as [reach, height] along a face. */
function pipe(
  center: { x: number; z: number },
  face: number,
  across: number,
  from: [number, number],
  to: [number, number],
): BoxElement {
  const out = { x: Math.cos(face), z: Math.sin(face) };
  // To the right of a robot facing this face.
  const right = { x: Math.sin(face), z: -Math.cos(face) };
  const reach = (from[0] + to[0]) / 2;
  const height = (from[1] + to[1]) / 2;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const tilt = Math.atan2(to[1] - from[1], to[0] - from[0]);
  return {
    size: [length + REEF.pipe, REEF.pipe, REEF.pipe],
    position: [center.x + out.x * reach + right.x * across, height, center.z + out.z * reach + right.z * across],
    // Turned to face out from the reef, then tilted up.
    rotation: [0, -face, tilt],
    color: BRANCH_PURPLE,
    pipe: true,
  };
}

/** Where a branch is: the reef, the face, and which of its two branches. */
export interface Branch {
  alliance: Alliance;
  face: number;
  /** -1 for the branch on the left of a robot facing the reef, +1 for the right. */
  side: -1 | 1;
}

/** The point on the floor at a branch's foot, and the face's outward direction. */
export function branchBase(branch: Branch): { x: number; z: number; out: { x: number; z: number }; right: { x: number; z: number } } {
  const face = FACE_ANGLES[branch.face];
  const out = { x: Math.cos(face), z: Math.sin(face) };
  const right = { x: Math.sin(face), z: -Math.cos(face) };
  const cx = reefX(branch.alliance);
  return {
    x: cx + right.x * branch.side * REEF.branchOffset,
    z: right.z * branch.side * REEF.branchOffset,
    out,
    right,
  };
}

function reef(alliance: Alliance): BoxElement[] {
  const x = reefX(alliance);
  const center = { x, z: 0 };
  const elements: BoxElement[] = [
    // The trough round the bottom, with a lip on its outside edge.
    ...hexagon(x, 0, REEF.troughApothem, 0, REEF.troughHeight, REEF_GREY),
    ...hexagon(x, 0, REEF.coreApothem, REEF.troughHeight, REEF.coreHeight, '#4b5563'),
    ...pyramid(x, REEF.coreApothem, REEF.coreHeight, REEF.coreApex, '#4b5563'),
    // A colored band round the trough shows whose reef it is.
    ...hexagon(x, 0, REEF.troughApothem + 0.004, 0.12, 0.3, DARK[alliance]),
  ];
  for (const face of FACE_ANGLES) {
    const out = { x: Math.cos(face), z: Math.sin(face) };
    // The trough's lip.
    const lipReach = REEF.troughApothem - 0.015;
    elements.push({
      size: [0.03, 0.06, 2 * REEF.troughApothem * Math.tan(Math.PI / 6)],
      position: [x + out.x * lipReach, REEF.troughHeight + 0.03, out.z * lipReach],
      rotation: [0, -face, 0],
      color: REEF_GREY,
    });
    for (const side of [-1, 1]) {
      const across = side * REEF.branchOffset;
      for (const run of [POST, L2_ARM, L3_ARM, L4_ARM]) {
        for (let i = 0; i + 1 < run.length; i++) elements.push(pipe(center, face, across, run[i], run[i + 1]));
      }
    }
  }
  return elements;
}

function barge(): BoxElement[] {
  const elements: BoxElement[] = [
    // The centre post, and the beam overhead across the whole field.
    { size: [BARGE.post, BARGE.beamTop, BARGE.post], position: [0, BARGE.beamTop / 2, 0], color: '#374151' },
    {
      size: [BARGE.post, BARGE.beamTop - BARGE.beamBottom, FIELD.width],
      position: [0, (BARGE.beamBottom + BARGE.beamTop) / 2, 0],
      color: '#374151',
    },
  ];
  for (const alliance of ['blue', 'red'] as Alliance[]) {
    const net = netArea(alliance);
    // The net: a trough of netting across the beam, open on top, its underside rounded along both edges.
    // Algae that lands in it stays, on top of what is already there.
    elements.push(...netTrough(net.minZ, net.maxZ, COLORS[alliance]));
  }
  for (const cage of CAGES) {
    // The cage, and its chain up to the beam. Neither stops robots: climbing takes care of them.
    elements.push(
      {
        size: [CAGE.size, CAGE.height, CAGE.size],
        position: [cage.x, cage.bottom + CAGE.height / 2, cage.z],
        color: COLORS[cage.alliance],
        opacity: 0.85,
        ghost: true,
      },
      {
        size: [0.02, BARGE.beamBottom - cage.bottom - CAGE.height, 0.02],
        position: [cage.x, (BARGE.beamBottom + cage.bottom + CAGE.height) / 2, cage.z],
        color: '#d1d5db',
        ghost: true,
      },
    );
  }
  return elements;
}

function station(spot: CoralStation): BoxElement {
  const across = { x: -spot.facing.z, z: spot.facing.x };
  return {
    size: [STATION.length, STATION.height, STATION.depth],
    // Set back from the face, into the corner.
    position: [spot.x - spot.facing.x * (STATION.depth / 2), STATION.height / 2, spot.z - spot.facing.z * (STATION.depth / 2)],
    rotation: [0, -Math.atan2(across.z, across.x), 0],
    color: DARK[spot.alliance],
  };
}

function processor(alliance: Alliance): BoxElement[] {
  const at = processorAt(alliance);
  return [
    // The opening's frame on the wall, in the alliance's color.
    {
      size: [PROCESSOR.halfWidth * 2 + 0.1, 0.06, 0.08],
      position: [at.x, PROCESSOR.height + 0.03, at.z - Math.sign(at.z) * 0.04],
      color: COLORS[alliance],
    },
    {
      size: [PROCESSOR.halfWidth * 2, PROCESSOR.height, 0.02],
      position: [at.x, PROCESSOR.height / 2, at.z - Math.sign(at.z) * 0.01],
      color: '#111827',
      opacity: 0.6,
      ghost: true,
    },
  ];
}

function lines(): BoxElement[] {
  return (['blue', 'red'] as Alliance[]).map((alliance) => ({
    size: [0.05, 0.004, FIELD.width],
    position: [end(alliance) * STARTING_LINE, 0.002, 0],
    color: COLORS[alliance],
    ghost: true,
  }));
}

export function statics(): BoxElement[] {
  return [
    ...reef('blue'),
    ...reef('red'),
    ...barge(),
    ...CORAL_STATIONS.map(station),
    ...processor('blue'),
    ...processor('red'),
    ...lines(),
  ];
}

/** Coral: a rigid 11⅞ in length of 4½ in PVC pipe. */
export const CORAL = { radius: 0.05715, length: 0.3016, mass: 0.7, color: '#f1f5f9' };
/** Algae: an inflated 16 in ball, a little bouncy. */
export const ALGAE = { radius: 0.2286, mass: 1.0, color: '#2bb3a0' };

/** How many coral the human players can feed through the coral stations in a match, all told. */
export const STATION_CORAL = 60;

/** The starting marks near each end, where a coral stands with an algae on top. */
const MARKS: [number, number][] = [-1.829, 0, 1.829].flatMap((z) => [
  [-7.555, z],
  [7.555, z],
]) as [number, number][];

/** How far out along its face an algae rests in a reef, and how far it is pressed into the branches it rests on. */
const ALGAE_REACH = 0.679;
const ALGAE_WEDGE = 0.02;

/**
 * Algae resting on each reef at the start: one on every face, alternately
 * low (on the face's two L2 arms) and high (on its two L3 arms), cradled
 * between the pair and pressed a little into them and the posts behind.
 */
function reefAlgae(alliance: Alliance): [number, number, number][] {
  return FACE_ANGLES.map((face, k) => {
    // Blue's low algae face the middle of the field; red's reef is blue's turned half a turn.
    const [base, tip] = k % 2 === 0 ? LEVEL_RUNS[2] : LEVEL_RUNS[3];
    const arm = base[1] + ((ALGAE_REACH - base[0]) / (tip[0] - base[0])) * (tip[1] - base[1]);
    // Resting on two pipes the branch spacing apart, its middle is this far above them.
    const cradle = Math.sqrt((ALGAE.radius + REEF.pipe / 2) ** 2 - REEF.branchOffset ** 2);
    const at = onReef(alliance, alliance === 'blue' ? face : face + Math.PI, ALGAE_REACH, arm + cradle - ALGAE_WEDGE, 0);
    return [at.x, at.y, at.z];
  });
}

export function pieces(): PieceGroup[] {
  return [
    {
      shape: 'tube',
      radius: CORAL.radius,
      length: CORAL.length,
      mass: CORAL.mass,
      color: CORAL.color,
      bounce: 0.15,
      positions: [],
      // What the human players feed through the coral stations.
      stock: STATION_CORAL,
      // Standing on end on each mark.
      placed: MARKS.map(([x, z]) => ({ at: [x, CORAL.length / 2, z], rotation: [0, 0, Math.PI / 2] })),
    },
    {
      shape: 'ball',
      radius: ALGAE.radius,
      mass: ALGAE.mass,
      color: ALGAE.color,
      bounce: 0.6,
      positions: [],
      placed: [
        ...MARKS.map(([x, z]) => ({ at: [x, CORAL.length + ALGAE.radius - 0.008, z] as [number, number, number] })),
        // Wedged in the reefs until a robot takes or knocks them.
        ...(['blue', 'red'] as Alliance[]).flatMap((alliance) => reefAlgae(alliance).map((at) => ({ at, held: true }))),
      ],
    },
  ];
}

/** A hexagon's corners on the floor, with flat faces toward each end, as [x, z]. */
function hexagonCorners(x: number, apothem: number): [number, number][] {
  const radius = apothem / Math.cos(Math.PI / 6);
  return FACE_ANGLES.map((face) => [x + radius * Math.cos(face + Math.PI / 6), radius * Math.sin(face + Math.PI / 6)]);
}

/** A rectangle on the floor as [x, z] corners. */
const rectangle = (minX: number, maxX: number, minZ: number, maxZ: number): [number, number][] => [
  [minX, minZ],
  [maxX, minZ],
  [maxX, maxZ],
  [minX, maxZ],
];

/** How far out from a reef's trough the ring round it is drawn on the start map, about where robots line up. */
const REEF_RING = 0.45;

/**
 * The field from above for the start-position map: each alliance's half,
 * its starting line, the barge with each alliance's cages, the reefs, the
 * coral stations and the processors.
 */
export function startMap(): MapMark[] {
  const marks: MapMark[] = [];
  for (const alliance of ['blue', 'red'] as Alliance[]) {
    const e = end(alliance);
    marks.push({ kind: 'polygon', style: 'zone', alliance, points: rectangle(Math.min(0, e * HALF_LENGTH), Math.max(0, e * HALF_LENGTH), -HALF_WIDTH, HALF_WIDTH) });
  }
  // The barge across the middle, with each alliance's cages along its half.
  marks.push({ kind: 'polygon', style: 'frame', points: rectangle(-BARGE.netHalfX, BARGE.netHalfX, -HALF_WIDTH, HALF_WIDTH) });
  for (const alliance of ['blue', 'red'] as Alliance[]) {
    const e = end(alliance);
    marks.push({
      kind: 'polygon',
      style: 'outline',
      alliance,
      points: rectangle(-BARGE.netHalfX, BARGE.netHalfX, Math.min(e * BARGE.netInner, e * HALF_WIDTH), Math.max(e * BARGE.netInner, e * HALF_WIDTH)),
    });
  }
  for (const cage of CAGES) marks.push({ kind: 'circle', style: 'dot', alliance: cage.alliance, at: [cage.x, cage.z], radius: 0.12 });
  for (const alliance of ['blue', 'red'] as Alliance[]) {
    const e = end(alliance);
    marks.push({ kind: 'line', style: 'line', alliance, from: [e * STARTING_LINE, -HALF_WIDTH], to: [e * STARTING_LINE, HALF_WIDTH] });
    marks.push({ kind: 'polygon', style: 'outline', alliance, points: hexagonCorners(reefX(alliance), REEF.troughApothem + REEF_RING) });
    marks.push({ kind: 'polygon', style: 'element', alliance, points: hexagonCorners(reefX(alliance), REEF.troughApothem) });
    const processor = processorAt(alliance);
    const wall = Math.sign(processor.z);
    marks.push({
      kind: 'polygon',
      style: 'element',
      alliance,
      points: rectangle(processor.x - PROCESSOR.halfWidth, processor.x + PROCESSOR.halfWidth, Math.min(wall * HALF_WIDTH, wall * (HALF_WIDTH - 0.2)), Math.max(wall * HALF_WIDTH, wall * (HALF_WIDTH - 0.2))),
    });
    for (const side of [-1, 1]) {
      marks.push({ kind: 'line', style: 'station', alliance, from: [e * HALF_LENGTH, side * STATION.wallZ], to: [e * STATION.sideX, side * HALF_WIDTH] });
    }
  }
  return marks;
}

/** Robots start on their starting line, facing their reef. Stations 1 to 3 are this far apart across the field. */
export const spawns: Spawn[] = [
  { x: -STARTING_LINE - 0.45, z: 0, yaw: Math.PI, alliance: 'blue' },
  { x: STARTING_LINE + 0.45, z: 0, yaw: 0, alliance: 'red' },
];

/** Where a robot may start: on its own side of the barge, clear of it, within reach of the starting line. */
export function startAreas(alliance: Alliance): Area[] {
  const e = end(alliance);
  const near = BARGE.post / 2 + 0.05;
  const far = 3.2;
  return [{ minX: Math.min(e * near, e * far), maxX: Math.max(e * near, e * far), minZ: -HALF_WIDTH, maxZ: HALF_WIDTH }];
}

/** A starting robot must be touching its starting line. */
export function startZone(alliance: Alliance): Area {
  const x = end(alliance) * STARTING_LINE;
  return { minX: x - 0.03, maxX: x + 0.03, minZ: -HALF_WIDTH, maxZ: HALF_WIDTH };
}
