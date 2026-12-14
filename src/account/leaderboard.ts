import { configuredGame, findGame } from '../games';
import { PASS } from '../pass/pass';
import type { RobotDefinition } from '../robots/types';
import { useGame } from '../ui/store';
import { supabaseClient } from './account';

// Leaderboards: a board for each official robot and an overall board, for
// each game with leaderboards, in each Drive Pass season. A run counts when it
// is a timed singleplayer match, by a signed-in player, with an official robot
// and the standard rules. The database keeps every run and ranks players by
// their best one; it also decides top-3 places and their Ranking Points, so a
// player cannot give themselves either.

/** One place on a board. */
export interface BoardRow {
  place: number;
  userId: string;
  name: string;
  /** Drive Pass name color and badge reward ids, for showing the name as the player styled it. */
  nameColor: string;
  badge: string;
  robotId: string;
  score: number;
  playedAt: string;
}

/** Where a player stands on one board: a robot's, or a game's overall one (robotId null). */
export interface Standing {
  gameId: string;
  robotId: string | null;
  place: number;
  score: number;
}

/** Ranking Points for a first top-3 place on a season's overall board. */
export const TOP3_RP = [15, 12, 10];
/** How many players a board shows. */
export const BOARD_SIZE = 20;

/** The games with leaderboards. Each has boards of its own, and its own top 3. */
export const LEADERBOARD_GAMES = ['rebuilt-2026', 'reefscape-2025'];

/**
 * Which season a game's runs are kept under: the first game's under the Drive
 * Pass season's own id, as they always have been, and every other game's under
 * the season's id and the game's, so each game's boards are its own.
 */
export function boardSeason(gameId: string, season: string = PASS.id): string {
  return gameId === LEADERBOARD_GAMES[0] ? season : `${season}:${gameId}`;
}

/** A game's short name, such as REEFSCAPE. */
export const gameTitle = (gameId: string): string => findGame(gameId).title ?? findGame(gameId).name;

/** Whether the rules are the standard ones: anything else (more fuel, a stronger human player) does not rank. */
export function standardRules(gameId: string, options: Record<string, unknown> | undefined): boolean {
  const specs = configuredGame(gameId).options ?? [];
  return specs.every((spec) => options?.[spec.key] === undefined || options[spec.key] === spec.default);
}

/** Whether a finished singleplayer run can go on the leaderboards, and if not, why. */
export function rankable(robot: RobotDefinition, timed: boolean, powerUps = false): string | null {
  const { gameId, gameOptions, account } = useGame.getState();
  if (!timed) return 'Only timed matches go on the leaderboards.';
  if (!LEADERBOARD_GAMES.includes(gameId)) return `Only ${LEADERBOARD_GAMES.map(gameTitle).join(' and ')} matches go on the leaderboards.`;
  if (powerUps) return 'Matches with power-ups allowed do not go on the leaderboards.';
  if (!robot.official) return 'Custom robots do not go on the leaderboards.';
  if (!standardRules(gameId, gameOptions[gameId])) return 'Only matches with the standard rules go on the leaderboards.';
  if (!account) return 'Sign in to put your runs on the leaderboards.';
  return null;
}

/**
 * Adds a finished run to its game's leaderboards, then checks what it earned:
 * a first top-3 place in that game this season, and first place on its
 * robot's board. Returns a note for the player, or null.
 */
export async function submitRun(gameId: string, robotId: string, score: number): Promise<string | null> {
  const supabase = supabaseClient();
  if (!supabase || !useGame.getState().account) return null;
  const season = boardSeason(gameId);
  const { error } = await supabase
    .from('leaderboard_runs')
    .insert({ season_id: season, robot_id: robotId, score: Math.max(0, Math.min(5000, Math.round(score))) });
  if (error) {
    console.warn('Adding the run to the leaderboards failed:', error.message);
    return null;
  }
  const { data: points } = await supabase.rpc('claim_top3', { p_season: season });
  const before = useGame.getState().champions;
  await refreshStanding();
  const notes: string[] = [];
  const rp = Number(points) || 0;
  if (rp > 0) notes.push(`Top ${TOP3_RP.indexOf(rp) + 1} in ${gameTitle(gameId)} this season! +${rp} Ranking Points.`);
  if (!before.includes(robotId) && useGame.getState().champions.includes(robotId)) notes.push('You are first on this robot’s leaderboard.');
  return notes.length > 0 ? notes.join(' ') : null;
}

/** Brings this player's champion robots, in every game, and their top-3 Ranking Points from every game's overall board, up to date. */
export async function refreshStanding(): Promise<void> {
  const supabase = supabaseClient();
  const { account, setStanding } = useGame.getState();
  if (!supabase || !account) {
    setStanding([], 0);
    return;
  }
  const [standings, awards] = await Promise.all([
    fetchStandings(account.id),
    supabase
      .from('season_awards')
      .select('rp')
      .eq('user_id', account.id)
      .in('season_id', LEADERBOARD_GAMES.map((game) => boardSeason(game))),
  ]);
  const champions = (standings ?? []).filter((standing) => standing.robotId && standing.place === 1).map((standing) => standing.robotId!);
  const rp = (awards.data ?? []).reduce((total, award) => total + (Number(award.rp) || 0), 0);
  setStanding(champions, rp);
}

/** One of a game's boards this season: a robot's, or the game's overall one when robotId is null. */
export async function fetchBoard(gameId: string, robotId: string | null): Promise<BoardRow[] | null> {
  const supabase = supabaseClient();
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('leaderboard', { p_season: boardSeason(gameId), p_robot: robotId });
  if (error || !Array.isArray(data)) {
    if (error) console.warn('Reading the leaderboard failed:', error.code, error.message);
    return null;
  }
  return (data as Record<string, unknown>[]).map((row) => ({
    place: Number(row.place),
    userId: String(row.user_id),
    name: String(row.display_name ?? 'Driver'),
    nameColor: typeof row.name_color === 'string' ? row.name_color : '',
    badge: typeof row.badge === 'string' ? row.badge : '',
    robotId: String(row.robot_id),
    score: Number(row.score) || 0,
    playedAt: String(row.played_at),
  }));
}

/** Where a player stands on every board of every game this season (only places in the top 20). */
export async function fetchStandings(userId: string): Promise<Standing[] | null> {
  const supabase = supabaseClient();
  if (!supabase) return null;
  const games = await Promise.all(
    LEADERBOARD_GAMES.map(async (gameId) => {
      const { data, error } = await supabase.rpc('player_rankings', { p_user: userId, p_season: boardSeason(gameId) });
      if (error || !Array.isArray(data)) return null;
      return (data as Record<string, unknown>[]).map((row) => ({
        gameId,
        robotId: typeof row.robot_id === 'string' ? row.robot_id : null,
        place: Number(row.place),
        score: Number(row.score) || 0,
      }));
    }),
  );
  if (games.every((standings) => standings === null)) return null;
  return games.flatMap((standings) => standings ?? []);
}

/** Time left in the season, as "7d 17:02:39". */
export function countdown(until: string, now = Date.now()): string {
  const left = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  const days = Math.floor(left / 86400);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${days}d ${two(Math.floor((left % 86400) / 3600))}:${two(Math.floor((left % 3600) / 60))}:${two(left % 60)}`;
}
