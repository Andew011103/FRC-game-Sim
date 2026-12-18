import { describe, expect, it } from 'vitest';
import { boardSeason, rankable } from '../src/account/leaderboard';
import { GAMES } from '../src/games';
import { findRobot, officialIdOf } from '../src/robots';
import type { RobotDefinition } from '../src/robots/types';
import { useGame } from '../src/ui/store';

describe('official robots', () => {
  const officials = [
    { id: 'op-robotics', name: 'OP Robotics', team: '2056' },
    { id: 'kitbot-2025', name: 'Kitbot (2025)', game: 'reefscape-2025' },
  ] as RobotDefinition[];

  it('a robot saved as official again keeps its file', () => {
    expect(officialIdOf({ name: 'OP Robotics' }, officials)).toBe('op-robotics');
    expect(officialIdOf({ name: 'Kitbot (2025)', game: 'reefscape-2025' }, officials)).toBe('kitbot-2025');
    expect(officialIdOf({ name: 'Brand new', game: 'reefscape-2025' }, officials)).toBe('brand-new');
  });

  it('an edited copy saved under an official robot\'s name updates that robot, whatever its file is called', () => {
    const withYear = [...officials, { id: 'surf-city-vikings-steamworks-2017', name: 'Surf City Vikings', game: 'steamworks-2017' }] as RobotDefinition[];
    expect(officialIdOf({ name: 'Surf City Vikings', game: 'steamworks-2017' }, withYear)).toBe('surf-city-vikings-steamworks-2017');
    expect(officialIdOf({ name: ' surf city vikings ', game: 'steamworks-2017' }, withYear)).toBe('surf-city-vikings-steamworks-2017');
    // A copy still called "... copy" is a robot of its own.
    expect(officialIdOf({ name: 'Surf City Vikings copy', game: 'steamworks-2017' }, withYear)).toBe('surf-city-vikings-copy');
    // The same name in another game is not that robot.
    expect(officialIdOf({ name: 'Surf City Vikings' }, withYear)).toBe('surf-city-vikings');
  });

  it("a robot named like another game's official robot gets its own file, leaving that robot alone", () => {
    expect(officialIdOf({ name: 'OP Robotics', game: 'reefscape-2025' }, officials)).toBe('op-robotics-reefscape-2025');
    expect(officialIdOf({ name: 'Kitbot (2025)' }, officials)).toBe('kitbot-2025-rebuilt-2026');
  });
});

describe('changing game', () => {
  it('every game has a name and its pieces for the Change game screen', () => {
    for (const game of GAMES) {
      expect(game.name, game.id).toBeTruthy();
      expect(game.pieceCards?.length, game.id).toBeGreaterThan(0);
    }
  });

  it('switches only to games that exist, and forgets a starting spot from the old field', () => {
    const state = useGame.getState();
    state.setGameId('rebuilt-2026');
    useGame.setState({ startPose: { x: 1, z: 1, yaw: 0 } as never });
    useGame.getState().setGameId('sandbox');
    expect(useGame.getState().gameId).toBe('sandbox');
    expect(useGame.getState().startPose).toBeNull();
    useGame.getState().setGameId('not-a-game');
    expect(useGame.getState().gameId).toBe('sandbox');
    useGame.getState().setGameId('rebuilt-2026');
  });

  it('REBUILT and REEFSCAPE matches go on the leaderboards, each game on boards of its own', () => {
    const robot = findRobot('kitbot');
    useGame.getState().setGameId('sandbox');
    expect(rankable(robot, true)).toMatch(/REBUILT and REEFSCAPE/);
    useGame.getState().setGameId('rebuilt-2026');
    expect(rankable(robot, true) ?? '').not.toMatch(/REBUILT/);
    useGame.getState().setGameId('reefscape-2025');
    expect(rankable(findRobot('elevator-2025'), true) ?? '').not.toMatch(/REEFSCAPE/);
    useGame.getState().setGameId('rebuilt-2026');
    // REBUILT's runs stay where they always were; REEFSCAPE's are kept apart.
    expect(boardSeason('rebuilt-2026', 'season-1')).toBe('season-1');
    expect(boardSeason('reefscape-2025', 'season-1')).toBe('season-1:reefscape-2025');
  });
});
