import type { BoxElement } from './types';

// The solids a shaped field element is made of, as clouds of corner points in
// the element's own frame (centred on its position, before its rotation). The
// physics turns each into a convex hull; the renderer draws prisms from them.

export type Corner = [number, number, number];

/** How many straight sides a cylinder's outline has for the physics. */
export const CYLINDER_SIDES = 24;

/** An element's outline seen from above, as [x, z] points going round, before any taper. */
export function outlineOf(element: BoxElement): [number, number][] {
  const shape = element.shape;
  if (!shape) {
    const [hx, , hz] = element.size.map((s) => s / 2);
    return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
  }
  if (shape.kind === 'prism') return shape.outline;
  const rx = element.size[0] / 2;
  const rz = element.size[2] / 2;
  return Array.from({ length: CYLINDER_SIDES }, (_, k) => {
    const angle = (k / CYLINDER_SIDES) * Math.PI * 2;
    return [Math.cos(angle) * rx, Math.sin(angle) * rz] as [number, number];
  });
}

/**
 * The convex solids making up a shaped element: one for a solid shape, or one
 * slab per side for a hollow one. Each is its corner points.
 */
export function shapeHulls(element: BoxElement): Corner[][] {
  const shape = element.shape;
  if (!shape) return [];
  const outline = outlineOf(element);
  const h = element.size[1] / 2;
  const taper = shape.taper ?? 1;
  if (!shape.hollow) {
    return [[...outline.map(([x, z]): Corner => [x, -h, z]), ...outline.map(([x, z]): Corner => [x * taper, h, z * taper])]];
  }
  // A hollow shape: each side is a slab from its bottom edge to its top edge, as thick as `hollow`, inward.
  const thickness = shape.hollow;
  const area = outline.reduce((sum, [x, z], i) => {
    const [nx, nz] = outline[(i + 1) % outline.length];
    return sum + x * nz - nx * z;
  }, 0);
  // Inward is to the left of each edge when the outline goes round counter-clockwise (in x, z), else to the right.
  const inwardSign = area > 0 ? 1 : -1;
  return outline.map(([x0, z0], i) => {
    const [x1, z1] = outline[(i + 1) % outline.length];
    const length = Math.hypot(x1 - x0, z1 - z0) || 1;
    // (-dz, dx) is to the left of the edge's direction (dx, dz).
    const ix = (-(z1 - z0) / length) * inwardSign;
    const iz = ((x1 - x0) / length) * inwardSign;
    const slab: Corner[] = [];
    for (const [y, scale] of [[-h, 1], [h, taper]] as const) {
      for (const [x, z] of [[x0, z0], [x1, z1]]) {
        slab.push([x * scale, y, z * scale]);
        slab.push([x * scale + ix * thickness, y, z * scale + iz * thickness]);
      }
    }
    return slab;
  });
}
