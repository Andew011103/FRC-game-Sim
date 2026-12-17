/** What a driver is asking for this instant. Stick values are between -1 and 1. */
export interface DriverInput {
  /** Strafe: positive is to the driver's right. */
  driveX: number;
  /** Positive is away from the driver (or robot-forward in robot-centric mode). */
  driveY: number;
  /** Positive is clockwise seen from above. */
  turn: number;
  /** Held to run intakes. */
  intake: boolean;
  /** Held to push held pieces back out of intakes that can outtake. */
  outtake: boolean;
  /** Held to fire shooters. */
  shoot: boolean;
  /** Pressed to extend or retract expanding hoppers. */
  deploy: boolean;
  /** Pressed to swap to the robot's other intake, on robots with intakes used in turn. */
  switchIntake: boolean;
  /** Pressed to raise or lower shot blockers. */
  block: boolean;
  /** Held next to the tower to grab on and climb. */
  climbUp: boolean;
  /** Held to lower the robot back to the floor. */
  climbDown: boolean;
  /** Pressed to switch on the power-up equipped from the Shop. */
  powerUp: boolean;
  /** Pressed to have the alliance's human player drop the fuel in their chute onto the field. */
  humanDrop: boolean;
  /** Held to drive the robot to line up on the nearest reef face's left or right branch. */
  alignLeft: boolean;
  alignRight: boolean;
  /** Pressed to lift an elevator to L1 to L4 (the same one again lowers it). */
  level1: boolean;
  level2: boolean;
  level3: boolean;
  level4: boolean;
}

export const NEUTRAL_INPUT: DriverInput = {
  driveX: 0,
  driveY: 0,
  turn: 0,
  intake: false,
  outtake: false,
  shoot: false,
  deploy: false,
  switchIntake: false,
  block: false,
  climbUp: false,
  climbDown: false,
  powerUp: false,
  humanDrop: false,
  alignLeft: false,
  alignRight: false,
  level1: false,
  level2: false,
  level3: false,
  level4: false,
};

export type InputAction = 'toggleFieldCentric' | 'cycleCamera' | 'reset' | 'pause' | 'speed1' | 'speed2' | 'speed3';
