/**
 * What a touch means, not how it buzzes. Each one is a different pattern, so
 * you can tell them apart with the phone in your hand and your eyes on the
 * bar. Calls are fire-and-forget. The full map is in the PR and
 * docs in modules/haptic-patterns.
 */
export const Haptic: {
  /** One detent: a weight step, a rep, 15 seconds of rest, a session passing under your finger. */
  tick(): void;
  /** A heavier detent: a plate pair, a month, an exercise boundary. */
  click(): void;
  /** You're level with last time. */
  confirm(): void;
  /** A personal record: two hits and a rise. */
  success(): void;
  /** Rest ran past its window. Two dull knocks. */
  phase(): void;
  /** You picked something up. */
  lift(): void;
  /** Something landed: a set logged, a rest finished, a thing put down. */
  land(): void;
  /** You threw a set. Rises, then lets go. */
  toss(): void;
  /** Zoomed in one level. */
  zoomIn(): void;
  /** Zoomed out one level. */
  zoomOut(): void;
  /** The end: a limit, an edge, a refused action. */
  wall(): void;
  /** A hold is filling. `t` goes 0 to 1 and the ticks get heavier. */
  charge(t: number): void;
  /** Something was destroyed. */
  crumble(): void;
};
