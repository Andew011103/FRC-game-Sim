import * as THREE from 'three';
import type { RobotDefinition } from '../robots/types';

/**
 * Robots drawn from their team's CAD rather than from boxes: a mesh made from
 * the team's STEP file (by tools/steptess.py), by robot id. Each mesh is in
 * the robot's own space, in metres, with its origin on the floor under the
 * middle of the frame.
 */
/**
 * A part of the mesh that moves, about the axis it turns on in the team's CAD:
 * - turret: turns about an upright axis through [x, z] with the robot's shooter. `turn` is
 *   how far round the CAD has it from the way the shooter points at rest, in radians.
 * - fold: swings about a sideways axis through [x, y] (y up from the floor) as the hopper
 *   unfolds, or, with `follows` 'gear', as the gear holder reaches down to the carpet.
 *   `stowed` and `out` are its turn put away and all the way out, from where the CAD has
 *   it, in radians (less than 0 tips its top forward).
 * - slide: moves by `by` (x, y, z, in metres) from where the mesh has it as what it follows
 *   comes out, such as a side intake with its side of the hopper. For CAD drawn with it out,
 *   `from` is where it is put away instead, again from where the mesh has it.
 * What a fold or slide follows is the robot's hopper, gear holder or intake: with `nth`, the
 * nth of them as the robot lists them, counting from 0.
 */
type Follows = { follows?: 'hopper' | 'gear' | 'intake'; nth?: number };
export type MovingPart =
  | { kind: 'turret'; pivot: [number, number]; turn: number }
  | ({ kind: 'fold'; pivot: [number, number]; stowed: number; out: number } & Follows)
  | ({ kind: 'slide'; by: [number, number, number]; from?: [number, number, number] } & Follows);

interface ModelEntry {
  file: string;
  moving?: Record<string, MovingPart>;
  /** Whether the hopper's clear walls are drawn over the mesh, for CAD that leaves them out. */
  hopperWalls?: boolean;
  /** Parts of the mesh that are clear plastic, drawn see-through. */
  clear?: string[];
  /** Whether the game draws the wheels, turning them as they steer, for a swerve mesh without its own. */
  gameWheels?: boolean;
}

const MODELS: Record<string, ModelEntry> = {
  'surf-city-vikings-steamworks-2017': {
    file: 'models/surf-city-vikings-2017.bin',
    clear: ['clear'],
  },
  // The shooter turns on its turret, a Silverthin bearing on top of the dye rotor's middle column,
  // 1 in ahead of the middle of the robot. The CAD has it firing forward, over the camera.
  // The intake, with the hanger tube it climbs with, slides out over the front bumper; the CAD has
  // it out, so it is drawn 0.14 m back until the intake runs. The gear's mail slot rides on the
  // same slide, but is drawn where it is with the intake in, holding the gear where the robot does.
  'spartan-robotics-steamworks-2017': {
    file: 'models/spartan-robotics-2017.bin',
    moving: {
      turret: { kind: 'turret', pivot: [0.025, 0], turn: 0 },
      intake: { kind: 'slide', by: [0, 0, 0], from: [-0.14, 0, 0], follows: 'intake' },
      slot: { kind: 'slide', by: [-0.14, 0, 0], from: [-0.14, 0, 0], follows: 'intake' },
      slotClear: { kind: 'slide', by: [-0.14, 0, 0], from: [-0.14, 0, 0], follows: 'intake' },
    },
    clear: ['clear', 'slotClear'],
  },
  // The hopper's front ('frontmag' in the CAD): a frame of tubes that turns on bushings just
  // behind the intake rollers, pushed by a ¾ in by 2 in pneumatic cylinder. The CAD has it out,
  // with the cylinder extended; with the cylinder in, its stroke turns it back 37°, inside the
  // frame. It folds out as the hopper unfolds. The intake rollers themselves are fixed.
  // Its CAD has no hopper panels.
  'citrus-circuits-steamworks-2017': {
    file: 'models/citrus-circuits-2017.bin',
    moving: { frontmag: { kind: 'fold', pivot: [0.295, 0.135], stowed: 0.654, out: 0 } },
    hopperWalls: true,
  },
  // The shooter turns on its turret: a ring gear on the turntable, its centre found from the
  // gear's teeth (the 775 that drives it sits off to one side and stays put). The CAD has the
  // shooter pointing out the right side, a quarter turn from the back, where it rests.
  // The front wall tips forward on its hinge at the bottom, opening up the hopper. The CAD has
  // it upright and shows nothing that drives it, so how far it tips (25°) is a guess.
  'robonauts-steamworks-2017': {
    file: 'models/robonauts-2017.bin',
    moving: {
      turret: { kind: 'turret', pivot: [-0.257, -0.248], turn: -Math.PI / 2 },
      frontwall: { kind: 'fold', pivot: [0.327, 0.174], stowed: 0, out: -0.44 },
    },
    hopperWalls: true,
  },
  // The gear forklift: a back plate with the loading funnel on top, fixed to the frame, and in
  // front of it a spatula, a U of plate with a roller at its tip, on a hex shaft at the plate's
  // foot. The CAD has the spatula down along the carpet, as when it scoops up a gear lying flat;
  // the rest of the time it stands 70° up, holding the gear on its edge against the plate, the
  // gear's hole showing through the U for the peg.
  'paly-robotics-steamworks-2017': {
    file: 'models/paly-robotics-2017.bin',
    moving: { spatula: { kind: 'fold', pivot: [0.138, 0.129], stowed: (70 * Math.PI) / 180, out: 0, follows: 'gear' } },
  },
  // Built from photos by tools/models/madtown-robotics-2017.mjs, as there is no CAD. The turret
  // points forward at rest. Each side's intake and the hopper wall over it slide out 0.15 m
  // together, the intake dropping 3 cm as it goes, when that side of the hopper opens. The gear
  // scoop swings 70° forward and down about an axle low in the front of the frame (where the
  // generator printed it) to lie on the carpet. The game draws the swerve wheels, steering them.
  'madtown-robotics-steamworks-2017': {
    file: 'models/madtown-robotics-2017.bin',
    moving: {
      turret: { kind: 'turret', pivot: [0, 0], turn: 0 },
      turretClear: { kind: 'turret', pivot: [0, 0], turn: 0 },
      scoop: { kind: 'fold', pivot: [0.3365, 0.0735], stowed: 0, out: (-70 * Math.PI) / 180, follows: 'gear' },
      intakeLeft: { kind: 'slide', by: [0, -0.03, -0.15], follows: 'intake', nth: 0 },
      wallLeft: { kind: 'slide', by: [0, 0, -0.15], follows: 'intake', nth: 0 },
      intakeRight: { kind: 'slide', by: [0, -0.03, 0.15], follows: 'intake', nth: 1 },
      wallRight: { kind: 'slide', by: [0, 0, 0.15], follows: 'intake', nth: 1 },
    },
    clear: ['clear', 'turretClear'],
    gameWheels: true,
  },
};

export interface RobotModel {
  /** Parts of the mesh by name: 'body', and any that move, such as 'turret'. */
  groups: Map<string, THREE.BufferGeometry>;
  moving: Record<string, MovingPart>;
  hopperWalls: boolean;
  clear: string[];
  gameWheels: boolean;
}

/** The model a robot is drawn with, if it has one. A skin of an official robot keeps its looks. */
export function modelIdFor(def: RobotDefinition): string | null {
  if (MODELS[def.id]) return def.id;
  const base = def.skinOf?.robotId;
  return base && MODELS[base] ? base : null;
}

const loading = new Map<string, Promise<RobotModel | null>>();

/** Loads a robot's model once, however many robots use it. Null if it cannot be had, when the robot keeps its boxes. */
export function loadRobotModel(id: string): Promise<RobotModel | null> {
  let promise = loading.get(id);
  if (!promise) {
    const entry = MODELS[id];
    promise = fetch(`${import.meta.env.BASE_URL}${entry.file}`)
      .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(String(response.status)))))
      .then((buffer) => ({
        groups: parseModel(buffer),
        moving: entry.moving ?? {},
        hopperWalls: entry.hopperWalls === true,
        clear: entry.clear ?? [],
        gameWheels: entry.gameWheels === true,
      }))
      .catch(() => {
        // Tried again next time a robot needs it, as the network may come back.
        loading.delete(id);
        return null;
      });
    loading.set(id, promise);
  }
  return promise;
}

interface Header {
  scale: number;
  groups: { name: string; vertices: number; triangles: number }[];
}

/**
 * Reads a model file: "DSM1", the header's length and the header (JSON), then
 * for each part its positions (int16, in units of `scale` metres), normals
 * (int8), colors (uint8) and triangles (uint32), each padded to 4 bytes.
 */
export function parseModel(buffer: ArrayBuffer): Map<string, THREE.BufferGeometry> {
  const bytes = new Uint8Array(buffer);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== 'DSM1') throw new Error('not a robot model');
  const headerLength = new DataView(buffer).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLength))) as Header;
  let at = 8 + headerLength;
  const take = <T>(make: (start: number, count: number) => T, count: number, size: number): T => {
    const value = make(at, count);
    at += Math.ceil((count * size) / 4) * 4;
    return value;
  };
  const groups = new Map<string, THREE.BufferGeometry>();
  for (const group of header.groups) {
    const n = group.vertices * 3;
    const positions = take((start, count) => new Int16Array(buffer, start, count), n, 2);
    const normals = take((start, count) => new Int8Array(buffer, start, count), n, 1);
    const colors = take((start, count) => new Uint8Array(buffer, start, count), n, 1);
    const indices = take((start, count) => new Uint32Array(buffer.slice(start, start + count * 4)), group.triangles * 3, 4);
    const position = new Float32Array(n);
    for (let i = 0; i < n; i++) position[i] = positions[i] * header.scale;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(normals), 3, true));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(colors), 3, true));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    groups.set(group.name, geometry);
  }
  return groups;
}
