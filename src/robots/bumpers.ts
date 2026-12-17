import { bumperStations, type Point, type Station } from './outline';
import { MAX_BUMPER_GAPS } from './spec';
import type { BumperGap, ChassisDef } from './types';

// A bumper with openings in it, such as in front of an intake, is cut into
// stretches. Each stretch is a run of the bumper's stations (a point on the
// frame paired with the bumper's outside beside it) with no gap in it.

export type BumperSide = 'front' | 'back' | 'left' | 'right';

const SIDES: Record<BumperSide, { normal: Point; across: 'x' | 'z'; key: keyof ChassisDef }> = {
  front: { normal: { x: 1, z: 0 }, across: 'z', key: 'bumperGapsFront' },
  back: { normal: { x: -1, z: 0 }, across: 'z', key: 'bumperGapsBack' },
  left: { normal: { x: 0, z: -1 }, across: 'x', key: 'bumperGapsLeft' },
  right: { normal: { x: 0, z: 1 }, across: 'x', key: 'bumperGapsRight' },
};

const SIDE_NAMES = Object.keys(SIDES) as BumperSide[];

/**
 * A stretch of bumper facing within about 53° of a side counts as on that side, so a gap
 * there cuts a corner cut at 45°, but not the steeper sides of a hexagon.
 */
const FACING = 0.6;

/** A stretch of bumper facing within about 11° of a side is part of its straight face, where the team number can go. */
const STRAIGHT = 0.98;

/** The gaps in each side of the bumper, from untrusted data: finite numbers, at most a few a side. */
export function bumperGaps(chassis: ChassisDef): Record<BumperSide, BumperGap[]> {
  const read = (raw: unknown): BumperGap[] =>
    (Array.isArray(raw) ? raw : [])
      .filter((gap): gap is BumperGap => typeof gap?.at === 'number' && typeof gap?.width === 'number')
      .filter((gap) => Number.isFinite(gap.at) && Number.isFinite(gap.width) && gap.width > 0.01)
      .slice(0, MAX_BUMPER_GAPS);
  return Object.fromEntries(SIDE_NAMES.map((side) => [side, read(chassis[SIDES[side].key])])) as Record<BumperSide, BumperGap[]>;
}

export const hasBumperGaps = (chassis: ChassisDef): boolean => Object.values(bumperGaps(chassis)).some((gaps) => gaps.length > 0);

/** Whether the bumper's outline differs from a plain box round the frame, its corners rounded. */
export const roundBumperCorners = (chassis: ChassisDef): boolean => !chassis.round && chassis.bumperCorners === 'round';

/** A stretch of bumper with no gap in it: its stations in order, and whether it goes all the way round. */
export interface BumperRun {
  stations: Station[];
  closed: boolean;
}

const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);

/** Which way the stretch of bumper between two stations faces, out from the robot. */
function facing(a: Station, b: Station): Point {
  const edge = length(a.outer, b.outer) > 1e-6 ? [a.outer, b.outer] : [a.inner, b.inner];
  const dx = edge[1].x - edge[0].x;
  const dz = edge[1].z - edge[0].z;
  const size = Math.hypot(dx, dz) || 1;
  const normal = { x: dz / size, z: -dx / size };
  const middle = middleOf(a, b);
  return normal.x * middle.x + normal.z * middle.z < 0 ? { x: -normal.x, z: -normal.z } : normal;
}

const middleOf = (a: Station, b: Station): Point => ({
  x: (a.inner.x + b.inner.x + a.outer.x + b.outer.x) / 4,
  z: (a.inner.z + b.inner.z + a.outer.z + b.outer.z) / 4,
});

/** Twice the area of the stretch of bumper between two stations. */
function area(a: Station, b: Station): number {
  const points = [a.inner, b.inner, b.outer, a.outer];
  let sum = 0;
  points.forEach((point, i) => {
    const next = points[(i + 1) % points.length];
    sum += point.x * next.z - next.x * point.z;
  });
  return Math.abs(sum);
}

/** Splits every stretch of bumper on `side` that crosses the line where `across` is `at`. */
function cutAt(stations: Station[], side: BumperSide, at: number): Station[] {
  const { normal, across } = SIDES[side];
  const cut: Station[] = [];
  stations.forEach((a, i) => {
    cut.push(a);
    const b = stations[(i + 1) % stations.length];
    const facingSide = facing(a, b);
    if (facingSide.x * normal.x + facingSide.z * normal.z < FACING) return;
    const crossing = (from: Point, to: Point) => {
      const span = to[across] - from[across];
      if (Math.abs(span) < 1e-9) return null;
      const t = (at - from[across]) / span;
      return t > 1e-6 && t < 1 - 1e-6 ? t : null;
    };
    const inner = crossing(a.inner, b.inner);
    const outer = crossing(a.outer, b.outer);
    if (inner === null && outer === null) return;
    cut.push({ inner: lerp(a.inner, b.inner, inner ?? outer!), outer: lerp(a.outer, b.outer, outer ?? inner!) });
  });
  return cut;
}

/**
 * The bumper as stretches with no gap in them, going round the robot. A
 * bumper with no gaps and no bare side is one closed stretch.
 */
export function bumperRuns(chassis: ChassisDef): BumperRun[] {
  const gaps = bumperGaps(chassis);
  let stations = bumperStations(chassis);
  for (const side of SIDE_NAMES) {
    for (const gap of gaps[side]) {
      stations = cutAt(stations, side, gap.at - gap.width / 2);
      stations = cutAt(stations, side, gap.at + gap.width / 2);
    }
  }
  const n = stations.length;
  const kept = stations.map((a, i) => {
    const b = stations[(i + 1) % n];
    if (area(a, b) < 1e-7) return false;
    const dir = facing(a, b);
    const middle = middleOf(a, b);
    return !SIDE_NAMES.some((side) => {
      const { normal, across } = SIDES[side];
      if (dir.x * normal.x + dir.z * normal.z < FACING) return false;
      return gaps[side].some((gap) => Math.abs(middle[across] - gap.at) < gap.width / 2);
    });
  });
  if (kept.every(Boolean)) return [{ stations, closed: true }];
  // Start just after a gap, so no stretch is split where the list wraps round.
  const first = kept.indexOf(false);
  const runs: BumperRun[] = [];
  let run: Station[] = [];
  for (let k = 1; k <= n; k++) {
    const i = (first + k) % n;
    if (kept[i]) {
      if (run.length === 0) run.push(stations[i]);
      run.push(stations[(i + 1) % n]);
    } else if (run.length > 0) {
      runs.push({ stations: run, closed: false });
      run = [];
    }
  }
  if (run.length > 0) runs.push({ stations: run, closed: false });
  return runs;
}

/**
 * The bumper as convex pieces, each a solid of its own in the simulation: a
 * stretch along a side, or a corner. A rounded corner, whose stations all
 * share the frame's corner, is one piece.
 */
export function bumperPieces(chassis: ChassisDef): Point[][] {
  const pieces: Point[][] = [];
  for (const run of bumperRuns(chassis)) {
    const count = run.closed ? run.stations.length : run.stations.length - 1;
    let fan: Point[] | null = null;
    for (let i = 0; i < count; i++) {
      const a = run.stations[i];
      const b = run.stations[(i + 1) % run.stations.length];
      if (area(a, b) < 1e-7) continue;
      if (length(a.inner, b.inner) < 1e-6) {
        // Part of a rounded corner: add to the corner's piece.
        if (fan && length(fan[0], a.inner) < 1e-6) {
          fan.push(b.outer);
        } else {
          fan = [a.inner, a.outer, b.outer];
          pieces.push(fan);
        }
        continue;
      }
      fan = null;
      pieces.push([a.inner, b.inner, b.outer, a.outer]);
    }
  }
  return pieces;
}

/** A straight stretch of the bumper's outside face, where the team number can go. */
export interface BumperFace {
  /** The side it faces, or null for one at an angle, such as across a cut corner. */
  side: BumperSide | null;
  /** Which way it faces, out from the robot. */
  normal: Point;
  /** Its middle, on the outside of the bumper. */
  middle: Point;
  length: number;
}

/** The straight stretches of the bumper's outside face, going round the robot. */
export function bumperFaces(chassis: ChassisDef): BumperFace[] {
  const faces: BumperFace[] = [];
  for (const run of bumperRuns(chassis)) {
    const count = run.closed ? run.stations.length : run.stations.length - 1;
    const own: { normal: Point; from: Point; to: Point }[] = [];
    for (let i = 0; i < count; i++) {
      const a = run.stations[i];
      const b = run.stations[(i + 1) % run.stations.length];
      if (area(a, b) < 1e-7 || length(a.outer, b.outer) < 1e-6) continue;
      const normal = facing(a, b);
      const last = own[own.length - 1];
      if (last && normal.x * last.normal.x + normal.z * last.normal.z > 0.9998 && length(last.to, a.outer) < 1e-6) last.to = b.outer;
      else own.push({ normal, from: a.outer, to: b.outer });
    }
    // A closed run starting part way along a face splits it in two: join them.
    if (run.closed && own.length > 1) {
      const first = own[0];
      const last = own[own.length - 1];
      if (first.normal.x * last.normal.x + first.normal.z * last.normal.z > 0.9998 && length(last.to, first.from) < 1e-6) {
        first.from = last.from;
        own.pop();
      }
    }
    for (const face of own) {
      const side = SIDE_NAMES.find((name) => face.normal.x * SIDES[name].normal.x + face.normal.z * SIDES[name].normal.z > STRAIGHT) ?? null;
      faces.push({ side, normal: face.normal, middle: lerp(face.from, face.to, 0.5), length: length(face.from, face.to) });
    }
  }
  return faces;
}
