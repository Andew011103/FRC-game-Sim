import { findGame } from '../games';
import { findRobot } from '../robots';
import type { RobotDefinition } from '../robots/types';
import { keyLabel, padLabel, type Control } from '../settings';
import { useGame, type Telemetry } from './store';
import { PowerMark } from './DrivePass';

const CAMERA_LABELS: Record<string, string> = {
  driver: 'Driver station',
  follow: 'Follow',
  angled: 'Angled above',
  top: 'Overhead',
};

/** One control hint: which control it is, what it does, and which subsystem it needs. */
const HINTS: { controls: Control[]; label: string; stick?: string; needs?: string; setting?: string }[] = [
  { controls: ['forward', 'left', 'back', 'right'], label: 'Drive', stick: 'Left stick' },
  { controls: ['turnLeft', 'turnRight'], label: 'Turn', stick: 'Right stick' },
  { controls: ['intake'], label: 'Intake', needs: 'intake' },
  { controls: ['outtake'], label: 'Outtake', needs: 'intake', setting: 'outtake' },
  { controls: ['switchIntake'], label: 'Switch intake side', needs: 'intake', setting: 'switchable' },
  { controls: ['shoot'], label: 'Shoot', needs: 'shooter' },
  { controls: ['deploy'], label: 'Expand hopper', needs: 'hopper', setting: 'expandable' },
  { controls: ['block'], label: 'Blocker', needs: 'blocker' },
  { controls: ['intake'], label: 'Pick up', needs: 'manipulator' },
  { controls: ['shoot'], label: 'Place / shoot', needs: 'manipulator' },
  { controls: ['level1', 'level2', 'level3', 'level4'], label: 'L1 to L4', needs: 'manipulator' },
  { controls: ['alignLeft', 'alignRight'], label: 'Line up left / right', needs: 'manipulator' },
  { controls: ['intake'], label: 'Pick up gear', needs: 'gear', setting: 'floorPickup' },
  { controls: ['outtake'], label: 'Drop gear', needs: 'gear' },
  { controls: ['climb'], label: 'Climb up / down', needs: 'climber' },
  { controls: ['humanDrop'], label: 'Human player drop' },
  { controls: ['fieldCentric'], label: 'Control mode' },
  { controls: ['camera'], label: 'Camera' },
  { controls: ['reset'], label: 'Reset field' },
  { controls: ['speed1', 'speed2', 'speed3'], label: 'Speed presets' },
  { controls: ['pause'], label: 'Pause' },
];

/** What a climb is called: a tower level, or in a game with cages, the cage the robot hangs from, or with ropes, how far up the rope it is. */
function climbLabel(level: number, cages: boolean, ropes = false): string {
  if (ropes) return level >= 2 ? 'At the touchpad' : 'On the rope';
  if (!cages) return `Tower level ${level}`;
  return level >= 3 ? 'Deep Cage' : 'Shallow Cage';
}

function controlsFor(robot: RobotDefinition, online: boolean) {
  return HINTS.filter((control) => {
    // Multiplayer has no human player drop.
    if (online && control.controls.includes('humanDrop')) return false;
    if (!control.needs) return true;
    return robot.subsystems.some(
      (subsystem) =>
        subsystem.type === control.needs &&
        (!control.setting || subsystem[control.setting] === true) &&
        // A hopper net stretches by itself, so it needs no key.
        !(control.controls.includes('deploy') && subsystem.extensionType === 'net'),
    );
  });
}

export function Hud() {
  const telemetry = useGame((state) => state.telemetry);
  const camera = useGame((state) => state.camera);
  const fieldCentric = useGame((state) => state.fieldCentric);
  const customRobots = useGame((state) => state.customRobots);
  const settings = useGame((state) => state.settings);
  const robot = findRobot(
    useGame((state) => state.robotId),
    customRobots,
  );
  const isSwerve = robot.drivetrain.type === 'swerve';
  const heading = ((Math.round(-telemetry.headingDeg) % 360) + 360) % 360;
  const watching = useGame((state) => state.watching);
  const room = useGame((state) => state.room);
  const game = findGame(useGame((state) => state.gameId));
  const cageGame = (game.cages?.length ?? 0) > 0;
  const ropeGame = (game.towers ?? []).some((tower) => tower.rope);
  /** The controls a hint shows: the game's own ones where it has them in place of the usual Shoot and Climb. */
  const shown = (id: Control): Control[] => (id === 'shoot' || id === 'climb' ? (game.controls?.[id] ?? [id]) : [id]);
  if (watching) return <WatchingHud />;

  return (
    <div className="hud">
      <Countdown />
      <FoulPopup />
      <SpeedCap />
      <div className="hud-bottom-left">
        {telemetry.power && <PowerPanel power={telemetry.power} control={telemetry.gamepad ? padLabel(settings.pad.powerUp) : keyLabel(settings.keys.powerUp)} />}
        {telemetry.climbLevel > 0 && <div className="panel hud-climb">{climbLabel(telemetry.climbLevel, cageGame, ropeGame)}</div>}
        {telemetry.capacity > 0 && (
          <div className="panel hud-held">
            <span className="big">{telemetry.held}</span>
            <span className="unit">/ {telemetry.capacity}</span>
          </div>
        )}
        {settings.showSpeed && (
          <div className="panel hud-speed">
            <span className="big">{telemetry.speed.toFixed(1)}</span>
            <span className="unit">m/s</span>
            <span className="sub">
              {(telemetry.speed * 3.281).toFixed(1)} ft/s · heading {heading}°
            </span>
          </div>
        )}
      </div>

      {settings.showInfo && (
      <div className="panel hud-status">
        <span>
          {robot.name}
          {!robot.official && ' (custom)'}
        </span>
        <span>{isSwerve ? (fieldCentric ? 'Field-centric' : 'Robot-centric') : 'Arcade drive'}</span>
        <span>{CAMERA_LABELS[camera]} camera</span>
        <span className="muted">
          {telemetry.gamepad ? 'Gamepad connected' : 'Keyboard'} · {telemetry.fps} fps
        </span>
        <span className="muted">{telemetry.quality} quality</span>
        <span className="muted">
          physics {telemetry.simMs.toFixed(1)} · draw {telemetry.drawMs.toFixed(1)} ms
        </span>
      </div>
      )}

      {settings.showControls && (
      <div className="panel hud-keys">
        {controlsFor(robot, room !== null).map((control) => (
          <span key={control.label}>
            <kbd>
              {telemetry.gamepad
                ? (control.stick ??
                  control.controls
                    .map((id) =>
                      shown(id)
                        .filter((each, _index, all) => all.length === 1 || settings.pad[each] >= 0)
                        .map((each) => padLabel(settings.pad[each]))
                        .join(' / '),
                    )
                    .join(' '))
                : control.controls.map((id) => shown(id).map((each) => keyLabel(settings.keys[each])).join(' / ')).join(' ')}
            </kbd>{' '}
            {control.label}
          </span>
        ))}
      </div>
      )}
    </div>
  );
}

/** How long "GO!" stays up once the match starts. */
const GO_SECONDS = 0.8;

/** The big 3, 2, 1, GO before a timed match, and the pause after auto. */
function Countdown() {
  const match = useGame((state) => state.match);
  if (!match || match.mode !== 'match') return null;
  if (match.holdReason === 'start') {
    return (
      <div className="countdown" aria-live="assertive">
        <span key={Math.ceil(match.hold)}>{Math.max(1, Math.ceil(match.hold))}</span>
      </div>
    );
  }
  if (match.holdReason === 'pause') {
    return (
      <div className="countdown pause" aria-live="assertive">
        <span>{(match.previousPhase ?? 'Period').toUpperCase()} OVER</span>
        <small>{Math.max(1, Math.ceil(match.hold))}</small>
      </div>
    );
  }
  if (match.elapsed < GO_SECONDS) {
    return (
      <div className="countdown go" aria-live="assertive">
        <span>GO!</span>
      </div>
    );
  }
  return null;
}

/** What someone watching a multiplayer match sees: who they are following, and that they can play once it is over. */
function WatchingHud() {
  const target = useGame((state) => state.watchTarget);
  const match = useGame((state) => state.match);
  const cameraKey = useGame((state) => state.settings.keys.camera);
  const teams = match ? [...match.blue.teams.map((team) => ['Blue', team] as const), ...match.red.teams.map((team) => ['Red', team] as const)] : [];
  const followed = target === null ? null : teams[target];
  return (
    <div className="hud">
      <Countdown />
      <FoulPopup />
      <div className="panel hud-watching">
        <strong>Watching this match</strong>
        <span>You can take a driver station in the room once it is over.</span>
        <span className="muted">
          {followed ? `Following ${followed[0]} ${followed[1].number ?? followed[1].name}` : 'View from above'} · <kbd>{keyLabel(cameraKey)}</kbd> next
          view · <kbd>Esc</kbd> menu
        </span>
      </div>
    </div>
  );
}

/** A brief, quiet note when a foul is called. Its points go to the other alliance when the match ends. */
function FoulPopup() {
  const foul = useGame((state) => state.match?.foul ?? null);
  if (!foul) return null;
  return (
    <div className={`foul-popup ${foul.offender}`} key={`${foul.offender}-${foul.at}`} role="status">
      {foul.major ? 'Major Foul' : 'Minor Foul'}
      <span className="muted"> {foul.offender === 'blue' ? 'Blue' : 'Red'} · {foul.major ? 15 : 5}</span>
    </div>
  );
}

/** Shown while a speed preset holds driving below full speed. */
function SpeedCap() {
  const preset = useGame((state) => state.speedPreset);
  const presets = useGame((state) => state.settings.speedPresets);
  if (preset === null) return null;
  return <div className="panel hud-speed-cap">Speed {presets[preset]}%</div>;
}

/** The power-up the robot carries: ready to use, on, recharging, or used up for this match. */
function PowerPanel({ power, control }: { power: NonNullable<Telemetry['power']>; control: string }) {
  const state = power.active > 0 ? 'on' : power.usesLeft === 0 ? 'spent' : power.cooldown > 0 ? 'recharging' : 'ready';
  const fill = state === 'on' ? power.active / power.duration : state === 'ready' ? 1 : 0;
  return (
    <div
      className={`panel hud-power ${state}`}
      style={{ '--power': power.color, '--fill': `${Math.round(fill * 360)}deg` } as React.CSSProperties}
    >
      <span className="hud-power-mark">
        <PowerMark power={power} />
      </span>
      <span className="hud-power-text">
        <strong>
          {state === 'on'
            ? `On · ${power.active.toFixed(1)} s`
            : state === 'spent'
              ? 'Used up this match'
              : state === 'recharging'
                ? `Recharging · ${Math.ceil(power.cooldown)} s`
                : 'Power-up ready'}
        </strong>
        <span className="muted">
          {state === 'ready' && (
            <>
              <kbd>{control}</kbd> to use ·{' '}
            </>
          )}
          {power.usesLeft === null ? 'no limit' : `${power.usesLeft} left`}
        </span>
      </span>
    </div>
  );
}
