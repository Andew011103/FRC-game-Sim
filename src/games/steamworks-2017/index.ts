import { resolveFields, type FieldSpec } from '../../sim/subsystems/types';
import type { Alliance, GameDefinition, Target } from '../types';
import { FIELD, FUEL, GEAR, HOPPER_BINS, PEGS, boilerGoals, ropeTowers, spawns, startAreas, startMap, startZone, statics } from './field';
import { BIN_FUEL, LANE_FUEL, LANE_GEARS, createSteamworksRules } from './rules';

// FIRST STEAMWORKS (2017): shoot fuel into the boiler to build pressure, hang
// gears on the airship's lifts to start its rotors, and climb a rope to be
// ready for takeoff. The field is drawn in more detail than the other games'.

/** The most robots a match has, each starting with a gear and 10 fuel. */
const MOST_ROBOTS = 6;
const PRELOAD_FUEL = 10;

/**
 * Robots aim at the middle of their own boiler's high goal, level with its rim:
 * the arc crosses the rim's height right over the middle, so shots drop in.
 */
const targets: Target[] = (['blue', 'red'] as Alliance[]).map((alliance) => {
  const { high } = boilerGoals(alliance);
  return { alliance, position: [high.x, high.top, high.z] };
});

const OPTIONS: FieldSpec[] = [{ key: 'fouls', label: 'Fouls (5 points a foul, 25 a technical foul, to the other alliance)', kind: 'boolean', default: true }];

function build(values: Record<string, unknown>): GameDefinition {
  const options = resolveFields<{ fouls: boolean }>(OPTIONS, values);
  return {
    id: 'steamworks-2017',
    name: 'FIRST STEAMWORKS (2017)',
    description: 'Shoot fuel into your boiler to build steam pressure, hang gears on your airship to start its rotors, and climb a rope to be ready for takeoff.',
    title: 'STEAMWORKS',
    season: '2017',
    pieceCards: [
      { name: 'Fuel', shape: 'ball', color: FUEL.color },
      { name: 'Gear', shape: 'gear', color: GEAR.color },
    ],
    field: { ...FIELD, driverStationZ: -2.2, carpet: '#2f4a2f', ownWalls: true, openEnds: true },
    statics: statics(),
    props: [],
    spawns,
    // Fuel first: robots' preloaded fuel comes from the first group. Everything starts off the field,
    // in the loading lanes and the hopper bins, for the rules to hand out.
    pieces: [
      { shape: 'ball', radius: FUEL.radius, mass: FUEL.mass, color: FUEL.color, bounce: 0.5, positions: [], stock: 2 * LANE_FUEL + HOPPER_BINS.length * BIN_FUEL },
      { shape: 'gear', radius: GEAR.radius, length: GEAR.thickness, mass: GEAR.mass, color: GEAR.color, bounce: 0.15, positions: [], stock: 2 * LANE_GEARS + MOST_ROBOTS },
    ],
    targets,
    towers: ropeTowers,
    pegs: PEGS,
    startAreas,
    startZone,
    startMap: startMap(),
    preload: PRELOAD_FUEL,
    // Fuel in robots' hoppers stays loose, and spills out of an overfull one.
    physicalHoppers: true,
    createRules: () => createSteamworksRules({ fouls: options.fouls }),
    options: OPTIONS,
    configure: build,
  };
}

export const steamworks2017: GameDefinition = build({});
