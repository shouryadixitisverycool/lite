import type { WeightUnit } from "@lite/core";
import type { ReactNode, Ref } from "react";

export interface StepperHandle {
  /** Commits taps that haven't settled yet. Call it before anything that reads the set. */
  flush(): void;
}

export interface NumberStepperProps {
  ref?: Ref<StepperHandle>;
  /** The committed weight, in grams. */
  valueGrams: number;
  /** The exercise's `equipment`, which picks the step sizes. */
  equipment: string | null;
  /** The weight is help, for a screen reader. */
  help?: boolean;
  /** The profile's unit. The stepper shows, steps and takes typed weights in it, and still commits grams. */
  unit: WeightUnit;
  /** Last time's weight for this set, in grams. Reaching it plays a confirm haptic. */
  lastTimeGrams?: number | null;
  /** Called once per drag, on release, and once for a row of taps. Never once per step. */
  onCommit(valueGrams: number): void;
  /** Called on every step, so the screen can show the weight live. */
  onChange?(valueGrams: number): void;
  /** The screen reader's activate action, which opens the screen's number pad. */
  onOpenPad?(): void;
}

export function NumberStepper(props: NumberStepperProps): ReactNode;
