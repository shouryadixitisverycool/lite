import { useRef, useState } from "react";
import { PanResponder, View } from "react-native";
import { Text, themedStyles } from "@/ui/theme";
import {
  ReaderSlider,
  type RepPickerProps,
  signedStep,
  TAP_SLOP,
  Thumb,
  useReps,
  useThumb,
} from "./picker";

/** Most changes are one or two from last time, so those are one tap. */
const SMALL = 1;
const BIG = 2;
const STEPS = [-BIG, -SMALL, 0, SMALL, BIG];
/** A finger that rests on a step this long holds it, without pulling the thumb there. */
const PRESS_MS = 350;

/** Version A: `NumberStepper` for reps. Where you hold the thumb says how fast the reps go. */
export function HoldSlider(props: RepPickerProps) {
  const styles = useStyles();
  const ctl = useReps(props);
  const thumb = useThumb();
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState(0);
  const latest = useRef({ props, width });
  latest.current = { props, width };

  const [pan] = useState(() => {
    /** Where the finger came down on the track, or null once it's no tap any more. */
    let downX: number | null = null;
    /** What a press on a step gave the thumb before the finger moved. */
    let offset = 0;
    let press: ReturnType<typeof setTimeout> | undefined;
    const stepAt = (dx: number) => {
      const slot = latest.current.width / STEPS.length;
      if (slot === 0) return 0;
      const away = Math.abs(dx) / slot;
      return Math.sign(dx) * (away < 0.5 ? 0 : away < 1.5 ? SMALL : BIG);
    };
    const hold = (dx: number) => {
      const reach = (latest.current.width * 2) / STEPS.length;
      const x = Math.max(-reach, Math.min(reach, dx));
      thumb.x.setValue(x);
      const step = stepAt(x);
      setHeld(step);
      ctl.hold(step);
    };
    const letGo = () => {
      clearTimeout(press);
      latest.current.props.onDrag(false);
      setHeld(0);
      thumb.home();
      ctl.release();
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        ctl.flush();
        latest.current.props.onDrag(true);
        thumb.x.stopAnimation();
        offset = 0;
        downX = e.nativeEvent.locationX;
        const step = stepAt(downX - latest.current.width / 2);
        if (step === 0) return;
        press = setTimeout(() => {
          downX = null;
          offset = (step * latest.current.width) / STEPS.length;
          hold(offset);
        }, PRESS_MS);
      },
      onPanResponderMove: (_, g) => {
        // A finger that rests on a step always trembles a little.
        if (downX !== null && Math.hypot(g.dx, g.dy) < TAP_SLOP) return;
        clearTimeout(press);
        downX = null;
        hold(offset + g.dx);
      },
      onPanResponderRelease: () => {
        const step =
          downX === null ? 0 : stepAt(downX - latest.current.width / 2);
        if (step === 0) return letGo();
        clearTimeout(press);
        latest.current.props.onDrag(false);
        ctl.tap(step);
      },
      onPanResponderTerminate: letGo,
    });
  });

  return (
    <ReaderSlider ctl={ctl} reps={props.reps} onOpenPad={props.onOpenPad}>
      <View
        testID="rep-slider"
        style={styles.track}
        pointerEvents="box-only"
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        {...pan.panHandlers}
      >
        {STEPS.map((s) => (
          <Text
            key={s}
            style={styles.step}
            maxFontSizeMultiplier={2}
            numberOfLines={1}
          >
            {s === 0 ? "" : signedStep(s)}
          </Text>
        ))}
        <Thumb
          x={thumb.x}
          width={width / STEPS.length}
          says={held === 0 ? null : signedStep(held)}
        />
      </View>
    </ReaderSlider>
  );
}

const useStyles = themedStyles((c) => ({
  track: {
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    flexDirection: "row",
    alignItems: "center",
  },
  step: {
    flex: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    color: c.muted,
  },
}));
