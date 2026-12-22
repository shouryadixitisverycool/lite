/**
 * Semantic haptics (docs/UI.md, "Haptics"). Screens ask for the meaning and
 * each platform file maps it to its own effect. Calls are fire-and-forget.
 */
export const Haptic: {
  /** One stepper step. */
  tick(): void;
  /** A firmer click, such as a barbell step crossing a plate pair. */
  click(): void;
  /** Reaching last time's weight, or a set done. */
  confirm(): void;
  /** A personal record. */
  success(): void;
  /** The rest timer changes phase. */
  phase(): void;
  /** A timed set starts counting. A real vibration, because the phone may be on the floor. */
  start(): void;
};
