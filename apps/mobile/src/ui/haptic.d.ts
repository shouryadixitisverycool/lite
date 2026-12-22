/**
 * Semantic haptics. Screens ask for the meaning and each platform file maps it
 * to its own effect. Calls are fire-and-forget. `heft` (0 to 1, from
 * `src/iron/load.ts`) makes a heavy load land harder and longer than a light one.
 */
export const Haptic: {
  /** One rep, one step on the rack. */
  tick(): void;
  /** A detent: the rail's collar, a stack pin. */
  click(): void;
  /** A plate seats. */
  plateOn(heft: number): void;
  /** A plate comes off. */
  plateOff(heft: number): void;
  /** Set done: the bar hits both hooks. */
  rack(heft: number): void;
  /** A load leaves the floor: start, pick up, bring forward. */
  lift(heft: number): void;
  /** Thrown away: delete, discard, skip. */
  drop(heft?: number): void;
  /** A PR, or ringing a friend's. */
  bell(): void;
  /** Rest is up. */
  ready(): void;
  /** Rest is well over. */
  over(): void;
  /** The end of a range, or an action that can't happen. */
  stop(): void;
  /** Something saved. */
  confirm(): void;
};
