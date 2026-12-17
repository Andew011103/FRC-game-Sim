// MadTown Robotics' (1323) 2017 robot, built from photos as there is no CAD to hand: a mesh of
// tubes, plates, rollers and wheels in the same format tools/steptess.py writes.
//
//   node tools/models/madtown-robotics-2017.mjs
//
// writes public/models/madtown-robotics-2017.bin. Robot space, in metres: x forward, y up, z to the
// right, from the floor under the middle of the frame. The frame is 32 by 28 in; the bumpers are
// drawn by the game, and so are the swerve wheels, which it steers. Parts that move are groups of
// their own (see src/render/robotModels.ts): the turret, the gear scoop, and on each side an intake
// and the hopper wall above it, which slide out together. The scoop is drawn round the gear where
// the robot's file puts it, so rerun this after moving the gear holder there, and copy the scoop's
// axle, which it prints, into robotModels.ts.
import { readFileSync, writeFileSync } from 'node:fs';

const ROBOT = JSON.parse(readFileSync(new URL('../../src/robots/builtin/madtown-robotics-steamworks-2017.json', import.meta.url), 'utf8'));
const HOLDER = ROBOT.subsystems.find((part) => part.type === 'gear');

// ---- Colors: as seen (sRGB), stored linear, as the renderer reads vertex colors.
const hex = (h) => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return Math.round(linear * 255);
  });
};
const BLUE = hex('#2557d6');
const HOLE = hex('#0c1640');
const BLACK = hex('#141416');
const PLATE = hex('#2c2e33');
const FOAM = hex('#1b1b1c');
const GREY = hex('#9aa0a7');
const SILVER = hex('#c9cdd2');
const YELLOW = hex('#f5c518');
const GREEN = hex('#5dff7d');
const RED = hex('#d1262b');
const BATTERY = hex('#d6d6d2');
const TYRE = hex('#17181b');
const BELT = hex('#0f0f10');

// ---- Small vector helpers.
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => mul(a, 1 / Math.hypot(...a));
/** Two unit vectors square to a direction and to each other. */
const basis = (d) => {
  const n = norm(d);
  const u = norm(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n));
  return [u, cross(n, u)];
};
/** Turns about the z axis (tipping +x up toward +y). */
const rotZ = (a) => (p) => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a), p[2]];

// ---- Meshes, by group.
const groups = new Map();
const group = (name) => {
  if (!groups.has(name)) groups.set(name, { pos: [], nrm: [], col: [], idx: [] });
  return groups.get(name);
};
let g = group('body');
const use = (name) => (g = group(name));

/** A flat face: its corners in order round it, all facing `n`. */
function quad(points, n, color) {
  const base = g.pos.length / 3;
  for (const p of points) {
    g.pos.push(...p);
    g.nrm.push(...n);
    g.col.push(...color);
  }
  for (let i = 1; i + 1 < points.length; i++) g.idx.push(base, base + i, base + i + 1);
}

/** A box, turned by `turn` (a function on points about its centre) if given. */
function box(center, size, color, turn = (p) => p) {
  const [hx, hy, hz] = mul(size, 0.5);
  const faces = [
    [[1, 0, 0], [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]]],
    [[-1, 0, 0], [[-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]]],
    [[0, 1, 0], [[-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]]],
    [[0, -1, 0], [[-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]]],
    [[0, 0, 1], [[hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz], [-hx, -hy, hz]]],
    [[0, 0, -1], [[-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz], [hx, -hy, -hz]]],
  ];
  for (const [n, corners] of faces) quad(corners.map((c) => add(center, turn(c))), turn(n), color);
}

/** A round bar or disc from `a` to `b`. */
function cylinder(a, b, r, color, segments = 16, capColor = color) {
  const axis = sub(b, a);
  const [u, v] = basis(axis);
  const ring = (k) => add(mul(u, Math.cos((2 * Math.PI * k) / segments) * r), mul(v, Math.sin((2 * Math.PI * k) / segments) * r));
  const base = g.pos.length / 3;
  for (let k = 0; k <= segments; k++) {
    const off = ring(k);
    const n = norm(off);
    for (const end of [a, b]) {
      g.pos.push(...add(end, off));
      g.nrm.push(...n);
      g.col.push(...color);
    }
  }
  for (let k = 0; k < segments; k++) {
    const i = base + 2 * k;
    g.idx.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
  }
  const n = norm(axis);
  quad(Array.from({ length: segments }, (_, k) => add(b, ring(k))), n, capColor);
  quad(Array.from({ length: segments }, (_, k) => add(a, ring(segments - k))), mul(n, -1), capColor);
}

/** A flat ring from `a` to `b` (its thickness), between two radii. */
function ring(a, b, inner, outer, color, segments = 32) {
  const axis = sub(b, a);
  const n = norm(axis);
  const [u, v] = basis(axis);
  const at = (k, r) => add(mul(u, Math.cos((2 * Math.PI * k) / segments) * r), mul(v, Math.sin((2 * Math.PI * k) / segments) * r));
  for (let k = 0; k < segments; k++) {
    const [o0, o1, i0, i1] = [at(k, outer), at(k + 1, outer), at(k, inner), at(k + 1, inner)];
    quad([add(b, i0), add(b, o0), add(b, o1), add(b, i1)], n, color);
    quad([add(a, i1), add(a, o1), add(a, o0), add(a, i0)], mul(n, -1), color);
    quad([add(a, o0), add(a, o1), add(b, o1), add(b, o0)], norm(add(o0, o1)), color);
    quad([add(b, i0), add(b, i1), add(a, i1), add(a, i0)], mul(norm(add(i0, i1)), -1), color);
  }
}

/** Triangles filling a simple polygon (in 2D), by clipping off its ears. */
function earClip(points) {
  const area = points.reduce((s, p, i) => {
    const q = points[(i + 1) % points.length];
    return s + p[0] * q[1] - q[0] * p[1];
  }, 0);
  const order = points.map((_, i) => i);
  if (area < 0) order.reverse();
  const tris = [];
  const inside = (p, a, b, c) => {
    const s = (x, y, z) => (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]);
    return s(a, b, p) >= 0 && s(b, c, p) >= 0 && s(c, a, p) >= 0;
  };
  let guard = 0;
  while (order.length > 3 && guard++ < 10000) {
    for (let i = 0; i < order.length; i++) {
      const [ia, ib, ic] = [order[(i + order.length - 1) % order.length], order[i], order[(i + 1) % order.length]];
      const [a, b, c] = [points[ia], points[ib], points[ic]];
      if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 0) continue;
      if (order.some((j) => j !== ia && j !== ib && j !== ic && inside(points[j], a, b, c))) continue;
      tris.push([ia, ib, ic]);
      order.splice(i, 1);
      break;
    }
  }
  tris.push(order);
  return area < 0 ? tris.map(([a, b, c]) => [a, c, b]) : tris;
}

/**
 * A plate: a polygon drawn in 2D on the plane through `origin` along `ex` and `ey`, `thick` thick
 * across it.
 */
function plate(points, origin, ex, ey, thick, color) {
  const ez = norm(cross(ex, ey));
  const to3 = (p, side) => add(add(origin, add(mul(ex, p[0]), mul(ey, p[1]))), mul(ez, (side * thick) / 2));
  for (const [a, b, c] of earClip(points)) {
    quad([to3(points[a], 1), to3(points[b], 1), to3(points[c], 1)], ez, color);
    quad([to3(points[a], -1), to3(points[c], -1), to3(points[b], -1)], mul(ez, -1), color);
  }
  const area = points.reduce((s, p, i) => s + p[0] * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * p[1], 0);
  for (let i = 0; i < points.length; i++) {
    const [p, q] = [points[i], points[(i + 1) % points.length]];
    const edge = sub(to3(q, 1), to3(p, 1));
    let n = norm(cross(edge, ez));
    if (area < 0) n = mul(n, -1);
    quad([to3(p, -1), to3(q, -1), to3(q, 1), to3(p, 1)], n, color);
  }
}

/** Points round a circle, for plates with round ends. */
const arc = (cx, cy, r, from, to, steps) => Array.from({ length: steps + 1 }, (_, i) => {
  const a = from + ((to - from) * i) / steps;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
});

const AXES = { x: 0, y: 1, z: 2 };
/**
 * Blue box tube along one axis, `w` by `h` across (in the order of the other two axes), with its
 * rows of holes every half inch.
 */
function tube(axis, from, to, at, w, h, color = BLUE) {
  const i = AXES[axis];
  const [j, k] = [0, 1, 2].filter((n) => n !== i);
  const center = [0, 0, 0];
  const size = [0, 0, 0];
  center[i] = (from + to) / 2;
  size[i] = Math.abs(to - from);
  center[j] = at[0];
  center[k] = at[1];
  size[j] = w;
  size[k] = h;
  box(center, size, color);
  const pitch = 0.0127;
  const count = Math.floor((size[i] - 0.01) / pitch);
  const start = center[i] - ((count - 1) * pitch) / 2;
  const hole = 0.0024;
  for (const [across, other, width] of [
    [j, k, h],
    [k, j, w],
  ]) {
    const rows = width > 0.04 ? [-0.0127, 0.0127] : [0];
    for (const side of [-1, 1]) {
      const n = [0, 0, 0];
      n[across] = side;
      for (let c = 0; c < count; c++) {
        for (const row of rows) {
          const p = [...center];
          p[i] = start + c * pitch;
          p[other] += row;
          p[across] += side * (size[across] / 2 + 0.0006);
          const corner = (a, b) => {
            const q = [...p];
            q[i] += a * hole;
            q[other] += b * hole;
            return q;
          };
          const pts = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
          // Facing out, whichever way round the corners go.
          const e = cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]));
          quad(dot(e, n) > 0 ? pts : pts.reverse(), n, HOLE);
        }
      }
    }
  }
}

const IN = 0.0254;
const FL = 0.405; // half the frame's length (front)
const FW = 0.355; // half its width (right)
// Measured against the fuel and the 20 in guardrail in photos: the frame's top is level with the
// guardrail's, the climber's pipe 0.57 m up and the camera's green lights 0.65 m.
const TOP = 0.51; // the tops of the corner posts and the hopper walls
const RAIL = 0.46; // the frame round the top of the hopper
// The turret sits down in the hopper on cross tubes, so its top is just 2 in over the climber's.
const DECK = 0.385;

// ===== Drive base =====
use('body');
const BASE = 0.03; // ground clearance
const rotY = (a) => (p) => [p[0] * Math.cos(a) + p[2] * Math.sin(a), p[1], -p[0] * Math.sin(a) + p[2] * Math.cos(a)];
// The frame: 1 by 2 in tube round the edge, and two cross members between the swerve modules.
tube('z', -FW, FW, [FL - IN / 2, BASE + IN], IN, 2 * IN);
tube('z', -FW, FW, [-FL + IN / 2, BASE + IN], IN, 2 * IN);
for (const s of [-1, 1]) tube('x', -FL + IN, FL - IN, [BASE + IN, s * (FW - IN / 2)], 2 * IN, IN);
for (const x of [-0.25, 0.25]) tube('z', -FW + IN, FW - IN, [x, BASE + IN], IN, 2 * IN);
// The belly pan, cut away round the four modules (whose wheels the game draws, steering them).
box([0, BASE + 0.0015, 0], [0.5, 0.003, 2 * FW - 0.02], PLATE);
for (const s of [-1, 1]) box([s * 0.33, BASE + 0.0015, 0], [0.13, 0.003, 0.44], PLATE);
// Four swerve modules: a plate over each wheel with the drive motor and the steering motor
// standing on it, and a blue steering gear under it.
const MX = 0.33;
const MZ = 0.28;
for (const sx of [-1, 1]) {
  for (const sz of [-1, 1]) {
    const [x, z] = [sx * MX, sz * MZ];
    box([x, BASE + 2 * IN + 0.003, z], [0.12, 0.006, 0.12], PLATE);
    ring([x, BASE + 2 * IN - 0.012, z], [x, BASE + 2 * IN - 0.002, z], 0.035, 0.056, BLUE, 32);
    // The drive motor toward the frame's corner, the steering motor and its gearbox inboard.
    const [dx, dz] = [x + sx * 0.028, z + sz * 0.025];
    cylinder([dx, BASE + 2 * IN + 0.006, dz], [dx, BASE + 2 * IN + 0.11, dz], 0.032, SILVER, 16, GREY);
    const [tx, tz] = [x - sx * 0.03, z - sz * 0.03];
    box([tx, BASE + 2 * IN + 0.025, tz], [0.04, 0.04, 0.04], GREY);
    cylinder([tx, BASE + 2 * IN + 0.045, tz], [tx, BASE + 2 * IN + 0.12, tz], 0.018, PLATE, 12, GREY);
    // The encoder on top of the steering shaft.
    cylinder([x, BASE + 2 * IN + 0.006, z], [x, BASE + 2 * IN + 0.025, z], 0.012, BLACK, 10);
  }
}
// The battery, standing at the back, and the electronics on the belly pan.
box([-0.31 + 0.12, BASE + 0.003 + 0.09, 0.12], [0.076, 0.18, 0.168], BATTERY);
box([-0.31 + 0.12, BASE + 0.19, 0.12], [0.07, 0.012, 0.16], BLACK);
box([-0.31 + 0.12, BASE + 0.2, 0.08], [0.02, 0.012, 0.02], RED);
box([0.16, BASE + 0.02, -0.12], [0.12, 0.035, 0.12], GREY);
box([0.16, BASE + 0.04, 0.1], [0.12, 0.04, 0.11], BLACK);
for (const z of [-0.06, -0.02, 0.02, 0.06]) box([-0.12, BASE + 0.025, z - 0.1], [0.08, 0.045, 0.025], BLACK);

// ===== Frame =====
// A 1 in post up each corner to the top of the hopper, and a ring of tube round it near the top.
for (const sx of [-1, 1]) for (const sz of [-1, 1]) tube('y', BASE + 2 * IN, TOP, [sx * (FL - IN / 2), sz * (FW - IN / 2)], IN, IN);
for (const sx of [-1, 1]) tube('z', -FW + IN, FW - IN, [sx * (FL - IN / 2), RAIL], IN, IN);
for (const sz of [-1, 1]) tube('x', -FL + IN, FL - IN, [RAIL, sz * (FW - IN / 2)], IN, IN);
// A tube across the front at the top, carrying the air tank.
tube('z', -FW + IN, FW - IN, [FL - IN / 2, TOP - IN / 2], IN, IN);
// Two cross tubes carry the turret's plate.
for (const x of [-0.14, 0.14]) tube('z', -FW + IN, FW - IN, [x, DECK], IN, IN);
box([0, DECK + IN / 2 + 0.003, 0], [0.32, 0.006, 0.3], PLATE);
// Gussets where the posts meet the frame.
for (const sx of [-1, 1]) {
  for (const sz of [-1, 1]) {
    const x = sx * (FL - IN);
    const z = sz * (FW - IN);
    plate([[0, 0], [0.13, 0], [0, 0.13]], [x, BASE + 2 * IN, sz * (FW + 0.002)], [-sx, 0, 0], [0, 1, 0], 0.004, PLATE);
    plate([[0, 0], [0.11, 0], [0, 0.11]], [sx * (FL + 0.002), BASE + 2 * IN, z], [0, 0, -sz], [0, 1, 0], 0.004, PLATE);
  }
}

// ===== Front =====
// The team's black sign across the top, clear plastic under it down to the gear, and two posts
// either side of the gear.
box([FL + 0.004, (0.37 + TOP) / 2, 0], [0.004, TOP - 0.37, 2 * FW - 0.03], BLACK);
for (const s of [-1, 1]) tube('y', BASE + 2 * IN, 0.37, [FL - IN / 2, s * 0.165], IN, IN);
// The air tank, a black Clippard cylinder lying across the front over the sign, strapped to the top tube.
cylinder([FL - 0.04, TOP + 0.035, -0.06], [FL - 0.04, TOP + 0.035, 0.27], 0.033, BLACK, 20, GREY);
for (const z of [-0.0, 0.21]) ring([FL - 0.04, TOP + 0.035, z], [FL - 0.04, TOP + 0.035, z + 0.012], 0.033, 0.036, PLATE, 20);
box([FL - 0.04 + 0.03, TOP + 0.035, 0.1], [0.002, 0.03, 0.12], hex('#d9d9d9'));
cylinder([FL - 0.04, TOP + 0.035, -0.06], [FL - 0.04, TOP + 0.035, -0.08], 0.008, SILVER, 8);
// The air cylinder that swings the gear scoop, standing just left of the gear with its red fitting on top.
cylinder([FL - 0.03, 0.2, -0.2], [FL - 0.03, 0.36, -0.2], 0.014, SILVER, 14, GREY);
cylinder([FL - 0.03, 0.14, -0.2], [FL - 0.03, 0.2, -0.2], 0.005, SILVER, 8);
cylinder([FL - 0.03, 0.36, -0.2], [FL - 0.03, 0.38, -0.2], 0.007, RED, 8);
cylinder([FL - 0.03, 0.38, -0.2], [FL - 0.03, 0.42, -0.2], 0.003, BLUE, 6);
use('clear');
box([FL + 0.003, 0.31, 0], [0.003, 0.12, 2 * FW - 0.03], hex('#ffffff'));
use('body');
// The back: black cloth from the bumpers to the climber.
box([-FL - 0.006, 0.335, 0], [0.012, 0.33, 2 * FW - 0.03], BLACK);
for (const y of [0.22, 0.29, 0.36, 0.43]) box([-FL - 0.013, y, 0], [0.003, 0.012, 2 * FW - 0.05], hex('#202024'));

// ===== Dye rotor =====
// A turning platter with a blue rim, and up its middle a column wound with a blue ramp that
// carries fuel up into the turret.
ring([0, 0.245, 0], [0, 0.255, 0], 0.205, 0.235, BLUE, 40);
cylinder([0, 0.24, 0], [0, 0.247, 0], 0.205, PLATE, 40);
for (let k = 0; k < 6; k++) {
  const a = (k * Math.PI) / 3;
  box([Math.cos(a) * 0.12, 0.25, Math.sin(a) * 0.12], [0.2, 0.008, 0.02], BLUE, (p) => [
    p[0] * Math.cos(a) - p[2] * Math.sin(a),
    p[1],
    p[0] * Math.sin(a) + p[2] * Math.cos(a),
  ]);
}
cylinder([0, 0.12, 0], [0, 0.24, 0], 0.03, GREY, 16);
cylinder([0, 0.25, 0], [0, DECK - 0.005, 0], 0.035, PLATE, 16);
{
  const turns = 1.5;
  const steps = 48;
  const [y0, y1, r0, r1, t] = [0.262, 0.355, 0.035, 0.105, 0.006];
  const base = g.pos.length / 3;
  for (let i = 0; i <= steps; i++) {
    const a = (2 * Math.PI * turns * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    for (const r of [r0, r1]) {
      for (const dy of [t / 2, -t / 2]) {
        g.pos.push(Math.cos(a) * r, y + dy, Math.sin(a) * r);
        g.nrm.push(0, Math.sign(dy), 0);
        g.col.push(...BLUE);
      }
    }
  }
  for (let i = 0; i < steps; i++) {
    const [a, b] = [base + 4 * i, base + 4 * (i + 1)];
    // Top (inner top a, outer top a+2), bottom (a+1, a+3).
    g.idx.push(a, a + 2, b + 2, a, b + 2, b);
    g.idx.push(a + 1, b + 3, a + 3, a + 1, b + 1, b + 3);
  }
  // The ramp's outer edge, and rings round the column every turn.
  for (let i = 0; i < steps; i++) {
    const a0 = (2 * Math.PI * turns * i) / steps;
    const a1 = (2 * Math.PI * turns * (i + 1)) / steps;
    const ya = y0 + ((y1 - y0) * i) / steps;
    const yb = y0 + ((y1 - y0) * (i + 1)) / steps;
    const p = (a, y) => [Math.cos(a) * r1, y, Math.sin(a) * r1];
    quad([p(a0, ya - t / 2), p(a1, yb - t / 2), p(a1, yb + t / 2), p(a0, ya + t / 2)], [Math.cos(a0), 0, Math.sin(a0)], BLUE);
  }
  for (const y of [0.27, 0.315, 0.36]) ring([0, y, 0], [0, y + 0.006, 0], 0.1, 0.112, BLUE, 32);
  for (let k = 0; k < 3; k++) {
    const a = (k * 2 * Math.PI) / 3;
    box([Math.cos(a) * 0.106, 0.315, Math.sin(a) * 0.106], [0.008, 0.09, 0.008], BLUE);
  }
}
// The roller beside the column that feeds the turret, and its motor.
cylinder([0.07, DECK - 0.06, -0.06], [0.07, DECK - 0.06, 0.06], 0.03, FOAM, 16, PLATE);
cylinder([0.07, DECK - 0.06, 0.06], [0.07, DECK - 0.06, 0.13], 0.02, SILVER, 12, GREY);

// ===== Climber =====
// A blue pipe across the top of the back, wound with tape for the rope to grip, turned by a
// gearbox at its right end.
const CY = 0.555;
const CX = -FL + 0.03;
for (const s of [-1, 1]) {
  plate([[-0.04, -0.07], [0.04, -0.07], [0.04, 0.0], ...arc(0, 0.0, 0.04, 0, Math.PI, 8).slice(1)], [CX, CY, s * 0.27], [1, 0, 0], [0, 1, 0], 0.008, BLUE);
}
cylinder([CX, CY, -0.31], [CX, CY, 0.31], 0.021, BLUE, 20);
const tape = [
  [-0.235, -0.155, BLACK],
  [-0.155, -0.063, RED],
  [-0.063, 0.04, BLACK],
  [0.04, 0.121, RED],
  [0.121, 0.236, BLACK],
];
for (const [z0, z1, color] of tape) cylinder([CX, CY, z0], [CX, CY, z1], 0.0235, color, 20);
box([CX, CY - 0.01, 0.325], [0.07, 0.1, 0.03], GREY);
cylinder([CX + 0.03, CY - 0.06, 0.31], [CX + 0.14, CY - 0.06, 0.31], 0.032, SILVER, 16, GREY);
cylinder([CX, CY, 0.296], [CX, CY, 0.304], 0.04, BLACK, 24);

// ===== Gear scoop =====
// A short black cup holding the gear's foot, on two arms that swing it about an axle low in the
// front of the frame. Drawn up, the gear standing in it 70° from flat and leaning out over its
// front lip; it swings 70° forward and down to lie flat on the carpet for a gear lying there.
// Where the game draws the gear: its middle, and the way up its face and out of its front.
const GEAR_C = [HOLDER.x, HOLDER.bottom + HOLDER.sizeY / 2];
const GEAR_R = 0.14;
const UP = [Math.cos((HOLDER.standAngle * Math.PI) / 180), Math.sin((HOLDER.standAngle * Math.PI) / 180)];
const OUT = [UP[1], -UP[0]];
const FOOT = [GEAR_C[0] - GEAR_R * UP[0], GEAR_C[1] - GEAR_R * UP[1]];
const at = (u, n) => [FOOT[0] + u * UP[0] + n * OUT[0], FOOT[1] + u * UP[1] + n * OUT[1]];
// The axle: placed so that turned 70° down, the cup's lip lies on the carpet with the gear's foot 42 cm out.
const SWING = (-70 * Math.PI) / 180;
const PIVOT = (() => {
  const [c, s] = [Math.cos(SWING), Math.sin(SWING)];
  const want = [0.42, 0.034];
  const turned = [c * FOOT[0] - s * FOOT[1], s * FOOT[0] + c * FOOT[1]];
  const [bx, by] = [want[0] - turned[0], want[1] - turned[1]];
  // Solve (I - R) q = b.
  const [a11, a12, a21, a22] = [1 - c, s, -s, 1 - c];
  const det = a11 * a22 - a12 * a21;
  return [(a22 * bx - a12 * by) / det, (-a21 * bx + a11 * by) / det];
})();
console.log('scoop pivot', PIVOT.map((v) => v.toFixed(4)).join(', '));
use('scoop');
{
  const lean = rotZ(Math.atan2(OUT[1], OUT[0]));
  const point = (u, n, z) => [...at(u, n), z];
  // The cup's floor under the gear's foot, and its front wall up the gear's face.
  box(point(-0.004, 0.004, 0), [0.07, 0.006, 0.28], BLACK, lean);
  box(point(0.055, 0.029, 0), [0.006, 0.11, 0.28], BLACK, lean);
  // A bent silver lip along the front wall's top.
  cylinder(point(0.11, 0.029, -0.14), point(0.11, 0.029, 0.14), 0.005, SILVER, 8);
  // Its sides.
  for (const s of [-1, 1]) {
    plate([[-0.03, -0.007], [0.032, -0.007], [0.032, 0.11], [0.0, 0.05], [-0.03, 0.015]], [...FOOT, s * 0.143], [...OUT, 0], [...UP, 0], 0.005, BLACK);
  }
  // A foam roller behind the gear's foot, to pull a gear lying on the carpet onto the cup.
  cylinder(point(-0.005, -0.055, -0.13), point(-0.005, -0.055, 0.13), 0.022, FOAM, 16, PLATE);
  cylinder(point(-0.005, -0.055, -0.145), point(-0.005, -0.055, 0.145), 0.006, SILVER, 8);
  // The arms, from the axle up to the cup's sides, and the axle.
  for (const s of [-1, 1]) {
    const ends = [PIVOT, at(-0.005, -0.03), at(0.0, 0.03)];
    const [a, b, c] = ends;
    plate([[a[0], a[1] - 0.015], [b[0], b[1]], [c[0], c[1]], [a[0] + 0.015, a[1]]].map(([x, y]) => [x - PIVOT[0], y - PIVOT[1]]), [...PIVOT, s * 0.148], [1, 0, 0], [0, 1, 0], 0.006, PLATE);
    // Pulleys on the left arm for the roller's belt.
    if (s < 0) {
      cylinder([...PIVOT, -0.152], [...PIVOT, -0.158], 0.018, BLACK, 16);
      cylinder([...at(-0.005, -0.055), -0.152], [...at(-0.005, -0.055), -0.158], 0.014, BLACK, 14);
      const [p, q] = [PIVOT, at(-0.005, -0.055)];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      box([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, -0.155], [len, 0.03, 0.004], BELT, rotZ(Math.atan2(q[1] - p[1], q[0] - p[0])));
    }
  }
  cylinder([...PIVOT, -0.15], [...PIVOT, 0.15], 0.006, SILVER, 8);
}

// ===== Turret =====
// It turns on a blue sprocket ring, driven by a chain, over the dye rotor. Two plates carry one
// wide yellow flywheel with a hood curving over its front, the motor that drives it on the left
// with its belt, and on the right a camera in a clear box ringed with green lights.
use('turret');
const TB = DECK + IN / 2 + 0.006;
ring([0, TB, 0], [0, TB + 0.012, 0], 0.1, 0.13, BLUE, 40);
for (let k = 0; k < 48; k++) {
  const a = (k * 2 * Math.PI) / 48;
  box([Math.cos(a) * 0.133, TB + 0.006, -Math.sin(a) * 0.133], [0.006, 0.01, 0.007], BLUE, rotY(a));
}
ring([0, TB + 0.003, 0], [0, TB + 0.009, 0], 0.134, 0.14, BELT, 48);
for (let k = 0; k < 12; k++) {
  const a = (k * 2 * Math.PI) / 12;
  cylinder([Math.cos(a) * 0.115, TB + 0.012, Math.sin(a) * 0.115], [Math.cos(a) * 0.115, TB + 0.018, Math.sin(a) * 0.115], 0.005, SILVER, 6);
}
cylinder([0, TB + 0.012, 0], [0, TB + 0.017, 0], 0.1, PLATE, 32);
// The throat the fuel comes up through into the flywheel.
cylinder([-0.05, TB + 0.017, 0], [-0.05, TB + 0.06, 0], 0.045, PLATE, 20);
// The flywheel: one wide yellow wheel, 4 in across, high up between the plates.
const FY = TB + 0.075;
const FX = 0.02;
const WR = 0.052;
const WW = 0.034;
for (const s of [-1, 1]) {
  // A plate each side, up to the wheel's axle and round it, so the top of the wheel shows.
  plate(
    [[-0.13, 0], [0.1, 0], [0.1, FY - TB - 0.03], ...arc(FX, FY - TB - 0.017, 0.02, 0, Math.PI, 6), [-0.13, FY - TB - 0.005]],
    [0, TB + 0.017, s * (WW + 0.008)],
    [1, 0, 0],
    [0, 1, 0],
    0.006,
    PLATE,
  );
}
cylinder([FX, FY, -0.06], [FX, FY, 0.06], 0.008, SILVER, 10);
cylinder([FX, FY, -WW], [FX, FY, WW], WR, YELLOW, 32, hex('#e2b410'));
// The wheel's grooved tread and its hub.
for (const z of [-0.02, 0, 0.02]) ring([FX, FY, z - 0.0015], [FX, FY, z + 0.0015], WR - 0.004, WR + 0.0005, hex('#c99f0d'), 32);
for (const face of [-1, 1]) cylinder([FX, FY, face * (WW - 0.001)], [FX, FY, face * (WW + 0.002)], 0.02, hex('#b88f0c'), 14);
// The hood, clear plastic curving over the wheel's top and front with room for a ball between.
const HR = WR + 0.105;
use('turretClear');
for (let i = 0; i < 16; i++) {
  const a0 = Math.PI * (0.95 - (0.7 * i) / 16);
  const a1 = Math.PI * (0.95 - (0.7 * (i + 1)) / 16);
  const mid = (a0 + a1) / 2;
  box([FX + Math.cos(mid) * HR, FY + Math.sin(mid) * HR, 0], [0.004, HR * (a0 - a1) + 0.002, 0.1], PLATE, rotZ(mid));
}
use('turret');
// The hood's curved side strips, an arm each side from the axle up to them, and a block of
// black foam on its back to soften the shots.
for (const s of [-1, 1]) {
  plate(
    [...arc(0, 0, HR + 0.012, 0.25 * Math.PI, 0.95 * Math.PI, 10), ...arc(0, 0, HR - 0.012, 0.95 * Math.PI, 0.25 * Math.PI, 10)],
    [FX, FY, s * 0.052],
    [1, 0, 0],
    [0, 1, 0],
    0.004,
    PLATE,
  );
  const a = 0.55 * Math.PI;
  box([FX + Math.cos(a) * HR * 0.5, FY + Math.sin(a) * HR * 0.5, s * 0.052], [HR, 0.014, 0.004], PLATE, rotZ(a));
}
{
  const a = 0.82 * Math.PI;
  box([FX + Math.cos(a) * (HR + 0.025), FY + Math.sin(a) * (HR + 0.025), 0], [0.045, 0.08, 0.09], FOAM, rotZ(a));
}
// The motor behind the wheel on the left, its belt and pulleys on the outside of the left plate.
const MOTOR = [-0.075, TB + 0.07];
cylinder([...MOTOR, -WW - 0.024], [...MOTOR, -WW - 0.12], 0.032, SILVER, 18, SILVER);
ring([...MOTOR, -WW - 0.118], [...MOTOR, -WW - 0.124], 0.012, 0.028, GREY, 18);
for (const [x, y, r] of [[...MOTOR, 0.016], [FX, FY, 0.032], [(MOTOR[0] + FX) / 2 - 0.01, FY + 0.01, 0.01]]) {
  cylinder([x, y, -WW - 0.01], [x, y, -WW - 0.02], r, BLACK, 18);
}
{
  const [a, b] = [MOTOR, [FX, FY]];
  const d = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(...d);
  const angle = Math.atan2(d[1], d[0]);
  for (const off of [-0.024, 0.024]) {
    const c = [(a[0] + b[0]) / 2 - Math.sin(angle) * off, (a[1] + b[1]) / 2 + Math.cos(angle) * off, -WW - 0.015];
    box(c, [len, 0.004, 0.01], BELT, rotZ(angle));
  }
}
// The camera on the right, looking forward over the wheel: a black back, a silver frame round a
// clear box, and in front a lens in a ring of green lights.
const CAM = [0.105, FY + 0.04, WW + 0.06];
box([CAM[0] - 0.018, CAM[1], CAM[2]], [0.004, 0.075, 0.085], BLACK);
for (const [dy, dz, sy, sz] of [[0.0375, 0, 0.004, 0.085], [-0.0375, 0, 0.004, 0.085], [0, 0.0425, 0.075, 0.004], [0, -0.0425, 0.075, 0.004]]) {
  box([CAM[0] + 0.016, CAM[1] + dy, CAM[2] + dz], [0.004, sy, sz], SILVER);
}
box([CAM[0] - 0.01, CAM[1] - 0.045, CAM[2] - 0.03], [0.02, 0.015, 0.03], PLATE);
ring([CAM[0] + 0.004, CAM[1], CAM[2]], [CAM[0] + 0.01, CAM[1], CAM[2]], 0.013, 0.026, GREEN, 24);
cylinder([CAM[0] - 0.01, CAM[1], CAM[2]], [CAM[0] + 0.012, CAM[1], CAM[2]], 0.01, hex('#101418'), 16);
use('turretClear');
box([CAM[0], CAM[1], CAM[2]], [0.032, 0.075, 0.085], hex('#ffffff'));

// ===== Side intakes and hopper walls =====
// On each side, a stack of four long foam rollers on curved plates, a spiked roller under them,
// and above them the hopper's side wall (the sponsors' sign). The rollers run almost the length of
// the robot, over the bumpers' numbers; the spiked roller fits between the bumpers. Drawn put
// away, raised and in; they slide 0.15 m out and 3 cm down together with their side of the hopper.
const ROLLERS = [
  // [y, z out from the middle], put away.
  [0.382, 0.357],
  [0.32, 0.375],
  [0.258, 0.39],
  [0.196, 0.395],
];
const FOAM_R = 0.028;
const BAND = 0.034;
const SPIKED = [0.105, 0.385];
const RX = 0.35;
for (const [side, s] of [['Left', -1], ['Right', 1]]) {
  use(`intake${side}`);
  // Foam over blue tube.
  for (const [y, z] of ROLLERS) {
    cylinder([-RX - 0.02, y, s * z], [RX + 0.02, y, s * z], 0.016, BLUE, 12);
    cylinder([-RX + 0.012, y, s * z], [RX - 0.012, y, s * z], FOAM_R, FOAM, 18);
  }
  // The spiked roller: a blue tube bristling with short black spikes.
  cylinder([-0.27, SPIKED[0], s * SPIKED[1]], [0.27, SPIKED[0], s * SPIKED[1]], 0.016, BLUE, 12);
  for (let i = 0; i < 16; i++) {
    const x = -0.235 + (0.47 * i) / 15;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4 + (i % 2) * 0.39;
      const r = 0.026;
      box([x, SPIKED[0] + Math.cos(a) * r, s * SPIKED[1] + Math.sin(a) * r], [0.007, 0.022, 0.007], BLACK, (p) => [
        p[0],
        p[1] * Math.cos(a) - p[2] * Math.sin(a),
        p[1] * Math.sin(a) + p[2] * Math.cos(a),
      ]);
    }
  }
  // The side plates at the rollers' ends: a curved band through them, kept above the bumpers.
  for (const x of [-RX - 0.008, RX + 0.008]) {
    const middle = ROLLERS.slice(1, -1);
    const last = ROLLERS[ROLLERS.length - 1];
    const band = [
      ...arc(ROLLERS[0][1], ROLLERS[0][0], BAND, 0, Math.PI, 6),
      ...middle.map(([y, z]) => [z - BAND, y]),
      ...arc(last[1], last[0], BAND, Math.PI, 2 * Math.PI, 6),
      ...[...middle].reverse().map(([y, z]) => [z + BAND, y]),
    ];
    const pts = band.map(([z, y]) => [s * z, y]);
    plate(s > 0 ? pts : pts.reverse(), [x, 0, 0], [0, 0, 1], [0, 1, 0], 0.006, PLATE);
    for (const [y, z] of ROLLERS) cylinder([x + Math.sign(x) * 0.003, y, s * z], [x + Math.sign(x) * 0.009, y, s * z], 0.012, SILVER, 12);
    // A diagonal brace from the band's foot up and in.
    plate([[0, 0], [0.025, 0], [0.1, 0.16], [0.075, 0.16]].map(([a, b]) => [s * (last[1] - 0.03 - a), last[0] + 0.03 + b]), [x - Math.sign(x) * 0.008, 0, 0], [0, 0, 1], [0, 1, 0], 0.005, PLATE);
  }
  // Short plates either end of the spiked roller, between the bumpers, hung from the bottom roller.
  for (const x of [-0.276, 0.276]) {
    const last = ROLLERS[ROLLERS.length - 1];
    const pts = [...arc(SPIKED[1], SPIKED[0], 0.03, Math.PI, 2 * Math.PI, 6), ...arc(last[1], last[0], 0.026, 0, Math.PI, 6)].map(([z, y]) => [s * z, y]);
    plate(s > 0 ? pts : pts.reverse(), [x, 0, 0], [0, 0, 1], [0, 1, 0], 0.005, PLATE);
    cylinder([x + Math.sign(x) * 0.0025, SPIKED[0], s * SPIKED[1]], [x + Math.sign(x) * 0.008, SPIKED[0], s * SPIKED[1]], 0.011, SILVER, 12);
  }
  // A belt down the back plate tying the foam rollers together, another down to the spiked
  // roller, and their motor at the top.
  const belt = (x, [ya, za], [yb, zb]) => {
    const len = Math.hypot(ya - yb, za - zb);
    const angle = Math.atan2(s * (zb - za), yb - ya);
    box([x, (ya + yb) / 2, (s * (za + zb)) / 2], [0.004, len, 0.01], BELT, (p) => [
      p[0],
      p[1] * Math.cos(angle) - p[2] * Math.sin(angle),
      p[1] * Math.sin(angle) + p[2] * Math.cos(angle),
    ]);
  };
  for (let i = 0; i + 1 < ROLLERS.length; i++) belt(-RX - 0.02, ROLLERS[i], ROLLERS[i + 1]);
  belt(-0.284, ROLLERS[ROLLERS.length - 1], SPIKED);
  cylinder([-RX - 0.02, ROLLERS[0][0], s * ROLLERS[0][1]], [-RX - 0.085, ROLLERS[0][0], s * ROLLERS[0][1]], 0.022, SILVER, 14, GREY);

  // The hopper's wall on this side, over the intake, with end pieces that close the gap as it slides out.
  use(`wall${side}`);
  const WZ = FW + 0.038;
  const WALL_FOOT = 0.418;
  box([0, (WALL_FOOT + TOP) / 2, s * WZ], [0.74, TOP - WALL_FOOT, 0.004], BLACK);
  for (const x of [-0.37, 0.37]) box([x, (WALL_FOOT + TOP) / 2, s * (WZ - 0.075)], [0.004, TOP - WALL_FOOT, 0.15], BLACK);
  cylinder([-0.37, TOP + 0.006, s * WZ], [0.37, TOP + 0.006, s * WZ], 0.006, GREY, 8);
  for (const x of [-0.37, 0.37]) box([x, TOP - 0.004, s * (WZ - 0.075)], [0.012, 0.012, 0.15], GREY);
}

// ---- Write: as tools/steptess.py does.
const SCALE = 1 / 2000;
const header = { scale: SCALE, groups: [] };
const blobs = [];
const pad = (buf) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]);
for (const [name, mesh] of groups) {
  const n = mesh.pos.length / 3;
  const pos = Int16Array.from(mesh.pos, (v) => Math.max(-32767, Math.min(32767, Math.round(v / SCALE))));
  const nrm = Int8Array.from(mesh.nrm, (v) => Math.max(-127, Math.min(127, Math.round(v * 127))));
  const col = Uint8Array.from(mesh.col);
  const idx = Uint32Array.from(mesh.idx);
  const axis = (k) => mesh.pos.filter((_, i) => i % 3 === k);
  const range = [0, 1, 2].map(axis);
  header.groups.push({
    name,
    vertices: n,
    triangles: idx.length / 3,
    min: range.map((a) => Math.min(...a)),
    max: range.map((a) => Math.max(...a)),
  });
  for (const a of [pos, nrm, col, idx]) blobs.push(pad(Buffer.from(a.buffer, a.byteOffset, a.byteLength)));
}
let head = Buffer.from(JSON.stringify(header));
head = Buffer.concat([head, Buffer.alloc((4 - (head.length % 4)) % 4, 32)]);
const length = Buffer.alloc(4);
length.writeUInt32LE(head.length);
const out = new URL('../../public/models/madtown-robotics-2017.bin', import.meta.url);
writeFileSync(out, Buffer.concat([Buffer.from('DSM1'), length, head, ...blobs]));
for (const group of header.groups) {
  console.log(group.name, group.triangles, group.min.map((v) => v.toFixed(3)).join(' '), group.max.map((v) => v.toFixed(3)).join(' '));
}
