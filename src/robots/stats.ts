import { SUBSYSTEM_SPECS } from '../sim/subsystems';
import { resolveSettings, turnedHalfHeight, type Turn } from '../sim/subsystems/types';
import { frameTop, outlineOf } from './chassis';
import { averageRate } from '../sim/subsystems/shooter';
import { cageClimbTime } from '../sim/subsystems/climber';
import { coralIndexTime, type ManipulatorSettings } from '../sim/subsystems/manipulator';
import { v3 } from '../sim/math';
import { isDecoration } from './spec';
import { gameOfRobot } from './index';
import type { RobotDefinition } from './types';

// Figures worked out from a robot's data alone, for the robot selector and
// the starting-position editor. Nothing here runs the simulation.

type Parts = Record<string, unknown>[];

/** Each subsystem's settings with defaults filled in, whatever format the file is in. */
function resolvedParts(def: RobotDefinition): Parts {
  return def.subsystems.flatMap((subsystem) => {
    const spec = SUBSYSTEM_SPECS[subsystem.type];
    return spec ? [{ type: spec.type, ...resolveSettings<Record<string, unknown>>(spec, subsystem, def.chassis) }] : [];
  });
}

const num = (value: unknown): number => (typeof value === 'number' ? value : 0);

/**
 * How far the robot reaches out from its centre each way on the floor: its
 * bumpers, or any solid part that sticks out past them. Parts only for looks
 * are left out.
 */
export function reachOf(def: RobotDefinition): { front: number; back: number; left: number; right: number } {
  const reach = outlineOf(def.chassis);
  for (const part of resolvedParts(def)) {
    if (isDecoration(part as { type: string; solid?: unknown })) continue;
    if (typeof part.sizeX !== 'number' || typeof part.sizeZ !== 'number') continue;
    const x = num(part.x);
    const z = num(part.z);
    reach.front = Math.max(reach.front, x + part.sizeX / 2);
    reach.back = Math.max(reach.back, -(x - part.sizeX / 2));
    reach.right = Math.max(reach.right, z + part.sizeZ / 2);
    reach.left = Math.max(reach.left, -(z - part.sizeZ / 2));
  }
  return reach;
}

/** Height of the tallest fixed part of the robot above the carpet. Parts that fold away are not counted. */
export function robotHeight(def: RobotDefinition): number {
  let top = frameTop(def.chassis);
  for (const part of resolvedParts(def)) {
    const fixed =
      part.type === 'hopper' ||
      part.type === 'shooter' ||
      (part.type === 'structure' && part.solid !== false) ||
      (part.type === 'blocker' && part.deployable === false);
    if (!fixed) continue;
    if (part.type === 'structure') {
      // A turned structure reaches as high as its highest corner.
      const reach = turnedHalfHeight([num(part.sizeX), num(part.sizeY), num(part.sizeZ)], part as unknown as Turn);
      top = Math.max(top, num(part.bottom) + num(part.sizeY) / 2 + reach);
    } else top = Math.max(top, num(part.bottom) + num(part.sizeY));
  }
  return top;
}

/** Whether the robot may pass under a bar this far above the carpet, going by its label or else its height. */
export function fitsUnder(def: RobotDefinition, clearance: number): boolean {
  if (def.traversal === 'trench') return true;
  if (def.traversal === 'bump') return false;
  return robotHeight(def) < clearance;
}

export interface Stat {
  label: string;
  /** The figure as text, with its unit. */
  text: string;
  /** 0 to 1: how far along its bar the figure sits. */
  fraction: number;
  /** False when the robot has nothing this figure is about, such as fire rate without a shooter. */
  applies: boolean;
}

/**
 * Where a value sits between two ends, bent so the scale suits the figure: a
 * bend below 1 spreads out the low end (10 to 15 fuel is a big step, 110 to
 * 115 a small one), above 1 the high end. Each bend is set so a reference
 * value lands where it should, such as 18 shots a second at three quarters.
 */
export function scaleFraction(value: number, least: number, most: number, bend: number): number {
  if (!(value > least)) return 0;
  return Math.min(1, ((value - least) / (most - least)) ** bend);
}

/** Each figure's ends and bend. The bends put 50 kg at half, 18 shots a second and 70 fuel at three quarters. */
export const STAT_SCALES = {
  speed: { least: 0.5, most: 10, bend: 0.6 },
  acceleration: { least: 0.5, most: 15, bend: 0.6 },
  weight: { least: 10, most: 70, bend: Math.log(0.5) / Math.log(40 / 60) },
  fireRate: { least: 0.5, most: 32, bend: Math.log(0.75) / Math.log(17.5 / 31.5) },
  intakeRate: { least: 0.5, most: 50, bend: 0.6 },
  capacity: { least: 1, most: 130, bend: Math.log(0.75) / Math.log(69 / 129) },
  // Times: the shorter, the fuller the bar. The bends put a 0.5 s coral indexing time and a 0.6 s lift to L4 at three quarters, and a 3 s climb at 60%.
  indexTime: { least: 0.1, most: 3, bend: Math.log(0.25) / Math.log(0.4 / 2.9) },
  liftTime: { least: 0.1, most: 3, bend: Math.log(0.25) / Math.log(0.5 / 2.9) },
  climbTime: { least: 0.25, most: 12, bend: Math.log(0.4) / Math.log(2.75 / 11.75) },
  // The bend puts a quarter second to let a gear go onto a peg at three quarters.
  placeTime: { least: 0.02, most: 2, bend: Math.log(0.25) / Math.log(0.23 / 1.98) },
  // The bend puts a 4 m algae shot at half.
  algaeRange: { least: 0.5, most: 9, bend: Math.log(0.5) / Math.log(3.5 / 8.5) },
} as const;

const scaled = (value: number, scale: keyof typeof STAT_SCALES) => {
  const { least, most, bend } = STAT_SCALES[scale];
  return scaleFraction(value, least, most, bend);
};

/** How full a time's bar is: full for the quickest, empty for the slowest. */
const quick = (seconds: number, scale: keyof typeof STAT_SCALES) => 1 - scaled(seconds, scale);

/** A figure for something the robot does not have: no bar, and the text given. */
const none = (label: string, text = 'None'): Stat => ({ label, text, fraction: 0, applies: false });

/** How fast the robot drives, and how heavy it is: shown for every game. */
function driveStats(def: RobotDefinition): Stat[] {
  const { maxSpeed, maxAccel } = def.drivetrain;
  const { mass } = def.chassis;
  return [
    { label: 'Speed', text: `${maxSpeed.toFixed(1)} m/s`, fraction: scaled(maxSpeed, 'speed'), applies: true },
    { label: 'Acceleration', text: `${maxAccel.toFixed(1)} m/s²`, fraction: scaled(maxAccel, 'acceleration'), applies: true },
    { label: 'Weight', text: `${mass.toFixed(0)} kg`, fraction: scaled(mass, 'weight'), applies: true },
  ];
}

/**
 * REEFSCAPE's figures: besides driving, how long a coral takes from the
 * intake to the end effector, the elevator takes from stowed to L4, and a
 * climb takes, on a deep cage if it can climb one, or else a shallow one.
 */
function reefscapeStats(def: RobotDefinition, parts: Parts): Stat[] {
  const effector = parts.find((part) => part.type === 'manipulator') as ManipulatorSettings | undefined;
  const intake = parts.find((part) => part.type === 'intake');
  const climber = parts.find((part) => part.type === 'climber');
  // A coral comes in through an intake, from its middle.
  const mouth = intake ? v3(num(intake.x), num(intake.bottom) + num(intake.sizeY) / 2, num(intake.z)) : null;
  const indexing = effector?.coral && mouth ? coralIndexTime(effector, mouth) : null;
  const lift = effector?.levelL4 ? effector.liftTime : null;
  const range = effector?.algae && effector.algaeEffector === 'shoot' ? effector.algaeRange : null;
  const climb = climber ? cageClimbTime({ climbTime: num(climber.climbTime), speed: num(climber.speed) }) : null;
  return [
    ...driveStats(def),
    indexing !== null
      ? { label: 'Indexing time', text: `${indexing.toFixed(2)} s`, fraction: quick(indexing, 'indexTime'), applies: true }
      : none('Indexing time'),
    lift !== null ? { label: 'Stowed to L4', text: `${lift.toFixed(2)} s`, fraction: quick(lift, 'liftTime'), applies: true } : none('Stowed to L4', 'No L4'),
    // How far from the net an algae shooter shoots; placers lift algae over it instead.
    range !== null
      ? { label: 'Algae range', text: `${range.toFixed(1)} m`, fraction: scaled(range, 'algaeRange'), applies: true }
      : none('Algae range', 'No shooter'),
    climb !== null
      ? {
          label: 'Climb time',
          text: `${climber!.cages === 'shallow' ? 'Shallow' : 'Deep'}, ${climb.toFixed(1)} s`,
          fraction: quick(climb, 'climbTime'),
          applies: true,
        }
      : none('Climb time', 'No Climb'),
  ];
}

/** The figures shown as bars when choosing a robot, for the game it was built for. */
export function robotStats(def: RobotDefinition): Stat[] {
  const parts = resolvedParts(def);
  if (gameOfRobot(def) === 'reefscape-2025') return reefscapeStats(def, parts);
  const shooters = parts.filter((part) => part.type === 'shooter');
  const intakes = parts.filter((part) => part.type === 'intake');
  const hoppers = parts.filter((part) => part.type === 'hopper');
  // A shooter that fires in bursts counts at its average rate, bursts included.
  const fireRate = shooters.reduce(
    (sum, part) =>
      sum +
      num(part.lanes) *
        averageRate({
          rate: num(part.rate),
          burst: part.burst === true,
          burstSteady: part.burstSteady === true,
          burstRate: num(part.burstRate),
          burstFrequency: num(part.burstFrequency),
          burstLength: num(part.burstLength),
        }),
    0,
  );
  // Intakes used in turn work one at a time, so only the fastest of them counts.
  const intakeRate =
    intakes.filter((part) => part.switchable !== true).reduce((sum, part) => sum + num(part.rate), 0) +
    Math.max(0, ...intakes.filter((part) => part.switchable === true).map((part) => num(part.rate)));
  const capacity = hoppers.reduce(
    (sum, part) => sum + (part.expandable === true ? Math.max(num(part.capacity), num(part.expandedCapacity)) : num(part.capacity)),
    0,
  );
  // The tightest shooter's spread, turned into a score: no spread is 100%, the widest allowed is 0%.
  const spread = shooters.length > 0 ? Math.min(...shooters.map((part) => num(part.spread))) : 15;
  const accuracy = shooters.length > 0 ? 1 - spread / 15 : 0;
  const onTheMove = shooters.length > 0 ? Math.max(...shooters.map((part) => num(part.moveAccuracy))) / 100 : 0;
  const shoots = shooters.length > 0;
  const steamworks = gameOfRobot(def) === 'steamworks-2017';
  const climber = parts.find((part) => part.type === 'climber');
  const gear = parts.find((part) => part.type === 'gear');
  const climb = climber ? cageClimbTime({ climbTime: num(climber.climbTime), speed: num(climber.speed) }) : null;
  const place = gear ? num(gear.placeTime) : null;

  return [
    ...driveStats(def),
    shoots ? { label: 'Fire rate', text: `${fireRate.toFixed(1)} per s`, fraction: scaled(fireRate, 'fireRate'), applies: true } : none('Fire rate'),
    intakes.length > 0
      ? { label: 'Intake rate', text: `${intakeRate.toFixed(1)} per s`, fraction: scaled(intakeRate, 'intakeRate'), applies: true }
      : none('Intake rate'),
    hoppers.length > 0 ? { label: 'Capacity', text: `${capacity} fuel`, fraction: scaled(capacity, 'capacity'), applies: true } : none('Capacity'),
    shoots ? { label: 'Accuracy', text: `${Math.round(accuracy * 100)}%`, fraction: accuracy, applies: true } : none('Accuracy'),
    // STEAMWORKS robots are told apart by their climbs and gears instead; nobody shot on the move.
    ...(steamworks
      ? [
          climb !== null
            ? { label: 'Climb time', text: `${climb.toFixed(1)} s`, fraction: quick(climb, 'climbTime'), applies: true }
            : none('Climb time', 'No climb'),
          place !== null
            ? { label: 'Gear placement', text: `${place.toFixed(2)} s`, fraction: quick(place, 'placeTime'), applies: true }
            : none('Gear placement', 'No gear holder'),
        ]
      : [shoots ? { label: 'Shoot on move', text: `${Math.round(onTheMove * 100)}%`, fraction: onTheMove, applies: true } : none('Shoot on move')]),
  ];
}

/**
 * What sets a robot apart, for the robot selector. Parts nearly every robot
 * has (a hopper, an intake, a shooter) are not listed; their absence or an
 * unusual kind of them is. lowBarClearance is the height of the field's low bars, or 0 if it has none.
 */
/** A turret that turns less than this, in all, is a turreted dumper rather than a limited turret. */
export const DUMPER_RANGE = 60;

export function robotTags(def: RobotDefinition, lowBarClearance: number): string[] {
  const parts = resolvedParts(def);
  const of = (type: string): Parts => parts.filter((part) => part.type === type);
  const tags: string[] = [];
  if (lowBarClearance > 0 && !fitsUnder(def, lowBarClearance)) tags.push('Bump only');
  const steamworks = gameOfRobot(def) === 'steamworks-2017';
  // In 2017 hardly anyone drove swerve, so it is the one that stands out; tank drive was the usual.
  if (steamworks) {
    if (def.drivetrain.type === 'swerve') tags.push(def.drivetrain.mecanum ? 'Mecanum drive' : 'Swerve drive');
  } else if (def.drivetrain.type === 'tank') tags.push('Tank drive');
  // Two tags are hard to tell from the parts alone, so an official robot may set them itself.
  if (def.dualIntake ?? of('intake').length >= 2) tags.push('Dual intake');
  if (of('intake').some((part) => part.outtake === true)) tags.push('Outtake');
  const expanding = of('hopper').filter((part) => part.expandable === true);
  if (expanding.some((part) => part.extensionType === 'net')) tags.push('Hopper net');
  // Nearly every 2017 robot's hopper grew past its frame and was open on top, so those say nothing that year.
  if (!steamworks && expanding.some((part) => part.extensionType !== 'net')) tags.push('Expanding hopper');
  if (!steamworks && of('hopper').some((part) => part.openTop === true)) tags.push('Open top');
  const shooters = of('shooter');
  if (gameOfRobot(def) === 'reefscape-2025') {
    // Hardly any REEFSCAPE robot shoots, so the ones that do are marked: a shooter, or an end effector that shoots algae.
    if (shooters.length > 0 || of('manipulator').some((part) => part.algae === true && part.algaeEffector === 'shoot')) tags.push('Shoots Algae');
  } else if (shooters.length === 0) tags.push('No shooter');
  // STEAMWORKS has nowhere to pass to.
  else if (gameOfRobot(def) !== 'steamworks-2017' && shooters.every((part) => part.canPass === false)) tags.push('No passing');
  if (of('gear').some((part) => part.floorPickup === true)) tags.push('Ground gear intake');
  const turrets = shooters.filter((part) => part.turret === true);
  const ranges = turrets.map((part) => (typeof part.turretRange === 'number' ? part.turretRange : 360));
  const double = def.doubleTurret ?? turrets.length >= 2;
  if (ranges.some((range) => range < DUMPER_RANGE)) tags.push('Turreted dumper');
  else if (ranges.some((range) => range < 360)) tags.push('Limited turret');
  else if (turrets.length > 0 && !double) tags.push('Turret');
  if (double) tags.push('Double turret');
  if (shooters.some((part) => part.fixedHood === true)) tags.push('Fixed hood');
  if (of('blocker').length > 0) tags.push('Shot blocker');
  if (of('climber').length > 0) tags.push('Climber');
  return tags;
}
