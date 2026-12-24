/**
 * Semantic haptics (docs/UI.md, "Haptics"). Screens ask for the meaning and
 * each platform file maps it to its own effect. Calls are fire-and-forget.
 */
export const Haptic: {
  /** A button did something, a menu or sheet opened, or a pad key. The lightest one, with `tick`. */
  tap(): void;
  /** One step or choice: a stepper step, a chip, a preset, a countdown second. */
  tick(): void;
  /** A switch turned on or off. */
  toggle(on: boolean): void;
  /** A firmer click, such as a barbell step crossing a plate pair. */
  click(): void;
  /** Reaching last time's weight, a set done, a save, or a finished workout. */
  confirm(): void;
  /** The app refused a tap, like ticking a set with no reps. */
  reject(): void;
  /** A personal record. */
  success(): void;
  /** The rest timer changes phase, or an achievement's plate lands. */
  phase(): void;
  /** A timed set starts counting, or reaches its planned time. A real vibration, because the phone may be on the floor. */
  start(): void;
};
