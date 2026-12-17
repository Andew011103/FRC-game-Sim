import { useCallback, useState } from 'react';
import { GAMES } from '../games';
import type { GameDefinition, PieceCard } from '../games/types';
import { BIOCORE_CARD, markRevealSeen } from './biocore';
import { useGame } from './store';
import { TextCrawl } from './TextCrawl';

/** A game as its card shows it: its short name, its year if it has one, and its game pieces. */
interface CardGame {
  id: string;
  label: string;
  year: string | null;
  pieces: PieceCard[];
}

/**
 * Games that are on their way but not playable yet, shown greyed out so
 * players can see what is coming.
 */
const UPCOMING: CardGame[] = [];

const asCard = (game: GameDefinition): CardGame => ({
  id: game.id,
  label: game.title ?? game.name,
  year: game.season && /^\d{4}$/.test(game.season) ? game.season : null,
  pieces: game.pieceCards ?? [],
});

/** Games that are not from a season, like the practice field, first; then oldest season first. */
const bySeason = (a: CardGame, b: CardGame) => Number(a.year ?? 0) - Number(b.year ?? 0);

/** Every game the player can choose, each as a card with drawings of its game pieces, its name and its year. */
export function ChangeGame() {
  const setScreen = useGame((state) => state.setScreen);
  const gameId = useGame((state) => state.gameId);
  const setGameId = useGame((state) => state.setGameId);
  // A guest in a room plays the room's game; only its host changes it.
  const roomGame = useGame((state) => (state.room?.role === 'guest' ? state.room.settings.gameId : null));
  const pick = (id: string) => {
    setGameId(id);
    setScreen('home');
  };
  // BIOCORE is only a prank: choosing it plays its "reveal", then comes back here.
  const [revealing, setRevealing] = useState(false);
  const endReveal = useCallback(() => setRevealing(false), []);

  return (
    <div className="screen">
      <header className="screen-head">
        <button className="small" onClick={() => setScreen('home')}>
          Back
        </button>
        <h1>Change game</h1>
      </header>
      <div className="screen-body">
        <div className="game-grid">
          {GAMES.map(asCard)
            .sort(bySeason)
            .map((game) => (
            <button
              key={game.id}
              className={`card game-card${game.id === gameId ? ' selected' : ''}`}
              aria-pressed={game.id === gameId}
              disabled={roomGame !== null && game.id !== roomGame}
              title={roomGame !== null && game.id !== roomGame ? 'The room plays its host’s game.' : undefined}
              onClick={() => pick(game.id)}
            >
              <GameCardBody game={game} />
              {game.id === gameId && <span className="game-card-tag">Playing</span>}
            </button>
          ))}
          <button
            className="card game-card"
            onClick={() => {
              markRevealSeen();
              setRevealing(true);
            }}
          >
            <GameCardBody game={BIOCORE_CARD} />
            <span className="game-card-tag">New</span>
          </button>
          {UPCOMING.map((game) => (
            <button key={game.id} className="card game-card upcoming" disabled title="Not playable yet">
              <GameCardBody game={game} />
              <span className="game-card-tag">Coming soon</span>
            </button>
          ))}
        </div>
      </div>
      {revealing && <TextCrawl onDone={endReveal} />}
    </div>
  );
}

function GameCardBody({ game }: { game: CardGame }) {
  return (
    <>
      <span className="game-card-pieces" aria-hidden>
        {game.pieces.map((piece) => (
          <PieceDrawing key={piece.name} piece={piece} />
        ))}
      </span>
      <span className="game-card-name">{game.label}</span>
      {game.year && <span className="muted game-card-year">{game.year}</span>}
      <span className="sr-only">Game pieces: {game.pieces.map((piece) => piece.name).join(', ')}</span>
    </>
  );
}

/** A ten-toothed gear seen face on, with a hole in the middle, as an SVG path centred in a 100 by 100 box. */
const GEAR_PATH = (() => {
  const teeth = 10;
  const outer = 44;
  const root = 35;
  const points: string[] = [];
  for (let k = 0; k < teeth; k++) {
    const a = (k / teeth) * Math.PI * 2;
    const step = (Math.PI * 2) / teeth;
    // Each tooth: up its leading flank, across its top, and down to the root before the next.
    for (const [angle, radius] of [
      [a - step * 0.3, root],
      [a - step * 0.17, outer],
      [a + step * 0.17, outer],
      [a + step * 0.3, root],
    ] as const) {
      points.push(`${(50 + Math.cos(angle) * radius).toFixed(1)} ${(50 + Math.sin(angle) * radius).toFixed(1)}`);
    }
  }
  const hole = 9;
  return `M${points.join(' L')} Z M${50 + hole} 50 A${hole} ${hole} 0 1 0 ${50 - hole} 50 A${hole} ${hole} 0 1 0 ${50 + hole} 50 Z`;
})();

/** A simple flat drawing of a game piece: a plain ball, a tube lying aslant with its open end showing, a plain football lying aslant, or a gear. */
function PieceDrawing({ piece }: { piece: PieceCard }) {
  if (piece.shape === 'gear') {
    return (
      <svg className="game-piece-drawing" viewBox="0 0 100 100" role="img" aria-label={piece.name}>
        <path d={GEAR_PATH} fill={piece.color} fillRule="evenodd" />
      </svg>
    );
  }
  if (piece.shape === 'football') {
    return (
      <svg className="game-piece-drawing" viewBox="0 0 100 100" role="img" aria-label={piece.name}>
        <path transform="rotate(-35 50 50)" d="M8 50 C13 15, 87 15, 92 50 C87 85, 13 85, 8 50 Z" fill={piece.color} />
      </svg>
    );
  }
  if (piece.shape === 'tube') {
    return (
      <svg className="game-piece-drawing" viewBox="0 0 100 100" role="img" aria-label={piece.name}>
        <g transform="rotate(-35 50 50)">
          <rect x="16" y="37" width="68" height="26" fill={piece.color} />
          <ellipse cx="84" cy="50" rx="6" ry="13" fill={piece.color} />
          <ellipse cx="16" cy="50" rx="6" ry="13" fill={piece.color} />
          <ellipse cx="16" cy="50" rx="6" ry="13" fill="#000" opacity="0.28" />
          <ellipse cx="16" cy="50" rx="3.4" ry="8" fill="#000" opacity="0.55" />
        </g>
      </svg>
    );
  }
  return (
    <svg className="game-piece-drawing" viewBox="0 0 100 100" role="img" aria-label={piece.name}>
      <circle cx="50" cy="50" r="40" fill={piece.color} />
    </svg>
  );
}
