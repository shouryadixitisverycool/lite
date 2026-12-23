// Where the shelf has slid to: which weight is in front, and how far between
// two of them it is. A finger moves it directly. Let go, and it springs to a
// weight. Free of React Native, so vitest runs it in Node.
import { type Spring, stepSpring } from "./math";

const STIFFNESS = 190;
/** Just short of critical, so it stops with a hint of weight. */
const DAMPING = 2 * Math.sqrt(STIFFNESS) * 0.85;
/** A far jump starts at most this many places away, so it stays a short move. */
const FAR = 6;
/** How far a flick carries on, in seconds of its own speed. */
const GLIDE_S = 0.18;
const MAX_GLIDE = 8;
/** Past the ends it follows the finger only this much. */
const STRETCH = 0.3;

export class Slider {
  private readonly s: Spring;
  /** A finger has it. */
  held = false;

  constructor(at: number) {
    this.s = { x: at, v: 0, to: at };
  }

  /** The place in front right now, with fractions between two. */
  get x(): number {
    return this.s.x;
  }

  /** The place it's going to. */
  get to(): number {
    return this.s.to;
  }

  /** Follows a finger to `x`, on a shelf of `count` places. */
  drag(x: number, count: number): void {
    const inside = Math.min(count - 1, Math.max(0, x));
    this.held = true;
    this.s.x = inside + (x - inside) * STRETCH;
    this.s.to = this.s.x;
    this.s.v = 0;
  }

  /** Where it stops if you let go at `v` places a second. */
  glide(v: number, count: number): number {
    const by = Math.min(MAX_GLIDE, Math.max(-MAX_GLIDE, v * GLIDE_S));
    return Math.min(count - 1, Math.max(0, Math.round(this.s.x + by)));
  }

  /** Springs to a place, `v` places a second to begin with. */
  settle(to: number, v = 0): void {
    this.held = false;
    this.s.to = to;
    this.s.v = v;
    this.s.x = Math.min(to + FAR, Math.max(to - FAR, this.s.x));
  }

  /** There at once. */
  land(): void {
    if (this.held) return;
    this.s.x = this.s.to;
    this.s.v = 0;
  }

  /** True while it still moves. */
  step(dt: number): boolean {
    const { s } = this;
    if (this.held || (s.x === s.to && s.v === 0)) return false;
    const steps = Math.max(1, Math.ceil(dt * 120));
    for (let i = 0; i < steps; i++)
      stepSpring(s, STIFFNESS, DAMPING, dt / steps);
    if (Math.abs(s.to - s.x) < 0.002 && Math.abs(s.v) < 0.03) this.land();
    return true;
  }
}
