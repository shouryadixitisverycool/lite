import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { announce } from "./announce";
import { MAX_REST_S } from "./rest-settings";
import { spokenTime, timeLabel } from "./stopwatch";

/** Seconds. */
export const STEP = 15;
const TICK = 18;
/** Half a label at its largest. A tick this close to the ruler's edge is gone, so no label is ever cut. */
const EDGE = 28;
const FADE = 20;
/** The ruler ends here. Longer rests are typed, or stepped with plus. */
const RULER_END = 300;

/**
 * A rest as one big number: press minus and plus, drag the ruler under it, or
 * tap the number to type. A drag shows each time it passes and picks the one it
 * stops on.
 */
export function RestDial({
  seconds,
  now,
  onChange,
  onType,
  min = 0,
}: {
  /** 0 is off. */
  seconds: number;
  /** The same, but `onChange` sets it at once. Two taps can come before a render, and each one counts. */
  now: RefObject<number>;
  onChange: (seconds: number) => void;
  /** Tapping the number. */
  onType: () => void;
  /** The least you can step or drag to. Above 0, the ruler has no Off. */
  min?: number;
}) {
  const styles = useStyles();
  // The time under a finger on the ruler.
  const [passing, setPassing] = useState<number | null>(null);
  const shown = passing ?? seconds;
  const step = (by: 1 | -1) => {
    // From 1:40, one step goes to the next quarter and not to 1:55.
    const next =
      by > 0
        ? (Math.floor(now.current / STEP) + 1) * STEP
        : (Math.ceil(now.current / STEP) - 1) * STEP;
    if (next < min || next > MAX_REST_S) return Haptic.reject();
    Haptic.tick();
    onChange(next);
    announce(next === 0 ? "off" : spokenTime(next));
  };
  return (
    <View>
      <View style={styles.numbers}>
        <Round icon="remove" label="15 seconds less" onPress={() => step(-1)} />
        <Pressable
          haptic="tap"
          onPress={onType}
          accessibilityRole="button"
          accessibilityLabel={`Rest, ${shown === 0 ? "off" : spokenTime(shown)}`}
          accessibilityHint="Types another time"
          accessibilityLiveRegion="polite"
          style={styles.number}
        >
          <Text
            role="timer"
            numberOfLines={1}
            adjustsFontSizeToFit
            style={shown === 0 && styles.off}
          >
            {shown === 0 ? "Off" : timeLabel(shown)}
          </Text>
        </Pressable>
        <Round icon="add" label="15 seconds more" onPress={() => step(1)} />
      </View>
      <Ruler
        seconds={shown}
        min={min}
        onPass={setPassing}
        onPick={(s) => {
          setPassing(null);
          if (s !== null && s !== now.current) onChange(s);
        }}
      />
    </View>
  );
}

function Round(props: {
  icon: "add" | "remove";
  label: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      style={styles.round}
    >
      <Icon name={props.icon} />
    </Pressable>
  );
}

/** Minus and plus do the same for a screen reader, so it skips this. */
function Ruler({
  seconds,
  min,
  onPass,
  onPick,
}: {
  seconds: number;
  min: number;
  /** Each time a drag goes past. */
  onPass: (seconds: number) => void;
  /** The one it stops on. Null when it passed none, or something cut it off. */
  onPick: (seconds: number | null) => void;
}) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const shown = Math.min(seconds, RULER_END);
  const [x] = useState(() => new Animated.Value((-shown / STEP) * TICK));
  const latest = useRef({ seconds: shown, onPass, onPick, still });
  latest.current = { seconds: shown, onPass, onPick, still };
  const drag = useRef<{
    from: number;
    last: number;
    passed: boolean;
    at: number;
  } | null>(null);

  const settle = (to: number) => {
    const toValue = (-to / STEP) * TICK;
    if (latest.current.still) return x.setValue(toValue);
    Animated.spring(x, {
      toValue,
      stiffness: 260,
      damping: 28,
      mass: 1,
      useNativeDriver: false,
    }).start();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new time moves it, and not while a finger does.
  useEffect(() => {
    if (!drag.current) settle(shown);
  }, [shown]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `settle` reads refs.
  const config = useMemo(() => {
    const at = (raw: number) =>
      Math.max(min, Math.min(RULER_END, Math.round(raw / STEP) * STEP));
    const go = (raw: number) => {
      const next = at(raw);
      if (!drag.current || next === drag.current.last) return;
      drag.current.last = next;
      drag.current.passed = true;
      Haptic.tick();
      latest.current.onPass(next);
    };
    return {
      testID: "rest-drag",
      maxPointers: 1,
      // Whichever way it goes first. A scroll that starts here, even a slanted one, stays a scroll.
      activeOffsetX: [-6, 6] as [number, number],
      failOffsetY: [-6, 6] as [number, number],
      onActivate: () => {
        x.stopAnimation();
        const from = latest.current.seconds;
        // From 1:40 it's at 1:45 already, and past the ruler's end it's at the end. Neither is a pick yet.
        drag.current = { from, last: at(from), passed: false, at: Date.now() };
      },
      onUpdate: (e: { translationX: number }) => {
        if (!drag.current) return;
        drag.current.at = Date.now();
        const raw = drag.current.from - (e.translationX / TICK) * STEP;
        const held = Math.max(min - 5, Math.min(RULER_END + 5, raw));
        x.setValue((-held / STEP) * TICK);
        go(raw);
      },
      onDeactivate: (e: {
        canceled: boolean;
        translationX: number;
        velocityX: number;
      }) => {
        if (!drag.current) return;
        // A flick carries on a little. A finger that stopped first gets the time it stopped on.
        const flicked = Date.now() - drag.current.at < 60;
        const thrown = e.translationX + (flicked ? e.velocityX * 0.12 : 0);
        if (!e.canceled) go(drag.current.from - (thrown / TICK) * STEP);
        const { from, last, passed } = drag.current;
        const picks = passed && !e.canceled;
        drag.current = null;
        settle(picks ? last : from);
        latest.current.onPick(picks ? last : null);
      },
    };
  }, [x, min]);
  const pan = usePanGesture(config);
  const [width, setWidth] = useState(0);
  const half = Math.max(EDGE + FADE + 1, width / 2);
  const fade = (at: number) =>
    x.interpolate({
      inputRange: [
        EDGE - half,
        EDGE + FADE - half,
        half - EDGE - FADE,
        half - EDGE,
      ].map((place) => place - at),
      outputRange: [0, 1, 1, 0],
      extrapolate: "clamp",
    });

  const ticks = Array.from(
    { length: RULER_END / STEP + 1 },
    (_, i) => i * STEP,
  );
  return (
    <GestureDetector gesture={pan}>
      <View
        testID="rest-ruler"
        style={styles.ruler}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <Animated.View
          style={[styles.ticks, { transform: [{ translateX: x }] }]}
        >
          {ticks.map((t) => {
            const whole = t % 60 === 0;
            const at = (t / STEP) * TICK;
            return (
              <Animated.View
                key={t}
                style={[styles.tick, { left: at, opacity: fade(at) }]}
              >
                <View style={[styles.mark, whole && styles.markWhole]} />
                {whole && (
                  <Text
                    role="minimum"
                    maxFontSizeMultiplier={1.3}
                    style={styles.tickText}
                    numberOfLines={1}
                  >
                    {t === 0 ? (min > 0 ? "0" : "Off") : `${t / 60} min`}
                  </Text>
                )}
              </Animated.View>
            );
          })}
        </Animated.View>
        <View style={styles.needle} />
      </View>
    </GestureDetector>
  );
}

const useStyles = themedStyles((c) => ({
  numbers: { flexDirection: "row", alignItems: "center", gap: 8 },
  number: { flex: 1, minWidth: 0, alignItems: "center" },
  off: { color: c.faint },
  round: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  ruler: {
    height: 56,
    overflow: "hidden",
    // Right to left would swap `left` but not the drag's `translateX`. The web refuses this style.
    ...(Platform.OS !== "web" && { direction: "ltr" }),
  },
  ticks: { position: "absolute", top: 8, left: "50%" },
  tick: {
    position: "absolute",
    width: 64,
    marginLeft: -32,
    alignItems: "center",
  },
  mark: { width: 2, height: 12, borderRadius: 1, backgroundColor: c.faint },
  markWhole: { height: 20, backgroundColor: c.muted },
  tickText: { marginTop: 2 },
  needle: {
    position: "absolute",
    top: 0,
    left: "50%",
    width: 4,
    height: 32,
    marginLeft: -2,
    borderRadius: 2,
    backgroundColor: c.accent,
  },
}));
