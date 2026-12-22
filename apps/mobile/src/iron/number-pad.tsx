import type { WeightUnit } from "@lite/core";
import { useState } from "react";
import { View } from "react-native";
import { Haptic } from "@/ui/haptic";
import { type PadState, padPress } from "@/ui/stepper-logic";
import { Text, themedStyles } from "@/ui/theme";
import { Pad } from "./kit";
import { Sheet } from "./sheet";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];

/** For the odd weight no plate makes. Opens from a tap on the big number, never the system keyboard. */
export function NumberPad({
  visible,
  value,
  unit,
  onDone,
  onClose,
}: {
  visible: boolean;
  /** In `unit`, as shown. */
  value: string;
  unit: WeightUnit;
  onDone: (value: number) => void;
  onClose: () => void;
}) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      {visible && (
        <Keys value={value} unit={unit} onDone={onDone} onClose={onClose} />
      )}
    </Sheet>
  );
}

function Keys({
  value,
  unit,
  onDone,
  onClose,
}: {
  value: string;
  unit: WeightUnit;
  onDone: (value: number) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const [state, setState] = useState<PadState>({ draft: value, fresh: true });
  const n = Number.parseFloat(state.draft);
  const ok = Number.isFinite(n) && n >= 0;
  return (
    <View>
      <Text
        style={styles.value}
        accessibilityLiveRegion="polite"
        accessibilityLabel={`${state.draft || "0"} ${unit}`}
      >
        {state.draft || "0"}
        <Text style={styles.unit}> {unit}</Text>
      </Text>
      <View style={styles.keys}>
        {KEYS.map((k) => (
          <View key={k} style={styles.cell}>
            <Pad
              label={k}
              accessibilityLabel={
                k === "⌫" ? "Delete" : k === "." ? "Point" : k
              }
              onPress={() => {
                Haptic.tick();
                setState((s) => padPress(s, k));
              }}
            />
          </View>
        ))}
      </View>
      <Pad
        kind="iron"
        glyph="check"
        accessibilityLabel="OK"
        disabled={!ok}
        onPress={() => {
          onClose();
          onDone(n);
        }}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  value: {
    fontSize: 88,
    lineHeight: 96,
    fontWeight: "800",
    textAlign: "center",
  },
  unit: { fontSize: 30, color: c.muted },
  keys: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  cell: { width: "33.33%", padding: 4 },
}));
