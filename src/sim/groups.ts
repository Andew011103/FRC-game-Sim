// Collision groups. Each value packs "what I am" (high 16 bits) and "what I
// touch" (low 16 bits); two shapes collide only when each one is something
// the other touches.

const FIELD_BIT = 0x4000;
/** The solid core inside each hollow coral: it touches other coral cores only. */
const CORE_BIT = 0x1000;
const LOOSE_BIT = 0x8000;
/** Bars that some robots are allowed to pass under whatever their shape. */
const LOW_BAR_BIT = 0x2000;
/** Walls only robots touch, such as the open ends of a field behind its alliance walls. Game pieces leave it out of what they touch. */
const ROBOTS_ONLY_BIT = 0x0800;
/** The walls of a robot's hopper, which hold game pieces and touch nothing else. */
const HOPPER_WALL_BIT = 0x0400;
/** Game pieces alone, for the hopper walls to touch. */
const PIECE_BIT = 0x0200;
const pack = (membership: number, filter: number): number => ((membership & 0xffff) << 16) | (filter & 0xffff);

/** The floor, walls and field elements. */
export const FIELD_GROUPS = pack(0xffff & ~LOOSE_BIT & ~LOW_BAR_BIT & ~CORE_BIT & ~HOPPER_WALL_BIT & ~PIECE_BIT, 0xffff);
/** Robots, game pieces and props: they touch the field and each other. */
export const MOVING_GROUPS = pack(0xffff & ~FIELD_BIT & ~LOW_BAR_BIT & ~CORE_BIT & ~HOPPER_WALL_BIT & ~PIECE_BIT, 0xffff);
/** Game pieces: like robots, except they pass through walls only robots touch, and hopper walls hold them. */
export const PIECE_GROUPS = (MOVING_GROUPS | (PIECE_BIT << 16)) & ~ROBOTS_ONLY_BIT;
/** A wall only robots touch. */
export const ROBOTS_ONLY_GROUPS = pack(ROBOTS_ONLY_BIT, 0xffff);
/** A robot's hopper walls and floor: only game pieces touch them, so they hold fuel without catching on the field or other robots. */
export const HOPPER_WALL_GROUPS = pack(HOPPER_WALL_BIT, PIECE_BIT);
/** A hollow piece's solid core: it touches other cores and nothing else, so hollow pieces cannot pass into each other. */
export const CORE_GROUPS = pack(CORE_BIT, CORE_BIT);
/** Touches robots, game pieces and props but never the field. */
export const LOOSE_ONLY_GROUPS = pack(LOOSE_BIT, LOOSE_BIT);
/** Touches the field but nothing that moves, so game pieces pass through it. */
export const FIELD_ONLY_GROUPS = pack(0x0001, FIELD_BIT | LOW_BAR_BIT);
/** A low bar: everything touches it except robots that are let under. */
export const LOW_BAR_GROUPS = pack(LOW_BAR_BIT, 0xffff);
/** Touches low bars and nothing else. */
export const LOW_BAR_ONLY_GROUPS = pack(0x0001, LOW_BAR_BIT);

/** A robot's own groups, made to pass through game pieces: still solid against the field and other robots, as a hopper's extension holding loose fuel inside it. */
export const passThroughPieces = (groups: number): number => (groups & ~0xffff) | (groups & (FIELD_BIT | ROBOTS_ONLY_BIT | LOW_BAR_BIT));

/** The same groups for a robot that is let under low bars. */
export const underLowBars = (groups: number): number => groups & ~LOW_BAR_BIT;
