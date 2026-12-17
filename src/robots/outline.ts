import { bumpersOf } from './chassis';
import type { ChassisDef } from './types';

// A frame's shape seen from above. Any of its four corners can be cut off:
// chamfered (a straight cut across the corner) or rounded. The bumpers follow
// the frame round its cut corners. Points are in the robot's own space: x runs
// back (-) to front (+), z runs left (-) to right (+).

export interface Point {
  x: number;
  z: number;
}

export type CornerName = 'cornerFL' | 'cornerFR' | 'cornerBR' | 'cornerBL';

/** The four corners in order round the frame: front-left, front-right, back-right, back-left. */
const CORNERS: { key: CornerName; x: number; z: number; in: Point; out: Point }[] = [
  // At each corner the outline arrives along one side and leaves along the next.
  { key: 'cornerFL', x: 1, z: -1, in: { x: 1, z: 0 }, out: { x: 0, z: 1 } },
  { key: 'cornerFR', x: 1, z: 1, in: { x: 0, z: 1 }, out: { x: -1, z: 0 } },
  { key: 'cornerBR', x: -1, z: 1, in: { x: -1, z: 0 }, out: { x: 0, z: -1 } },
  { key: 'cornerBL', x: -1, z: -1, in: { x: 0, z: -1 }, out: { x: 1, z: 0 } },
];

/** Straight pieces a rounded corner is drawn and simulated with. */
const ARC_PIECES = 6;

/** A box's corner cuts, as a frame or a mechanism gives them. */
export interface CornerCuts {
  cornerStyle?: 'chamfer' | 'round';
  cornerFL?: number;
  cornerFR?: number;
  cornerBR?: number;
  cornerBL?: number;
  /**
   * The angle of each cut from the front and back edges, in degrees. At 45° a cut takes
   * as much off the side as off the front or back; steeper takes more off the side.
   */
  cornerAngle?: number;
}

/** How much further along the sides than along the front and back each cut runs. */
export function cutSlope(cuts: CornerCuts): number {
  const angle = typeof cuts.cornerAngle === 'number' && Number.isFinite(cuts.cornerAngle) ? cuts.cornerAngle : 45;
  // Exactly 1 at 45°, where tan comes out a hair under.
  return angle === 45 ? 1 : Math.tan((Math.min(75, Math.max(15, angle)) * Math.PI) / 180);
}

/**
 * How much is cut off each corner of a box this long and wide, measured along the front
 * or back, each no more than half of it, nor running more than half way along the side.
 */
export function boxCuts(length: number, width: number, cuts: CornerCuts): Record<CornerName, number> {
  const most = Math.max(0, Math.min(width / 2 - 0.005, (length / 2 - 0.005) / cutSlope(cuts)));
  const cut = (value: number | undefined) => Math.max(0, Math.min(most, value ?? 0));
  return {
    cornerFL: cut(cuts.cornerFL),
    cornerFR: cut(cuts.cornerFR),
    cornerBR: cut(cuts.cornerBR),
    cornerBL: cut(cuts.cornerBL),
  };
}

/** How much is cut off each corner of the frame. */
export function cornerCuts(chassis: ChassisDef): Record<CornerName, number> {
  return boxCuts(chassis.length, chassis.width, chassis);
}

/** Whether a box has any corner cut off. */
export const hasCuts = (length: number, width: number, cuts: CornerCuts): boolean =>
  Object.values(boxCuts(length, width, cuts)).some((cut) => cut > 0.001);

/** Whether the frame has any corner cut off. A round frame is a disc instead. */
export function hasShapedCorners(chassis: ChassisDef): boolean {
  if (chassis.round) return false;
  return Object.values(cornerCuts(chassis)).some((cut) => cut > 0.001);
}

/** The frame's outline, going round from the front-left corner. */
export function frameOutline(chassis: ChassisDef): Point[] {
  return boxOutline(chassis.length, chassis.width, chassis);
}

/** The outline of a box this long and wide, centred on its middle, with its corners cut. */
export function boxOutline(length: number, width: number, given: CornerCuts): Point[] {
  const cuts = boxCuts(length, width, given);
  const slope = cutSlope(given);
  const rounded = given.cornerStyle === 'round';
  const points: Point[] = [];
  for (const corner of CORNERS) {
    const at = { x: (corner.x * length) / 2, z: (corner.z * width) / 2 };
    const cut = cuts[corner.key];
    if (cut <= 0.001) {
      points.push(at);
      continue;
    }
    // How far the cut runs back along the side it arrives on, and on along the one it leaves on:
    // `cut` along the front or back, further along a side for a steeper cut.
    const back = corner.in.x !== 0 ? cut * slope : cut;
    const on = corner.out.x !== 0 ? cut * slope : cut;
    if (!rounded) {
      // A straight cut from one side to the next.
      points.push({ x: at.x - corner.in.x * back, z: at.z - corner.in.z * back });
      points.push({ x: at.x + corner.out.x * on, z: at.z + corner.out.z * on });
      continue;
    }
    // A quarter circle (or ellipse, for a cut that is not at 45°), tangent to both sides.
    const centre = { x: at.x + corner.out.x * on - corner.in.x * back, z: at.z + corner.out.z * on - corner.in.z * back };
    for (let i = 0; i <= ARC_PIECES; i++) {
      const t = (i / ARC_PIECES) * (Math.PI / 2);
      points.push({
        x: centre.x - corner.out.x * on * Math.cos(t) + corner.in.x * back * Math.sin(t),
        z: centre.z - corner.out.z * on * Math.cos(t) + corner.in.z * back * Math.sin(t),
      });
    }
  }
  return withoutRepeats(points);
}

/**
 * The outline of the bumpers round the frame. Each stretch of frame is pushed
 * out by its side's bumper: a cut across a corner by a blend of the two sides
 * it joins. Sides with no bumper stay where they are.
 */
export function bumperOutline(chassis: ChassisDef): Point[] {
  return withoutRepeats(bumperStations(chassis).map((station) => station.outer));
}

/** A point on the frame's outline and the point on the bumper's outside beside it. */
export interface Station {
  inner: Point;
  outer: Point;
}

/** Points a round frame's outline is drawn with, when its bumper is cut into pieces. */
const RING_POINTS = 48;

/**
 * The bumper round the frame as pairs of points, from the front-left corner
 * clockwise seen from above: each point of the frame's outline with the
 * bumper's outside beside it. With rounded bumper corners each outside corner
 * is an arc, every point of it paired with the frame's corner.
 */
export function bumperStations(chassis: ChassisDef): Station[] {
  const bumpers = bumpersOf(chassis);
  if (chassis.round) {
    const radius = chassis.length / 2;
    return Array.from({ length: RING_POINTS }, (_, i) => {
      // From the front, clockwise seen from above: toward the right (+z) first.
      const angle = (i / RING_POINTS) * Math.PI * 2;
      const dir = { x: Math.cos(angle), z: Math.sin(angle) };
      return {
        inner: { x: dir.x * radius, z: dir.z * radius },
        outer: { x: dir.x * (radius + bumpers.front), z: dir.z * (radius + bumpers.front) },
      };
    });
  }
  const { outer, pushes } = pushedOutline(chassis);
  const frame = frameOutline(chassis);
  const stations = frame.map((inner, i) => ({ inner, outer: outer[i] }));
  return chassis.bumperCorners === 'round' ? roundCorners(stations, pushes) : stations;
}

/**
 * Rounds each outside corner of the bumper with an arc as big as the thinner
 * of the two sides it joins. Corners beside a bare side stay as they are.
 */
function roundCorners(stations: Station[], pushes: number[]): Station[] {
  const n = stations.length;
  const rounded: Station[] = [];
  stations.forEach((station, i) => {
    // pushes[i] is the edge leaving this point; the one before arrives at it.
    const radius = Math.min(pushes[(i - 1 + n) % n], pushes[i]);
    const at = station.outer;
    const before = stations[(i - 1 + n) % n].outer;
    const after = stations[(i + 1) % n].outer;
    const inLength = Math.hypot(at.x - before.x, at.z - before.z);
    const outLength = Math.hypot(after.x - at.x, after.z - at.z);
    if (radius <= 0.002 || inLength < 1e-6 || outLength < 1e-6) {
      rounded.push(station);
      return;
    }
    const d1 = { x: (at.x - before.x) / inLength, z: (at.z - before.z) / inLength };
    const d2 = { x: (after.x - at.x) / outLength, z: (after.z - at.z) / outLength };
    const turn = Math.acos(Math.max(-1, Math.min(1, d1.x * d2.x + d1.z * d2.z)));
    if (turn < 0.05) {
      rounded.push(station);
      return;
    }
    // Where the arc meets each side, no further along than half of either side.
    const tan = Math.tan(turn / 2);
    const along = Math.min(radius * tan, inLength / 2, outLength / 2);
    const r = along / tan;
    const start = { x: at.x - d1.x * along, z: at.z - d1.z * along };
    // Inward is the side the outline turns toward.
    let inward = { x: -d1.z, z: d1.x };
    if (inward.x * d2.x + inward.z * d2.z < 0) inward = { x: -inward.x, z: -inward.z };
    const centre = { x: start.x + inward.x * r, z: start.z + inward.z * r };
    const from = Math.atan2(start.z - centre.z, start.x - centre.x);
    const end = { x: at.x + d2.x * along, z: at.z + d2.z * along };
    let sweep = Math.atan2(end.z - centre.z, end.x - centre.x) - from;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    const pieces = Math.max(2, Math.ceil((Math.abs(sweep) / (Math.PI / 2)) * ARC_PIECES));
    for (let j = 0; j <= pieces; j++) {
      const angle = from + (sweep * j) / pieces;
      rounded.push({ inner: station.inner, outer: { x: centre.x + r * Math.cos(angle), z: centre.z + r * Math.sin(angle) } });
    }
  });
  return rounded;
}

/** The bumper's outside beside each point of the frame's outline, and how far out each edge of the frame is pushed. */
function pushedOutline(chassis: ChassisDef): { outer: Point[]; pushes: number[] } {
  const frame = frameOutline(chassis);
  const bumpers = bumpersOf(chassis);
  const n = frame.length;
  // Each edge's outward direction and how far it is pushed out.
  const edges = frame.map((from, i) => {
    const to = frame[(i + 1) % n];
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const size = Math.hypot(dx, dz);
    // The outline goes clockwise seen from above, so outward is to the left of travel.
    let normal = { x: dz / size, z: -dx / size };
    const middle = { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 };
    if (normal.x * middle.x + normal.z * middle.z < 0) normal = { x: -normal.x, z: -normal.z };
    const along = normal.x ** 2 * (normal.x > 0 ? bumpers.front : bumpers.back);
    const across = normal.z ** 2 * (normal.z > 0 ? bumpers.right : bumpers.left);
    return { from, normal, push: along + across };
  });
  // Each corner of the bumper is where its two pushed-out edges meet.
  const outer = edges.map((edge, i) => {
    const before = edges[(i - 1 + n) % n];
    return meet(
      { x: before.from.x + before.normal.x * before.push, z: before.from.z + before.normal.z * before.push },
      { x: -before.normal.z, z: before.normal.x },
      { x: edge.from.x + edge.normal.x * edge.push, z: edge.from.z + edge.normal.z * edge.push },
      { x: -edge.normal.z, z: edge.normal.x },
      { x: edge.from.x + ((before.normal.x + edge.normal.x) / 2) * edge.push, z: edge.from.z + ((before.normal.z + edge.normal.z) / 2) * edge.push },
    );
  });
  return { outer, pushes: edges.map((edge) => edge.push) };
}

/**
 * How far in from each straight side the wheels must sit so they stay inside
 * the cut corners, at least the usual inset.
 */
export function wheelInset(chassis: ChassisDef, usual: number): number {
  if (!hasShapedCorners(chassis)) return usual;
  const slope = cutSlope(chassis);
  const deepest = Math.max(...Object.values(cornerCuts(chassis)));
  if (chassis.cornerStyle === 'round') {
    // The wheel's centre must be `usual` inside the arc, taken as a circle as big as the larger way the cut runs.
    const size = deepest * Math.max(1, slope);
    return Math.max(usual, size - (size - usual) / Math.SQRT2);
  }
  // The wheel's centre, as far in from the front or back as from the side, must be `usual` inside the straight cut.
  return Math.max(usual, (slope * deepest + usual * Math.hypot(1, slope)) / (1 + slope));
}

/** Where two lines meet, each given by a point and a direction; `fallback` when they are parallel. */
function meet(a: Point, da: Point, b: Point, db: Point, fallback: Point): Point {
  const cross = da.x * db.z - da.z * db.x;
  if (Math.abs(cross) < 1e-9) return fallback;
  const t = ((b.x - a.x) * db.z - (b.z - a.z) * db.x) / cross;
  return { x: a.x + da.x * t, z: a.z + da.z * t };
}

function withoutRepeats(points: Point[]): Point[] {
  return points.filter((point, i) => {
    const next = points[(i + 1) % points.length];
    return Math.hypot(point.x - next.x, point.z - next.z) > 1e-6;
  });
}
