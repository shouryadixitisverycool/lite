import { Pressable, View } from "react-native";
import { Icon } from "./icon";
import { Text, themedStyles } from "./theme";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];

/**
 * lite's own number pad, drawn in place of the stepper. The system keyboard
 * never opens for weights or reps. The screen holds the draft (see
 * `padPress`) and shows it in its own readout.
 */
export function NumberPad(props: {
  onKey(key: string): void;
  onDone(): void;
  doneDisabled: boolean;
  /** Reps take whole numbers, so their pad has no point key. */
  decimals: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={styles.root}>
      <View style={styles.keys}>
        {KEYS.map((key) =>
          key === "." && !props.decimals ? (
            <View key={key} style={styles.slot} />
          ) : (
            <View key={key} style={styles.slot}>
              <Pressable
                style={({ pressed }) => [styles.key, pressed && styles.pressed]}
                onPress={() => props.onKey(key)}
                accessibilityRole="button"
                accessibilityLabel={key === "⌫" ? "Delete" : key}
              >
                {key === "⌫" ? (
                  <Icon name="backspace" />
                ) : (
                  <Text role="heading">{key}</Text>
                )}
              </Pressable>
            </View>
          ),
        )}
      </View>
      <Pressable
        style={({ pressed }) => [
          styles.done,
          props.doneDisabled && styles.disabled,
          pressed && styles.pressed,
        ]}
        disabled={props.doneDisabled}
        onPress={props.onDone}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.doneDisabled }}
      >
        <Text style={styles.doneText}>Done</Text>
      </Pressable>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  root: { paddingHorizontal: 12, paddingBottom: 12, gap: 8 },
  keys: { flexDirection: "row", flexWrap: "wrap" },
  slot: { width: "33.33%", padding: 4 },
  key: {
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
  },
  done: {
    marginHorizontal: 4,
    height: 56,
    borderRadius: 8,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  doneText: { fontSize: 16, fontWeight: "600", color: c.onPrimary },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
}));
