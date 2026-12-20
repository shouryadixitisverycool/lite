import {
  type RestPhase,
  type RestTimer,
  restState,
  startRest,
} from "@lite/core";
import { useEffect, useReducer, useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";
import { type Colors, Text, themedStyles, useColors } from "@/ui/theme";

// The bar turns solid ink when rest ends (UI v1 spec, call 1); haptics mark each phase.
const PHASE_COLORS: Record<RestPhase, keyof Colors> = {
  resting: "surface",
  ready: "primary",
  over: "primary",
};

const PHASE_NAMES: Record<RestPhase, string> = {
  resting: "Resting",
  ready: "Ready",
  over: "Rest over",
};

const PRESETS = [60, 120, 180];

/**
 * The rest bar under the workout list (docs/UI.md, "Rest timer"). With no timer it shows only the
 * presets, so a rest is always one tap away.
 */
export function RestBar(props: {
  timer: RestTimer | null;
  onChange(timer: RestTimer | null): void;
}) {
  const styles = useStyles();
  const { timer, onChange } = props;
  const state = useRestTick(timer);
  const c = useColors();
  // The bar sits at the screen's bottom edge, so keep the chips above the home indicator or gesture bar.
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.bar,
        { paddingBottom: 12 + bottom },
        state && { backgroundColor: c[PHASE_COLORS[state.phase]] },
      ]}
    >
      {timer && state && (
        <View style={styles.row}>
          <Chip
            label="−15"
            accessibilityLabel="15 seconds less"
            onPress={() => onChange(shift(timer, -15))}
          />
          <Text
            style={[
              styles.time,
              state.phase !== "resting" && { color: c.onPrimary },
            ]}
            accessibilityLabel={`${PHASE_NAMES[state.phase]} ${state.label}`}
          >
            {state.label}
          </Text>
          <Chip
            label="+15"
            accessibilityLabel="15 seconds more"
            onPress={() => onChange(shift(timer, 15))}
          />
          <Chip
            label="Skip"
            accessibilityLabel="Skip rest"
            onPress={() => onChange(null)}
          />
        </View>
      )}
      <View style={styles.row}>
        {PRESETS.map((s) => (
          <Chip
            key={s}
            label={`${s / 60}:00`}
            accessibilityLabel={`Rest ${s / 60} minute${s > 60 ? "s" : ""}`}
            onPress={() => onChange(startRest(Date.now(), s))}
          />
        ))}
      </View>
    </View>
  );
}

const shift = (timer: RestTimer, s: number): RestTimer => ({
  ...timer,
  endsAt: timer.endsAt + s * 1000,
});

/**
 * Re-renders every 250 ms while a timer runs, plays one haptic per phase change of the same
 * timer, and keeps the lock-screen notification on the current phase. A new or adjusted timer
 * only reposts the notification.
 */
function useRestTick(timer: RestTimer | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timer]);
  const state = timer ? restState(timer, Date.now()) : null;
  const phase = state?.phase;

  const shown = useRef<{ timer: RestTimer; phase: RestPhase } | null>(null);
  useEffect(() => {
    if (!timer || !phase) {
      if (shown.current) hideRestNotification();
      shown.current = null;
      return;
    }
    const prev = shown.current;
    if (prev?.timer === timer && prev.phase === phase) return;
    if (prev?.timer === timer) Haptic.phase();
    shown.current = { timer, phase };
    showRestNotification(timer, phase);
  }, [timer, phase]);
  // The timer lives in memory, so a notification still up at mount was left by a killed app.
  useEffect(() => {
    hideRestNotification();
    return hideRestNotification;
  }, []);
  return state;
}

function Chip(props: {
  label: string;
  accessibilityLabel: string;
  onPress(): void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      style={styles.chip}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
    >
      <Text style={styles.chipText}>{props.label}</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  bar: {
    padding: 12,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: c.muted,
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  time: {
    fontSize: 28,
    fontVariant: ["tabular-nums"],
    minWidth: 96,
    textAlign: "center",
  },
  chip: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 16,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  chipText: { fontSize: 16 },
}));
