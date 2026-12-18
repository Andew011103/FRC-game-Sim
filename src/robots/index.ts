import { iconOf, teamOf } from './team';
import type { RobotDefinition } from './types';

// Every JSON file in builtin/ is an official robot. To add one, put its file
// there (the builder's "Save as official" button does this while developing).
const files = import.meta.glob<RobotDefinition>('./builtin/*.json', { eager: true, import: 'default' });

/** Robots that ship with the game, in file-name order. */
export const OFFICIAL_ROBOTS: RobotDefinition[] = Object.keys(files)
  .sort()
  .map((path) => ({ ...files[path], team: teamOf(files[path]), icon: iconOf(files[path]), official: true }));

// While developing, saving an official robot changes this folder. The running
// game and the interface's state both hold the old list, and patching the
// new one in leaves them out of step, so the page starts again instead.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());

/** A plain swerve chassis, used only if there is no other robot to fall back on. */
const BASIC_ROBOT: RobotDefinition = {
  id: 'basic',
  name: 'Basic robot',
  official: false,
  chassis: { length: 0.7, width: 0.7, height: 0.2, mass: 50, groundClearance: 0.07, bumperThickness: 0.08 },
  drivetrain: {
    type: 'swerve',
    wheelBase: 0.56,
    trackWidth: 0.56,
    wheelRadius: 0.05,
    maxSpeed: 4.05,
    maxAccel: 9,
    grip: 1.1,
    maxAngularSpeed: 5.2,
  },
  subsystems: [],
};

/** The robot selected when nothing else is: the first official one. */
export const DEFAULT_ROBOT_ID = OFFICIAL_ROBOTS[0]?.id ?? BASIC_ROBOT.id;

/** The game a robot was built for. */
export const gameOfRobot = (robot: RobotDefinition): string => robot.game ?? 'rebuilt-2026';

/** A robot's name as a file name: lower-case letters, digits and dashes. */
export function slugOf(robot: Pick<RobotDefinition, 'name'>): string {
  return (
    robot.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'robot'
  );
}

/**
 * The id, and file name, a robot is saved under as an official robot. An
 * official robot for the same game with the same name keeps its own file,
 * whatever that file is called, so saving an edited copy under that name
 * updates the robot instead of adding a second one. Otherwise it is the name
 * as a file name; when an official robot for another game already has that,
 * such as a team's robot for each year, the game goes on the end, so that
 * robot is left alone.
 */
export function officialIdOf(robot: Pick<RobotDefinition, 'name' | 'game'>, officials: RobotDefinition[] = OFFICIAL_ROBOTS): string {
  const game = robot.game ?? 'rebuilt-2026';
  const name = robot.name.trim().toLowerCase();
  const same = officials.find((other) => gameOfRobot(other) === game && other.name.trim().toLowerCase() === name);
  if (same) return same.id;
  const id = slugOf(robot);
  const taken = officials.find((other) => other.id === id);
  return !taken || gameOfRobot(taken) === game ? id : `${id}-${game}`;
}

/** The robots to offer for a game: those built for it. The practice field takes any robot. */
const ANY_ROBOT_GAMES = new Set(['sandbox']);

export function robotsForGame<T extends RobotDefinition>(robots: T[], gameId: string): T[] {
  if (ANY_ROBOT_GAMES.has(gameId)) return robots;
  return robots.filter((robot) => gameOfRobot(robot) === gameId);
}

/** Looks a robot up by id among the official robots and any custom ones given. */
export function findRobot(id: string, custom: RobotDefinition[] = []): RobotDefinition {
  return (
    OFFICIAL_ROBOTS.find((robot) => robot.id === id) ??
    custom.find((robot) => robot.id === id) ??
    OFFICIAL_ROBOTS[0] ??
    custom[0] ??
    BASIC_ROBOT
  );
}
