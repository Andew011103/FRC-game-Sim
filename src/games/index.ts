import { rebuilt2026 } from './rebuilt-2026';
import { reefscape2025 } from './reefscape-2025';
import { sandbox } from './sandbox';
import { steamworks2017 } from './steamworks-2017';
import type { GameDefinition } from './types';

/** Every field the player can choose. Add new seasons here. */
export const GAMES: GameDefinition[] = [rebuilt2026, reefscape2025, steamworks2017, sandbox];

export function findGame(id: string): GameDefinition {
  return GAMES.find((game) => game.id === id) ?? GAMES[0];
}

/** A game set up with the player's menu choices, for games that have any. */
export function configuredGame(id: string, options: Record<string, unknown> = {}): GameDefinition {
  const game = findGame(id);
  return game.configure?.(options) ?? game;
}

/** How long a game's timed match lasts on the clock, as m:ss, leaving out time added after it. */
export function matchLength(id: string): string {
  const phases = findGame(id).createRules?.().phases ?? [];
  const seconds = phases.filter((phase) => !phase.extra).reduce((total, phase) => total + phase.duration, 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
