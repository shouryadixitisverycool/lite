// The rest time as one big number: press minus and plus, drag the ruler under it, or tap the number to type.
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { MAX_REST_S } from "@/workout/rest-settings";
import { RestSheet } from "@/workout/rest-sheet";
import { spokenTime, timeLabel } from "@/workout/stopwatch";

const STEP = 15;
const TICK = 18;
/** Half a label at its largest. A tick this close to the ruler's edge is gone, so no label is ever cut. */
const EDGE = 28;
const FADE = 20;
/** The ruler ends here. Longer rests are typed, or stepped with plus. */
const RULER_END = 300;

export const restText = (seconds: number) =>
  seconds === 0 ? "Off" : timeLabel(seconds);

/** Opens the pad in place of the sheet it's called from, because one modal shows at a time. */
export function RestPad(props: {
  title: string;
  seconds: number;
  onDone: (seconds: number) => void;
  onClose: () => void;
}) {
  return <RestSheet {...props} seconds={props.seconds || 90} />;
}

export function RestDial({
  seconds,
  onChange,
  onType,
  min = 0,
  small = false,
  compact = false,
}: {
  seconds: number;
  onChange: (seconds: number) => void;
  /** Tapping the number. */
  onType: () => void;
  /** 15 where there's no Off on the dial. */
  min?: number;
  small?: boolean;
  /** Small, with smaller buttons and less space between the rows. */
  compact?: boolean;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const step = (by: number) => {
    // From 1:40, one step goes to the next quarter and not to 1:55.
    const next =
      by > 0
        ? (Math.floor(seconds / STEP) + 1) * STEP
        : (Math.ceil(seconds / STEP) - 1) * STEP;
    if (next < min || next > MAX_REST_S) return Haptic.reject();
    Haptic.tick();
    onChange(next);
  };
  const role = small || compact || width < 360 ? "timer" : "readout";
  return (
    <View style={[styles.dial, compact && styles.dialCompact]}>
      <View style={styles.numbers}>
        <Round
          icon="remove"
          label="15 seconds less"
          compact={compact}
          onPress={() => step(-1)}
        />
        <Pressable
          haptic="tap"
          onPress={onType}
          accessibilityRole="button"
          accessibilityLabel={`Rest, ${seconds === 0 ? "off" : spokenTime(seconds)}`}
          accessibilityHint="Types another time"
          style={styles.number}
        >
          <Text
            role={role}
            numberOfLines={1}
            adjustsFontSizeToFit
            style={seconds === 0 && styles.off}
          >
            {restText(seconds)}
          </Text>
        </Pressable>
        <Round
          icon="add"
          label="15 seconds more"
          compact={compact}
          onPress={() => step(1)}
        />
      </View>
      <Ruler seconds={seconds} min={min} onChange={onChange} />
    </View>
  );
}

function Round(props: {
  icon: "add" | "remove";
  label: string;
  compact: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      style={[styles.round, props.compact && styles.roundCompact]}
    >
      <Icon name={props.icon} />
    </Pressable>
  );
}

/** Minus and plus do the same for a screen reader, so it skips this. */
function Ruler({
  seconds,
  min,
  onChange,
}: {
  seconds: number;
  min: number;
  onChange: (seconds: number) => void;
}) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const shown = Math.min(seconds, RULER_END);
  const [x] = useState(() => new Animated.Value((-shown / STEP) * TICK));
  const latest = useRef({ seconds: shown, onChange, min, still });
  latest.current = { seconds: shown, onChange, min, still };
  const drag = useRef<{ from: number; last: number; at: number } | null>(null);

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
      Math.max(
        latest.current.min,
        Math.min(RULER_END, Math.round(raw / STEP) * STEP),
      );
    const go = (raw: number) => {
      const next = at(raw);
      if (!drag.current || next === drag.current.last) return;
      drag.current.last = next;
      Haptic.tick();
      latest.current.onChange(next);
    };
    return {
      maxPointers: 1,
      activeOffsetX: [-4, 4] as [number, number],
      failOffsetY: [-14, 14] as [number, number],
      onActivate: () => {
        x.stopAnimation();
        const from = latest.current.seconds;
        drag.current = { from, last: from, at: Date.now() };
      },
      onUpdate: (e: { translationX: number }) => {
        if (!drag.current) return;
        drag.current.at = Date.now();
        const raw = drag.current.from - (e.translationX / TICK) * STEP;
        const held = Math.max(
          latest.current.min - 5,
          Math.min(RULER_END + 5, raw),
        );
        x.setValue((-held / STEP) * TICK);
        go(raw);
      },
      onDeactivate: (e: { translationX: number; velocityX: number }) => {
        if (!drag.current) return;
        // A flick carries on a little. A finger that stopped first gets the time it stopped on.
        const flicked = Date.now() - drag.current.at < 60;
        const thrown = e.translationX + (flicked ? e.velocityX * 0.12 : 0);
        go(drag.current.from - (thrown / TICK) * STEP);
        const { last } = drag.current;
        drag.current = null;
        settle(last);
      },
    };
  }, [x]);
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

/** Says whose time it is, and goes back to the default once the exercise has its own. */
export function DefaultLine({
  own,
  defaultSeconds,
  onDefault,
}: {
  own: boolean;
  defaultSeconds: number;
  onDefault: () => void;
}) {
  const styles = useStyles();
  if (!own)
    return (
      <View style={styles.defaultLine}>
        <Text role="small">Your default rest</Text>
      </View>
    );
  return (
    <Pressable
      haptic="tick"
      onPress={onDefault}
      accessibilityRole="button"
      style={styles.defaultLine}
    >
      <Text style={styles.link}>
        Back to default, {timeLabel(defaultSeconds)}
      </Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  dial: { gap: 4 },
  dialCompact: { gap: 0 },
  numbers: { flexDirection: "row", alignItems: "center", gap: 8 },
  number: { flex: 1, minWidth: 0, alignItems: "center" },
  off: { color: c.faint },
  round: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  roundCompact: { width: 48, height: 48 },
  ruler: { height: 56, overflow: "hidden" },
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
  defaultLine: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  link: { fontSize: 14, fontWeight: "600", textAlign: "center" },
}));
