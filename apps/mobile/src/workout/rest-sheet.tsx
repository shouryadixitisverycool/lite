import { useState } from "react";
import { REST_OPTIONS, restLabel } from "@/history/logic";
import { PadSheet } from "@/ui/pad-sheet";
import type { PadState } from "@/ui/stepper-logic";
import type { SheetAction } from "./components";
import { MAX_REST_S } from "./rest-settings";
import {
  digitsLabel,
  digitsToSeconds,
  pressTimeKey,
  secondsToDigits,
  spokenTime,
} from "./stopwatch";

/** The rest choices for one exercise, for an ActionSheet. `onOther` opens a RestSheet for any other time. */
export function restActions(o: {
  /** Null: the exercise rests for the default. */
  seconds: number | null;
  defaultSeconds: number;
  onPick(seconds: number | null): void;
  onOther(): void;
}): SheetAction[] {
  const options = REST_OPTIONS.includes(o.seconds)
    ? REST_OPTIONS
    : // Null counts as less than 0, so Default stays first.
      [...REST_OPTIONS, o.seconds].sort((a, b) => (a ?? -1) - (b ?? -1));
  return [
    ...options.map((seconds) => ({
      label: restLabel(seconds, o.defaultSeconds),
      selected: o.seconds === seconds,
      onPress: () => o.onPick(seconds),
    })),
    { label: "Other", onPress: o.onOther },
  ];
}

/** Types a rest of any length up to an hour. Digits fill from the right, as for a timed set. Mount it to open it. */
export function RestSheet(props: {
  title: string;
  seconds: number;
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
      doneDisabled={seconds === 0 || seconds > MAX_REST_S}
      onKey={(key) => setPad((p) => pressTimeKey(p, key))}
      onDone={() => props.onDone(seconds)}
      onClose={props.onClose}
    />
  );
}
