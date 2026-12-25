import { gramsToUnit, stepSizes, type WeightUnit } from "@lite/core";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import type { NumberStepperProps } from "./number-stepper";
import {
  createStepperController,
  type StepperController,
} from "./stepper-controller";
import { Text, themedStyles } from "./theme";

// The web preview's stepper looks like Android's, but each slot is a click,
// since react-native-web has no native driver for the dragged thumb.
export function NumberStepper(props: NumberStepperProps) {
  const styles = useStyles();
  const { unit } = props;
  const { small, big } = stepSizes(props.equipment, unit);
  const [grams, setGrams] = useState(props.valueGrams);
  const shown = gramsToUnit(grams, unit);

  const latest = useRef(props);
  latest.current = props;
  const ctlRef = useRef<StepperController | null>(null);
  if (ctlRef.current === null) {
    ctlRef.current = createStepperController({
      initialGrams: props.valueGrams,
      inputs: () => latest.current,
      haptic: () => {},
      onChange: (g) => {
        setGrams(g);
        latest.current.onChange?.(g);
      },
    });
  }
  const ctl = ctlRef.current;

  useEffect(() => {
    ctl.sync(props.valueGrams);
  }, [ctl, props.valueGrams]);

  useEffect(() => () => ctl.dispose(), [ctl]);

  return (
    <View
      style={styles.track}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Weight"
      accessibilityValue={{
        text: `${shown} ${UNIT_WORDS[unit]}${props.help && shown ? " of help" : ""}`,
      }}
    >
      {[-big, -small, 0, small, big].map((s) =>
        s === 0 ? (
          <Pressable
            key={s}
            style={styles.thumb}
            onPress={props.onOpenPad}
            accessibilityRole="button"
            accessibilityLabel="Type a weight"
          >
            <View style={styles.dot} />
          </Pressable>
        ) : (
          <Pressable
            key={s}
            style={styles.slot}
            accessibilityRole="button"
            accessibilityLabel={`${s > 0 ? "+" : "−"}${Math.abs(s)} ${unit}`}
            onPress={() => ctl.nudge(s)}
          >
            <Text style={styles.label}>{s > 0 ? `+${s}` : `−${-s}`}</Text>
          </Pressable>
        ),
      )}
    </View>
  );
}

const UNIT_WORDS: Record<WeightUnit, string> = {
  kg: "kilograms",
  lb: "pounds",
};

const useStyles = themedStyles((c) => ({
  track: {
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    flexDirection: "row",
    alignItems: "stretch",
  },
  slot: { flex: 1, alignItems: "center", justifyContent: "center" },
  label: {
    fontSize: 16,
    fontWeight: "600",
    color: c.muted,
  },
  thumb: {
    flex: 1,
    borderRadius: 8,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.background },
}));
