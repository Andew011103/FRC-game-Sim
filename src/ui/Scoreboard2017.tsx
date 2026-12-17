import type { Alliance, SteamworksStatus } from '../games/types';
import { clock2017 } from './clock2017';
import type { AllianceView, MatchView, TeamView } from './store';

/** A touchpad hanging under the airship on its pole. */
function TouchpadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x={11} y={1.5} width={2} height={6} rx={0.6} fill="#ffffff" />
      <rect x={8.5} y={7} width={7} height={3.2} rx={0.8} fill="#e8e8e8" />
      <path d="M8.5 10.6h7l4.2 6.4H4.3z" fill="#ffffff" />
      <ellipse cx={12} cy={17.6} rx={8} ry={2} fill="#dcdcdc" />
    </svg>
  );
}

/** A rotor: three curved blades round a hub. */
function RotorIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {[0, 120, 240].map((angle) => (
        <path key={angle} d="M12 12C10.8 7.6 12.8 3.6 17.2 3c.7 3.8-1.4 7.4-5.2 9z" transform={`rotate(${angle} 12 12)`} fill="#ffffff" />
      ))}
      <circle cx={12} cy={12} r={2.6} fill="#ffffff" />
    </svg>
  );
}

/**
 * Where the nine circles round the boiler go, in a 64-unit square, for blue:
 * from low on the left, clockwise over the top, to the bottom, leaving the
 * bottom left corner for the kPa count. Red's are the mirror image.
 */
const RING = Array.from({ length: 9 }, (_, i) => {
  const angle = ((-100 + i * 33.75) * Math.PI) / 180;
  return { x: 32 + 25 * Math.sin(angle), y: 31 - 25 * Math.cos(angle) };
});

/** The boiler with its pressure: whole kPa in the box, and ninths of the next kPa lit round it. */
function Boiler({ alliance, counts }: { alliance: Alliance; counts: SteamworksStatus }) {
  return (
    <div className="scorebar17-boiler" role="img" aria-label={`${counts.kpa} kPa and ${counts.ninths} ninths`}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        {/* The boiler sits on a disc of its alliance's color, as the other badges do, inside its ring. */}
        <circle className="scorebar17-disc" cx={32} cy={31} r={19} />
        <g stroke="#4a2c12" strokeWidth={1.5} strokeLinejoin="round" transform="translate(32 31) scale(0.95) translate(-32 -27)">
          <rect x={34} y={9} width={5} height={9} fill="#7a4b22" />
          <rect x={20} y={17} width={24} height={4} rx={1} fill="#8a5a2b" />
          <rect x={22} y={21} width={20} height={19} rx={2} fill="#a8743f" />
          <circle cx={28} cy={27} r={3.6} fill="#f6ecd6" />
          <path d="M28 27l2.2-1.6" fill="none" />
          <rect x={29.5} y={33} width={9} height={4.5} rx={1} fill="#3b2412" />
          <rect x={21} y={40} width={22} height={3} fill="#4a2c12" />
        </g>
        <g className="scorebar17-ring">
          {RING.map((point, i) => (
            <circle key={i} className={i < counts.ninths ? 'on' : undefined} cx={alliance === 'red' ? 64 - point.x : point.x} cy={point.y} r={5} />
          ))}
        </g>
      </svg>
      <span className="scorebar17-count">{counts.kpa}</span>
    </div>
  );
}

/** The team numbers in driver station order, each on a tag pointing outward. */
function Tags({ teams }: { teams: TeamView[] }) {
  return (
    <div className="scorebar17-tags">
      {teams.map((team, i) => (
        <div className="scorebar17-tag" key={i}>
          {team.number ?? team.name}
        </div>
      ))}
    </div>
  );
}

/** One alliance, from the outside in: touchpads lit, rotors turning, the boiler, then the team numbers. */
function Side({ alliance, view, counts }: { alliance: Alliance; view: AllianceView; counts: SteamworksStatus }) {
  return (
    <div className={`scorebar17-side ${alliance}`}>
      <div className="scorebar17-badge" role="img" aria-label={`${counts.touchpads} ready for takeoff`}>
        <TouchpadIcon />
        <span className="scorebar17-count">{counts.touchpads}</span>
      </div>
      <div className="scorebar17-badge" role="img" aria-label={`${counts.rotors} rotors turning`}>
        <RotorIcon />
        <span className="scorebar17-count">{counts.rotors}</span>
      </div>
      <Boiler alliance={alliance} counts={counts} />
      <Tags teams={view.teams} />
    </div>
  );
}

/** STEAMWORKS's score bar, after the 2017 audience display: red on the left, the clock over the scores in the middle. */
export function Scoreboard2017({ match, red, blue }: { match: MatchView; red: SteamworksStatus; blue: SteamworksStatus }) {
  const clock = clock2017(match);
  return (
    <div className="scorebar17">
      <Side alliance="red" view={match.red} counts={red} />
      <div className="scorebar17-centre">
        <div className="scorebar17-timer">
          <div className={`scorebar17-fill ${clock.color}`} style={{ width: `${clock.fill * 100}%` }} />
          <span className="scorebar17-time">{clock.seconds ?? '∞'}</span>
        </div>
        <div className="scorebar17-scores">
          <div className="scorebar17-score red">{match.red.score}</div>
          <div className="scorebar17-score blue">{match.blue.score}</div>
        </div>
      </div>
      <Side alliance="blue" view={match.blue} counts={blue} />
    </div>
  );
}
