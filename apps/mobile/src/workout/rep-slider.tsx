import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Animated,
  PanResponder,
  Platform,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { countLabel } from "@/friends/stats";
import { Haptic } from "@/ui/haptic";
import type { StepperHandle } from "@/ui/number-stepper";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { useOnLeave } from "@/ui/use-on-leave";
import { createRepsController } from "./reps-controller";

/** A finger that moves less than this tapped. Further, the way it goes first decides, as on the rest ruler. */
const SLOP = 6;
/** This far is one rep. Wide enough that a lifting thumb doesn't change it. */
const NOTCH = 20;
/** In reps. Over a half, so that a finger between two counts can't flicker. */
const STICKY = 0.65;
const THUMB = 64;
/** This close to the edge of the screen a finger has no room left. */
const EDGE = 20;

/** How far you pull is how many reps you add, and pulling back takes them off again. A tap on either half is one. */
export function RepSlider(props: {
  ref?: Ref<StepperHandle>;
  /** What the deck shows, also while a finger moves it. Null when there's nothing to go by. */
  reps: number | null;
  /** The same without what isn't saved yet: the set's own reps, or the preset. */
  saved: number | null;
  lastTime: number | null;
  onChange(reps: number | null): void;
  /** Once, as the finger lifts or a row of taps ends. */
  onCommit(reps: number): void;
  onOpenPad(): void;
}) {
  const styles = useStyles();
  const { reps, saved } = props;
  const still = useReduceMotion() !== false;
  const { width: screen } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  /** What the pull has added so far, on the thumb. Null at rest. */
  const [by, setBy] = useState<number | null>(null);

  // The pan handlers are created once, so they read these through a ref.
  const latest = useRef({ props, still, screen, width });
  latest.current = { props, still, screen, width };
  const [{ ctl, thumbX, pan }] = useState(() => {
    const thumbX = new Animated.Value(0);
    const ctl = createRepsController({
      reps: saved,
      lastTime: () => latest.current.props.lastTime,
      haptic: (kind) => Haptic[kind](),
      onChange: (n) => latest.current.props.onChange(n),
      onPull: setBy,
      onCommit: (n) => latest.current.props.onCommit(n),
    });
    /** Where the finger came down, from the middle of the track. */
    let side = 0;
    let way: "none" | "sideways" | "upright" = "none";
    let notch = 0;
    const home = () => {
      setBy(null);
      if (latest.current.still) return thumbX.setValue(0);
      Animated.spring(thumbX, {
        toValue: 0,
        speed: 24,
        bounciness: 9,
        useNativeDriver: Platform.OS !== "web",
      }).start();
    };
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        thumbX.stopAnimation();
        const { width } = latest.current;
        side = width > 0 ? e.nativeEvent.locationX - width / 2 : 0;
        way = "none";
        notch = 0;
      },
      onPanResponderMove: (_, g) => {
        if (way === "none" && Math.max(Math.abs(g.dx), Math.abs(g.dy)) >= SLOP)
          way = Math.abs(g.dx) >= Math.abs(g.dy) ? "sideways" : "upright";
        if (way !== "sideways") return;
        const { width, screen } = latest.current;
        const reach = Math.max(0, (width - THUMB) / 2);
        // The thumb stops at the end of the track, and the finger still counts.
        thumbX.setValue(Math.max(-reach, Math.min(reach, g.dx)));
        const at = g.dx / NOTCH;
        if (Math.abs(at - notch) > STICKY) notch = Math.round(at);
        ctl.pull(
          notch,
          g.dx < 0 && g.moveX < EDGE
            ? -1
            : g.dx > 0 && g.moveX > screen - EDGE
              ? 1
              : 0,
        );
      },
      onPanResponderRelease: () => {
        if (way === "sideways") ctl.release();
        else if (way === "none" && Math.abs(side) > THUMB / 2)
          ctl.tap(Math.sign(side));
        home();
      },
      onPanResponderTerminate: () => {
        ctl.cancel();
        home();
      },
    });
    return { ctl, thumbX, pan };
  });

  useEffect(() => ctl.sync(saved), [ctl, saved]);
  useEffect(() => () => ctl.dispose(), [ctl]);
  useOnLeave(ctl.background);
  useImperativeHandle(props.ref, () => ({ flush: ctl.flush }), [ctl]);

  const marks: number[] = [];
  for (let x = 2 * NOTCH; x < (width - THUMB) / 2 - NOTCH; x += NOTCH)
    marks.push(-x, x);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Reps"
      accessibilityValue={{
        text: reps === null ? "No reps yet" : countLabel(reps, "rep"),
      }}
      accessibilityActions={[
        { name: "increment" },
        { name: "decrement" },
        { name: "activate", label: "Type the reps" },
      ]}
      onAccessibilityAction={(e) => {
        const action = e.nativeEvent.actionName;
        if (action === "activate") return props.onOpenPad();
        ctl.nudge(action === "increment" ? 1 : -1);
      }}
    >
      <View
        testID="rep-slider"
        style={Platform.OS === "web" && WEB_DRAG}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        {...pan.panHandlers}
      >
        {/* Touches land on the view around it, so a tap's place counts from its edge. "box-only" there
            would take taps on the web while the deck takes none. */}
        <View pointerEvents="none" style={styles.track}>
          <Text
            style={styles.end}
            numberOfLines={1}
            maxFontSizeMultiplier={1.6}
          >
            −1
          </Text>
          <Text
            style={styles.end}
            numberOfLines={1}
            maxFontSizeMultiplier={1.6}
          >
            +1
          </Text>
          {marks.map((x) => (
            <View key={x} style={[styles.mark, { marginLeft: x - 1 }]} />
          ))}
          <Animated.View
            style={[styles.thumb, { transform: [{ translateX: thumbX }] }]}
          >
            {by === null ? (
              <View style={styles.dot} />
            ) : (
              <Text
                style={styles.by}
                numberOfLines={1}
                maxFontSizeMultiplier={1.5}
                adjustsFontSizeToFit
              >
                {by > 0 ? `+${by}` : by < 0 ? `−${-by}` : "0"}
              </Text>
            )}
          </Animated.View>
        </View>
      </View>
    </View>
  );
}

/** Or the browser scrolls, or goes back, with the same drag. */
const WEB_DRAG = { touchAction: "none" } as ViewStyle;

const useStyles = themedStyles((c) => ({
  track: {
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    // Up is to the right in every language, as the finger has it. The web refuses this style.
    ...(Platform.OS !== "web" && { direction: "ltr" }),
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
  thumb: {
    position: "absolute",
    left: "50%",
    top: 0,
    bottom: 0,
    width: THUMB,
    marginLeft: -THUMB / 2,
    borderRadius: 8,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.onPrimary },
  by: { fontSize: 18, fontWeight: "600", color: c.onPrimary },
}));
