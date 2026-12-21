import {
  gramsToUnit,
  platesPerSide,
  stepSizes,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import type { NumberStepperProps } from "./number-stepper";
import {
  createStepperController,
  MAX_GRAMS,
  type StepperController,
} from "./stepper-controller";
import { type PadState, padPress } from "./stepper-logic";
import { Text, themedStyles } from "./theme";

// Separate web implementation to avoid `useNativeDriver: true` warnings on
// react-native-web and provide clickable track slots for pointer interaction.
export function NumberStepper(props: NumberStepperProps) {
  const styles = useStyles();
  const { unit } = props;
  const { small, big } = stepSizes(props.equipment, unit);
  const [grams, setGrams] = useState(props.valueGrams);
  const shown = gramsToUnit(grams, unit);
  const [padOpen, setPadOpen] = useState(false);

  const latest = useRef(props);
  latest.current = props;
  const ctlRef = useRef<StepperController | null>(null);
  if (ctlRef.current === null) {
    ctlRef.current = createStepperController({
      initialGrams: props.valueGrams,
      inputs: () => latest.current,
      haptic: () => {},
      onChange: setGrams,
    });
  }
  const ctl = ctlRef.current;

  useEffect(() => {
    ctl.sync(props.valueGrams);
  }, [ctl, props.valueGrams]);

  useEffect(() => () => ctl.dispose(), [ctl]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a unit change only
  useEffect(() => setPadOpen(false), [unit]);

  const perSide = platesPerSide(shown, unit);

  return (
    <View
      style={styles.root}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Weight"
      accessibilityValue={{ text: `${shown} ${UNIT_WORDS[unit]}` }}
    >
      <Pressable onPress={() => setPadOpen(true)} style={styles.number}>
        <Text style={styles.value}>{shown}</Text>
        <Text style={styles.unit}>{unit}</Text>
      </Pressable>
      {props.equipment === "barbell" && perSide > 0 && (
        <Text style={styles.plates}>{perSide} / side</Text>
      )}
      <View style={styles.track}>
        {[-big, -small, 0, small, big].map((s) =>
          s === 0 ? (
            <View key={s} style={styles.slot}>
              <View style={styles.thumb} />
            </View>
          ) : (
            <Pressable
              key={s}
              style={styles.slot}
              accessibilityRole="button"
              accessibilityLabel={`${s > 0 ? `+${s}` : `${s}`} ${unit}`}
              onPress={() => ctl.nudge(s)}
            >
              <Text style={styles.label}>{s > 0 ? `+${s}` : `${s}`}</Text>
            </Pressable>
          ),
        )}
      </View>
      <NumberPad
        visible={padOpen}
        initial={shown}
        unit={unit}
        onCancel={() => setPadOpen(false)}
        onConfirm={(value) => {
          setPadOpen(false);
          ctl.enter(unitToGrams(value, unit));
        }}
      />
    </View>
  );
}

const UNIT_WORDS: Record<WeightUnit, string> = {
  kg: "kilograms",
  lb: "pounds",
};

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];

function NumberPad(props: {
  visible: boolean;
  initial: number;
  unit: WeightUnit;
  onCancel(): void;
  onConfirm(value: number): void;
}) {
  const styles = useStyles();
  const [pad, setPad] = useState<PadState>({
    draft: String(props.initial),
    fresh: true,
  });

  useEffect(() => {
    if (props.visible) {
      setPad({ draft: String(props.initial), fresh: true });
    }
  }, [props.visible, props.initial]);

  const { draft } = pad;
  const value = Number(draft);
  const valid =
    draft !== "" &&
    draft !== "." &&
    value <= gramsToUnit(MAX_GRAMS, props.unit);

  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="slide"
      onRequestClose={props.onCancel}
    >
      <View style={styles.backdrop}>
        <View style={styles.pad}>
          <Text style={styles.draft}>
            {draft || "0"} {props.unit}
          </Text>
          <View style={styles.keys}>
            {KEYS.map((key) => (
              <Pressable
                key={key}
                style={styles.key}
                onPress={() => setPad((p) => padPress(p, key))}
                accessibilityLabel={key === "⌫" ? "Delete" : key}
              >
                <Text style={styles.keyText}>{key}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.actions}>
            <Pressable style={styles.action} onPress={props.onCancel}>
              <Text style={styles.keyText}>Cancel</Text>
            </Pressable>
            <Pressable
              style={[styles.action, !valid && styles.disabled]}
              disabled={!valid}
              onPress={() => props.onConfirm(value)}
            >
              <Text style={styles.keyText}>OK</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { alignItems: "center", gap: 8 },
  number: { flexDirection: "row", alignItems: "baseline", gap: 4 },
  value: { fontSize: 40, fontWeight: "600" },
  unit: { fontSize: 16 },
  plates: { fontSize: 14, color: c.muted },
  track: {
    alignSelf: "stretch",
    height: 56,
    borderRadius: 28,
    backgroundColor: c.secondary,
    flexDirection: "row",
    alignItems: "center",
  },
  slot: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  label: { textAlign: "center", fontSize: 14 },
  thumb: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: c.primary,
    opacity: 0.85,
  },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.3)",
  },
  pad: { backgroundColor: c.background, padding: 16, gap: 12 },
  draft: { fontSize: 32, textAlign: "center" },
  keys: { flexDirection: "row", flexWrap: "wrap" },
  key: { width: "33.33%", paddingVertical: 16, alignItems: "center" },
  keyText: { fontSize: 22 },
  actions: { flexDirection: "row", gap: 12 },
  action: {
    flex: 1,
    paddingVertical: 14,
    alignItems: "center",
    borderRadius: 12,
    backgroundColor: c.secondary,
  },
  disabled: { opacity: 0.4 },
}));
