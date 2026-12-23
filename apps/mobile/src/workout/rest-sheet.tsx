import { useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { NumberPad } from "@/ui/number-pad";
import type { PadState } from "@/ui/stepper-logic";
import { Text, themedStyles } from "@/ui/theme";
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
  onDone(seconds: number): void;
  onClose(): void;
}) {
  const styles = useStyles();
  const [pad, setPad] = useState<PadState>({
    draft: secondsToDigits(props.seconds),
    fresh: true,
  });
  const seconds = digitsToSeconds(pad.draft);
  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={props.onClose}
    >
      <View style={styles.root}>
        <Pressable
          style={styles.backdrop}
          onPress={props.onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View style={styles.sheet}>
          <View style={styles.head}>
            <Text role="heading">{props.title}</Text>
            <Text
              role="readout"
              accessibilityLabel={spokenTime(seconds)}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {digitsLabel(pad.draft)}
            </Text>
          </View>
          <NumberPad
            decimals={false}
            doneDisabled={seconds === 0 || seconds > MAX_REST_S}
            onKey={(key) => setPad((p) => pressTimeKey(p, key))}
            onDone={() => props.onDone(seconds)}
          />
        </View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.3)",
  },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 16,
    paddingBottom: 20,
    gap: 16,
  },
  head: { paddingHorizontal: 16, gap: 8 },
}));
