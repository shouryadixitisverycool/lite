import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState, View } from "react-native";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { useQuestion } from "@/ui/question";
import { Text, themedStyles } from "@/ui/theme";
import { useStopwatchState } from "./active-workout";
import {
  asksStillGoing,
  keepGoing,
  type Stopwatch,
  spokenTime,
  timeLabel,
} from "./stopwatch";

interface Props {
  stopwatch: Stopwatch;
  /** The exercise's name. */
  name: string;
  /** Last time's seconds for the set, to offer when it has no planned time. */
  lastS: number | null;
  /** Another sheet is open, so this one waits. */
  busy: boolean;
  vibration: boolean;
  onKeepGoing(stopwatch: Stopwatch): void;
  onStop(): void;
  /** Stops, and fills in these seconds instead of the stopwatch's. */
  onUse(seconds: number): void;
}

/** Asks "Still going?" once the stopwatch reaches `askAtS`, or when you come back to the workout after that. */
export function StillGoing(props: Props) {
  const { stopwatch, busy } = props;
  useStopwatchState(stopwatch); // Re-renders while it runs.
  const focused = useIsFocused();
  const asking = useQuestion() !== null; // It would open unseen behind it.
  const due =
    focused && !busy && !asking && asksStillGoing(stopwatch, Date.now());
  const [open, setOpen] = useState(false);
  // iOS is "inactive" under the notification shade, which doesn't close it.
  if (open !== due && (!due || AppState.currentState === "active"))
    setOpen(due);
  return open && <StillGoingSheet {...props} />;
}

function StillGoingSheet(props: Props) {
  const { stopwatch, name } = props;
  const styles = useStyles();
  const seconds = useStopwatchState(stopwatch)?.seconds ?? 0;
  const { targetS } = stopwatch;
  const otherS = targetS ?? props.lastS;
  const other = `Use ${targetS === null ? "last" : "planned"} time`;
  const keep = () => props.onKeepGoing(keepGoing(stopwatch, Date.now()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(
      `Still going? Your ${name} timer is at ${spokenTime(seconds)}.`,
    );
    // When you come back later you're already looking at it.
    const lateMs = Date.now() - stopwatch.startedAt - stopwatch.askAtS * 1000;
    if (props.vibration && lateMs < 1000) Haptic.start();
  }, []);
  return (
    <BottomSheet
      testID="still-going-sheet"
      style={styles.sheet}
      closeLabel={null}
      // It needs an answer, and a slip would put the question off.
      drags={false}
      onClose={keep}
    >
      <SheetScroll style={styles.scroll}>
        <Text role="title" accessibilityRole="header">
          Still going?
        </Text>
        <Text
          style={styles.about}
          accessibilityLabel={`Your ${name} timer is at ${spokenTime(seconds)}.`}
        >
          Your {name} timer is at{" "}
          <Text style={styles.time}>{timeLabel(seconds)}</Text>.
        </Text>
        <View style={styles.buttons}>
          <Button label="Keep going" kind="primary" onPress={keep} />
          <Button
            label={`Stop at ${timeLabel(seconds)}`}
            accessibilityLabel={`Stop at ${spokenTime(seconds)}`}
            onPress={props.onStop}
          />
          {otherS !== null && (
            <Button
              label={`${other}, ${timeLabel(otherS)}`}
              accessibilityLabel={`${other}, ${spokenTime(otherS)}`}
              onPress={() => props.onUse(otherS)}
            />
          )}
        </View>
      </SheetScroll>
    </BottomSheet>
  );
}

const useStyles = themedStyles((c) => ({
  sheet: { maxHeight: "90%" },
  scroll: { flexGrow: 0 },
  about: { color: c.muted, marginTop: 8, marginBottom: 20 },
  time: { color: c.text, fontWeight: "600", fontVariant: ["tabular-nums"] },
  buttons: { gap: 8 },
}));
