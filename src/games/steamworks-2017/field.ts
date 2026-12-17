import { otherAlliance, type Alliance, type Area, type BoxElement, type MapMark, type Peg, type Spawn, type Tower } from '../types';

// The FIRST STEAMWORKS (2017) field, from Section 3 (Arena) of the game
// manual. Unlike the other fields it is drawn with real shapes: a hexagonal
// airship with slanted clear walls, a round high goal, pipes, diamond plate
// and polycarbonate. Lengths in metres. The long axis is x (blue at -x, red
// at +x), up is y, z runs across. Unlike REBUILT and REEFSCAPE, red's half is
// blue's mirrored across the middle, not turned: both boilers stand on the
// far side (+z) and both return loading stations on the scoring table side (-z).

const IN = 0.0254;
const FT = 0.3048;

/** 54 ft 4 in between the alliance walls' diamond plate, by 27 ft. */
export const FIELD = { length: 54 * FT + 4 * IN, width: 27 * FT, wallHeight: 20 * IN };
export const HALF_LENGTH = FIELD.length / 2;
export const HALF_WIDTH = FIELD.width / 2;

/** +1 for red's end of the field, -1 for blue's. */
export const end = (alliance: Alliance): number => (alliance === 'red' ? 1 : -1);
/** The field x of a point this far in from an alliance's wall. */
const inFrom = (alliance: Alliance, d: number): number => end(alliance) * (HALF_LENGTH - d);

export const COLORS: Record<Alliance, string> = { blue: '#2563eb', red: '#dc2626' };
const LIGHT: Record<Alliance, string> = { blue: '#93c5fd', red: '#fca5a5' };
const STEEL = '#9aa1ab';
const DARK_STEEL = '#4b5563';
const ALUMINIUM = '#c7ccd3';
const POLY = '#dbeafe';
const HDPE = '#f1f5f9';
const TAPE = 0.0508;
const GREEN_TAPE = '#84cc16';

// ---------- The alliance wall, corner to corner ----------

/** Each alliance wall is diamond plate to 3 ft with clear panel above, 6 ft 6 in tall in all. */
const WALL = { plate: 3 * FT, top: 6.5 * FT };
/** The boiler fills the corner on the far side, 3 ft 6 in along each wall. */
const BOILER_LEG = 3.5 * FT;
/** The return loading station's 6 ft 3½ in panel cuts across the other corner, 3 ft along the alliance wall. */
const STATION_PANEL = 6 * FT + 3.5 * IN;
const STATION_LEG_WALL = 3 * FT;
const STATION_LEG_SIDE = Math.sqrt(STATION_PANEL ** 2 - STATION_LEG_WALL ** 2);
/** Along the wall from the boiler: two player stations (not drawn), then the overflow loading station. */
const PLAYER_STATION = 6 * FT;
const OVERFLOW_WIDTH = 2.5 * FT;
const WALL_TOP_Z = HALF_WIDTH - BOILER_LEG;
const OVERFLOW: [number, number] = [WALL_TOP_Z - 2 * PLAYER_STATION - OVERFLOW_WIDTH, WALL_TOP_Z - 2 * PLAYER_STATION];
const WALL_BOTTOM_Z = -HALF_WIDTH + STATION_LEG_WALL;

/** The base line, 7 ft 9¼ in out from each alliance wall. */
export const BASE_LINE = 7 * FT + 9.25 * IN;

// ---------- The airship ----------

export const AIRSHIP = {
  /** Its lift face is 114.3 in from the alliance wall. */
  face: 114.3 * IN,
  /** The deck: a hexagon 5 ft 10½ in across its flats, 3 ft ½ in up. */
  deckApothem: (5 * FT + 10.5 * IN) / 2,
  deck: 3 * FT + 0.5 * IN,
  /** The rail: a hexagon 8 ft 5 in across, 3 ft 6½ in above the deck. */
  railApothem: (8 * FT + 5 * IN) / 2,
  railRise: 3 * FT + 6.5 * IN,
  /** Each lift's peg: 13 in up, sticking out 10½ in from its carriage. */
  pegHeight: 13 * IN,
  pegLength: 10.5 * IN,
  /** The steam tank: 6 ft tall, 2 ft across its corners. */
  tankHeight: 6 * FT,
  tankRadius: 1 * FT,
  /** Each davit holds its rope 11 in out from the rail; the touchpad is 4 ft 10 in up. */
  davit: 11 * IN,
  touchpad: 4 * FT + 10 * IN,
};
const AIRSHIP_CENTRE_IN = AIRSHIP.face + AIRSHIP.deckApothem;
const RAIL_Y = AIRSHIP.deck + AIRSHIP.railRise;

/**
 * The way a gear goes up a lift once a pilot pulls it aboard, from where it
 * hangs on the peg: straight up the guides to the deck, then out along the
 * guides that lean with the airship's walls, to where the pilot takes it.
 */
export function liftPath(from: { x: number; y: number; z: number }, out: { x: number; z: number }): { x: number; y: number; z: number }[] {
  const rise = 0.6;
  const lean = ((AIRSHIP.railApothem - AIRSHIP.deckApothem) * rise) / AIRSHIP.railRise;
  return [
    from,
    { x: from.x, y: AIRSHIP.deck, z: from.z },
    { x: from.x + out.x * lean, y: AIRSHIP.deck + rise, z: from.z + out.z * lean },
  ];
}

/** The centre of an alliance's airship, as [x, z]. */
export const airshipAt = (alliance: Alliance): [number, number] => [inFrom(alliance, AIRSHIP_CENTRE_IN), 0];
/** The launchpad line runs along the airship deck's edge nearest the middle of the field. */
export const LAUNCHPAD_LINE = AIRSHIP_CENTRE_IN + AIRSHIP.deckApothem;

/** The angle (about the vertical, from +x toward +z) an airship's face k looks out along: 0 faces the alliance wall, ±1 the other two lift faces, 3 the middle of the field. */
const faceAngle = (alliance: Alliance, k: number): number => (alliance === 'blue' ? Math.PI : 0) + (k * Math.PI) / 3;

/** A point on an airship: how far out along face k (or between faces, for half steps), how high, and how far to the side (toward the next face). */
function onAirship(alliance: Alliance, k: number, out: number, y: number, side = 0): [number, number, number] {
  const [cx, cz] = airshipAt(alliance);
  const a = faceAngle(alliance, k);
  return [cx + Math.cos(a) * out - Math.sin(a) * side, y, cz + Math.sin(a) * out + Math.cos(a) * side];
}

/** A hexagon's corners about its own centre, as [x, z], for an airship part `apothem` across its flats from the middle. */
function hexOutline(alliance: Alliance, apothem: number): [number, number][] {
  const radius = apothem / Math.cos(Math.PI / 6);
  return [0, 1, 2, 3, 4, 5].map((k) => {
    const a = faceAngle(alliance, k) + Math.PI / 6;
    return [Math.cos(a) * radius, Math.sin(a) * radius];
  });
}

// ---------- Helpers for parts ----------

type Point3 = [number, number, number];
type Extra = Partial<BoxElement>;

/** A round pipe from one point to another. */
function pipe(a: Point3, b: Point3, diameter: number, color: string, extra: Extra = {}): BoxElement {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(d[0], d[1], d[2]);
  return {
    size: [length, diameter, diameter],
    position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    rotation: [0, Math.atan2(-d[2], d[0]), Math.asin(d[1] / length)],
    color,
    pipe: true,
    finish: 'metal',
    ...extra,
  };
}

/** A beam of square section from one point to another, its sides kept upright. */
function beam(a: Point3, b: Point3, thickness: number, color: string, extra: Extra = {}): BoxElement {
  return { ...pipe(a, b, thickness, color, extra), pipe: false, size: [Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), thickness, thickness] };
}

/** An upright slab standing on the line from a to b (as [x, z]), between two heights. */
function slab(a: [number, number], b: [number, number], bottom: number, top: number, thickness: number, color: string, extra: Extra = {}): BoxElement {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  return {
    size: [Math.hypot(dx, dz), top - bottom, thickness],
    position: [(a[0] + b[0]) / 2, (bottom + top) / 2, (a[1] + b[1]) / 2],
    rotation: [0, Math.atan2(-dz, dx), 0],
    color,
    ...extra,
  };
}

/** A flat strip of tape on the carpet from a to b. */
const tape = (a: [number, number], b: [number, number], color: string): BoxElement => ({
  ...slab(a, b, 0, 0.004, TAPE, color),
  ghost: true,
});

/** An upright solid whose outline seen from above is `points` (as [x, z], going round), between two heights. */
function prism(points: [number, number][], bottom: number, top: number, color: string, extra: Extra = {}): BoxElement {
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const { shape, ...rest } = extra;
  return {
    size: [Math.max(...xs) - Math.min(...xs), top - bottom, Math.max(...zs) - Math.min(...zs)],
    position: [cx, (bottom + top) / 2, cz],
    color,
    shape: { kind: 'prism', outline: points.map(([x, z]) => [x - cx, z - cz]), ...(shape?.kind === 'prism' ? { taper: shape.taper, hollow: shape.hollow } : {}) },
    ...rest,
  };
}

/** An upright drum or tube, `diameter` across, between two heights. */
function drum(x: number, z: number, diameter: number, bottom: number, top: number, color: string, extra: Extra & { taper?: number; hollow?: number } = {}): BoxElement {
  const { taper, hollow, ...rest } = extra;
  return { size: [diameter, top - bottom, diameter], position: [x, (bottom + top) / 2, z], color, shape: { kind: 'cylinder', taper, hollow }, ...rest };
}

/** Where along the line from a to b, as [x, z], a fraction t of the way. */
const lerp2 = (a: [number, number], b: [number, number], t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** The tag on rotor n (1 to 4) of an alliance's airship, lit while it turns. Rotors 1 to 3 are the small ones on the rail, 4 the big one in the middle. */
export const rotorTag = (alliance: Alliance, n: number): string => `rotor-${alliance}-${n}`;
/** The tag on the dome over the touchpad on face k, lit once a robot is ready for takeoff there. */
export const domeTag = (alliance: Alliance, k: number): string => `dome-${alliance}-${k}`;

// ---------- The airship, piece by piece ----------

function airship(alliance: Alliance): BoxElement[] {
  const [cx, cz] = airshipAt(alliance);
  const parts: BoxElement[] = [];
  const { deck, deckApothem, railApothem } = AIRSHIP;
  /** How far out the slanted walls are at a height above the carpet. */
  const wallAt = (y: number) => deckApothem + ((railApothem - deckApothem) * (y - deck)) / AIRSHIP.railRise;
  const at = (outline: [number, number][]) => outline.map(([x, z]): [number, number] => [x + cx, z + cz]);

  // The base under the deck, with a kick plate in the alliance's color round its foot, and the diamond plate deck on top.
  parts.push(prism(at(hexOutline(alliance, deckApothem + 0.004)), 0, 0.22, COLORS[alliance]));
  parts.push(prism(at(hexOutline(alliance, deckApothem)), 0.22, deck - 0.012, DARK_STEEL));
  parts.push(prism(at(hexOutline(alliance, deckApothem + 0.01)), deck - 0.012, deck, STEEL, { finish: 'metal' }));

  // Clear walls leaning out at 75° from the deck's edge to the rail.
  parts.push({
    ...prism(at(hexOutline(alliance, deckApothem)), deck, RAIL_Y, POLY, { finish: 'clear' }),
    shape: { kind: 'prism', outline: hexOutline(alliance, deckApothem), taper: railApothem / deckApothem, hollow: 0.012 },
  });

  // Steel corner posts up the walls, the rail round the top and a lower rung.
  const corner = (j: number, y: number, extra = 0): Point3 => {
    const r = (wallAt(y) + extra) / Math.cos(Math.PI / 6);
    const a = faceAngle(alliance, j) + Math.PI / 6;
    return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
  };
  const rungY = deck + 0.62;
  for (let j = 0; j < 6; j++) {
    parts.push(pipe(corner(j, deck, 0.01), corner(j, RAIL_Y, 0.02), 0.042, STEEL));
    parts.push(pipe(corner(j, RAIL_Y, 0.02), corner(j + 1, RAIL_Y, 0.02), 0.042, STEEL));
    parts.push(pipe(corner(j, rungY, 0.02), corner(j + 1, rungY, 0.02), 0.034, STEEL));
  }

  // The steam tank in the middle of the deck: a hexagonal column, with three dark windows for its pressure lights.
  const tankTop = deck + AIRSHIP.tankHeight;
  const tankApothem = AIRSHIP.tankRadius * Math.cos(Math.PI / 6);
  parts.push(prism(at(hexOutline(alliance, tankApothem)), deck, tankTop, '#b6bcc5', { finish: 'metal' }));
  for (const k of [1, 3, 5]) {
    const middle = onAirship(alliance, k, tankApothem + 0.004, 0);
    const side = onAirship(alliance, k, tankApothem + 0.004, 0, 0.1);
    const a: [number, number] = [middle[0] * 2 - side[0], middle[2] * 2 - side[2]];
    parts.push(slab(a, [side[0], side[2]], deck + 0.15, tankTop - 0.12, 0.008, '#0f172a', { ghost: true }));
  }
  parts.push(drum(cx, cz, AIRSHIP.tankRadius * 2 + 0.04, tankTop, tankTop + 0.05, STEEL, { finish: 'metal', ghost: true }));

  // The central rotor above the tank, after da Vinci's aerial screw: a mast and a canvas cone.
  const rotorY = deck + 8 * FT + 5 * IN;
  parts.push(pipe([cx, tankTop, cz], [cx, rotorY + 0.3, cz], 0.05, STEEL, { ghost: true }));
  parts.push(drum(cx, cz, 1.15, rotorY, rotorY + 0.32, '#f5f0e6', { taper: 0.12, hollow: 0.01, ghost: true, tag: rotorTag(alliance, 4) }));

  // Three smaller rotors on masts at every other corner of the rail.
  const smallRotorY = deck + 8 * FT + 0.75 * IN;
  for (const [n, j] of [1, 3, 5].entries()) {
    const foot = corner(j, RAIL_Y, 0.02);
    parts.push(pipe(foot, [foot[0], smallRotorY, foot[2]], 0.042, STEEL, { ghost: true }));
    parts.push(drum(foot[0], foot[2], 0.09, smallRotorY - 0.02, smallRotorY + 0.05, DARK_STEEL, { ghost: true }));
    for (const turn of [0.3, 0.3 + Math.PI / 2]) {
      const half = 0.42;
      parts.push({
        size: [half * 2, 0.012, 0.11],
        position: [foot[0], smallRotorY + 0.02, foot[2]],
        rotation: [0.12, turn + j, 0],
        color: '#f5f0e6',
        ghost: true,
        tag: rotorTag(alliance, n + 1),
      });
    }
  }

  // A lift on each of the three faces toward the alliance wall: steel guides, a carriage, its peg and its vision targets.
  for (const k of [-1, 0, 1]) {
    const face = deckApothem;
    for (const side of [-0.17, 0.17]) {
      parts.push(beam(onAirship(alliance, k, face + 0.02, 0, side), onAirship(alliance, k, face + 0.02, deck, side), 0.03, STEEL, { finish: 'metal' }));
      parts.push(beam(onAirship(alliance, k, face + 0.02, deck, side), onAirship(alliance, k, wallAt(deck + 0.75) + 0.02, deck + 0.75, side), 0.03, STEEL, { finish: 'metal', ghost: true }));
    }
    const plate = (y0: number, y1: number, out: number, width: number, depth: number, color: string, extra: Extra = {}) => {
      const a = onAirship(alliance, k, out, 0, -width / 2);
      const b = onAirship(alliance, k, out, 0, width / 2);
      return slab([a[0], a[2]], [b[0], b[2]], y0, y1, depth, color, extra);
    };
    // The carriage, sitting at the bottom.
    parts.push(plate(0.16, 0.5, face + 0.02, 0.3, 0.03, DARK_STEEL));
    // Its peg: a spring sticking straight out. Only drawn, so a robot can drive its gear onto it.
    parts.push(pipe(onAirship(alliance, k, face + 0.035, AIRSHIP.pegHeight), onAirship(alliance, k, face + 0.035 + AIRSHIP.pegLength, AIRSHIP.pegHeight), 0.03, '#d4d4d8', { ghost: true }));
    // Reflective strips either side of the peg.
    for (const side of [-0.105, 0.105]) {
      const a = onAirship(alliance, k, face + 0.037, 0, side - 0.0254);
      const b = onAirship(alliance, k, face + 0.037, 0, side + 0.0254);
      parts.push(slab([a[0], a[2]], [b[0], b[2]], 10.75 * IN, 10.75 * IN + 5 * IN, 0.004, '#f8fafc', { ghost: true }));
    }
  }

  // Two low HDPE barriers flanking the middle lift, from the corners either side of it straight outward.
  for (const j of [-1, 0]) {
    const a = faceAngle(alliance, j) + Math.PI / 6;
    const r = deckApothem / Math.cos(Math.PI / 6);
    const reach = 2 * FT + 0.75 * IN;
    parts.push(slab([cx + Math.cos(a) * r, cz + Math.sin(a) * r], [cx + Math.cos(a) * (r + reach), cz + Math.sin(a) * (r + reach)], 0, 6.25 * IN, 0.5 * IN, HDPE));
  }

  // A davit on each of the three faces toward the middle: an arm off the rail, a channel down to the touchpad, a dome and the rope.
  for (const k of [2, 3, 4]) {
    const tip = railApothem + 0.02 + AIRSHIP.davit;
    parts.push(beam(onAirship(alliance, k, railApothem + 0.02, RAIL_Y), onAirship(alliance, k, tip, RAIL_Y), 0.05, DARK_STEEL, { ghost: true }));
    parts.push(beam(onAirship(alliance, k, wallAt(RAIL_Y - 0.4) + 0.02, RAIL_Y - 0.4), onAirship(alliance, k, tip - 0.03, RAIL_Y - 0.02), 0.03, DARK_STEEL, { ghost: true }));
    parts.push(beam(onAirship(alliance, k, tip - 0.035, AIRSHIP.touchpad - 0.04), onAirship(alliance, k, tip - 0.035, RAIL_Y), 0.05, DARK_STEEL, { ghost: true }));
    // The touchpad: a 10 in clear plate the rope passes through.
    const pad = onAirship(alliance, k, tip, AIRSHIP.touchpad);
    parts.push({ size: [0.254, 0.012, 0.254], position: pad, rotation: [0, -faceAngle(alliance, k), 0], color: POLY, finish: 'clear', opacity: 0.55, ghost: true });
    // The dome above it, lit in the alliance's color once a robot is ready for takeoff.
    const dome = onAirship(alliance, k, tip - 0.035, RAIL_Y + 0.02);
    parts.push(drum(dome[0], dome[2], 0.13, RAIL_Y + 0.02, RAIL_Y + 0.1, LIGHT[alliance], { taper: 0.35, ghost: true, opacity: 0.85, tag: domeTag(alliance, k) }));
    // The rope, hanging from the davit's tip to the carpet, knotted at the top.
    const top = onAirship(alliance, k, tip, RAIL_Y - 0.03);
    parts.push(pipe([top[0], 0.02, top[2]], top, 0.028, '#c9a46a', { ghost: true, finish: 'paint' }));
    parts.push(drum(top[0], top[2], 0.06, RAIL_Y - 0.06, RAIL_Y - 0.0, '#b8925a', { ghost: true }));
  }

  return parts;
}

// ---------- The alliance walls, boilers and loading stations ----------

/** The two ends of a corner's diagonal face, as [x, z]: along the alliance wall first, then along the guardrail. */
function boilerCorner(alliance: Alliance): { corner: [number, number]; onWall: [number, number]; onSide: [number, number] } {
  const x = end(alliance) * HALF_LENGTH;
  return { corner: [x, HALF_WIDTH], onWall: [x, HALF_WIDTH - BOILER_LEG], onSide: [inFrom(alliance, BOILER_LEG), HALF_WIDTH] };
}

/** The return loading station on this alliance's wall, which the other alliance's human player feeds. */
function stationCorner(alliance: Alliance): { corner: [number, number]; onWall: [number, number]; onSide: [number, number] } {
  const x = end(alliance) * HALF_LENGTH;
  return { corner: [x, -HALF_WIDTH], onWall: [x, WALL_BOTTOM_Z], onSide: [inFrom(alliance, STATION_LEG_SIDE), -HALF_WIDTH] };
}

/** The unit direction from a corner's diagonal face out into the field. */
function faceNormal(a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const length = Math.hypot(dx, dz);
  let n: [number, number] = [-dz / length, dx / length];
  const mid = lerp2(a, b, 0.5);
  if (n[0] * -mid[0] + n[1] * -mid[1] < 0) n = [-n[0], -n[1]];
  return n;
}

/** Where a line parallel to a corner's face, `distance` out from it, meets the alliance wall and the guardrail. */
function acrossCorner(alliance: Alliance, a: [number, number], b: [number, number], distance: number): [[number, number], [number, number]] {
  const n = faceNormal(a, b);
  const p: [number, number] = [a[0] + n[0] * distance, a[1] + n[1] * distance];
  const dir: [number, number] = [b[0] - a[0], b[1] - a[1]];
  const wallX = end(alliance) * HALF_LENGTH;
  const sideZ = Math.sign(a[1]) * HALF_WIDTH;
  const onWall = lerp2(p, [p[0] + dir[0], p[1] + dir[1]], (wallX - p[0]) / dir[0]);
  const onSide = lerp2(p, [p[0] + dir[0], p[1] + dir[1]], (sideZ - p[1]) / dir[1]);
  return [onWall, onSide];
}

/** The boiler in the far corner: its body, the low goal's slot, the round high goal on top with its reflective rings, and the net behind. */
/**
 * Where an alliance's boiler takes fuel in. The high goal: a 21½ in tube
 * whose rim is 8 ft 1 in up, its middle 17½ in back from the face, standing
 * on the boiler's body. The low goal: a slot 2 ft 1 in wide and 8¾ in tall in
 * the middle of the face, 18 in up. The face runs from a to b, looking out along `out`.
 */
export function boilerGoals(alliance: Alliance) {
  const { onWall, onSide } = boilerCorner(alliance);
  const n = faceNormal(onWall, onSide);
  const mid = lerp2(onWall, onSide, 0.5);
  const goalHalf = (2 * FT + 1 * IN) / 2 / Math.hypot(onSide[0] - onWall[0], onSide[1] - onWall[1]);
  const high: [number, number] = [mid[0] - n[0] * (1 * FT + 5.5 * IN), mid[1] - n[1] * (1 * FT + 5.5 * IN)];
  return {
    high: { x: high[0], z: high[1], diameter: 1 * FT + 9.5 * IN, bottom: 1.86, top: 8 * FT + 1 * IN },
    low: { a: lerp2(onWall, onSide, 0.5 - goalHalf), b: lerp2(onWall, onSide, 0.5 + goalHalf), out: n, bottom: 1.5 * FT, top: 1.5 * FT + 8.75 * IN },
  };
}

function boiler(alliance: Alliance): BoxElement[] {
  const { corner, onWall, onSide } = boilerCorner(alliance);
  const n = faceNormal(onWall, onSide);
  const parts: BoxElement[] = [];
  const { high, low } = boilerGoals(alliance);
  const bodyTop = high.bottom;
  parts.push(prism([corner, onWall, onSide], 0, bodyTop, '#3a414c'));
  // Its front: an alliance-colored panel with steel edges, and the low goal's dark slot 18 in up.
  const inset = (p: [number, number], d: number): [number, number] => [p[0] + n[0] * d, p[1] + n[1] * d];
  parts.push(slab(inset(lerp2(onWall, onSide, 0.04), 0.006), inset(lerp2(onWall, onSide, 0.96), 0.006), 0.82, bodyTop - 0.08, 0.01, COLORS[alliance], { ghost: true }));
  parts.push(slab(inset(low.a, 0.007), inset(low.b, 0.007), low.bottom, low.top, 0.01, '#05070a', { ghost: true }));
  // A lip under the slot, guiding fuel in.
  parts.push(slab(inset(low.a, 0.08), inset(low.b, 0.08), low.bottom - 0.02, low.bottom, 0.17, DARK_STEEL, { finish: 'metal', ghost: true }));
  for (const p of [onWall, onSide]) parts.push(pipe([inset(p, 0.03)[0], 0, inset(p, 0.03)[1]], [inset(p, 0.03)[0], bodyTop, inset(p, 0.03)[1]], 0.05, STEEL));
  parts.push(pipe([inset(onWall, 0.03)[0], bodyTop, inset(onWall, 0.03)[1]], [inset(onSide, 0.03)[0], bodyTop, inset(onSide, 0.03)[1]], 0.05, STEEL));

  const goal: [number, number] = [high.x, high.z];
  const goalTop = high.top;
  const goalD = high.diameter;
  parts.push(drum(goal[0], goal[1], goalD, bodyTop - 0.02, goalTop, '#8b929c', { hollow: 0.025, finish: 'metal' }));
  parts.push(drum(goal[0], goal[1], goalD + 0.07, goalTop - 0.04, goalTop + 0.01, STEEL, { hollow: 0.05, finish: 'metal', ghost: true }));
  // Its two reflective rings: 4 in wide with the top edge 7 ft 4 in up, and 2 in wide topping out at 6 ft 8 in.
  parts.push(drum(goal[0], goal[1], goalD + 0.01, 7 * FT + 4 * IN - 4 * IN, 7 * FT + 4 * IN, '#f1f5f9', { hollow: 0.006, ghost: true }));
  parts.push(drum(goal[0], goal[1], goalD + 0.01, 6 * FT + 8 * IN - 2 * IN, 6 * FT + 8 * IN, '#f1f5f9', { hollow: 0.006, ghost: true }));
  // Dark inside, so the goal reads as an opening.
  parts.push(drum(goal[0], goal[1], goalD - 0.06, goalTop - 0.35, goalTop - 0.34, '#05070a', { ghost: true }));

  // The net behind, 4 ft 10 in wide and 9 ft 11 in tall. It stands closer than on the real field (4 ft 6¾ in
  // back), just behind the corner, so fuel that goes past the goal hits it and drops back onto the boiler.
  const netGap = 0.25;
  const back = inset(goal, -(goalD / 2 + netGap));
  const along: [number, number] = [onSide[0] - onWall[0], onSide[1] - onWall[1]];
  const alongLength = Math.hypot(along[0], along[1]);
  const u: [number, number] = [along[0] / alongLength, along[1] / alongLength];
  const half = (4 * FT + 10 * IN) / 2 / alongLength;
  const netTop = 9 * FT + 11 * IN;
  parts.push(slab([back[0] - along[0] * half, back[1] - along[1] * half], [back[0] + along[0] * half, back[1] + along[1] * half], bodyTop, netTop, 0.03, '#1f2937', { net: true }));
  parts.push(pipe([back[0] - along[0] * half, bodyTop, back[1] - along[1] * half], [back[0] - along[0] * half, netTop + 0.03, back[1] - along[1] * half], 0.05, STEEL, { ghost: true }));
  parts.push(pipe([back[0] + along[0] * half, bodyTop, back[1] + along[1] * half], [back[0] + along[0] * half, netTop + 0.03, back[1] + along[1] * half], 0.05, STEEL, { ghost: true }));
  // Felt but not drawn: the boiler's top slopes down from under the net to its face, so fuel dropping onto it
  // rolls off into the field, and a wedge behind the goal sends it round either side of the goal.
  const roofBack = inset(goal, -(goalD / 2 + netGap + 0.05));
  const roofFront = inset(lerp2(onWall, onSide, 0.5), 0.02);
  const roof = beam([roofBack[0], bodyTop + 0.3, roofBack[1]], [roofFront[0], bodyTop + 0.02, roofFront[1]], 0.03, '#3a414c', { hidden: true });
  parts.push({ ...roof, size: [roof.size[0], 0.03, alongLength + 0.6] });
  const behind = inset(goal, -(goalD / 2 - 0.05));
  const wedge: [number, number][] = [
    [behind[0] + u[0] * 0.25, behind[1] + u[1] * 0.25],
    [behind[0] - u[0] * 0.25, behind[1] - u[1] * 0.25],
    inset(goal, -(goalD / 2 + netGap)),
  ];
  // Narrowing to a point at its top, so nothing rests on it.
  parts.push(prism(wedge, bodyTop, goalTop - 0.1, '#3a414c', { hidden: true, shape: { kind: 'prism', outline: [], taper: 0.05 } }));
  return parts;
}

/**
 * A clear loading-station panel from a to b (as [x, z]) with openings
 * 7½ in tall and 2 ft 1 in up, each given as fractions [from, to] of the
 * panel's width, and a sloped shelf behind each, 18° down toward its opening.
 */
function stationPanel(a: [number, number], b: [number, number], openings: [number, number][], accent: string): BoxElement[] {
  const parts: BoxElement[] = [];
  const low = 2 * FT + 1 * IN;
  const high = low + 7.5 * IN;
  const n = faceNormal(a, b);
  const out = (p: [number, number], d: number): [number, number] => [p[0] - n[0] * d, p[1] - n[1] * d];
  const clear = { finish: 'clear' as const };
  parts.push(slab(out(a, 0.006), out(b, 0.006), 0, low, 0.012, POLY, clear));
  parts.push(slab(out(a, 0.006), out(b, 0.006), high, WALL.top, 0.012, POLY, clear));
  // Between the openings, at their height.
  const edges = [0, ...openings.flat(), 1];
  for (let i = 0; i < edges.length; i += 2) {
    if (edges[i + 1] - edges[i] > 0.001) parts.push(slab(out(lerp2(a, b, edges[i]), 0.006), out(lerp2(a, b, edges[i + 1]), 0.006), low, high, 0.012, POLY, clear));
  }
  // The aluminium frame: posts at each end and a bar along the top, and a band in the feeding alliance's color.
  for (const p of [a, b]) {
    const q = out(p, 0.025);
    parts.push(beam([q[0], 0, q[1]], [q[0], WALL.top, q[1]], 0.05, ALUMINIUM, { finish: 'metal', ghost: true }));
  }
  parts.push(beam([out(a, 0.025)[0], WALL.top, out(a, 0.025)[1]], [out(b, 0.025)[0], WALL.top, out(b, 0.025)[1]], 0.05, ALUMINIUM, { finish: 'metal', ghost: true }));
  parts.push(slab(out(a, 0.014), out(b, 0.014), high + 0.04, high + 0.14, 0.004, accent, { ghost: true }));
  // A shelf behind each opening, rising 18° away from it to 3 ft 7⅝ in, and a backboard at its top.
  const shelfLength = 3 * FT;
  const rise = Math.sin((18 * Math.PI) / 180) * shelfLength;
  const run = Math.cos((18 * Math.PI) / 180) * shelfLength;
  const shelfTop = 3 * FT + 7.625 * IN;
  for (const [from, to] of openings) {
    const m = lerp2(a, b, (from + to) / 2);
    const width = Math.hypot(b[0] - a[0], b[1] - a[1]) * (to - from);
    const inner = out(m, 0.02);
    const outer = out(m, 0.02 + run);
    const shelf = beam([inner[0], shelfTop - rise, inner[1]], [outer[0], shelfTop, outer[1]], 0.012, '#a3aab4', { finish: 'metal', ghost: true });
    parts.push({ ...shelf, size: [shelf.size[0], 0.012, width] });
    const along: [number, number] = [(b[0] - a[0]) / Math.hypot(b[0] - a[0], b[1] - a[1]), (b[1] - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1])];
    parts.push(
      slab(
        [outer[0] - (along[0] * width) / 2, outer[1] - (along[1] * width) / 2],
        [outer[0] + (along[0] * width) / 2, outer[1] + (along[1] * width) / 2],
        shelfTop - 0.02,
        shelfTop + 0.45,
        0.012,
        '#e5e7eb',
        { ghost: true },
      ),
    );
  }
  return parts;
}

/** The steam pipe: along the top of the wall from the boiler to the overflow loading station, then across to the airship. */
function steamPipe(alliance: Alliance): BoxElement[] {
  const e = end(alliance);
  const x = e * (HALF_LENGTH - 0.05);
  const y = WALL.top + 0.05;
  const turn = (OVERFLOW[0] + OVERFLOW[1]) / 2;
  const [ax, az] = airshipAt(alliance);
  const style = { finish: 'clear' as const, opacity: 0.5, ghost: true, tag: `steam-${alliance}` };
  const toward = Math.atan2(az - turn, ax - x);
  const stop: Point3 = [ax - Math.cos(toward) * (AIRSHIP.tankRadius + 0.02), y + 0.25, az - Math.sin(toward) * (AIRSHIP.tankRadius + 0.02)];
  // With no driver station wall under it, the pipe along the end of the field stands on posts.
  const from = HALF_WIDTH - BOILER_LEG + 0.1;
  const posts = [0, 1, 2, 3].map((i) => from + ((turn - from) * i) / 3);
  return [
    pipe([x, y, from], [x, y, turn], 2.375 * IN, LIGHT[alliance], style),
    pipe([x, y, turn], stop, 2.375 * IN, LIGHT[alliance], style),
    ...posts.map((z) => pipe([x + e * 0.03, 0, z], [x + e * 0.03, y - 0.03, z], 0.04, ALUMINIUM, { finish: 'metal' as const, ghost: true })),
  ];
}

function allianceWall(alliance: Alliance): BoxElement[] {
  // The driver stations are left out: only the loading stations and the boiler stand at the end of the field,
  // so fuel rolls in and out between them. Felt but not drawn: a low kerb well back, so fuel that rolls out stops there.
  const parts: BoxElement[] = [];
  const x = end(alliance) * HALF_LENGTH;
  parts.push({ size: [0.2, 0.3, FIELD.width + 2], position: [end(alliance) * (HALF_LENGTH + 3), 0.15, 0], color: '#000000', hidden: true });
  // The overflow loading station, between the second and third player stations, with one opening.
  const edge = (2.5 * IN) / OVERFLOW_WIDTH;
  parts.push(...stationPanel([x, OVERFLOW[1]], [x, OVERFLOW[0]], [[edge, 1 - edge]], COLORS[alliance]));
  // The return loading station across the corner, fed by the other alliance, with two openings.
  const station = stationCorner(alliance);
  const edge2 = (1.875 * IN) / STATION_PANEL;
  const open = (2 * FT) / STATION_PANEL;
  parts.push(...stationPanel(station.onWall, station.onSide, [[edge2, edge2 + open], [1 - edge2 - open, 1 - edge2]], COLORS[otherAlliance(alliance)]));
  // Felt but not drawn: the corner behind its panel.
  parts.push(prism([station.corner, station.onSide, station.onWall], 0, WALL.top, POLY, { hidden: true }));
  // The match timer on top of it.
  const top = lerp2(station.onWall, station.onSide, 0.5);
  parts.push({ ...slab(station.onWall, station.onSide, WALL.top + 0.05, WALL.top + 0.35, 0.08, '#0b0f17', { ghost: true }), size: [0.5, 0.3, 0.08], position: [top[0], WALL.top + 0.2, top[1]] });
  parts.push(...boiler(alliance));
  parts.push(...steamPipe(alliance));
  return parts;
}

// ---------- The guardrails and hoppers along the sides ----------

/** The guardrail: aluminium extrusion along the bottom and top with clear polycarbonate between, and posts. Felt through the field's plain perimeter. */
function guardrail(side: 1 | -1): BoxElement[] {
  const z = side * (HALF_WIDTH + 0.006);
  const leg = side > 0 ? BOILER_LEG : STATION_LEG_SIDE;
  const x0 = -HALF_LENGTH + leg;
  const x1 = HALF_LENGTH - leg;
  const h = FIELD.wallHeight;
  const ghost = { ghost: true };
  const parts: BoxElement[] = [
    slab([x0, z], [x1, z], 0.05, h - 0.04, 0.012, POLY, { finish: 'clear', ...ghost }),
    beam([x0, 0.025, z + side * 0.02], [x1, 0.025, z + side * 0.02], 0.05, ALUMINIUM, { finish: 'metal', ...ghost }),
    beam([x0, h - 0.02, z + side * 0.02], [x1, h - 0.02, z + side * 0.02], 0.045, ALUMINIUM, { finish: 'metal', ...ghost }),
  ];
  const posts = 8;
  for (let i = 0; i <= posts; i++) {
    const x = x0 + ((x1 - x0) * i) / posts;
    parts.push(beam([x, 0, z + side * 0.03], [x, h, z + side * 0.03], 0.04, ALUMINIUM, { finish: 'metal', ...ghost }));
  }
  return parts;
}

/** The hoppers: pairs of clear bins just outside the guardrail, as [near x, far x] along the field and which side. */
export const HOPPERS: { x0: number; side: 1 | -1 }[] = (() => {
  const width = 2 * (2 * FT + 2.5 * IN);
  const table = 13 * FT + 9.5 * IN;
  const far = 6 * FT + 6.5 * IN;
  return [
    { x0: -HALF_LENGTH + table, side: -1 },
    { x0: HALF_LENGTH - table - width, side: -1 },
    { x0: -HALF_LENGTH + far, side: 1 },
    { x0: HALF_LENGTH - far - width, side: 1 },
    { x0: -width / 2, side: 1 },
  ];
})();
export const HOPPER = { width: 2 * FT + 2.5 * IN, depth: 1 * FT + 11.25 * IN, height: 3 * FT + 10 * IN };

function hopper({ x0, side }: { x0: number; side: 1 | -1 }): BoxElement[] {
  const parts: BoxElement[] = [];
  const { width, depth, height } = HOPPER;
  const z = side * (HALF_WIDTH + 0.06 + depth / 2);
  for (const i of [0, 1]) {
    const x = x0 + width * (i + 0.5);
    const outline: [number, number][] = [
      [-width / 2 + 0.01, -depth / 2],
      [width / 2 - 0.01, -depth / 2],
      [width / 2 - 0.01, depth / 2],
      [-width / 2 + 0.01, depth / 2],
    ];
    parts.push({ size: [width, height, depth], position: [x, height / 2, z], color: POLY, finish: 'clear', shape: { kind: 'prism', outline, hollow: 0.01 }, ghost: true });
    for (const [dx, dz] of outline) parts.push(beam([x + dx, 0, z + dz], [x + dx, height, z + dz], 0.03, ALUMINIUM, { finish: 'metal', ghost: true }));
    parts.push(beam([x - width / 2, height, z + side * (depth / 2)], [x + width / 2, height, z + side * (depth / 2)], 0.03, ALUMINIUM, { finish: 'metal', ghost: true }));
    // The panel on the guardrail a robot pushes to tip the bin's floor, standing 1½ in proud of the rail.
    const panelZ = side * (HALF_WIDTH - 0.02);
    parts.push(slab([x - (1 * FT + 10 * IN) / 2, panelZ], [x + (1 * FT + 10 * IN) / 2, panelZ], 2 * IN, 2 * IN + 1 * FT + 3 * IN, 0.04, '#e2e8f0'));
  }
  return parts;
}

// ---------- Tape on the carpet ----------

function lines(): BoxElement[] {
  const parts: BoxElement[] = [];
  for (const alliance of ['blue', 'red'] as Alliance[]) {
    // The base line, green, right across.
    parts.push(tape([inFrom(alliance, BASE_LINE), -HALF_WIDTH], [inFrom(alliance, BASE_LINE), HALF_WIDTH], GREEN_TAPE));
    // The launchpad line along the airship's far edge.
    parts.push(tape([inFrom(alliance, LAUNCHPAD_LINE), -HALF_WIDTH], [inFrom(alliance, LAUNCHPAD_LINE), HALF_WIDTH], COLORS[alliance]));
    // The key in front of the boiler: its tape's far edge 4 ft 4 in out from the boiler's face.
    const boilerAt = boilerCorner(alliance);
    parts.push(tape(...acrossCorner(alliance, boilerAt.onWall, boilerAt.onSide, 4 * FT + 4 * IN - TAPE / 2), COLORS[alliance]));
    // The retrieval zone in front of the return loading station, for the other alliance: 3 ft 6 in out.
    const station = stationCorner(alliance);
    parts.push(tape(...acrossCorner(alliance, station.onWall, station.onSide, 3.5 * FT - TAPE / 2), COLORS[otherAlliance(alliance)]));
  }
  return parts;
}

/** Beyond the field: the scoring table along the near side. */
function surroundings(): BoxElement[] {
  return [
    { size: [4.2, 0.76, 0.8], position: [0, 0.38, -(HALF_WIDTH + 1.4)], color: '#1f2937', ghost: true },
    { size: [4.2, 0.03, 0.85], position: [0, 0.775, -(HALF_WIDTH + 1.4)], color: '#e5e7eb', ghost: true },
  ];
}

export function statics(): BoxElement[] {
  return [
    ...airship('blue'),
    ...airship('red'),
    ...allianceWall('blue'),
    ...allianceWall('red'),
    ...guardrail(1),
    ...guardrail(-1),
    ...HOPPERS.flatMap(hopper),
    ...lines(),
    ...surroundings(),
  ];
}

// ---------- Where things are, for the rules ----------

/** Each alliance's three lift pegs, on the faces of its airship toward its wall. */
export const PEGS: Peg[] = (['blue', 'red'] as Alliance[]).flatMap((alliance) =>
  [-1, 0, 1].map((k) => {
    const a = faceAngle(alliance, k);
    const tip = onAirship(alliance, k, AIRSHIP.deckApothem + 0.035 + AIRSHIP.pegLength, AIRSHIP.pegHeight);
    return { alliance, x: tip[0], y: tip[1], z: tip[2], out: { x: Math.cos(a), z: Math.sin(a) }, length: AIRSHIP.pegLength };
  }),
);


/** Each alliance's three ropes, hanging from the davits on the faces of its airship toward the middle of the field, and the face each is on. */
export const ROPES: { alliance: Alliance; k: number; x: number; z: number }[] = (['blue', 'red'] as Alliance[]).flatMap((alliance) =>
  [2, 3, 4].map((k) => {
    const at = onAirship(alliance, k, AIRSHIP.railApothem + 0.02 + AIRSHIP.davit, 0);
    return { alliance, k, x: at[0], z: at[2] };
  }),
);

/** How high the underside of each touchpad is: it is a 1/2 in plate, 4 ft 10 in up. */
export const TOUCHPAD_UNDERSIDE = AIRSHIP.touchpad - 0.006;

/** The ropes, as towers robots climb, up to the touchpad. Its rungs are not used. */
export const ropeTowers: Tower[] = ROPES.map(({ alliance, x, z }) => ({ alliance, x, z, rungs: [9, 9, 9], rope: true, touchpad: TOUCHPAD_UNDERSIDE }));

/** How far a point is in front of the line from a to b, on the side `out` points to. */
const inFront = (a: [number, number], out: [number, number], x: number, z: number): number => (x - a[0]) * out[0] + (z - a[1]) * out[1];

/** Whether a point is in an alliance's key: the floor in front of its boiler, out to the far edge of the tape 4 ft 4 in from its face. */
export function inKey(alliance: Alliance, x: number, z: number): boolean {
  const { onWall, onSide } = boilerCorner(alliance);
  return inFront(onWall, faceNormal(onWall, onSide), x, z) < 4 * FT + 4 * IN;
}

/**
 * The return loading station an alliance's robots load from, across the far
 * corner of the other alliance's wall: the middle of each of its two openings,
 * how high, and the way its panel faces into the field.
 */
export function loadingStation(alliance: Alliance) {
  const { onWall, onSide } = stationCorner(otherAlliance(alliance));
  const edge = (1.875 * IN) / STATION_PANEL;
  const open = (2 * FT) / STATION_PANEL;
  return {
    openings: [lerp2(onWall, onSide, edge + open / 2), lerp2(onWall, onSide, 1 - edge - open / 2)],
    height: 2 * FT + 1 * IN + 3.75 * IN,
    out: faceNormal(onWall, onSide),
    onWall,
  };
}

/** Whether a point is in an alliance's retrieval zone, in front of the loading station it loads from, out 3 ft 6 in. */
export function inRetrievalZone(alliance: Alliance, x: number, z: number): boolean {
  const station = loadingStation(alliance);
  return inFront(station.onWall, station.out, x, z) < 3.5 * FT;
}

/** Whether a point is in an alliance's launchpad: between its wall and its launchpad line. */
export const inLaunchpad = (alliance: Alliance, x: number): boolean => end(alliance) * x > HALF_LENGTH - LAUNCHPAD_LINE;

/** Whether a point is past an alliance's base line, out from its wall. */
export const pastBaseLine = (alliance: Alliance, x: number): boolean => end(alliance) * x < HALF_LENGTH - BASE_LINE;

/**
 * Each hopper bin: the middle of the panel on the guardrail a robot pushes to
 * dump it, how wide that panel is, which side of the field it is on, and where
 * the bin's fuel comes over the rail.
 */
export const HOPPER_BINS = HOPPERS.flatMap(({ x0, side }) =>
  [0, 1].map((i) => ({
    x: x0 + HOPPER.width * (i + 0.5),
    z: side * (HALF_WIDTH - 0.02),
    width: 1 * FT + 10 * IN,
    side,
    pour: { y: HOPPER.height + 0.05, z: side * (HALF_WIDTH - 0.08) },
  })),
);

/** Fuel: a 5 in whiffle ball, 76 g, in whiffle-ball yellow. */
export const FUEL = { radius: 2.5 * IN, mass: 0.076, color: '#d0e74e' };
/** Gears: gold, 11 in across, 2 in thick. */
export const GEAR = { radius: 5.5 * IN, thickness: 2 * IN, mass: 0.52, color: '#e8a90c' };

// ---------- Starting and the map ----------

/** Robots start against their alliance wall, between the boiler and the return loading station. */
export const spawns: Spawn[] = [
  { x: -HALF_LENGTH + 0.5, z: WALL_TOP_Z - 1.5 * PLAYER_STATION, yaw: 0, alliance: 'blue' },
  { x: HALF_LENGTH - 0.5, z: WALL_TOP_Z - 1.5 * PLAYER_STATION, yaw: Math.PI, alliance: 'red' },
];

/** Where a robot may start: in its launchpad, inside the base line, clear of the corners. */
export function startAreas(alliance: Alliance): Area[] {
  const a = inFrom(alliance, 0);
  const b = inFrom(alliance, BASE_LINE);
  return [{ minX: Math.min(a, b), maxX: Math.max(a, b), minZ: WALL_BOTTOM_Z, maxZ: WALL_TOP_Z }];
}

/** A starting robot must touch its alliance wall. */
export function startZone(alliance: Alliance): Area {
  const x = inFrom(alliance, 0);
  return { minX: Math.min(x, inFrom(alliance, 0.03)), maxX: Math.max(x, inFrom(alliance, 0.03)), minZ: -HALF_WIDTH, maxZ: HALF_WIDTH };
}

export function startMap(): MapMark[] {
  const marks: MapMark[] = [];
  for (const alliance of ['blue', 'red'] as Alliance[]) {
    const wall = inFrom(alliance, 0);
    const pad = inFrom(alliance, LAUNCHPAD_LINE);
    const b = boilerCorner(alliance);
    const s = stationCorner(alliance);
    marks.push({
      kind: 'polygon',
      style: 'zone',
      alliance,
      points: [b.onWall, b.onSide, [pad, HALF_WIDTH], [pad, -HALF_WIDTH], s.onSide, s.onWall],
    });
    marks.push({ kind: 'line', style: 'line', alliance, from: [inFrom(alliance, BASE_LINE), -HALF_WIDTH], to: [inFrom(alliance, BASE_LINE), HALF_WIDTH] });
    const [cx, cz] = airshipAt(alliance);
    marks.push({ kind: 'polygon', style: 'element', alliance, points: hexOutline(alliance, AIRSHIP.deckApothem).map(([x, z]) => [x + cx, z + cz]) });
    marks.push({ kind: 'polygon', style: 'element', alliance, points: [b.corner, b.onWall, b.onSide] });
    marks.push({ kind: 'polygon', style: 'element', alliance: otherAlliance(alliance), points: [s.corner, s.onSide, s.onWall] });
    marks.push({ kind: 'line', style: 'station', alliance, from: [wall, OVERFLOW[0]], to: [wall, OVERFLOW[1]] });
    for (const k of [2, 3, 4]) {
      const rope = onAirship(alliance, k, AIRSHIP.railApothem + 0.02 + AIRSHIP.davit, 0);
      marks.push({ kind: 'circle', style: 'dot', alliance, at: [rope[0], rope[2]], radius: 0.1 });
    }
  }
  return marks;
}
