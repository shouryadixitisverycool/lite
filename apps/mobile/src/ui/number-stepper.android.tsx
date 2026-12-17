import {
  gramsToUnit,
  platesPerSide,
  stepSizes,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";
import { useEffect, useRef, useState } from "react";
import { Animated, Modal, PanResponder, Pressable, View } from "react-native";
import { Haptic } from "./haptic";
import type { NumberStepperProps } from "./number-stepper";
import {
  createStepperController,
  MAX_GRAMS,
  type StepperController,
} from "./stepper-controller";
import { type PadState, padPress } from "./stepper-logic";
import { Text, themedStyles } from "./theme";

export function NumberStepper(props: NumberStepperProps) {
  const styles = useStyles();
  const { unit } = props;
  const { small, big } = stepSizes(props.equipment, unit);
  const [grams, setGrams] = useState(props.valueGrams);
  const shown = gramsToUnit(grams, unit);
  const [padOpen, setPadOpen] = useState(false);

  // The pan handlers are created once, so they read the latest props through a ref.
  const latest = useRef({ props, small, big });
  latest.current = { props, small, big };
  const widthRef = useRef(0);
  const thumbX = useRef(new Animated.Value(0)).current;
  const ctlRef = useRef<StepperController | null>(null);
  if (ctlRef.current === null) {
    ctlRef.current = createStepperController({
      initialGrams: props.valueGrams,
      inputs: () => latest.current.props,
      haptic: (kind) => Haptic[kind](),
      onChange: setGrams,
    });
  }
  const ctl = ctlRef.current;

  useEffect(() => {
    ctl.sync(props.valueGrams);
  }, [ctl, props.valueGrams]);

  useEffect(() => () => ctl.dispose(), [ctl]);

  // The open pad's digits are in the old unit. Close it rather than let OK
  // read them in the new one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a unit change only
  useEffect(() => setPadOpen(false), [unit]);

  // Five equal slots across the track: big down, small down, rest, small up, big up.
  function stepAt(dx: number) {
    const slot = widthRef.current / 5;
    if (slot === 0) return 0;
    const { small, big } = latest.current;
    const pos = Math.abs(dx) / slot;
    const size = pos < 0.5 ? 0 : pos < 1.5 ? small : big;
    return Math.sign(dx) * size;
  }

  const release = () => {
    Animated.spring(thumbX, { toValue: 0, useNativeDriver: true }).start();
    ctl.release();
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => {
        const reach = (widthRef.current * 2) / 5;
        const dx = Math.max(-reach, Math.min(reach, g.dx));
        thumbX.setValue(dx);
        ctl.hold(stepAt(dx));
      },
      onPanResponderRelease: release,
      onPanResponderTerminate: release,
    }),
  ).current;

  const perSide = platesPerSide(shown, unit);

  return (
    <View
      style={styles.root}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Weight"
      accessibilityValue={{ text: `${shown} ${UNIT_WORDS[unit]}` }}
      accessibilityActions={[
        { name: "increment" },
        { name: "decrement" },
        { name: "activate", label: "Type a weight" },
      ]}
      onAccessibilityAction={(e) => {
        const action = e.nativeEvent.actionName;
        if (action === "activate") return setPadOpen(true);
        ctl.nudge(action === "increment" ? small : -small);
      }}
    >
      <Pressable onPress={() => setPadOpen(true)} style={styles.number}>
        <Text style={styles.value}>{shown}</Text>
        <Text style={styles.unit}>{unit}</Text>
      </Pressable>
      {props.equipment === "barbell" && perSide > 0 && (
        <Text style={styles.plates}>{perSide} / side</Text>
      )}
      <View
        style={styles.track}
        onLayout={(e) => {
          widthRef.current = e.nativeEvent.layout.width;
        }}
        {...pan.panHandlers}
      >
        {[-big, -small, 0, small, big].map((s) => (
          <Text key={s} style={styles.label}>
            {s === 0 ? "•" : s > 0 ? `+${s}` : `${s}`}
          </Text>
        ))}
        <Animated.View
          pointerEvents="none"
          style={[styles.thumb, { transform: [{ translateX: thumbX }] }]}
        />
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

/** lite's own number pad. The system keyboard never opens for weights. */
function NumberPad(props: {
  visible: boolean;
  initial: number;
  unit: WeightUnit;
  onCancel(): void;
  /** The typed weight, in `unit`. */
  onConfirm(value: number): void;
}) {
  const styles = useStyles();
  const [pad, setPad] = useState<PadState>({ draft: "", fresh: true });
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
      onShow={() => setPad({ draft: String(props.initial), fresh: true })}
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
  label: { flex: 1, textAlign: "center", fontSize: 14 },
  thumb: {
    position: "absolute",
    left: "50%",
    marginLeft: -24,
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
