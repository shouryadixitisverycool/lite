import { gramsToUnit, stepSizes, type WeightUnit } from "@lite/core";
import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, View } from "react-native";
import { Haptic } from "./haptic";
import type { NumberStepperProps } from "./number-stepper";
import {
  createStepperController,
  type StepperController,
} from "./stepper-controller";
import { Text, themedStyles } from "./theme";

export function NumberStepper(props: NumberStepperProps) {
  const styles = useStyles();
  const { unit } = props;
  const { small, big } = stepSizes(props.equipment, unit);
  const [grams, setGrams] = useState(props.valueGrams);
  const shown = gramsToUnit(grams, unit);
  const [width, setWidth] = useState(0);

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
      onChange: (g) => {
        setGrams(g);
        latest.current.props.onChange?.(g);
      },
    });
  }
  const ctl = ctlRef.current;

  useEffect(() => {
    ctl.sync(props.valueGrams);
  }, [ctl, props.valueGrams]);

  useEffect(() => () => ctl.dispose(), [ctl]);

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

  return (
    <View
      style={styles.root}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Weight"
      accessibilityValue={{
        text: `${shown} ${UNIT_WORDS[unit]}${props.help && shown ? " of help" : ""}`,
      }}
      accessibilityActions={[
        { name: "increment" },
        { name: "decrement" },
        { name: "activate", label: "Type a weight" },
      ]}
      onAccessibilityAction={(e) => {
        const action = e.nativeEvent.actionName;
        if (action === "activate") return props.onOpenPad?.();
        ctl.nudge(action === "increment" ? small : -small);
      }}
    >
      <View
        style={styles.track}
        onLayout={(e) => {
          widthRef.current = e.nativeEvent.layout.width;
          setWidth(e.nativeEvent.layout.width);
        }}
        {...pan.panHandlers}
      >
        {[-big, -small, 0, small, big].map((s) => (
          <Text key={s} style={styles.label}>
            {s === 0 ? "" : s > 0 ? `+${s}` : `−${-s}`}
          </Text>
        ))}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              width: width / 5,
              marginLeft: -width / 10,
              transform: [{ translateX: thumbX }],
            },
          ]}
        >
          <View style={styles.dot} />
        </Animated.View>
      </View>
    </View>
  );
}

const UNIT_WORDS: Record<WeightUnit, string> = {
  kg: "kilograms",
  lb: "pounds",
};

const useStyles = themedStyles((c) => ({
  root: { alignSelf: "stretch" },
  track: {
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    flexDirection: "row",
    alignItems: "center",
  },
  label: {
    flex: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    color: c.muted,
  },
  thumb: {
    position: "absolute",
    left: "50%",
    top: 0,
    bottom: 0,
    borderRadius: 8,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.background },
}));
