import { useRef, useState } from "react";
import { Dimensions, PanResponder, View } from "react-native";
import { repeatDelayMs } from "@/ui/stepper-logic";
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
import { clampReps, START } from "./reps-controller";

/** This far is one rep. Wide enough that a lifting thumb doesn't change it. */
const NOTCH = 20;
/** The thumb leaves a count this much later than it reached it, so it can't flicker between two. */
const STICKY = 0.65;
const THUMB = 64;
/** This close to the screen's edge the finger has no room left, so the reps go on by themselves. */
const EDGE = 20;

/** Version B: how far you pull is how many reps, so nothing waits, and pulling back takes them off again. */
export function PullSlider(props: RepPickerProps) {
  const styles = useStyles();
  const ctl = useReps(props);
  const thumb = useThumb();
  const [width, setWidth] = useState(0);
  const [by, setBy] = useState<number | null>(null);
  const latest = useRef({ props, width });
  latest.current = { props, width };

  const [pan] = useState(() => {
    let downX = 0;
    /** The reps as the pull began, or null before it did. */
    let from: number | null = null;
    let notch = 0;
    /** Counted at the screen's edge, where the finger can't go on. */
    let extra = 0;
    let end = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const show = () => {
      if (from === null) return;
      const to = clampReps(from + notch + extra);
      // Going on against 1 would have to be pulled back first.
      extra = end === 0 ? extra : to - from - notch;
      setBy(to - from);
      ctl.pullTo(from + notch + extra);
    };
    const goOn = (fired: number) => {
      timer = setTimeout(
        () => {
          extra += end;
          show();
          goOn(fired + 1);
          // Quicker to start than a hold, because the thumb came a long way already.
        },
        repeatDelayMs(fired + 2),
      );
    };
    const atEnd = (next: number) => {
      if (next === end) return;
      clearTimeout(timer);
      end = next;
      if (end !== 0) goOn(0);
    };
    const letGo = () => {
      atEnd(0);
      from = null;
      latest.current.props.onDrag(false);
      setBy(null);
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
        downX = e.nativeEvent.locationX;
        from = null;
        notch = 0;
        extra = 0;
      },
      onPanResponderMove: (_, g) => {
        if (from === null) {
          if (Math.hypot(g.dx, g.dy) < TAP_SLOP) return;
          from = ctl.reps ?? START;
        }
        const reach = Math.max(0, (latest.current.width - THUMB) / 2);
        // The thumb stops at the track's end, and the finger still counts.
        thumb.x.setValue(Math.max(-reach, Math.min(reach, g.dx)));
        const at = g.dx / NOTCH;
        const before = notch;
        if (Math.abs(at - notch) > STICKY) notch = Math.round(at);
        const way = Math.sign(g.dx);
        const screen = Dimensions.get("window").width;
        const out = way < 0 ? g.moveX < EDGE : g.moveX > screen - EDGE;
        if (notch !== before || ctl.reps === null) show();
        atEnd(out ? way : 0);
      },
      onPanResponderRelease: () => {
        const side = downX - latest.current.width / 2;
        if (from !== null || Math.abs(side) < THUMB / 2) return letGo();
        latest.current.props.onDrag(false);
        ctl.tap(Math.sign(side));
      },
      onPanResponderTerminate: letGo,
    });
  });

  const reach = Math.max(0, (width - THUMB) / 2);
  const marks: number[] = [];
  for (let x = 2 * NOTCH; x < reach - NOTCH; x += NOTCH) marks.push(-x, x);
  return (
    <ReaderSlider ctl={ctl} reps={props.reps} onOpenPad={props.onOpenPad}>
      <View
        testID="rep-slider"
        style={styles.track}
        pointerEvents="box-only"
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        {...pan.panHandlers}
      >
        <Text style={styles.end} numberOfLines={1} maxFontSizeMultiplier={1.6}>
          {signedStep(-1)}
        </Text>
        <Text style={styles.end} numberOfLines={1} maxFontSizeMultiplier={1.6}>
          {signedStep(1)}
        </Text>
        {marks.map((x) => (
          <View key={x} style={[styles.mark, { marginLeft: x - 1 }]} />
        ))}
        <Thumb
          x={thumb.x}
          width={THUMB}
          says={by === null ? null : by === 0 ? "0" : signedStep(by)}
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
    justifyContent: "space-between",
  },
  end: {
    width: THUMB,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    color: c.muted,
  },
  mark: {
    position: "absolute",
    left: "50%",
    top: 22,
    width: 2,
    height: 12,
    borderRadius: 1,
    backgroundColor: c.faint,
  },
}));
