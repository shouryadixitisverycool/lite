import { kgToGrams, platesPerSideKg, stepSizesKg } from "@lite/core";
import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Haptic } from "./haptic";
import type { NumberStepperProps } from "./number-stepper";
import { repeatDelayMs, stepHaptic } from "./stepper-logic";

const MAX_KG = 1000; // data-model.md caps weightG at 1,000,000.

export function NumberStepper(props: NumberStepperProps) {
  const { small, big } = stepSizesKg(props.equipment);
  const [kg, setKg] = useState(props.valueGrams / 1000);
  const [padOpen, setPadOpen] = useState(false);

  // The pan handlers are created once, so they read the latest props and value through refs.
  const latest = useRef({ props, small, big });
  latest.current = { props, small, big };
  const valueRef = useRef(kg);
  const committedRef = useRef(props.valueGrams);
  const stepRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const widthRef = useRef(0);
  const thumbX = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    committedRef.current = props.valueGrams;
    valueRef.current = props.valueGrams / 1000;
    setKg(props.valueGrams / 1000);
  }, [props.valueGrams]);

  function applyStep(step: number) {
    const { props } = latest.current;
    const from = valueRef.current;
    const to = Math.min(MAX_KG, Math.max(0, kgToGrams(from + step) / 1000));
    if (to === from) return;
    const lastTimeKg =
      props.lastTimeGrams == null ? null : props.lastTimeGrams / 1000;
    Haptic[
      stepHaptic(from, to, {
        barbell: props.equipment === "barbell",
        lastTimeKg,
      })
    ]();
    valueRef.current = to;
    setKg(to);
  }

  function commit(valueKg: number) {
    const grams = kgToGrams(valueKg);
    if (grams === committedRef.current) return;
    committedRef.current = grams;
    latest.current.props.onCommit(grams);
  }

  function stopRepeat() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }

  function repeat(step: number, fired: number) {
    timerRef.current = setTimeout(() => {
      applyStep(step);
      repeat(step, fired + 1);
    }, repeatDelayMs(fired));
  }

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
    stopRepeat();
    stepRef.current = 0;
    Animated.spring(thumbX, { toValue: 0, useNativeDriver: true }).start();
    commit(valueRef.current);
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => {
        const reach = (widthRef.current * 2) / 5;
        const dx = Math.max(-reach, Math.min(reach, g.dx));
        thumbX.setValue(dx);
        const step = stepAt(dx);
        if (step === stepRef.current) return;
        stopRepeat();
        stepRef.current = step;
        if (step !== 0) {
          applyStep(step);
          repeat(step, 0);
        }
      },
      onPanResponderRelease: release,
      onPanResponderTerminate: release,
    }),
  ).current;

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const perSide = platesPerSideKg(kg);

  return (
    <View
      style={styles.root}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Weight"
      accessibilityValue={{ text: `${kg} kilograms` }}
      accessibilityActions={[
        { name: "increment" },
        { name: "decrement" },
        { name: "activate", label: "Type a weight" },
      ]}
      onAccessibilityAction={(e) => {
        const action = e.nativeEvent.actionName;
        if (action === "activate") return setPadOpen(true);
        applyStep(action === "increment" ? small : -small);
        commit(valueRef.current);
      }}
    >
      <Pressable onPress={() => setPadOpen(true)} style={styles.number}>
        <Text style={styles.value}>{kg}</Text>
        <Text style={styles.unit}>kg</Text>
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
        initial={kg}
        onCancel={() => setPadOpen(false)}
        onConfirm={(value) => {
          setPadOpen(false);
          valueRef.current = value;
          setKg(value);
          commit(value);
        }}
      />
    </View>
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];

/** lite's own number pad. The system keyboard never opens for weights. */
function NumberPad(props: {
  visible: boolean;
  initial: number;
  onCancel(): void;
  onConfirm(valueKg: number): void;
}) {
  const [draft, setDraft] = useState("");
  const value = Number(draft);
  const valid = draft !== "" && draft !== "." && value <= MAX_KG;

  function press(key: string) {
    if (key === "⌫") return setDraft((d) => d.slice(0, -1));
    if (key === "." && draft.includes(".")) return;
    if (draft.length >= 7) return;
    setDraft((d) => d + key);
  }

  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="slide"
      onShow={() => setDraft(String(props.initial))}
      onRequestClose={props.onCancel}
    >
      <View style={styles.backdrop}>
        <View style={styles.pad}>
          <Text style={styles.draft}>{draft || "0"} kg</Text>
          <View style={styles.keys}>
            {KEYS.map((key) => (
              <Pressable
                key={key}
                style={styles.key}
                onPress={() => press(key)}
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
              onPress={() => props.onConfirm(kgToGrams(value) / 1000)}
            >
              <Text style={styles.keyText}>OK</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: "center", gap: 8 },
  number: { flexDirection: "row", alignItems: "baseline", gap: 4 },
  value: { fontSize: 40, fontWeight: "600" },
  unit: { fontSize: 16 },
  plates: { fontSize: 14, color: "#49454F" },
  track: {
    alignSelf: "stretch",
    height: 56,
    borderRadius: 28,
    backgroundColor: "#E8DEF8",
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
    backgroundColor: "#6750A4",
    opacity: 0.85,
  },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.3)",
  },
  pad: { backgroundColor: "#FFFFFF", padding: 16, gap: 12 },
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
    backgroundColor: "#E8DEF8",
  },
  disabled: { opacity: 0.4 },
});
