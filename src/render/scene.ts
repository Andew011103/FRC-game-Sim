import { frameOutline, hasShapedCorners, type Point } from '../robots/outline';
import { bumperFaces, bumperGaps, bumperRuns, hasBumperGaps, type BumperFace, type BumperRun } from '../robots/bumpers';
import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Alliance, BoxElement, GoalLight } from '../games/types';
import { shapeHulls } from '../games/shapes';
import { bumpersOf } from '../robots/chassis';
import type { PieceSet } from '../sim/pieces';
import { PieceEffects } from './pieceEffects';
import type { RobotDefinition } from '../robots/types';
import { FUEL } from '../games/rebuilt-2026/field';
import { matchTeam } from '../robots/team';

const FUEL_RADIUS = FUEL.radius;
const FUEL_COLOR = FUEL.color;
/** How long the ball in an effect window takes to cross it. */
const EFFECT_FLIGHT_SECONDS = 1.4;

interface EffectWindow {
  elementId: string;
  group: THREE.Group;
  mesh: THREE.InstancedMesh;
  effects: PieceEffects;
  pieces: PieceSet;
  shooter: SimRobot;
  phase: number;
  time: number;
}
import type { SimRobot } from '../sim/robot';
import { TURN_ORDER, type PartView } from '../sim/subsystems/types';
import { BLINK_PERIOD, BLINK_SECONDS, oppositeColor } from './blink';
import { loadRobotModel, modelIdFor, type MovingPart } from './robotModels';
import type { SimWorld } from '../sim/world';

/** How far the angled camera sits from the robot, in meters, along the way it looks. */
const ANGLED_DISTANCE = 4.8;
/** A robot that can ever reach this high off the carpet is tall: the cameras following it are raised this much. */
const TALL_ROBOT = 1.75;
const TALL_CAMERA_LIFT = 0.5;

export type CameraMode = 'driver' | 'follow' | 'angled' | 'top' | 'orbit' | 'inspect';

interface RobotView {
  robot: SimRobot;
  group: THREE.Group;
  steerGroups: THREE.Group[];
  /** Each drawn part, with its place in the robot's list of subsystems, and whether it was blinking last frame. */
  parts: { part: PartView; mesh: THREE.Mesh; color: string; shapeKey?: string; subsystem: number; blinking?: boolean; hopper?: boolean }[];
  /** A ring of light on the floor around the robot while its power-up is on. */
  aura: THREE.Mesh | null;
  /**
   * A robot drawn from its team's CAD: the mesh, once loaded, and the frame
   * it stands in for. Until it loads, and if it never does, the robot keeps
   * its boxes. The bumpers and anything it holds are drawn either way.
   */
  model: {
    ready: boolean;
    frame: THREE.Mesh[];
    /** Its moving parts and the subsystem each follows. */
    moving: { group: THREE.Group; subsystem: number; part: MovingPart }[];
    hopperWalls: boolean;
    /** Whether the game draws its wheels, as for a swerve whose mesh leaves them out. */
    gameWheels: boolean;
  } | null;
}

export type Quality = 'low' | 'medium' | 'high';

const QUALITY_SETTINGS: Record<Quality, { shadowMapSize: number; pieceShadows: boolean; maxPixelRatio: number }> = {
  low: { shadowMapSize: 0, pieceShadows: false, maxPixelRatio: 1 },
  medium: { shadowMapSize: 1024, pieceShadows: false, maxPixelRatio: 1.5 },
  high: { shadowMapSize: 2048, pieceShadows: true, maxPixelRatio: 2 },
};

const ALLIANCE_COLORS = { blue: 0x2f6fed, red: 0xe5484d };
const FOV = 55;
/** Room the builder's camera leaves above and below a tall robot, in metres. */
const INSPECT_MARGIN = 0.3;

/** How high the visible parts of a robot reach off the floor, in metres. */
function visibleTop(group: THREE.Object3D, box: THREE.Box3): number {
  let top = 0;
  group.updateWorldMatrix(true, true);
  group.traverseVisible((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
    top = Math.max(top, box.max.y);
  });
  return top;
}

const BACKGROUND = new THREE.Color(0x0b0d12);
/** Color of a light bar that is switched off. */
const UNLIT = '#111827';

/** Draws a SimWorld. Reads simulation state and never changes it. */
export class SceneView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200);
  private content = new THREE.Group();
  /** The floor and everything fixed to it; hidden when a robot is shown by itself. */
  private fieldGroup = new THREE.Group();
  /** Robots drawn by themselves in boxes on the page, outside the field's own content. */
  private windowGroup = new THREE.Group();
  private windows: { elementId: string; view: RobotView; spin: boolean }[] = [];
  /** Windows showing one fuel ball flying with a game piece effect, to show what an effect looks like. */
  private effectWindows: EffectWindow[] = [];
  private readonly windowCamera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 50);
  /** Background of screens that show no field. */
  private readonly plainColor = new THREE.Color(0x0b0d12);
  private inspecting = false;
  private robotViews: RobotView[] = [];
  private playerIndex = 0;
  private propViews: THREE.Mesh[] = [];
  private pieceMesh: THREE.InstancedMesh | null = null;
  /** Tube-shaped pieces, such as coral, drawn as open pipes turned the way they lie. */
  private tubeMesh: THREE.InstancedMesh | null = null;
  private gearMesh: THREE.InstancedMesh | null = null;
  private pieceEffects: PieceEffects | null = null;
  private readonly bufferSize = new THREE.Vector2();
  /** Whether game piece effects are drawn at all, a player's own choice. */
  private showPieceEffects = true;
  private readonly tagged = new Map<string, { material: THREE.MeshStandardMaterial; color: string }[]>();
  private field ={ length: 16.54, width: 8.07 };
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1.6);
  /** Reflections for metal and clear field parts. */
  private readonly environment: THREE.Texture;
  private quality: Quality | null = null;
  private driverStationZ = 0;
  /** Which driver station the driver camera stands at: 1 to 3, from the driver's left. */
  private driverStation = 1;
  private lastTime = 0;
  private followReady = false;
  /** In the builder: how high the robot shown reaches, eased as an elevator rises or lowers, and whether that has been measured yet. */
  private inspectTop = 0;
  private inspectReady = false;
  private readonly partBox = new THREE.Box3();
  private readonly followPos = new THREE.Vector3();
  private readonly followLook = new THREE.Vector3();

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Made by this renderer, so only its own meshes use it.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.scene.background = BACKGROUND;
    this.scene.fog = new THREE.Fog(0x0b0d12, 30, 70);
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x1a1c22, 1.1));

    const sun = this.sun;
    sun.position.set(-6, 14, 5);
    const shadowCam = sun.shadow.camera;
    shadowCam.left = -11;
    shadowCam.right = 11;
    shadowCam.top = 7;
    shadowCam.bottom = -7;
    shadowCam.near = 1;
    shadowCam.far = 40;
    this.scene.add(sun);

    this.scene.add(this.content);
    this.setQuality('high');
  }

  /** Trades looks for speed. Shadows and screen resolution are the two big costs. */
  setQuality(quality: Quality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    const settings = QUALITY_SETTINGS[quality];

    this.sun.castShadow = settings.shadowMapSize > 0;
    if (settings.shadowMapSize > 0 && this.sun.shadow.mapSize.x !== settings.shadowMapSize) {
      this.sun.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
      // The shadow texture is rebuilt at the new size on the next frame.
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    if (this.pieceMesh) this.pieceMesh.castShadow = settings.pieceShadows;

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, settings.maxPixelRatio));
    this.resize();
  }

  /** Rebuilds every mesh for a newly created world. */
  setWorld(sim: SimWorld): void {
    this.pieceEffects?.dispose();
    this.pieceEffects = null;
    disposeGroup(this.content);
    this.scene.remove(this.content);
    this.content = new THREE.Group();
    this.scene.add(this.content);
    this.field = sim.game.field;
    this.driverStationZ = sim.game.field.driverStationZ ?? 0;
    this.followReady = false;

    this.fieldGroup = new THREE.Group();
    this.content.add(this.fieldGroup);
    this.fieldGroup.add(buildFloor(this.field.length, this.field.width, sim.game.field.zoneDepth ?? 3, sim.game.field.carpet, sim.game.field.ownWalls));
    this.tagged.clear();
    fieldEnvironment = this.environment;
    for (const element of sim.statics) {
      if (element.hidden) continue;
      const mesh = boxMesh(element);
      this.fieldGroup.add(mesh);
      if (element.tag) {
        const material = mesh.material as THREE.MeshStandardMaterial;
        material.emissive.set(element.color);
        const list = this.tagged.get(element.tag) ?? [];
        list.push({ material, color: element.color });
        this.tagged.set(element.tag, list);
      }
    }

    this.propViews = sim.props.map((prop) => {
      const mesh = boxMesh(prop.def);
      this.content.add(mesh);
      return mesh;
    });

    this.robotViews = sim.robots.map((robot) => {
      const view = buildRobotView(robot, sim.game.physicalHoppers === true);
      this.content.add(view.group);
      return view;
    });

    this.pieceMesh = buildPieceMesh(sim.pieces);
    this.tubeMesh = buildTubeMesh(sim.pieces);
    if (this.tubeMesh) this.content.add(this.tubeMesh);
    this.gearMesh = buildGearMesh(sim.pieces);
    if (this.gearMesh) this.content.add(this.gearMesh);
    if (this.pieceMesh) {
      this.pieceMesh.castShadow = QUALITY_SETTINGS[this.quality ?? 'high'].pieceShadows;
      this.content.add(this.pieceMesh);
      this.pieceEffects = new PieceEffects(sim.pieces);
      this.content.add(this.pieceEffects.points);
    }
  }

  /**
   * Sets how the light bars carrying a tag look: steady in their own color,
   * pulsing, their own color with a white light running along them, or dark.
   */
  setTagLight(tag: string, light: GoalLight, time: number): void {
    const bars = this.tagged.get(tag) ?? [];
    const pulse = 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(time * Math.PI * 4));
    const runner = Math.floor(time * 12) % Math.max(1, bars.length);
    bars.forEach(({ material, color }, i) => {
      material.color.set(light === 'off' ? UNLIT : light === 'white' ? '#ffffff' : color);
      // The running white light is two bars long.
      const white = light === 'white' || (light === 'chase' && (i === runner || i === (runner + 1) % bars.length));
      material.emissive.set(white ? '#ffffff' : color);
      material.emissiveIntensity = light === 'off' ? 0 : light === 'pulse' ? pulse : 1;
    });
  }

  /** Draws one frame. alpha blends between the last two simulation steps. */
  update(sim: SimWorld, alpha: number, mode: CameraMode, time: number): void {
    const frameDt = Math.min(0.1, Math.max(0, time - this.lastTime));
    this.lastTime = time;

    this.robotViews.forEach((view) => poseRobotView(view, alpha));

    if (this.pieceMesh) updatePieceMesh(this.pieceMesh, sim.pieces, alpha);
    if (this.tubeMesh) updateTurnedMesh(this.tubeMesh, sim.pieces, alpha, 'tube');
    if (this.gearMesh) updateTurnedMesh(this.gearMesh, sim.pieces, alpha, 'gear');
    if (this.pieceEffects) {
      this.pieceEffects.setScale(this.renderer.getDrawingBufferSize(this.bufferSize).y, this.camera.fov);
      this.pieceEffects.update(sim.pieces, sim.robots, this.pieceMesh, alpha, frameDt, this.showPieceEffects);
    }

    sim.props.forEach((prop, i) => {
      blendPose(this.propViews[i], prop.prevPos, prop.prevRot, prop.body.translation(), prop.body.rotation(), alpha);
    });

    this.frameView(mode);
    this.placeCamera(mode, time, frameDt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Turns every game piece effect on or off, the player's own and everyone else's. */
  setPieceEffects(on: boolean): void {
    this.showPieceEffects = on;
  }

  setPlainColor(color: string): void {
    this.plainColor.set(color);
  }

  /** Sets the robots drawn by themselves in boxes on the page. */
  setWindows(items: { elementId: string; robot: SimRobot; spin: boolean; clearHoppers?: boolean }[]): void {
    disposeGroup(this.windowGroup);
    this.scene.remove(this.windowGroup);
    this.windowGroup = new THREE.Group();
    this.windowGroup.visible = false;
    this.scene.add(this.windowGroup);
    this.windows = items.map((item) => {
      const view = buildRobotView(item.robot, item.clearHoppers);
      poseRobotView(view, 1);
      this.windowGroup.add(view.group);
      return { elementId: item.elementId, view, spin: item.spin };
    });
  }

  /** Sets the windows that show a fuel ball flying with a game piece effect. */
  setEffectWindows(items: { elementId: string; effect: NonNullable<RobotDefinition['pieceEffect']>; alliance: Alliance }[]): void {
    for (const old of this.effectWindows) {
      this.scene.remove(old.group);
      old.effects.dispose();
      disposeGroup(old.group);
    }
    this.effectWindows = items.map((item) => {
      // A stand-in for a field's pieces: one ball, always in the air from a shot by robot 0.
      const pieces = {
        count: 1,
        prev: new Float32Array(3),
        cur: new Float32Array(3),
        heldBy: [-1],
        launchedBy: [0],
        radii: [FUEL_RADIUS],
        colors: [FUEL_COLOR],
      } as unknown as PieceSet;
      const shooter = { def: { pieceEffect: item.effect }, alliance: item.alliance } as unknown as SimRobot;
      const group = new THREE.Group();
      group.visible = false;
      const mesh = buildPieceMesh(pieces)!;
      mesh.castShadow = false;
      const effects = new PieceEffects(pieces);
      group.add(mesh, effects.points);
      this.scene.add(group);
      return { elementId: item.elementId, group, mesh, effects, pieces, shooter, phase: 0, time: -1 };
    });
  }

  /**
   * Draws a screen that has no field: the plain background everywhere, and
   * each window's robot over its box on the page. A box inside a scrolling
   * list is cut off where the list is.
   */
  drawWindows(time: number): void {
    const { renderer, scene } = this;
    const canvas = this.canvas.getBoundingClientRect();
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    scene.background = null;
    renderer.setClearColor(this.plainColor, 1);
    renderer.clear();

    this.content.visible = false;
    this.windowGroup.visible = true;
    renderer.setClearColor(0x000000, 1);
    renderer.setScissorTest(true);
    const camera = this.windowCamera;
    for (const { elementId, view, spin } of this.windows) {
      const element = document.getElementById(elementId);
      const box = element?.getBoundingClientRect();
      if (!element || !box || box.width < 2 || box.height < 2) continue;
      // The part of the box that is actually on show.
      const clip = element.closest('[data-clip]')?.getBoundingClientRect() ?? canvas;
      const left = Math.max(box.left, clip.left, canvas.left);
      const right = Math.min(box.right, clip.right, canvas.right);
      const top = Math.max(box.top, clip.top, canvas.top);
      const bottom = Math.min(box.bottom, clip.bottom, canvas.bottom);
      if (right - left < 1 || bottom - top < 1) continue;

      for (const other of this.windows) other.view.group.visible = other.view === view;
      // WebGL measures up from the bottom of the canvas.
      renderer.setViewport(box.left - canvas.left, canvas.bottom - box.bottom, box.width, box.height);
      renderer.setScissor(left - canvas.left, canvas.bottom - bottom, right - left, bottom - top);
      const angle = spin ? time * 0.35 : 0.9;
      const focus = view.group.position.clone().setY(0.35);
      camera.aspect = box.width / box.height;
      camera.updateProjectionMatrix();
      camera.position.set(focus.x + Math.cos(angle) * 1.75, focus.y + 1.0, focus.z + Math.sin(angle) * 1.75);
      camera.lookAt(focus);
      renderer.render(scene, camera);
    }

    this.windowGroup.visible = false;
    for (const window of this.effectWindows) {
      const element = document.getElementById(window.elementId);
      const box = element?.getBoundingClientRect();
      if (!element || !box || box.width < 2 || box.height < 2) continue;
      const clip = element.closest('[data-clip]')?.getBoundingClientRect() ?? canvas;
      const left = Math.max(box.left, clip.left, canvas.left);
      const right = Math.min(box.right, clip.right, canvas.right);
      const top = Math.max(box.top, clip.top, canvas.top);
      const bottom = Math.min(box.bottom, clip.bottom, canvas.bottom);
      if (right - left < 1 || bottom - top < 1) continue;

      // The ball flies across the window in a gentle arc, over and over, as if just shot.
      const dt = window.time < 0 ? 0 : Math.min(0.1, Math.max(0, time - window.time));
      window.time = time;
      const span = 0.9 * (box.width / box.height);
      const before = window.phase;
      window.phase = (window.phase + dt / EFFECT_FLIGHT_SECONDS) % 1;
      const { cur, prev } = window.pieces;
      cur[0] = -span / 2 - 0.2 + (span + 0.4) * window.phase;
      cur[1] = 0.12 * Math.sin(window.phase * Math.PI);
      cur[2] = 0;
      prev.set(cur);
      // Starting again from the left is a new shot, so no trail is drawn across the window.
      window.pieces.launchedBy[0] = window.phase < before ? -1 : 0;
      window.effects.setScale(box.height * renderer.getPixelRatio(), camera.fov);
      window.effects.update(window.pieces, [window.shooter], window.mesh, 1, dt);
      updatePieceMesh(window.mesh, window.pieces, 1);

      window.group.visible = true;
      renderer.setViewport(box.left - canvas.left, canvas.bottom - box.bottom, box.width, box.height);
      renderer.setScissor(left - canvas.left, canvas.bottom - bottom, right - left, bottom - top);
      camera.aspect = box.width / box.height;
      camera.updateProjectionMatrix();
      camera.position.set(0, 0.05, 0.62);
      camera.lookAt(0, 0.05, 0);
      renderer.render(scene, camera);
      window.group.visible = false;
    }

    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    scene.background = BACKGROUND;
    this.content.visible = true;
    this.windowGroup.visible = false;
    // The next field picture must set its own shape again.
    this.inspecting = true;
  }

  /**
   * Normally the picture fills the canvas. In the builder the robot is drawn
   * alone, with no field, inside the page's small preview box on plain black.
   */
  private frameView(mode: CameraMode): void {
    const inspecting = mode === 'inspect';
    this.fieldGroup.visible = !inspecting;
    if (this.pieceMesh) this.pieceMesh.visible = !inspecting;
    if (this.tubeMesh) this.tubeMesh.visible = !inspecting;
    if (this.gearMesh) this.gearMesh.visible = !inspecting;
    if (this.pieceEffects) this.pieceEffects.points.visible = !inspecting;
    if (!inspecting) {
      if (this.inspecting) {
        this.inspecting = false;
        this.renderer.setScissorTest(false);
        this.scene.background = BACKGROUND;
        this.resize();
      }
      return;
    }
    this.inspecting = true;

    const renderer = this.renderer;
    const canvas = this.canvas.getBoundingClientRect();
    this.scene.background = null;
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();

    const box = document.getElementById('robot-preview')?.getBoundingClientRect();
    const width = Math.max(1, box?.width ?? 0);
    const height = Math.max(1, box?.height ?? 0);
    // WebGL measures up from the bottom of the canvas.
    const left = (box?.left ?? 0) - canvas.left;
    const bottom = canvas.bottom - (box?.bottom ?? 0);
    renderer.setViewport(left, bottom, width, height);
    renderer.setScissor(left, bottom, width, height);
    renderer.setScissorTest(true);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  resize(): void {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.renderer.setViewport(0, 0, width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    disposeGroup(this.content);
    disposeGroup(this.windowGroup);
    this.environment.dispose();
    this.renderer.dispose();
  }

  /** Which robot the cameras follow: the one this player drives. */
  setPlayer(index: number): void {
    this.playerIndex = index;
  }

  setDriverStation(station: number): void {
    this.driverStation = station;
  }

  /** How steeply the angled camera looks down at the robot, in degrees. */
  private angledPitch = 35;
  setAngledPitch(degrees: number): void {
    this.angledPitch = degrees;
  }

  private placeCamera(mode: CameraMode, time: number, frameDt: number): void {
    const { length, width } = this.field;
    const camera = this.camera;
    const target = this.robotViews[this.playerIndex]?.group;
    // Which end of the field the driver stands at: -1 for blue, +1 for red.
    const side = this.robotViews[this.playerIndex]?.robot.alliance === 'red' ? 1 : -1;
    if (mode !== 'follow' && mode !== 'angled') this.followReady = false;
    camera.up.set(0, 1, 0);
    // Following a tall robot, such as one with an elevator, the camera is raised a little, along with where it looks, so it sees over the robot.
    const lift = (this.robotViews[this.playerIndex]?.robot.fullHeight ?? 0) >= TALL_ROBOT ? TALL_CAMERA_LIFT : 0;

    if (mode !== 'inspect') this.inspectReady = false;

    if (mode === 'inspect' && target) {
      // Circles the robot up close. A tall robot, such as one with its elevator raised, is looked at
      // higher up and from further back, so all of it stays in view; the camera eases there as it rises.
      const top = visibleTop(target, this.partBox);
      this.inspectTop = this.inspectReady ? this.inspectTop + (top - this.inspectTop) * (1 - Math.exp(-6 * frameDt)) : top;
      this.inspectReady = true;
      const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
      const reach = Math.max(1, (this.inspectTop / 2 + INSPECT_MARGIN) / tan / Math.hypot(1.75, 1.0));
      const angle = time * 0.35;
      const offset = new THREE.Vector3(Math.cos(angle) * 1.75, 1.0, Math.sin(angle) * 1.75).multiplyScalar(reach);
      // Looking down at it, a little above its middle, so its top has as much room as its base.
      const focus = target.position.clone().setY(Math.max(0.35, this.inspectTop * 0.55));
      camera.position.copy(focus).add(offset);
      camera.lookAt(focus);
    } else if (mode === 'orbit' || !target) {
      const angle = time * 0.08;
      camera.position.set(Math.cos(angle) * 13, 6.5, Math.sin(angle) * 13);
      camera.lookAt(0, 0, 0);
    } else if (mode === 'driver') {
      // Standing behind the driver's own alliance wall.
      // The driver stands still and turns to keep the robot in the middle of the view.
      // Station 1's place is the game's; 2 is the middle of the wall and 3 mirrors 1.
      const z = -side * this.driverStationZ * (2 - this.driverStation);
      camera.position.set(side * (length / 2 + 1.8), 2.3, z);
      camera.lookAt(target.position.x, 0.3, target.position.z);
    } else if (mode === 'angled') {
      // Above the robot on the driver's side, looking down at the angle the
      // player set. It slides along with the robot but never turns, so the field
      // always stretches away from the driver as it does from the driver station.
      const look = target.position.clone().setY(0.3 + lift);
      const pitch = THREE.MathUtils.degToRad(this.angledPitch);
      const back = Math.cos(pitch) * ANGLED_DISTANCE;
      const wantPos = look.clone().add(new THREE.Vector3(side * back, Math.sin(pitch) * ANGLED_DISTANCE, 0));
      const blend = this.followReady ? 1 - Math.exp(-8 * frameDt) : 1;
      this.followPos.lerp(wantPos, blend);
      this.followReady = true;
      camera.position.copy(this.followPos);
      camera.lookAt(this.followPos.x - side * back, look.y, this.followPos.z);
    } else if (mode === 'top') {
      // Away-from-driver is up the screen, so field-centric controls stay intuitive.
      const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
      const height = Math.max((length / 2 + 0.8) / tan, (width / 2 + 0.8) / (tan * camera.aspect));
      camera.position.set(0, height, 0);
      camera.up.set(-side, 0, 0);
      camera.lookAt(0, 0, 0);
    } else {
      const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(target.quaternion).setY(0).normalize();
      const wantPos = target.position.clone().addScaledVector(forward, -2.6).setY(1.6 + lift);
      const wantLook = target.position.clone().addScaledVector(forward, 1.2).setY(0.2 + lift);
      const blend = this.followReady ? 1 - Math.exp(-7 * frameDt) : 1;
      this.followPos.lerp(wantPos, blend);
      this.followLook.lerp(wantLook, blend);
      this.followReady = true;
      camera.position.copy(this.followPos);
      camera.lookAt(this.followLook);
    }
  }
}

/** Moves a robot's meshes to where the simulation has it and its parts. */
function poseRobotView(view: RobotView, alpha: number): void {
  const { robot, group } = view;
  blendPose(group, robot.prevPos, robot.prevRot, robot.position(), robot.rotation(), alpha);
  // A robot drawn from its CAD has its own wheels, and its mechanisms are in the mesh.
  const modelled = view.model?.ready === true;
  view.steerGroups.forEach((steer, i) => {
    steer.rotation.y = robot.wheels[i].steer;
    steer.visible = !modelled || view.model!.gameWheels;
  });
  if (modelled) poseMovingParts(view);
  if (view.aura) {
    const on = robot.power.active > 0;
    view.aura.visible = on;
    if (on) {
      // It pulses, and fades out over its last second.
      const time = performance.now() / 1000;
      const material = view.aura.material as THREE.MeshBasicMaterial;
      material.opacity = (0.55 + 0.25 * Math.sin(time * 9)) * Math.min(1, robot.power.active);
      const grow = 1 + 0.06 * Math.sin(time * 9);
      view.aura.scale.set(grow, grow, 1);
    }
  }
  // In the builder, a subsystem can be made to blink so it can be told apart.
  const blink = robot.blink;
  const blinkTime = blink ? (performance.now() - blink.started) / 1000 : Infinity;
  const blinkOn = blinkTime < BLINK_SECONDS && Math.floor(blinkTime / BLINK_PERIOD) % 2 === 0;
  for (const entry of view.parts) {
    const { part, mesh } = entry;
    const material = mesh.material as THREE.MeshStandardMaterial;
    const blinking = blink !== null && blinkTime < BLINK_SECONDS && entry.subsystem === blink.subsystem && !part.notMechanism;
    if (blinking) {
      // Flashing between its own color and the one opposite it, glowing so it shows even in shadow.
      const flash = oppositeColor(part.netColors?.tint ?? part.color);
      material.color.set(blinkOn ? flash : part.pattern === 'net' ? '#ffffff' : part.color);
      material.emissive.copy(flash).multiplyScalar(blinkOn ? 0.6 : 0);
      entry.blinking = true;
    } else if (entry.blinking || part.color !== entry.color) {
      entry.blinking = false;
      entry.color = part.color;
      // A clear hopper stays clear; its edges keep the part's color.
      if (entry.hopper) material.color.set('#dbe7f3');
      else if (part.pattern !== 'net') material.color.set(part.color);
      else material.color.set('#ffffff');
      material.emissive.set(part.glow ? part.color : '#000000');
    }
    // A part whose shape changes with its size is built again when its size changes.
    if (part.shapeAt) {
      const key = part.size.map((n) => n.toFixed(3)).join(' ');
      if (key !== entry.shapeKey) {
        entry.shapeKey = key;
        mesh.geometry.dispose();
        mesh.geometry = outlineSolid(part.shapeAt(part.size), 1);
      }
    }
    // Pieces it holds still show on a robot drawn from its CAD; its mechanism boxes do not, unless they are blinking in the builder.
    // A CAD robot whose CAD leaves out its hopper walls keeps the hopper's clear box.
    const kept = part.notMechanism === true || blinking || (entry.hopper === true && view.model?.hopperWalls === true);
    mesh.visible = part.visible && (!modelled || kept);
    mesh.position.set(part.position.x, part.position.y, part.position.z);
    mesh.rotation.set(part.roll ?? 0, part.yaw, part.pitch, TURN_ORDER);
    // Every part is a unit shape stretched to its current size, so parts can grow and shrink.
    mesh.scale.set(part.size[0], part.size[1], part.size[2]);
  }
}

type PoseVec = { x: number; y: number; z: number };
type PoseQuat = PoseVec & { w: number };

const scratchA = new THREE.Quaternion();
const scratchB = new THREE.Quaternion();

function blendPose(
  object: THREE.Object3D,
  prevPos: PoseVec,
  prevRot: PoseQuat,
  pos: PoseVec,
  rot: PoseQuat,
  alpha: number,
): void {
  object.position.set(
    prevPos.x + (pos.x - prevPos.x) * alpha,
    prevPos.y + (pos.y - prevPos.y) * alpha,
    prevPos.z + (pos.z - prevPos.z) * alpha,
  );
  scratchA.set(prevRot.x, prevRot.y, prevRot.z, prevRot.w);
  scratchB.set(rot.x, rot.y, rot.z, rot.w);
  object.quaternion.slerpQuaternions(scratchA, scratchB, alpha);
}

function boxMesh(element: BoxElement): THREE.Mesh {
  // Diamond plate's pattern needs a flat box's texture layout; anything else of it is plain metal.
  const finish = element.finish === 'diamond' && (element.shape || element.pipe) ? 'metal' : (element.finish ?? 'paint');
  const opacity = element.opacity ?? (finish === 'clear' ? 0.14 : 1);
  // Netting: the same see-through grid as a robot's net, but repeating at a fixed size so the diamonds stay small.
  const material: THREE.Material = element.net
    ? netMaterial({ line: '#111111', tint: element.color, opacity: 0.2 }, 1)
    : finishMaterial(element.color, finish, opacity, element.shape?.kind !== 'cylinder');
  const geometry = element.pipe
    ? pipeGeometry(element.size[0], element.size[1] / 2)
    : element.net
      ? tiledBox(element.size, NET_CELL)
      : element.shape
        ? shapedGeometry(element)
        : finish === 'diamond'
          ? tiledBox(element.size, DIAMOND_CELL)
          : new THREE.BoxGeometry(...element.size);
  const mesh = new THREE.Mesh(geometry, material);
  if (element.net || opacity < 1) mesh.renderOrder = 1;
  mesh.position.set(...element.position);
  if (element.rotation) mesh.rotation.set(...element.rotation);
  mesh.castShadow = opacity >= 1 && !element.net;
  mesh.receiveShadow = true;
  return mesh;
}

/** Reflections for metal and clear field parts while a world's meshes are built: the building renderer's own. */
let fieldEnvironment: THREE.Texture | null = null;

/** How big one tile of diamond plate's raised pattern is, in metres. */
const DIAMOND_CELL = 0.06;
let diamondTexture: THREE.Texture | null = null;

/** A bump pattern of raised diagonal ribs in a staggered grid, as on diamond plate. */
function diamondPlate(): THREE.Texture {
  if (diamondTexture) return diamondTexture;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, size, size);
  const rib = (x: number, y: number, angle: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    const gradient = g.createLinearGradient(0, -4, 0, 4);
    gradient.addColorStop(0, '#d8d8d8');
    gradient.addColorStop(1, '#404040');
    g.fillStyle = gradient;
    g.beginPath();
    g.ellipse(0, 0, 13, 3.2, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };
  rib(size * 0.25, size * 0.25, Math.PI / 4);
  rib(size * 0.75, size * 0.75, Math.PI / 4);
  rib(size * 0.75, size * 0.25, -Math.PI / 4);
  rib(size * 0.25, size * 0.75, -Math.PI / 4);
  diamondTexture = new THREE.CanvasTexture(canvas);
  diamondTexture.wrapS = diamondTexture.wrapT = THREE.RepeatWrapping;
  return diamondTexture;
}

/** The material for a field part's finish: painted, brushed metal, clear polycarbonate, or diamond plate. */
function finishMaterial(color: string, finish: NonNullable<BoxElement['finish']>, opacity: number, flat: boolean): THREE.Material {
  const transparent = opacity < 1;
  switch (finish) {
    case 'metal':
      return new THREE.MeshStandardMaterial({ color, metalness: 0.7, roughness: 0.38, envMap: fieldEnvironment, envMapIntensity: 0.9, transparent, opacity, flatShading: flat });
    case 'diamond':
      return new THREE.MeshStandardMaterial({ color, metalness: 0.75, roughness: 0.42, envMap: fieldEnvironment, bumpMap: diamondPlate(), bumpScale: 1.5, transparent, opacity });
    case 'clear':
      return new THREE.MeshStandardMaterial({
        color,
        metalness: 0,
        roughness: 0.08,
        envMap: fieldEnvironment,
        envMapIntensity: 0.5,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    default:
      return new THREE.MeshStandardMaterial({ color, transparent, opacity, flatShading: flat, roughness: 0.8 });
  }
}

/** A shaped field part's geometry: a smooth drum or tube for a cylinder, or the convex solids of a prism. */
function shapedGeometry(element: BoxElement): THREE.BufferGeometry {
  const shape = element.shape!;
  const [sx, sy, sz] = element.size;
  if (shape.kind === 'cylinder') {
    const r = sx / 2;
    const taper = shape.taper ?? 1;
    const h = sy / 2;
    let geometry: THREE.BufferGeometry;
    if (shape.hollow) {
      // A ring turned round the vertical: its cross-section is a closed outline from the inside bottom round to the inside top.
      const bottomInner = Math.max(r - shape.hollow, 0.001);
      const topInner = Math.max(r * taper - shape.hollow, 0.001);
      const profile = [
        new THREE.Vector2(bottomInner, -h),
        new THREE.Vector2(r, -h),
        new THREE.Vector2(r * taper, h),
        new THREE.Vector2(topInner, h),
        new THREE.Vector2(bottomInner, -h),
      ];
      geometry = new THREE.LatheGeometry(profile, 48);
    } else {
      geometry = new THREE.CylinderGeometry(r * taper, r, sy, 48);
    }
    if (sz !== sx && sx > 0) geometry.scale(1, 1, sz / sx);
    return geometry;
  }
  const parts = shapeHulls(element).map((corners) => new ConvexGeometry(corners.map(([x, y, z]) => new THREE.Vector3(x, y, z))));
  if (parts.length === 1) return parts[0];
  const merged = mergeGeometries(parts) ?? parts[0];
  for (const part of parts) if (part !== merged) part.dispose();
  return merged;
}

/** How big one diamond of a field net's grid is, in metres. */
const NET_CELL = 0.1;

/**
 * A box whose faces are mapped so a repeating texture tiles at a fixed size
 * (one tile for every `cell` metres), however big the box is.
 */
function tiledBox([sx, sy, sz]: [number, number, number], cell: number): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(sx, sy, sz);
  const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
  // A box's faces, four corners each, in order: +x, -x, +y, -y, +z, -z; each spans two of the box's sizes.
  const spans: [number, number][] = [
    [sz, sy],
    [sz, sy],
    [sx, sz],
    [sx, sz],
    [sx, sy],
    [sx, sy],
  ];
  for (let face = 0; face < 6; face++) {
    for (let corner = 0; corner < 4; corner++) {
      const i = face * 4 + corner;
      uv.setXY(i, (uv.getX(i) * spans[face][0]) / cell, (uv.getY(i) * spans[face][1]) / cell);
    }
  }
  uv.needsUpdate = true;
  return geometry;
}

/** A round pipe lying along x. */
function pipeGeometry(length: number, radius: number): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(radius, radius, length, 10);
  geometry.rotateZ(-Math.PI / 2);
  return geometry;
}

function buildFloor(length: number, width: number, zone: number, carpetColor = '#3b3f46', plain = false): THREE.Group {
  const group = new THREE.Group();

  const surround = new THREE.Mesh(
    new THREE.PlaneGeometry(120, 120),
    new THREE.MeshStandardMaterial({ color: 0x11141a, roughness: 1 }),
  );
  surround.rotation.x = -Math.PI / 2;
  surround.position.y = -0.005;
  surround.receiveShadow = true;
  group.add(surround);

  const carpet = new THREE.Mesh(
    new THREE.PlaneGeometry(length, width),
    new THREE.MeshStandardMaterial({ color: carpetColor, roughness: 0.95 }),
  );
  carpet.rotation.x = -Math.PI / 2;
  carpet.receiveShadow = true;
  group.add(carpet);
  // A game that draws its own tape has no zones or centre line here.
  if (plain) return group;

  const marking = (sizeX: number, sizeZ: number, x: number, z: number, color: number, opacity = 1) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(sizeX, sizeZ),
      new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.003, z);
    group.add(mesh);
  };

  marking(zone, width, -(length / 2) + zone / 2, 0, ALLIANCE_COLORS.blue, 0.16);
  marking(zone, width, length / 2 - zone / 2, 0, ALLIANCE_COLORS.red, 0.16);
  marking(0.05, width, 0, 0, 0xffffff, 0.8);
  marking(0.05, width, -(length / 2) + zone, 0, ALLIANCE_COLORS.blue);
  marking(0.05, width, length / 2 - zone, 0, ALLIANCE_COLORS.red);

  return group;
}

/** A solid of the given height whose outline seen from above is `points`, centred on its middle height. */
function outlineSolid(points: Point[], height: number): THREE.BufferGeometry {
  // A shape's (x, y) becomes the robot's (x, -z) once the solid is stood upright.
  const shape = new THREE.Shape(points.map((point) => new THREE.Vector2(point.x, -point.z)));
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -height / 2, 0);
  return geometry;
}

/**
 * A stretch of bumper as a solid `height` tall, centred on its middle height: its outline
 * is the bumper's outside along the stretch and the frame's edge back along it. A
 * rounded face is bevelled top and bottom, like fabric pulled over pool noodles.
 */
function bumperGeometry(run: BumperRun, height: number, round: boolean, thinnest: number): THREE.BufferGeometry {
  const toShape = (point: Point) => new THREE.Vector2(point.x, -point.z);
  const outer = run.stations.map((station) => station.outer);
  const inner = run.stations.map((station) => station.inner);
  let shape: THREE.Shape;
  if (run.closed) {
    shape = new THREE.Shape(distinct(outer, true).map(toShape));
    shape.holes.push(new THREE.Path(distinct(inner, true).map(toShape)));
  } else {
    shape = new THREE.Shape(distinct([...outer, ...inner.reverse()], true).map(toShape));
  }
  const rise = round ? height * 0.25 : 0;
  const bevel = round ? Math.min(height * 0.3, thinnest * 0.4) : 0;
  const depth = height - 2 * rise;
  let geometry: THREE.BufferGeometry = new THREE.ExtrudeGeometry(
    shape,
    round
      ? { depth, bevelEnabled: true, bevelThickness: rise, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 4, curveSegments: 1 }
      : { depth, bevelEnabled: false },
  );
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -depth / 2, 0);
  // Smooth across the bevel and round corners, but not across the square ends at a gap.
  if (round) geometry = toCreasedNormals(geometry, Math.PI / 3);
  return geometry;
}

/** Points with any that repeat the one before left out, and, for a closed outline, the last if it repeats the first. */
function distinct(points: Point[], closed: boolean): Point[] {
  const kept = points.filter((point, i) => i === 0 || Math.hypot(point.x - points[i - 1].x, point.z - points[i - 1].z) > 1e-6);
  if (closed && kept.length > 1 && Math.hypot(kept[0].x - kept[kept.length - 1].x, kept[0].z - kept[kept.length - 1].z) <= 1e-6) kept.pop();
  return kept;
}

/** `clearHoppers`, in games whose fuel lies loose in robots' hoppers: hoppers are drawn clear, so the fuel shows. */
function buildRobotView(robot: SimRobot, clearHoppers = false): RobotView {
  const { chassis, drivetrain } = robot.def;
  const group = new THREE.Group();
  const hy = chassis.height / 2;
  const bumpers = bumpersOf(chassis);

  const part = (geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation, roughness = 0.7) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, flatShading: true, roughness }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const frame: THREE.Mesh[] = [];
  const gaps = bumperGaps(chassis);
  const gapped = hasBumperGaps(chassis);
  const roundFace = chassis.bumperFace === 'round';
  const bandY = -hy + bumpers.height / 2;
  // The bumper drawn a stretch at a time between its gaps, with its face flat or rounded.
  const drawBumper = () => {
    const thinnest = Math.min(...[bumpers.front, bumpers.back, bumpers.left, bumpers.right].filter((t) => t > 0.001));
    if (!Number.isFinite(thinnest)) return;
    for (const run of bumperRuns(chassis)) {
      const mesh = new THREE.Mesh(
        bumperGeometry(run, bumpers.height, roundFace, thinnest),
        new THREE.MeshStandardMaterial({ color: ALLIANCE_COLORS[robot.alliance], flatShading: !roundFace, roughness: 0.8 }),
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.y = bandY;
      group.add(mesh);
    }
  };
  const team = robot.def.team ? matchTeam(robot.def.team) : '';
  if (chassis.round) {
    const radius = chassis.length / 2;
    frame.push(part(new THREE.CylinderGeometry(radius, radius, chassis.height, 40), robot.def.color ?? '#9aa3af', 0.5));
    if (bumpers.front > 0 && !gapped && !roundFace) {
      const ring = part(new THREE.CylinderGeometry(radius + bumpers.front, radius + bumpers.front, bumpers.height, 40), ALLIANCE_COLORS[robot.alliance]);
      ring.position.y = bandY;
    } else if (bumpers.front > 0) {
      drawBumper();
    }
    // The team number on the front and back of the ring, unless there is a gap there.
    const label = team ? numberTexture(team) : null;
    if (label && bumpers.front > 0) {
      const material = new THREE.MeshBasicMaterial({ map: label.texture, transparent: true, depthWrite: false });
      const height = bumpers.height * (roundFace ? 0.78 : 0.92);
      const width = Math.min(height * label.aspect, radius);
      for (const side of [1, -1]) {
        if (gaps[side > 0 ? 'front' : 'back'].length > 0) continue;
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width / label.aspect), material);
        mesh.position.set(side * (radius + bumpers.front + 0.003), bandY, 0);
        mesh.rotation.y = (side * Math.PI) / 2;
        group.add(mesh);
      }
    }
  } else {
    // The frame drawn from its outline, cut corners and all.
    frame.push(
      part(
        hasShapedCorners(chassis) ? outlineSolid(frameOutline(chassis), chassis.height) : new THREE.BoxGeometry(chassis.length, chassis.height, chassis.width),
        robot.def.color ?? '#9aa3af',
        0.5,
      ),
    );
    drawBumper();
  }

  // The team number in white on the straight face of every side that has a bumper.
  // Where a gap splits a side about in half, half the number goes on each piece, or all of it on each.
  if (!chassis.round && team) {
    const height = bumpers.height * (roundFace ? 0.78 : 0.92);
    const faces = bumperFaces(chassis);
    const place = (text: string, face: BumperFace, turn: number) => {
      const label = numberTexture(text);
      if (!label) return;
      const width = Math.min(height * label.aspect, face.length * 0.9);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(width, width / label.aspect),
        new THREE.MeshBasicMaterial({ map: label.texture, transparent: true, depthWrite: false }),
      );
      // Just off the face, which faces out along the label's own forward direction.
      mesh.position.set(face.middle.x + Math.sin(turn) * 0.003, bandY, face.middle.z + Math.cos(turn) * 0.003);
      mesh.rotation.y = turn;
      group.add(mesh);
    };
    for (const [side, turn] of [['front', Math.PI / 2], ['back', -Math.PI / 2], ['right', 0], ['left', Math.PI]] as const) {
      // Left to right as seen from outside.
      const reading = { x: Math.cos(turn), z: -Math.sin(turn) };
      const along = (face: BumperFace) => face.middle.x * reading.x + face.middle.z * reading.z;
      const list = faces.filter((face) => face.side === side).sort((a, b) => b.length - a.length);
      if (list.length === 0) continue;
      const total = list.reduce((sum, face) => sum + face.length, 0);
      const halves = list.length >= 2 && team.length >= 2 && list[1].length >= total * 0.35;
      if (!halves) {
        place(team, list[0], turn);
        continue;
      }
      const [first, second] = [list[0], list[1]].sort((a, b) => along(a) - along(b));
      const cut = chassis.bumperNumbers === 'repeat' ? team.length : Math.ceil(team.length / 2);
      place(team.slice(0, cut), first, turn);
      place(chassis.bumperNumbers === 'repeat' ? team : team.slice(cut), second, turn);
    }
    // Angled faces, such as across a cut corner, each facing its own way, where the whole number fits.
    if (chassis.bumperAngledNumbers) {
      const natural = numberTexture(team);
      for (const face of faces) {
        if (face.side !== null || !natural) continue;
        if (face.length * 0.9 < height * natural.aspect * 0.8) continue;
        place(team, face, Math.atan2(face.normal.x, face.normal.z));
      }
      // Only measured with.
      natural?.texture.dispose();
    }
  }

  const steerGroups = robot.wheels.map((wheel) => {
    const steer = new THREE.Group();
    steer.position.set(wheel.localPos.x, -robot.rig.rideHeight + drivetrain.wheelRadius, wheel.localPos.z);
    const tyre = new THREE.Mesh(
      new THREE.CylinderGeometry(drivetrain.wheelRadius, drivetrain.wheelRadius, 0.045, 10),
      new THREE.MeshStandardMaterial({ color: 0x15171c, flatShading: true }),
    );
    tyre.rotation.x = Math.PI / 2;
    steer.add(tyre);
    group.add(steer);
    return steer;
  });

  const parts = robot.subsystems.flatMap((subsystem, index) =>
    subsystem.parts.map((partView) => {
      const opacity = partView.opacity ?? 1;
      const round = partView.shape === 'cylinder';
      if (clearHoppers && subsystem.type === 'hopper' && !partView.level && partView.pattern !== 'net') {
        // A hopper of loose fuel, and its extension: clear polycarbonate panels with their edges showing, so the fuel inside can be seen.
        const geometry = round ? new THREE.CylinderGeometry(0.5, 0.5, 1, 28) : partView.outline ? outlineSolid(partView.outline, 1) : new THREE.BoxGeometry(1, 1, 1);
        const mesh = new THREE.Mesh(
          geometry,
          new THREE.MeshStandardMaterial({ color: '#dbe7f3', roughness: 0.15, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
        );
        mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: partView.color })));
        mesh.scale.set(...partView.size);
        mesh.rotation.order = 'YZX';
        mesh.renderOrder = 1;
        group.add(mesh);
        return { part: partView, mesh, color: partView.color, subsystem: index, hopper: true };
      }
      if (partView.shape === 'sphere') {
        const ball = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.5, 2),
          new THREE.MeshStandardMaterial({ color: partView.color, flatShading: true, roughness: 0.8 }),
        );
        ball.scale.set(...partView.size);
        ball.rotation.order = 'YZX';
        ball.castShadow = true;
        group.add(ball);
        return { part: partView, mesh: ball, color: partView.color, subsystem: index };
      }
      if (partView.pattern === 'net') {
        const mesh = new THREE.Mesh(
          partView.shapeAt
            ? outlineSolid(partView.shapeAt(partView.size), 1)
            : round
              ? new THREE.CylinderGeometry(0.5, 0.5, 1, 28)
              : partView.outline
                ? outlineSolid(partView.outline, 1)
                : new THREE.BoxGeometry(1, 1, 1),
          netMaterial(partView.netColors),
        );
        mesh.scale.set(...partView.size);
        mesh.rotation.order = 'YZX';
        // Drawn after the fuel level inside it, so the grid shows over the yellow.
        mesh.renderOrder = 1;
        group.add(mesh);
        return { part: partView, mesh, color: partView.color, subsystem: index };
      }
      const mesh = new THREE.Mesh(
        partView.shape === 'gear'
          ? gearGeometry(0.5)
          : partView.shapeAt
            ? outlineSolid(partView.shapeAt(partView.size), 1)
            : round
              ? new THREE.CylinderGeometry(0.5, 0.5, 1, 28)
              : partView.outline
                ? outlineSolid(partView.outline, 1)
                : new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({
          color: partView.color,
          flatShading: !round && partView.shape !== 'gear',
          roughness: 0.6,
          transparent: opacity < 1,
          opacity,
          // See-through parts must not hide what is drawn behind or inside them.
          depthWrite: opacity >= 1,
        }),
      );
      mesh.scale.set(...partView.size);
      // Yaw first, then pitch about the part's own sideways axis.
      mesh.rotation.order = 'YZX';
      mesh.castShadow = opacity >= 1;
      group.add(mesh);
      return { part: partView, mesh, color: partView.color, subsystem: index };
    }),
  );

  // A robot carrying a power-up gets a ring of light, shown while the power-up is on.
  let aura: THREE.Mesh | null = null;
  if (robot.powerUp) {
    const reach = Math.max(robot.half.x, robot.half.z);
    aura = new THREE.Mesh(
      new THREE.RingGeometry(reach * 0.95, reach * 1.35, 48),
      new THREE.MeshBasicMaterial({
        color: robot.powerUp.color,
        transparent: true,
        opacity: 0.6,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    aura.rotation.x = -Math.PI / 2;
    aura.position.y = -robot.rig.rideHeight + 0.012;
    aura.visible = false;
    aura.renderOrder = 2;
    group.add(aura);
  }

  const view: RobotView = { robot, group, steerGroups, parts, aura, model: null };
  const modelId = modelIdFor(robot.def);
  if (modelId) {
    const model: NonNullable<RobotView['model']> = { ready: false, frame, moving: [], hopperWalls: false, gameWheels: false };
    view.model = model;
    void loadRobotModel(modelId).then((loaded) => {
      if (!loaded) return;
      // Painted in the colors from the CAD, both sides of every face, as some faces come out turned round.
      const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2, side: THREE.DoubleSide });
      // Clear plastic: faintly tinted and glossy, so what is behind it shows.
      const clear = new THREE.MeshStandardMaterial({
        color: '#dce8f2',
        transparent: true,
        opacity: 0.2,
        roughness: 0.08,
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const root = new THREE.Group();
      root.position.y = -robot.rig.rideHeight;
      for (const [name, geometry] of loaded.groups) {
        const see = loaded.clear.includes(name);
        const mesh = new THREE.Mesh(geometry, see ? clear : material);
        mesh.castShadow = !see;
        mesh.receiveShadow = !see;
        if (see) mesh.renderOrder = 1;
        const moving = loaded.moving[name];
        if (!moving) {
          root.add(mesh);
          continue;
        }
        // A turret turns about an upright axis with the shooter; a folding part swings about a sideways one as the hopper unfolds;
        // a sliding one just moves.
        const holder = new THREE.Group();
        if (moving.kind === 'turret') {
          const [a, b] = moving.pivot;
          holder.position.set(a, 0, b);
          mesh.position.set(-a, 0, -b);
        } else if (moving.kind === 'fold') {
          const [a, b] = moving.pivot;
          holder.position.set(a, b, 0);
          mesh.position.set(-a, -b, 0);
        }
        holder.add(mesh);
        root.add(holder);
        const type = moving.kind === 'turret' ? 'shooter' : (moving.follows ?? 'hopper');
        const nth = moving.kind === 'turret' ? 0 : (moving.nth ?? 0);
        const subsystem = robot.subsystems.map((s, i) => (s.type === type ? i : -1)).filter((i) => i >= 0)[nth] ?? -1;
        if (subsystem >= 0) model.moving.push({ group: holder, subsystem, part: moving });
      }
      group.add(root);
      for (const mesh of frame) mesh.visible = false;
      model.hopperWalls = loaded.hopperWalls;
      model.gameWheels = loaded.gameWheels;
      model.ready = true;
    });
  }
  return view;
}

/** Moves a CAD robot's moving parts: its turret to the shooter's aim, its hopper's front out as the hopper unfolds. */
function poseMovingParts(view: RobotView): void {
  for (const moving of view.model!.moving) {
    const subsystem = view.robot.subsystems[moving.subsystem];
    const { part } = moving;
    if (part.kind === 'turret') {
      // The shooter's turn from where it rests, plus how far round the CAD has it from there.
      moving.group.rotation.y = (subsystem.parts[0]?.yaw ?? 0) + part.turn;
      continue;
    }
    // How far out the hopper, gear holder or intake it follows is.
    const out = Math.min(1, Math.max(0, subsystem.deployFraction?.() ?? 0));
    // Eased, as a pneumatic cylinder starts and stops hard but not instantly.
    const eased = out * out * (3 - 2 * out);
    if (part.kind === 'slide') {
      const [fx, fy, fz] = part.from ?? [0, 0, 0];
      moving.group.position.set(fx + (part.by[0] - fx) * eased, fy + (part.by[1] - fy) * eased, fz + (part.by[2] - fz) * eased);
    } else moving.group.rotation.z = part.stowed + (part.out - part.stowed) * eased;
  }
}

/** White digits on a clear background, and how wide the picture is for its height. */
/**
 * Netting: a see-through tinted box with a diamond grid on every face, in the
 * colors the robot's builder chose. The grid is stretched with the box, so a
 * net drawn out further has longer diamonds, as a real one does.
 */
const netTextures = new Map<string, THREE.CanvasTexture>();
function netMaterial(colors: PartView['netColors'] = { line: '#111111', tint: '#e5e7eb', opacity: 0.28 }, repeat = 4): THREE.Material {
  const key = `${colors.line} ${colors.tint} ${colors.opacity} ${repeat}`;
  let netTexture = netTextures.get(key) ?? null;
  if (!netTexture) {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (context) {
      context.globalAlpha = Math.min(1, Math.max(0, colors.opacity));
      context.fillStyle = colors.tint;
      context.fillRect(0, 0, size, size);
      context.globalAlpha = 0.95;
      context.strokeStyle = colors.line;
      context.lineWidth = 5;
      context.beginPath();
      // Two diagonals each way make a diamond that tiles seamlessly.
      for (const offset of [-size, 0, size]) {
        context.moveTo(offset, 0);
        context.lineTo(offset + size, size);
        context.moveTo(offset + size, 0);
        context.lineTo(offset, size);
      }
      context.stroke();
    }
    netTexture = new THREE.CanvasTexture(canvas);
    netTexture.wrapS = THREE.RepeatWrapping;
    netTexture.wrapT = THREE.RepeatWrapping;
    netTexture.repeat.set(repeat, repeat);
    netTexture.anisotropy = 4;
    netTextures.set(key, netTexture);
  }
  return new THREE.MeshStandardMaterial({
    map: netTexture,
    color: '#ffffff',
    roughness: 0.9,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function numberTexture(text: string): { texture: THREE.CanvasTexture; aspect: number } | null {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;
  const font = 'bold 160px "Arial Narrow", Arial, sans-serif';
  context.font = font;
  // The picture is cropped to the digits themselves, so they fill its whole height.
  const measured = context.measureText(text);
  const ascent = Math.ceil(measured.actualBoundingBoxAscent);
  const descent = Math.ceil(measured.actualBoundingBoxDescent);
  canvas.width = Math.ceil(measured.width) + 8;
  canvas.height = ascent + descent + 4;
  // Resizing a canvas clears its settings.
  context.font = font;
  context.fillStyle = '#ffffff';
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  context.fillText(text, canvas.width / 2, ascent + 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, aspect: canvas.width / canvas.height };
}

/** How much a game piece's drawn ball is grown so it looks its true size; see buildPieceMesh. */
const PIECE_GROW = 2 / (1 + 0.934);

/** All game pieces are drawn as one batch of plain low-detail spheres. */
function buildPieceMesh(pieces: PieceSet): THREE.InstancedMesh | null {
  if (pieces.count === 0) return null;
  // A low-detail ball's flat faces sit inside its corners (at 0.934 to 1 of the radius), so it looks
  // smaller than it is. Grown so its outline averages the true size: a 0.15 m fuel looks 0.15 m across.
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  geometry.scale(PIECE_GROW, PIECE_GROW, PIECE_GROW);
  const mesh = new THREE.InstancedMesh(
    geometry,
    new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.9 }),
    pieces.count,
  );
  const color = new THREE.Color();
  for (let i = 0; i < pieces.count; i++) mesh.setColorAt(i, color.set(pieces.colors[i]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // Instances are spread across the field, so the base sphere's bounds are no use for culling.
  mesh.frustumCulled = false;
  return mesh;
}

const pieceMatrix = new THREE.Matrix4();

function updatePieceMesh(mesh: THREE.InstancedMesh, pieces: PieceSet, alpha: number): void {
  const { prev, cur } = pieces;
  for (let i = 0; i < pieces.count; i++) {
    // Held pieces are inside a robot, so they are shrunk to nothing. Tubes and gears are drawn by their own meshes.
    const radius = pieces.heldBy[i] === -1 && (pieces.shapes?.[i] ?? 'ball') === 'ball' ? pieces.radii[i] : 0;
    const k = i * 3;
    pieceMatrix
      .makeScale(radius, radius, radius)
      .setPosition(
        prev[k] + (cur[k] - prev[k]) * alpha,
        prev[k + 1] + (cur[k + 1] - prev[k + 1]) * alpha,
        prev[k + 2] + (cur[k + 2] - prev[k + 2]) * alpha,
      );
    mesh.setMatrixAt(i, pieceMatrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

/** Every tube-shaped piece, as an open pipe: white outside, a little darker inside. Null when the game has none. */
function buildTubeMesh(pieces: PieceSet): THREE.InstancedMesh | null {
  if (!pieces.shapes?.includes('tube')) return null;
  // A pipe of radius 1 and length 1 along x.
  const geometry = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
  geometry.rotateZ(-Math.PI / 2);
  const mesh = new THREE.InstancedMesh(
    geometry,
    new THREE.MeshStandardMaterial({ roughness: 0.5, side: THREE.DoubleSide }),
    pieces.count,
  );
  const color = new THREE.Color();
  for (let i = 0; i < pieces.count; i++) mesh.setColorAt(i, color.set(pieces.colors[i]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** Teeth round a gear, as on a STEAMWORKS gear. */
const GEAR_TEETH = 10;

/** Every gear-shaped piece, as a toothed disc with a hole for its axle. Null when the game has none. */
function buildGearMesh(pieces: PieceSet): THREE.InstancedMesh | null {
  if (!pieces.shapes?.includes('gear')) return null;
  const mesh = new THREE.InstancedMesh(gearGeometry(1), new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.15 }), pieces.count);
  const color = new THREE.Color();
  for (let i = 0; i < pieces.count; i++) mesh.setColorAt(i, color.set(pieces.colors[i]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

const gearGeometries = new Map<number, THREE.BufferGeometry>();

/** A gear of the given radius to the tips of its teeth, 1 thick along y, with a hole for its axle. Shared, so kept for good. */
function gearGeometry(radius: number): THREE.BufferGeometry {
  const made = gearGeometries.get(radius);
  if (made) return made;
  const outline = new THREE.Shape();
  const steps = GEAR_TEETH * 4;
  for (let s = 0; s <= steps; s++) {
    const a = (s / steps) * Math.PI * 2;
    // Each tooth: up its flank, across its tip, down, and across the root.
    const r = s % 4 === 1 || s % 4 === 2 ? 1 : 0.8;
    if (s === 0) outline.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else outline.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.22, 0, Math.PI * 2, true);
  outline.holes.push(hole);
  const geometry = new THREE.ExtrudeGeometry(outline, { depth: 1, bevelEnabled: false, curveSegments: 12 });
  geometry.translate(0, 0, -0.5);
  geometry.rotateX(-Math.PI / 2);
  geometry.scale(radius, 1, radius);
  geometry.computeVertexNormals();
  gearGeometries.set(radius, geometry);
  return geometry;
}

const tubeTurn = new THREE.Quaternion();
const tubeTurnTo = new THREE.Quaternion();
const tubeAt = new THREE.Vector3();
const tubeSize = new THREE.Vector3();

/** Places every loose piece of one shape that is drawn turned: tubes along their x axis, gears flat about their y axis. */
function updateTurnedMesh(mesh: THREE.InstancedMesh, pieces: PieceSet, alpha: number, shape: 'tube' | 'gear'): void {
  const { prev, cur, prevRot, curRot } = pieces;
  for (let i = 0; i < pieces.count; i++) {
    const shown = pieces.shapes[i] === shape && pieces.heldBy[i] === -1;
    const k = i * 3;
    const q = i * 4;
    tubeAt.set(
      prev[k] + (cur[k] - prev[k]) * alpha,
      prev[k + 1] + (cur[k + 1] - prev[k + 1]) * alpha,
      prev[k + 2] + (cur[k + 2] - prev[k + 2]) * alpha,
    );
    tubeTurn.set(prevRot[q], prevRot[q + 1], prevRot[q + 2], prevRot[q + 3]);
    tubeTurnTo.set(curRot[q], curRot[q + 1], curRot[q + 2], curRot[q + 3]);
    tubeTurn.slerp(tubeTurnTo, alpha);
    const radius = pieces.radii[i];
    if (!shown) tubeSize.set(0, 0, 0);
    else if (shape === 'tube') tubeSize.set(pieces.lengths[i], radius, radius);
    else tubeSize.set(radius, pieces.lengths[i], radius);
    pieceMatrix.compose(tubeAt, tubeTurn, tubeSize);
    mesh.setMatrixAt(i, pieceMatrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

function disposeGroup(group: THREE.Object3D): void {
  group.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material: THREE.Material) => {
        (material as THREE.MeshBasicMaterial).map?.dispose();
        material.dispose();
      });
    }
  });
}
