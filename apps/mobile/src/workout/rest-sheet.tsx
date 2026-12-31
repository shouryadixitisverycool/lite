import { useState } from "react";
import { PadSheet } from "@/ui/pad-sheet";
import type { PadState } from "@/ui/stepper-logic";
import { MAX_REST_S } from "./rest-settings";
import {
  digitsLabel,
  digitsToSeconds,
  pressTimeKey,
  secondsToDigits,
  spokenTime,
} from "./stopwatch";

/** Types a rest of any length up to an hour. Digits fill from the right, as for a timed set. Mount it to open it. */
export function RestSheet(props: {
  title: string;
  seconds: number;
  /** The least it takes, if more than a second. */
  min?: number;
  onDone(seconds: number): void;
  onClose(): void;
}) {
  const [pad, setPad] = useState<PadState>({
    draft: secondsToDigits(props.seconds),
    fresh: true,
  });
  const seconds = digitsToSeconds(pad.draft);
  return (
    <PadSheet
      title={props.title}
      readout={digitsLabel(pad.draft)}
      readoutLabel={spokenTime(seconds)}
      typed={!pad.fresh}
      decimals={false}
      doneDisabled={seconds < (props.min ?? 1) || seconds > MAX_REST_S}
      onKey={(key) => setPad((p) => pressTimeKey(p, key))}
      onDone={() => props.onDone(seconds)}
      onClose={props.onClose}
    />
  );
}
