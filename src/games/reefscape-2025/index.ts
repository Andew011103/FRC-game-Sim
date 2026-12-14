import { resolveFields } from '../../sim/subsystems/types';
import { HUMAN_PLAYERS, HUMAN_PLAYER_OPTION } from '../rebuilt-2026';
import type { GameDefinition, ReefFace } from '../types';
import { CAGES, FACE_ANGLES, FIELD, REEF, pieces, reefX, spawns, startAreas, startMap, startZone, statics } from './field';
import { createReefscapeRules } from './rules';

/** Each reef's six faces, for robots lining up to place coral on a branch. */
function reefFaces(): ReefFace[] {
  return (['blue', 'red'] as const).flatMap((alliance) =>
    FACE_ANGLES.map((angle) => ({
      alliance,
      x: reefX(alliance) + Math.cos(angle) * REEF.troughApothem,
      z: Math.sin(angle) * REEF.troughApothem,
      out: { x: Math.cos(angle), z: Math.sin(angle) },
      branchOffset: REEF.branchOffset,
    })),
  );
}

/** REEFSCAPE with the player's menu choices: for now, how good the human players at the processors are. */
function build(values: Record<string, unknown>): GameDefinition {
  const { humanPlayer } = resolveFields<{ humanPlayer: string }>([HUMAN_PLAYER_OPTION], values);
  const skill = HUMAN_PLAYERS[humanPlayer] ?? HUMAN_PLAYERS.default;
  return { ...base, options: [HUMAN_PLAYER_OPTION], configure: build, createRules: () => createReefscapeRules({ humanPlayer: skill }) };
}

const base: GameDefinition = {
  id: 'reefscape-2025',
  name: 'REEFSCAPE (2025)',
  description: 'Place coral on the reef, score algae in the processor and net, then climb a cage.',
  title: 'REEFSCAPE',
  season: '2025',
  // Its own keys: K or Space lets go of coral and algae, and V climbs.
  controls: { shoot: ['reefScore', 'reefScore2'], climb: ['reefClimb'] },
  pieceCards: [
    { name: 'Coral', shape: 'tube', color: '#f1f5f9' },
    { name: 'Algae', shape: 'ball', color: '#2bb3a0' },
  ],
  field: { ...FIELD, driverStationZ: 1.829 },
  statics: statics(),
  props: [],
  spawns,
  pieces: pieces(),
  startAreas,
  startZone,
  startMap: startMap(),
  // Each robot starts holding one coral.
  preload: 1,
  cages: CAGES,
  reefFaces: reefFaces(),
  createRules: () => createReefscapeRules({ humanPlayer: HUMAN_PLAYERS.default }),
};

export const reefscape2025: GameDefinition = build({});
