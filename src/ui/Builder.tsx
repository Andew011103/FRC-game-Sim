import { useEffect, useRef, useState, useMemo } from 'react';
import { MAX_TEAM_LENGTH } from '../robots/team';
import { OFFICIAL_ROBOTS, findRobot, officialIdOf, robotsForGame, slugOf } from '../robots';
import { MAX_NICKNAME, MAX_SKIN_EXTRAS, newRobot, sanitizeRobot } from '../robots/custom';
import { cleanEpa } from '../robots/epa';
import { BUMPER_FIELDS, DRIVE_FIELDS, FRAME_FIELDS, MAX_DECORATIONS, MAX_SUBSYSTEMS, isDecoration } from '../robots/spec';
import type { RobotDefinition, SubsystemDef, Traversal } from '../robots/types';
import { SUBSYSTEM_SPECS } from '../sim/subsystems';
import { POINT_LIMITS, type ConditionRow, type FieldSpec, type TableColumn } from '../sim/subsystems/types';
import { Dropdown, Slider } from './controls';
import { useGame } from './store';
import { useUnlocked } from './passHooks';
import { SKIN_EXTRA_TYPES, allowedLedPatterns } from '../pass/pass';
import { saveSkinToPass } from './skins';
import { ACCENT_PATTERNS, LED_DEFAULTS, LED_PATTERNS, ledConditionsFor, type LedCondition } from '../sim/subsystems/led';
import { EffectPicker } from './EffectPicker';

/**
 * What an LED strip's conditions list may offer: the conditions this robot
 * can bring about, the patterns this player may use, and in a skin, for the
 * robot's own strips, only their colors.
 */
interface LightsContext {
  conditions: Set<string>;
  patterns: Set<string>;
  colorsOnly?: boolean;
}

/** An LED pattern list with only the patterns this player may use (and whatever the robot already has). */
function lockLedPatterns(field: FieldSpec, values: Record<string, unknown>, allowed: Set<string>): FieldSpec {
  if (field.kind !== 'choice' || !field.key.endsWith('Pattern')) return field;
  return { ...field, options: field.options.filter((option) => allowed.has(option.value) || option.value === values[field.key]) };
}

/** Whether the robot goes under the trench bar or over the bump. */
const TRAVERSAL_OPTIONS: { value: Traversal; label: string }[] = [
  { value: 'auto', label: 'By its shape: under the trench only if low enough' },
  { value: 'trench', label: 'Trench robot: always fits under the bar' },
  { value: 'bump', label: 'Bump robot: never fits under the bar' },
];

/** Settings every subsystem has; they are kept when a box is given a different job. */
const SHAPE_KEYS = ['x', 'z', 'bottom', 'sizeX', 'sizeY', 'sizeZ', 'yaw', 'pitch', 'roll'];

/** The add menu's entry for a structure that is only for looks. */
const LOOK_ONLY = 'structure:look';

interface Props {
  /** Shows a robot in the 3D view behind the panel. */
  onPreview: (robot: RobotDefinition | null) => void;
  /** Raises the elevators of the robot shown to a level, 0 for lowered, and at a level that places toward either side, shows it placing toward one. */
  onPreviewLevel: (level: number) => void;
  onPreviewSide: (side: 'front' | 'back') => void;
  /** Whether the robot shown draws the coral and the algae its end effector holds. */
  onPreviewPieces: (pieces: { coral: boolean; algae: boolean }) => void;
  /** Has one of the robot's parts, by its place in its list, blink in the 3D view. */
  onBlink: (index: number) => void;
  onTestDrive: () => void;
}

/** What the elevator can be shown at in the 3D view. */
const PREVIEW_LEVELS = ['Lowered', 'L1', 'L2', 'L3', 'L4'];

/** What the elevator can be shown at in the 3D view: lowered, each level, and holding algae, at L4 scoring it in the net. */
function previewLevels(values: Record<string, unknown>): { name: string; title?: string }[] {
  const levels = PREVIEW_LEVELS.map((name) => ({ name }));
  if (values.algae === false || values.levelL4 === false) return levels;
  return [...levels, { name: 'Net', title: 'At L4 holding only algae, scoring it in the net' }];
}

/**
 * For an end effector that places coral toward either side at some level, or
 * grabs or lets go of algae on both sides: what the 3D view's side toggle
 * shows. None if it uses only one side. Shown scoring algae in the net, only
 * the sides it lets algae go out of count.
 */
function previewSideLabel(values: Record<string, unknown>, level: number): string | null {
  if (level >= PREVIEW_LEVELS.length && previewLevels(values).length > PREVIEW_LEVELS.length) {
    return values.algaeRelease === 'both' ? 'Show it scoring algae out of' : null;
  }
  const coral = [1, 2, 3, 4].some((level) => values[`sideL${level}`] === 'either');
  const sides = (way: unknown) => (way === 'both' ? ['front', 'back'] : [way === 'back' ? 'back' : 'front']);
  const algae = values.algae !== false && new Set([...sides(values.algaeGrab), ...sides(values.algaeRelease)]).size > 1;
  if (coral && algae) return 'Show coral, at a level placing toward whichever side faces the reef, and algae toward';
  if (coral) return 'At a level placing toward whichever side faces the reef, show it placing toward';
  return algae ? 'Show the algae at' : null;
}

/** Lets players make their own robots: size, drivetrain and any mix of subsystems. */
export function Builder({ onPreview, onPreviewLevel, onPreviewSide, onPreviewPieces, onBlink, onTestDrive }: Props) {
  const [shownLevel, setShownLevel] = useState(0);
  const [shownSide, setShownSide] = useState<'front' | 'back'>('back');
  const [shownPieces, setShownPieces] = useState({ coral: true, algae: true });
  useEffect(() => onPreviewLevel(shownLevel), [shownLevel, onPreviewLevel]);
  useEffect(() => onPreviewSide(shownSide), [shownSide, onPreviewSide]);
  useEffect(() => onPreviewPieces(shownPieces), [shownPieces, onPreviewPieces]);
  // Leaving the builder, the next robot shown starts lowered.
  useEffect(() => () => onPreviewLevel(0), [onPreviewLevel]);
  const allCustom = useGame((state) => state.customRobots);
  const gameId = useGame((state) => state.gameId);
  // Only the robots built for the game being played, to edit and to copy.
  const customRobots = useMemo(() => robotsForGame(allCustom, gameId), [allCustom, gameId]);
  const builtIn = useMemo(() => robotsForGame(OFFICIAL_ROBOTS, gameId), [gameId]);
  const saveRobot = useGame((state) => state.saveRobot);
  const deleteRobot = useGame((state) => state.deleteRobot);
  const setRobotId = useGame((state) => state.setRobotId);
  const setScreen = useGame((state) => state.setScreen);
  const [editingId, setEditingId] = useState<string | null>(() => useGame.getState().builderFocus ?? customRobots[0]?.id ?? null);
  const builderFocus = useGame((state) => state.builderFocus);
  const setBuilderFocus = useGame((state) => state.setBuilderFocus);
  useEffect(() => {
    if (!builderFocus) return;
    setEditingId(builderFocus);
    setBuilderFocus(null);
  }, [builderFocus, setBuilderFocus]);
  // Each part's settings fold away; a robot opened in the builder starts with them all folded.
  const [openCards, setOpenCards] = useState<Set<number>>(() => new Set());
  useEffect(() => setOpenCards(new Set()), [editingId]);
  const [message, setMessage] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const iconInput = useRef<HTMLInputElement>(null);

  const draft = customRobots.find((robot) => robot.id === editingId) ?? null;
  const unlocked = useUnlocked();
  // LED patterns this player may pick: the free ones and the ones unlocked. Official robots, made while developing, may use any.
  const ledPatterns = import.meta.env.DEV
    ? new Set(LED_PATTERNS.map((pattern) => pattern.value))
    : new Set([...LED_PATTERNS.filter((pattern) => pattern.free).map((pattern) => pattern.value), ...allowedLedPatterns(unlocked)]);
  // The conditions an LED strip on this robot can show a color for: those its mechanisms and game bring about.
  const lights: LightsContext = { conditions: draft ? ledConditionsFor(draft) : new Set<string>(), patterns: ledPatterns };

  // If the robot being edited is gone, edit another one. With none left, nothing is made until the player asks.
  useEffect(() => {
    if (!draft && customRobots.length > 0) setEditingId(customRobots[0].id);
  }, [draft, customRobots]);

  // Rebuild the 3D preview shortly after each change.
  useEffect(() => {
    const timer = setTimeout(() => onPreview(draft), draft ? 120 : 0);
    return () => clearTimeout(timer);
  }, [draft, onPreview]);

  const add = (robot: RobotDefinition) => {
    saveRobot(robot);
    setEditingId(robot.id);
  };

  const importFile = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      // A file from before robots were made for a game is taken as one for the game being played.
      const robot = sanitizeRobot({ ...(gameId !== 'rebuilt-2026' && gameId !== 'sandbox' ? { game: gameId } : {}), ...data, id: undefined });
      if (!robot) throw new Error('not a robot');
      add(robot);
      setMessage(`Imported "${robot.name}".`);
    } catch {
      setMessage('That file is not a robot this game can read.');
    }
  };

  const filePicker = (
    <input
      ref={fileInput}
      type="file"
      accept="application/json,.json"
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void importFile(file);
        event.target.value = '';
      }}
    />
  );
  const copyBuiltIn = (
    <Dropdown
      className="small"
      placeholder="Copy a built-in robot…"
      options={builtIn.map((robot) => ({ value: robot.id, label: robot.name }))}
      onChange={(id) => {
        const base = builtIn.find((robot) => robot.id === id);
        if (base) add(newRobot(base));
      }}
    />
  );

  if (!draft) {
    // Wait for the effect above to pick one of the robots that do exist.
    if (customRobots.length > 0) return null;
    return (
      <div className="builder-empty">
        <section className="card">
          <p className="eyebrow">Robot builder</p>
          <h2>You have no robots yet</h2>
          <p className="hint">
            Custom robots are saved in this browser. They can be driven anywhere but never count on leaderboards.
          </p>
          <button className="primary" onClick={() => add(newRobot(undefined, gameId))}>
            Create robot
          </button>
          <div className="button-row">
            {copyBuiltIn}
            <button className="small" onClick={() => fileInput.current?.click()}>
              Import file
            </button>
          </div>
          <button className="secondary" onClick={() => setScreen('robots')}>
            Back to robots
          </button>
          {filePicker}
          {message && <p className="hint">{message}</p>}
        </section>
      </div>
    );
  }

  /** Every edit goes through the same validation as an imported file. */
  const change = (next: RobotDefinition) => {
    const clean = sanitizeRobot(next);
    if (clean) saveRobot(clean);
  };

  const remove = () => {
    const remaining = customRobots.filter((robot) => robot.id !== draft.id);
    deleteRobot(draft.id);
    setEditingId(remaining[0]?.id ?? null);
  };

  const uploadIcon = async (file: File) => {
    try {
      change({ ...draft, icon: await shrinkImage(file) });
      setMessage(null);
    } catch {
      setMessage('That file is not a picture this game can read.');
    }
  };

  const setSubsystem = (index: number, key: string, value: unknown) =>
    change({
      ...draft,
      subsystems: draft.subsystems.map((subsystem, i) => (i === index ? { ...subsystem, [key]: value } : subsystem)),
    });

  const toggleCard = (index: number) =>
    setOpenCards((open) => {
      const next = new Set(open);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  // Cards keep their own folding as parts before them are added or removed.
  const removeCard = (index: number) =>
    setOpenCards((open) => new Set([...open].filter((i) => i !== index).map((i) => (i > index ? i - 1 : i))));
  const duplicateCard = (index: number) =>
    setOpenCards((open) => {
      const next = new Set([...open].map((i) => (i > index ? i + 1 : i)));
      if (open.has(index)) next.add(index + 1);
      return next;
    });

  /** The arrow that folds a part's settings away or opens them. */
  const foldButton = (index: number, label: string) => {
    const open = openCards.has(index);
    return (
      <button
        className="small fold"
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} the settings of this ${label}`}
        title={open ? 'Hide its settings' : 'Show its settings'}
        onClick={() => toggleCard(index)}
      >
        {open ? '\u25BE' : '\u25B8'}
      </button>
    );
  };
  /** A name for a part, saved with the robot, to tell it apart from the others. */
  const nicknameBox = (index: number, subsystem: SubsystemDef) => (
    <input
      className="nickname"
      type="text"
      placeholder="Nickname"
      aria-label="Nickname for this part"
      maxLength={MAX_NICKNAME}
      value={typeof subsystem.nickname === 'string' ? subsystem.nickname : ''}
      onChange={(event) => setSubsystem(index, 'nickname', event.target.value)}
      onBlur={(event) => {
        const name = event.target.value;
        if (name !== name.trim()) setSubsystem(index, 'nickname', name.trim());
      }}
    />
  );
  const blinkButton = (index: number) => (
    <button className="small" title="Flash this part in its opposite color in the 3D view for 2.5 seconds" onClick={() => onBlink(index)}>
      Blink
    </button>
  );

  /** Gives a box a different job, keeping its size and place. */
  const relabel = (index: number, type: string) => {
    // A decoration given a working job becomes a subsystem, which needs a free place.
    if (!skinBase && isDecoration(draft.subsystems[index]) && type !== 'led' && mechanismCount >= MAX_SUBSYSTEMS) {
      setMessage(`This robot already has ${MAX_SUBSYSTEMS} subsystems. Remove one first to give this part a working job.`);
      return;
    }
    change({
      ...draft,
      subsystems: draft.subsystems.map((subsystem, i) =>
        i === index
          ? {
              type,
              ...Object.fromEntries(SHAPE_KEYS.map((key) => [key, subsystem[key]])),
              // In a skin, a structure is always see-through, and a see-through one stays so.
              ...((draft.skinOf || isDecoration(subsystem)) && type === 'structure' ? { solid: false } : {}),
            }
          : subsystem,
      ),
    });
  };

  /** Developer only: writes the robot into the game's own robots folder, making it official. */
  const saveOfficial = async () => {
    const official = { ...draft, id: officialIdOf(draft), official: true };
    try {
      const reply = await fetch('/__official-robot', { method: 'POST', body: JSON.stringify(official) });
      // The file is an official robot for another game: never written over.
      if (reply.status === 409) {
        setMessage(`${official.id}.json is an official robot for another game, so it was not saved. Give this robot another name.`);
        return;
      }
      if (!reply.ok) throw new Error('not saved');
      setMessage(`Saved "${draft.name}" as an official robot, in ${official.id}.json. It is in the menu now; this custom copy can be deleted.`);
    } catch {
      download(draft, true);
      setMessage('Could not write the file directly, so it was downloaded. Put it in src/robots/builtin/.');
    }
  };

  const drivetrain = draft.drivetrain as unknown as Record<string, unknown>;
  const chassis = draft.chassis as unknown as Record<string, unknown>;
  // A skin keeps the robot's frame, drivetrain and mechanisms; it may only recolor them and add see-through parts.
  const skinBase = draft.skinOf ? findRobot(draft.skinOf.robotId) : null;
  const baseCount = skinBase?.subsystems.length ?? 0;
  // Working parts and parts only for looks are counted apart: LED strips and see-through structures have their own allowance.
  const mechanismCount = draft.subsystems.filter((part) => !isDecoration(part)).length;
  const decorationCount = draft.subsystems.length - mechanismCount;
  const roomFor = (part: { type: string; solid?: unknown }) =>
    skinBase
      ? draft.subsystems.length < baseCount + MAX_SKIN_EXTRAS
      : isDecoration(part)
        ? decorationCount < MAX_DECORATIONS
        : mechanismCount < MAX_SUBSYSTEMS;
  const addable = Object.values(SUBSYSTEM_SPECS).filter((spec) => !skinBase || SKIN_EXTRA_TYPES.includes(spec.type));
  const addOptions = [
    ...addable.filter((spec) => roomFor({ type: spec.type })).map((spec) => ({ value: spec.type, label: spec.label })),
    ...(!skinBase && roomFor({ type: 'structure', solid: false }) ? [{ value: LOOK_ONLY, label: 'See-through structure (only for looks)' }] : []),
  ];

  return (
    <div className="builder">
      <main className="builder-main">
        <section className="card">
        <h2>Your robots</h2>
        <div className="chip-row">
          {customRobots.map((robot) => (
            <button
              key={robot.id}
              className={`chip${robot.id === draft.id ? ' selected' : ''}`}
              onClick={() => setEditingId(robot.id)}
            >
              {robot.name}
            </button>
          ))}
        </div>
        <div className="button-row">
          <button className="small" onClick={() => add(newRobot(undefined, gameId))}>
            Create robot
          </button>
          {copyBuiltIn}
        </div>

        </section>
        {skinBase ? (
          <section className="card builder-wide">
            <h2>Skin for {skinBase.name}</h2>
            <p className="hint">
              A Drive Pass skin. The frame, drivetrain, bumpers and mechanisms are {skinBase.name}'s and stay as they are, so the
              skin cannot change how it plays. Recolor any part, and add see-through structures and LED strips anywhere. Save it to
              the Drive Pass from the side panel.
            </p>
            <p className="hint">
              A skin can also change how fuel looks in the air after this robot shoots it. While the skin is worn, its effect
              is used instead of any game piece effect the player has equipped.
            </p>
            <EffectPicker
              optional
              value={draft.pieceEffect}
              onChange={(pieceEffect) => {
                const { pieceEffect: _old, ...rest } = draft;
                change(pieceEffect ? { ...rest, pieceEffect } : rest);
              }}
            />
          </section>
        ) : (
        <>
        <section className="card">
        <h2>Frame</h2>
        <Fields
          fields={FRAME_FIELDS}
          values={chassis}
          onChange={(key, value) => change({ ...draft, chassis: { ...draft.chassis, [key]: value } })}
        />

        </section>
        <section className="card">
        <div className="fields">
          <div className="field">
            <span>Past the hub line</span>
            <Dropdown
              label="How the robot gets past the hub line"
              value={draft.traversal ?? 'auto'}
              options={TRAVERSAL_OPTIONS}
              onChange={(traversal) => change({ ...draft, traversal: traversal as Traversal })}
            />
          </div>
        </div>
        </section>
        <section className="card">
        <h2>Bumpers</h2>
        <p className="hint">
          {chassis.round
            ? 'A round frame has one ring of bumper: set how far it sticks out with Front.'
            : 'How far the bumper sticks out past the frame on each side. Zero leaves that side bare.'}{' '}
          Gaps leave openings in the bumper, such as in front of an intake, down to the frame.
        </p>
        <Fields
          fields={BUMPER_FIELDS}
          values={chassis}
          onChange={(key, value) => change({ ...draft, chassis: { ...draft.chassis, [key]: value } })}
        />

        </section>
        <section className="card">
        <h2>Drivetrain</h2>
        <div className="segmented">
          {(['swerve', 'tank'] as const).map((type) => (
            <button
              key={type}
              className={draft.drivetrain.type === type ? 'selected' : ''}
              onClick={() => change({ ...draft, drivetrain: { type } as RobotDefinition['drivetrain'] })}
            >
              {type === 'swerve' ? 'Swerve' : 'Tank'}
            </button>
          ))}
        </div>
        <Fields
          fields={DRIVE_FIELDS[draft.drivetrain.type]}
          values={drivetrain}
          onChange={(key, value) =>
            change({ ...draft, drivetrain: { ...draft.drivetrain, [key]: value } as RobotDefinition['drivetrain'] })
          }
        />

        </section>
        </>
        )}
        <div className="builder-wide">
        <h2>
          {skinBase
            ? `Parts (${draft.subsystems.length - baseCount} added, up to ${MAX_SKIN_EXTRAS})`
            : `Subsystems (${mechanismCount} of ${MAX_SUBSYSTEMS}) · Decorations (${decorationCount} of ${MAX_DECORATIONS})`}
        </h2>
        <p className="hint">
          Each subsystem is a box. Give it a job, then size it and place it anywhere on the robot. LED strips and see-through
          structures are only for looks: they count as decorations, not subsystems, and can be turned any way. Give a part a
          nickname to tell it apart, or press Blink to see which one it is.
        </p>
        {draft.subsystems.length > 0 && (
          <div className="button-row">
            <button className="small" onClick={() => setOpenCards(new Set(draft.subsystems.map((_, i) => i)))}>
              Open all
            </button>
            <button className="small" onClick={() => setOpenCards(new Set())}>
              Fold all
            </button>
          </div>
        )}
        </div>
        {draft.subsystems.map((subsystem, index) => {
          const spec = SUBSYSTEM_SPECS[subsystem.type];
          // One of the robot's own mechanisms, in a skin: only its colors can change.
          if (skinBase && index < baseCount) {
            return (
              <div className="subsystem card" key={index}>
                <div className="subsystem-head">
                  <span className="subsystem-title">
                    {foldButton(index, spec.label.toLowerCase())}
                    <strong>{spec.label}</strong>
                    {typeof subsystem.nickname === 'string' && subsystem.nickname && <span className="muted">{subsystem.nickname}</span>}
                  </span>
                  <span className="subsystem-actions">
                    <span className="muted">{skinBase.name}'s own: colors only</span>
                    {blinkButton(index)}
                  </span>
                </div>
                {openCards.has(index) && (
                  <Fields
                    fields={spec.fields.filter((field) => field.kind === 'color' || field.kind === 'conditions')}
                    values={spec.upgrade(subsystem, draft.chassis)}
                    lights={{ ...lights, colorsOnly: true }}
                    onChange={(key, value) => setSubsystem(index, key, value)}
                  />
                )}
              </div>
            );
          }
          // Shown as the robot plays it: settings it leaves out filled in, and older settings brought up to date.
          const shown = spec.upgrade(subsystem, draft.chassis);
          return (
            <div className="subsystem card" key={index}>
              <div className="subsystem-head">
                <span className="subsystem-title">
                  {foldButton(index, spec.label.toLowerCase())}
                  <Dropdown
                    className="small"
                    label="What this box does"
                    value={subsystem.type}
                    options={addable.map((option) => ({ value: option.type, label: option.label }))}
                    onChange={(type) => relabel(index, type)}
                  />
                  {nicknameBox(index, subsystem)}
                </span>
                <span className="subsystem-actions">
                {blinkButton(index)}
                <button
                  className="small"
                  disabled={!roomFor(subsystem)}
                  title={!roomFor(subsystem) ? 'This robot has as many of these as it can' : 'Add an identical copy right after this one'}
                  onClick={() => {
                    change({
                      ...draft,
                      // An exact copy, every setting and color the same, placed right after the original.
                      subsystems: [
                        ...draft.subsystems.slice(0, index + 1),
                        structuredClone(subsystem),
                        ...draft.subsystems.slice(index + 1),
                      ],
                    });
                    duplicateCard(index);
                  }}
                >
                  Duplicate
                </button>
                <button
                  className="small"
                  onClick={() => {
                    change({ ...draft, subsystems: draft.subsystems.filter((_, i) => i !== index) });
                    removeCard(index);
                  }}
                >
                  Remove
                </button>
                </span>
              </div>
              {openCards.has(index) && (
              <>
              <p className="hint">{spec.description}</p>
              {subsystem.type === 'manipulator' && (
                <div className="fields">
                  <div className="field">
                    <span>Show the elevator in the 3D view at</span>
                    <div className="toggle-pair" role="group" aria-label="Show the elevator at">
                      {previewLevels(shown).map(({ name, title }, level) => (
                        <button
                          key={name}
                          title={title}
                          className={Math.min(shownLevel, previewLevels(shown).length - 1) === level ? 'selected' : ''}
                          onClick={() => setShownLevel(level)}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                  {previewSideLabel(shown, shownLevel) && (
                    <div className="field">
                      <span>{previewSideLabel(shown, shownLevel)}</span>
                      <div className="toggle-pair" role="group" aria-label="Show it placing toward">
                        {(['back', 'front'] as const).map((side) => (
                          <button key={side} className={shownSide === side ? 'selected' : ''} onClick={() => setShownSide(side)}>
                            {side === 'back' ? 'The back' : 'The front'}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {(shown.coral === true || shown.algae === true) && (
                    <div className="field">
                      <span>Pieces drawn in the 3D view (an algae can hide the coral)</span>
                      <div className="toggle-pair" role="group" aria-label="Pieces drawn in the 3D view">
                        {(['coral', 'algae'] as const)
                          .filter((piece) => shown[piece] === true)
                          .map((piece) => (
                            <button
                              key={piece}
                              className={shownPieces[piece] ? 'selected' : ''}
                              aria-pressed={shownPieces[piece]}
                              onClick={() => setShownPieces({ ...shownPieces, [piece]: !shownPieces[piece] })}
                            >
                              {piece === 'coral' ? 'Coral' : 'Algae'}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <Fields
                fields={spec.fields
                  // A part added by a skin is never solid.
                  .filter((field) => !(skinBase && field.key === 'solid'))
                  .map((field) => lockLedPatterns(field, subsystem, ledPatterns))}
                values={shown}
                lights={lights}
                onChange={(key, value) => {
                  // Making a see-through structure solid turns it into a subsystem, which needs a free place.
                  if (key === 'solid' && value === true && isDecoration(subsystem) && mechanismCount >= MAX_SUBSYSTEMS) {
                    setMessage(`This robot already has ${MAX_SUBSYSTEMS} subsystems, so this structure has to stay see-through.`);
                    return;
                  }
                  setSubsystem(index, key, value);
                }}
              />
              {subsystem.type === 'led' && !import.meta.env.DEV && (
                <p className="hint">More LED effects can be unlocked in the Drive Pass.</p>
              )}
              </>
              )}
            </div>
          );
        })}
        <div className="builder-wide">
        {addOptions.length > 0 && (
          <Dropdown
            className="small wide"
            placeholder={skinBase ? 'Add a see-through structure or LED strip…' : 'Add a subsystem or decoration…'}
            options={addOptions}
            onChange={(type) => {
              change({
                ...draft,
                subsystems: [
                  ...draft.subsystems,
                  type === LOOK_ONLY || (skinBase && type === 'structure') ? { type: 'structure', solid: false } : { type },
                ],
              });
              // A part just added opens, to be set up.
              setOpenCards((open) => new Set(open).add(draft.subsystems.length));
            }}
          />
        )}

        </div>
      </main>

      <aside className="builder-side">
        {/* The 3D view draws the turning robot inside this box: a tall one for a robot with an elevator, so it fits raised. */}
        <div id="robot-preview" className={`robot-preview${draft.subsystems.some((sub) => sub.type === 'manipulator') ? ' tall' : ''}`} />
        <p className="eyebrow">Robot builder</p>
        <p className="hint">
          Custom robots are saved in this browser. They can be driven anywhere but never count on leaderboards.
        </p>
        <h2>Name and color</h2>
        <div className="name-row">
          <input
            type="text"
            value={draft.name}
            maxLength={40}
            aria-label="Robot name"
            // Saved as typed; trimming happens when the field is left so spaces can be entered.
            onChange={(event) => saveRobot({ ...draft, name: event.target.value })}
            onBlur={() => change(draft)}
          />
          <input
            type="color"
            value={draft.color ?? '#9aa3af'}
            aria-label="Robot color"
            onChange={(event) => change({ ...draft, color: event.target.value })}
          />
        </div>
        {!skinBase && (
        <>
        <div className="team-row">
          <input
            type="text"
            placeholder="Team no."
            maxLength={MAX_TEAM_LENGTH}
            title="A team number, or a short label such as Kitbot. Add v1, v2 and so on after the number for a team's different robots"
            aria-label="Team number or label"
            value={draft.team ?? ''}
            onChange={(event) => {
              // Spaces are kept while typing; only the ends are tidied when the robot is saved.
              const typed = event.target.value.replace(/[^A-Za-z0-9 .#'&+-]/g, '').slice(0, MAX_TEAM_LENGTH);
              change({ ...draft, team: typed.trim() ? typed : undefined });
            }}
          />
          {draft.icon ? (
            <img className="team-icon" src={draft.icon} alt="Team icon" />
          ) : (
            <span className="team-icon">Icon</span>
          )}
          <button className="small" onClick={() => iconInput.current?.click()}>
            {draft.icon ? 'Change icon' : 'Upload icon'}
          </button>
          {draft.icon && (
            <button className="small" onClick={() => change({ ...draft, icon: undefined })}>
              Remove
            </button>
          )}
        </div>
        <p className="hint">
          The number is painted in white on the bumpers; both show on the scoreboard in a match. For a team with more than one robot,
          add a version after the number, such as 2910 v2: it shows in the robot selector, but not on the bumpers or the scoreboard.
        </p>
        {import.meta.env.DEV && (
          <label className="field">
            <span>EPA, 0.0 to 100.0 (official robots only)</span>
            <input
              type="number"
              min={0}
              max={100}
              step={0.1}
              value={draft.epa ?? ''}
              onChange={(event) => change({ ...draft, epa: cleanEpa(event.target.value) })}
            />
          </label>
        )}
        {import.meta.env.DEV && (
          <div className="tag-overrides">
            {TAG_OVERRIDES.map(({ key, label }) => (
              <label className="field" key={key}>
                <span>{label} tag (official robots only)</span>
                <select
                  value={draft[key] === undefined ? 'auto' : draft[key] ? 'yes' : 'no'}
                  onChange={(event) => {
                    const { [key]: _old, ...rest } = draft;
                    change(event.target.value === 'auto' ? (rest as RobotDefinition) : { ...draft, [key]: event.target.value === 'yes' });
                  }}
                >
                  <option value="auto">By its parts</option>
                  <option value="yes">Show it</option>
                  <option value="no">Leave it off</option>
                </select>
              </label>
            ))}
          </div>
        )}
        </>
        )}
        <input
          ref={iconInput}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void uploadIcon(file);
            event.target.value = '';
          }}
        />

        <button
          className="primary"
          onClick={() => {
            setRobotId(draft.id);
            onTestDrive();
          }}
        >
          Test drive
        </button>
        <button
          className="secondary"
          onClick={() => {
            setRobotId(draft.id);
            setScreen('robots');
          }}
        >
          Back to robots
        </button>
        {skinBase && import.meta.env.DEV && (
          <>
            <h2>{draft.skinOf!.shop ? 'Shop' : 'Drive Pass'}</h2>
            {draft.skinOf!.champion ? (
              <p className="hint">A champion skin: worn only by whoever is first on {skinBase.name}'s leaderboard, while they stay first.</p>
            ) : (
            <label className="field">
              <span>{draft.skinOf!.shop ? 'Price in Rivets' : 'Ranking Points needed'}</span>
              <input
                type="number"
                min={0}
                step={10}
                value={draft.skinOf!.rp}
                onChange={(event) => change({ ...draft, skinOf: { ...draft.skinOf!, rp: Math.max(0, Number(event.target.value) || 0) } })}
              />
            </label>
            )}
            <p className="hint">Saved as the reward "{draft.skinOf!.rewardId}", named after this robot.</p>
            <button className="primary" onClick={() => void saveSkinToPass(draft).then(setMessage)}>
              {draft.skinOf!.champion ? 'Save champion skin' : draft.skinOf!.shop ? 'Save skin to the Shop' : 'Save skin to the Drive Pass'}
            </button>
          </>
        )}
        <h2>Share</h2>
        <div className="button-row">
          <button className="small" onClick={() => download(draft, false)}>
            Export file
          </button>
          <button className="small" onClick={() => fileInput.current?.click()}>
            Import file
          </button>
          {import.meta.env.DEV && !skinBase && (
            <button className="small" onClick={() => void saveOfficial()} title="Developer only">
              Save as official
            </button>
          )}
          <button className="small danger" onClick={remove}>
            Delete robot
          </button>
        </div>
        {filePicker}
        {message && <p className="hint">{message}</p>}

      </aside>
    </div>
  );
}

export function Fields({
  fields,
  values,
  lights,
  onChange,
}: {
  fields: FieldSpec[];
  values: Record<string, unknown>;
  /** For an LED strip: what its conditions list may offer. */
  lights?: LightsContext;
  onChange: (key: string, value: unknown) => void;
}) {
  const shown = fields.filter(
    (field) =>
      (!field.showIf || values[field.showIf] === true) &&
      (!field.hideIf || values[field.hideIf] !== true) &&
      (!field.showWhen || values[field.showWhen.key] === field.showWhen.value) &&
      (!field.showWhenAny || field.showWhenAny.keys.some((key) => field.showWhenAny!.values.includes(values[key]))),
  );
  const list = (items: FieldSpec[]) => (
    <div className="fields">
      {inRows(items).map((item) =>
        'row' in item ? (
          <RowEditor key={`row:${item.fields[0].key}`} name={item.row} fields={item.fields} values={values} onChange={onChange} />
        ) : (
          <FieldEditor
            key={item.field.key}
            field={item.field}
            value={values[item.field.key] ?? item.field.default}
            lights={lights}
            onChange={(value) => onChange(item.field.key, value)}
          />
        ),
      )}
    </div>
  );
  if (!shown.some((field) => field.section)) return list(shown);
  // Each category folds away; the first starts open.
  const sections = [...new Set(shown.map((field) => field.section ?? 'Settings'))];
  return (
    <div className="sections">
      {sections.map((section, i) => (
        <details className="section" key={section} open={i === 0}>
          <summary>{section}</summary>
          {list(shown.filter((field) => (field.section ?? 'Settings') === section))}
        </details>
      ))}
    </div>
  );
}

type NumberField = Extract<FieldSpec, { kind: 'number' }>;

/** Fields in order, numbers that go together (such as a position's x, y and z) gathered into one row. */
function inRows(fields: FieldSpec[]): ({ field: FieldSpec } | { row: string; fields: NumberField[] })[] {
  const items: ({ field: FieldSpec } | { row: string; fields: NumberField[] })[] = [];
  for (const field of fields) {
    const last = items[items.length - 1];
    if (field.kind !== 'number' || !field.row) items.push({ field });
    else if (last && 'row' in last && last.row === field.row.name) last.fields.push(field);
    else items.push({ row: field.row.name, fields: [field] });
  }
  return items;
}

/** How finely a number field moves, and the decimal places it shows. */
function numberStep(field: NumberField): { step: number; digits: number } {
  const step = field.step ?? (field.max - field.min <= 3 ? 0.01 : field.max - field.min <= 40 ? 0.1 : 1);
  return { step, digits: step >= 1 ? 0 : step >= 0.1 ? 1 : 2 };
}

/** Numbers that go together, such as a position's x, y and z: named by their parts, typed into boxes in a line. */
function RowEditor({
  name,
  fields,
  values,
  onChange,
}: {
  name: string;
  fields: NumberField[];
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}) {
  return (
    <div className="field row-field">
      <span>{`${name} (${fields.map((field) => field.row?.part).join(', ')})`}</span>
      <div className="row-boxes" style={{ gridTemplateColumns: `repeat(${fields.length}, minmax(0, 1fr))` }}>
        {fields.map((field) => (
          <NumberBox
            key={field.key}
            bare
            title={field.unit ? `${field.label} (${field.unit})` : field.label}
            value={Number(values[field.key] ?? field.default)}
            digits={numberStep(field).digits}
            min={field.min}
            max={field.max}
            onChange={(value) => onChange(field.key, value)}
          />
        ))}
      </div>
    </div>
  );
}

function FieldEditor({
  field,
  value,
  lights,
  onChange,
}: {
  field: FieldSpec;
  value: unknown;
  lights?: LightsContext;
  onChange: (value: unknown) => void;
}) {
  if (field.kind === 'conditions') {
    return <ConditionsEditor field={field} value={value} lights={lights} onChange={onChange} />;
  }
  if (field.kind === 'boolean') {
    return (
      <label className="field check">
        <input type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} />
        <span>{field.label}</span>
      </label>
    );
  }
  if (field.kind === 'choice') {
    return (
      <div className="field">
        <span>{field.label}</span>
        <Dropdown label={field.label} value={String(value)} options={field.options} onChange={onChange} />
      </div>
    );
  }
  if (field.kind === 'color') {
    return (
      <label className="field">
        <span>{field.label}</span>
        <input type="color" value={String(value)} onChange={(event) => onChange(event.target.value)} />
      </label>
    );
  }
  if (field.kind === 'points') {
    return (
      <TableEditor
        label={field.label}
        columns={POINT_COLUMNS}
        max={field.max}
        addLabel="Add point"
        addStep={{ height: 0.1 }}
        hint="In metres from the robot's centre: forward toward its front, right toward its right side, and height off the floor. Turn and tilt in degrees: turn 0° lies across the robot and 90° points front to back; tilt raises one end."
        value={value}
        fallback={field.default as unknown as Record<string, number>[]}
        onChange={onChange}
      />
    );
  }
  if (field.kind === 'table') {
    return (
      <TableEditor
        label={field.label}
        columns={field.columns}
        rows={field.rows}
        max={field.max}
        hint={field.hint}
        addLabel={field.addLabel}
        addStep={field.addStep}
        value={value}
        fallback={field.default}
        onChange={onChange}
      />
    );
  }

  const { step, digits } = numberStep(field);
  return (
    <div className="field">
      <span>{field.label}</span>
      <Slider label={field.label} min={field.min} max={field.max} step={step} value={Number(value)} onChange={onChange} />
      <NumberBox value={Number(value)} digits={digits} min={field.min} max={field.max} unit={field.unit} onChange={onChange} />
    </div>
  );
}

/**
 * An LED strip's conditions: each added on its own from those this robot can
 * bring about, with its color, pattern and, for a pattern that uses one, its
 * accent color. Listed in the order they win. Conditions the robot can no
 * longer bring about, such as shooting once its shooter is gone, are kept
 * but not shown, so they come back with the mechanism.
 */
function ConditionsEditor({
  field,
  value,
  lights,
  onChange,
}: {
  field: Extract<FieldSpec, { kind: 'conditions' }>;
  value: unknown;
  lights?: LightsContext;
  onChange: (rows: ConditionRow[]) => void;
}) {
  const order = field.conditions.map((condition) => condition.value);
  const rows = Array.isArray(value) ? (value as ConditionRow[]) : field.default;
  const offered = (when: string) => !lights || lights.conditions.has(when);
  const shown = rows.filter((row) => offered(row.when));
  const unused = field.conditions.filter((condition) => offered(condition.value) && !rows.some((row) => row.when === condition.value));
  const nameOf = (when: string) => field.conditions.find((condition) => condition.value === when)?.label ?? when;
  const change = (when: string, part: Partial<ConditionRow>) => onChange(rows.map((row) => (row.when === when ? { ...row, ...part } : row)));
  const add = (when: string) =>
    onChange(
      [...rows, { when, ...(LED_DEFAULTS[when as LedCondition] ?? LED_DEFAULTS.idle) }].sort((a, b) => order.indexOf(a.when) - order.indexOf(b.when)),
    );
  // Patterns this player may use, and the one a row already has.
  const patternsFor = (row: ConditionRow) => field.patterns.filter((option) => !lights || lights.patterns.has(option.value) || option.value === row.pattern);
  const colorsOnly = lights?.colorsOnly === true;
  return (
    <div className="points-field">
      <span>{field.label}</span>
      {shown.length > 0 && (
        <div className={`point-row point-head condition-row${colorsOnly ? ' colors-only' : ''}`}>
          <span>Condition</span>
          <span>Color</span>
          <span>Pattern</span>
          <span>Accent</span>
          {!colorsOnly && <span />}
        </div>
      )}
      {shown.map((row) => (
        <div className={`point-row condition-row${colorsOnly ? ' colors-only' : ''}`} key={row.when}>
          <span className="condition-name">{nameOf(row.when)}</span>
          <input type="color" value={row.color} aria-label={`${nameOf(row.when)}: color`} onChange={(event) => change(row.when, { color: event.target.value })} />
          {colorsOnly ? (
            <span className="condition-name">{field.patterns.find((option) => option.value === row.pattern)?.label ?? row.pattern}</span>
          ) : (
            <Dropdown
              className="small"
              label={`${nameOf(row.when)}: pattern`}
              value={row.pattern}
              options={patternsFor(row)}
              onChange={(pattern) => change(row.when, { pattern })}
            />
          )}
          {ACCENT_PATTERNS.includes(row.pattern) ? (
            <input
              type="color"
              value={row.accent}
              aria-label={`${nameOf(row.when)}: accent color`}
              title="The color of what moves, or the second color"
              onChange={(event) => change(row.when, { accent: event.target.value })}
            />
          ) : (
            <span />
          )}
          {!colorsOnly && (
            <button className="small" title="Remove this condition" onClick={() => onChange(rows.filter((other) => other.when !== row.when))}>
              ×
            </button>
          )}
        </div>
      ))}
      {!colorsOnly && (
        <div className="point-foot">
          {unused.length > 0 && (
            <Dropdown className="small" placeholder="Add a condition…" options={unused.map(({ value, label }) => ({ value, label }))} onChange={add} />
          )}
          {field.hint && <span className="hint">{field.hint}</span>}
        </div>
      )}
    </div>
  );
}

/** The columns of a coral path's table: where each point is, and how a piece passing it is turned. */
const POINT_COLUMNS: TableColumn[] = [
  { key: 'forward', label: 'Forward', min: -POINT_LIMITS.across, max: POINT_LIMITS.across, digits: 2, default: 0 },
  { key: 'right', label: 'Right', min: -POINT_LIMITS.across, max: POINT_LIMITS.across, digits: 2, default: 0 },
  { key: 'height', label: 'Height', min: 0, max: POINT_LIMITS.height, digits: 2, default: 0.4 },
  { key: 'yaw', label: 'Turn', min: -POINT_LIMITS.turn, max: POINT_LIMITS.turn, digits: 0, default: 0 },
  { key: 'pitch', label: 'Tilt', min: -POINT_LIMITS.tilt, max: POINT_LIMITS.tilt, digits: 0, default: 0 },
];

/**
 * A table of numbers, typed into boxes: a row for each label in `rows`, such
 * as one per level, or else rows added at the end and removed anywhere, up to `max`.
 */
function TableEditor({
  label,
  columns,
  rows,
  max = 8,
  hint,
  addLabel = 'Add row',
  addStep = {},
  value,
  fallback,
  onChange,
}: {
  label: string;
  columns: TableColumn[];
  rows?: string[];
  max?: number;
  hint?: string;
  addLabel?: string;
  addStep?: Record<string, number>;
  value: unknown;
  fallback: Record<string, number>[];
  onChange: (rows: Record<string, number>[]) => void;
}) {
  const blank = Object.fromEntries(columns.map((column) => [column.key, column.default]));
  const given = Array.isArray(value) ? (value as Record<string, number>[]) : fallback;
  const count = rows ? rows.length : given.length;
  // A number missing from a row, such as one saved before its column existed, shows its column's default.
  const shown = Array.from({ length: count }, (_, i) => {
    const row = given[i] ?? fallback[i] ?? {};
    return Object.fromEntries(columns.map((column) => [column.key, typeof row[column.key] === 'number' ? row[column.key] : blank[column.key]]));
  });
  const change = (index: number, key: string, number: number) => onChange(shown.map((row, i) => (i === index ? { ...row, [key]: number } : row)));
  const add = () => {
    const last = shown[shown.length - 1];
    if (!last) return onChange([blank]);
    const next = Object.fromEntries(
      columns.map((column) => [column.key, Math.min(column.max, Math.max(column.min, last[column.key] + (addStep[column.key] ?? 0)))]),
    );
    onChange([...shown, next]);
  };
  // Fixed rows are named, not numbered, and are never added or removed.
  const names = rows ? `${Math.max(22, ...rows.map((row) => row.length * 7))}px` : '16px';
  const template = `${names} repeat(${columns.length}, minmax(0, 1fr))${rows ? '' : ' 30px'}`;
  return (
    <div className="points-field">
      <span>{label}</span>
      {count > 0 && (
        <div className="point-row point-head" style={{ gridTemplateColumns: template }}>
          <span />
          {columns.map((column) => (
            <span key={column.key}>{column.label}</span>
          ))}
          {!rows && <span />}
        </div>
      )}
      {shown.map((row, index) => (
        <div className="point-row" key={index} style={{ gridTemplateColumns: template }}>
          <span className="point-index">{rows ? rows[index] : index + 1}</span>
          {columns.map((column) => (
            <NumberBox
              key={column.key}
              value={row[column.key]}
              digits={column.digits}
              min={column.min}
              max={column.max}
              onChange={(number) => change(index, column.key, number)}
            />
          ))}
          {!rows && (
            <button className="small" title="Remove this row" onClick={() => onChange(shown.filter((_, i) => i !== index))}>
              ×
            </button>
          )}
        </div>
      ))}
      {(!rows || hint) && (
        <div className="point-foot">
          {!rows && (
            <button className="small" disabled={count >= max} onClick={add}>
              {addLabel}
            </button>
          )}
          {hint && <span className="hint">{hint}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * A typed value next to a slider, for exact sizes, or bare, one of a row of
 * boxes, named by `title`. It applies on Enter or when the box is left.
 */
function NumberBox({
  value,
  digits,
  min,
  max,
  unit,
  bare = false,
  title,
  onChange,
}: {
  value: number;
  digits: number;
  min: number;
  max: number;
  unit?: string;
  bare?: boolean;
  title?: string;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(value.toFixed(digits));
  useEffect(() => setText(value.toFixed(digits)), [value, digits]);

  const commit = () => {
    const typed = Number(text);
    if (text.trim() === '' || !Number.isFinite(typed)) {
      setText(value.toFixed(digits));
      return;
    }
    const next = Math.min(max, Math.max(min, typed));
    setText(next.toFixed(digits));
    if (next !== value) onChange(next);
  };

  return (
    <span className={bare ? 'number-box bare' : 'number-box'}>
      <input
        type="text"
        inputMode="decimal"
        title={title}
        aria-label={title}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
      />
      {!bare && <span>{unit ?? ''}</span>}
    </span>
  );
}

const ICON_SIZE = 64;

/** A picture file as a small square PNG data URL, fitted inside the square without cropping. */
async function shrinkImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  const scale = Math.min(ICON_SIZE / bitmap.width, ICON_SIZE / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.drawImage(bitmap, (ICON_SIZE - width) / 2, (ICON_SIZE - height) / 2, width, height);
  bitmap.close();
  return canvas.toDataURL('image/png');
}

/** Tags the selector cannot tell from the parts alone, set by hand on official robots. */
const TAG_OVERRIDES = [
  { key: 'dualIntake', label: 'Dual intake' },
  { key: 'doubleTurret', label: 'Double turret' },
] as const;

/** Saves a robot as a JSON file. The official form is what goes in src/robots/builtin/. */
function download(robot: RobotDefinition, official: boolean): void {
  const slug = official ? officialIdOf(robot) : slugOf(robot);
  const data = official ? { ...robot, id: slug, official: true } : robot;
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
