// How far a finger has turned something on stage, away from the angle it
// starts at. The figures and the equipment both use it. Free of React Native,
// so vitest runs it in Node.

const WHOLE = 2 * Math.PI;
/** How soon a glide dies out: this much of its speed is gone each second, times e. */
const FRICTION = 4.5;
/** Radians a second. A harder flick goes no faster, so you can still follow it. */
const FASTEST = 9;
/** Slower than this isn't a flick. */
const SLOWEST = 0.35;
/** How quickly it eases back to the start. */
const HOMING = 8;

/** What a finger, or a button for a screen reader, can do to something that turns. */
export interface Hold {
  /** Turns it, in radians. `up` moves the eye higher. */
  by(round: number, up: number): void;
  /** Lets go at this speed, in radians a second. */
  let(round: number, up: number): void;
  /** Stops a glide. */
  stop(): void;
  /** Eases back to the angle it started at. */
  home(): void;
  /** What you see of it now, in words. On its way back, it's what you'll see at the start. */
  seen(): string;
  /** Calls `then` whenever `seen` may say something else. Gives back a way to stop. */
  watch(then: () => void): () => void;
}

/** Whoever wants to hear that something turned. */
export class Watchers {
  private readonly all = new Set<() => void>();
  readonly add = (then: () => void) => {
    this.all.add(then);
    return () => {
      this.all.delete(then);
    };
  };
  tell() {
    for (const then of this.all) then();
  }
}

export class Turn {
  yaw = 0;
  tilt = 0;
  /** A finger has turned it since it was last at its start. Nothing else may turn it then. */
  touched = false;
  private vYaw = 0;
  private vTilt = 0;
  private homing = false;
  private lowest = -Math.PI / 2;
  private highest = Math.PI / 2;
  private readonly onChange: () => void;
  private readonly onMove: () => void;

  /** `onChange` hears what a finger does, and `onMove` what it does by itself after that. */
  constructor(onChange: () => void = () => {}, onMove: () => void = () => {}) {
    this.onChange = onChange;
    this.onMove = onMove;
  }

  /** How far it tilts either way from the start. */
  limit(lowest: number, highest: number) {
    this.lowest = Math.min(0, lowest);
    this.highest = Math.max(0, highest);
  }

  by(round: number, up: number) {
    this.stop();
    this.homing = false;
    this.touched = true;
    this.yaw += round;
    this.tilt = this.kept(this.tilt + up);
    this.onChange();
  }

  let(round: number, up: number) {
    const speed = Math.hypot(round, up);
    if (this.homing || speed < SLOWEST) return;
    const k = Math.min(1, FASTEST / speed);
    this.vYaw = round * k;
    this.vTilt = up * k;
    this.onChange();
  }

  /** Stops a glide. On its way back to the start it goes on. */
  stop() {
    this.vYaw = 0;
    this.vTilt = 0;
  }

  home() {
    this.touched = false;
    if (this.still) return;
    this.stop();
    // The short way round, also after a few whole turns.
    this.yaw -= Math.round(this.yaw / WHOLE) * WHOLE;
    this.homing = true;
    this.onChange();
  }

  /** At the start at once, for another screen. */
  forget() {
    this.stop();
    this.homing = false;
    this.touched = false;
    this.yaw = 0;
    this.tilt = 0;
  }

  /** Where it's going: its start once it eases back, or else where it is. */
  get to(): { yaw: number; tilt: number } {
    return this.homing ? { yaw: 0, tilt: 0 } : this;
  }

  /** At its start. */
  get still() {
    return this.yaw === 0 && this.tilt === 0;
  }

  /** Moves its time on. `jump` leaves out every motion a finger isn't making. True while it moves. */
  step(dt: number, jump: boolean): boolean {
    if (this.homing) {
      const k = jump ? 0 : Math.exp(-dt * HOMING);
      this.yaw *= k;
      this.tilt *= k;
      const left = Math.abs(this.yaw) + Math.abs(this.tilt) > 0.002;
      if (!left) this.forget();
      this.onMove();
      return left || !jump;
    }
    if (this.vYaw === 0 && this.vTilt === 0) return false;
    if (jump) {
      this.stop();
      return false;
    }
    const k = Math.exp(-dt * FRICTION);
    const way = (1 - k) / FRICTION;
    this.yaw += this.vYaw * way;
    const tilt = this.tilt + this.vTilt * way;
    this.tilt = this.kept(tilt);
    this.vYaw *= k;
    // At its limit there's nothing left to draw.
    this.vTilt = this.tilt === tilt ? this.vTilt * k : 0;
    if (Math.hypot(this.vYaw, this.vTilt) < 0.03) this.stop();
    this.onMove();
    return true;
  }

  private kept(tilt: number) {
    return Math.min(this.highest, Math.max(this.lowest, tilt));
  }
}

/** An angle from -π to π. */
export const short = (angle: number) =>
  angle - Math.round(angle / WHOLE) * WHOLE;

const SIDES = [
  "front",
  "front left",
  "left",
  "back left",
  "back",
  "back right",
  "right",
  "front right",
] as const;

/** The side of a person you see. At 0 they face you, and a positive turn takes them to your right. */
export function sideSeen(yaw: number, pitch: number): string {
  // Turned to your right, they show you their right side.
  const eighth = (8 - Math.round(short(yaw) / (Math.PI / 4))) % 8;
  return `${SIDES[eighth]}${height(pitch, 0.1)}`;
}

export const AT_START = "start angle";

/** How far the equipment is from where it started, to the nearest 15 degrees. */
export function turnSeen(yaw: number, tilt: number): string {
  const degrees = Math.round((short(yaw) * 180) / Math.PI / 15) * 15;
  const round =
    degrees === 0
      ? ""
      : `turned ${Math.abs(degrees)}° ${degrees > 0 ? "right" : "left"}`;
  return `${round}${height(tilt, 0)}`.replace(/^, /, "") || AT_START;
}

const height = (pitch: number, level: number) =>
  pitch > level + 0.3
    ? ", from above"
    : pitch < level - 0.25
      ? ", from below"
      : "";
