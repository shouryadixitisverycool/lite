import {
  type RestPhase,
  type RestTimer,
  restState,
  startRest,
} from "@lite/core";
import { useEffect, useReducer, useRef, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";
import { Text, themedStyles } from "@/ui/theme";

const PRESETS = [60, 120, 180];

const presetLabel = (s: number) => `Rest ${s / 60} minute${s > 60 ? "s" : ""}`;

/**
 * The rest strip at the bottom of the deck (docs/UI.md, "Rest timer"). With no
 * timer it shows the presets, so a rest is always one tap away. While resting
 * it shows the time left, −15, +15 and Skip; tapping the time offers the
 * presets. Ready and over turn the strip solid ink (UI v1 spec, call 1).
 *
 * −15 and +15 move only this timer's end. The exercise's rest stays as it was,
 * so the next logged set rests for the usual time again.
 */
export function RestBar(props: {
  timer: RestTimer | null;
  onChange(timer: RestTimer | null): void;
}) {
  const styles = useStyles();
  const { timer, onChange } = props;
  const state = useRestTick(timer);
  const [presetsOpen, setPresetsOpen] = useState(false);
  // Ready unmounts the sheet, so close it too or the next rest would reopen it.
  const phase = state?.phase;
  useEffect(() => {
    if (phase !== "resting") setPresetsOpen(false);
  }, [phase]);
  const pickPreset = (s: number) => {
    setPresetsOpen(false);
    onChange(startRest(Date.now(), s));
  };

  if (!timer || !state)
    return (
      <View style={styles.row}>
        {PRESETS.map((s) => (
          <View key={s} style={styles.grow}>
            <Button
              label={`${s / 60}:00`}
              accessibilityLabel={presetLabel(s)}
              onPress={() => pickPreset(s)}
            />
          </View>
        ))}
      </View>
    );

  if (state.phase !== "resting") {
    const ready = state.phase === "ready";
    return (
      <View style={[styles.row, styles.inverted]}>
        <Text
          role="timer"
          style={styles.invertedText}
          accessibilityLabel={ready ? "Ready" : `Rest over ${state.label}`}
        >
          {ready ? "0:00" : state.label}
        </Text>
        <Text style={[styles.grow, styles.invertedText]}>
          {ready ? "Ready" : "Rest over"}
        </Text>
        <Pressable
          style={({ pressed }) => [styles.skip, pressed && styles.pressed]}
          onPress={() => onChange(null)}
          accessibilityRole="button"
          accessibilityLabel="Skip rest"
        >
          <Text style={styles.skipText}>Skip</Text>
        </Pressable>
      </View>
    );
  }

  const left = Math.max(0, timer.endsAt - Date.now());
  const elapsed = Math.min(1, Math.max(0, 1 - left / timer.readyMs));
  return (
    <View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${elapsed * 100}%` }]} />
      </View>
      <View style={styles.row}>
        <Pressable
          style={styles.grow}
          onPress={() => setPresetsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Resting ${state.label}`}
          accessibilityHint="Pick another rest"
        >
          <Text role="timer">{state.label}</Text>
        </Pressable>
        <Button
          label="−15"
          accessibilityLabel="15 seconds less"
          onPress={() => onChange(shiftRest(timer, -15))}
        />
        <Button
          label="+15"
          accessibilityLabel="15 seconds more"
          onPress={() => onChange(shiftRest(timer, 15))}
        />
        <Button
          label="Skip"
          accessibilityLabel="Skip rest"
          onPress={() => onChange(null)}
        />
      </View>
      <Modal
        visible={presetsOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setPresetsOpen(false)}
      >
        <Pressable
          style={styles.backdrop}
          onPress={() => setPresetsOpen(false)}
          accessibilityLabel="Close"
        >
          <View style={styles.sheet}>
            <Text role="heading">Rest</Text>
            <View style={styles.sheetRow}>
              {PRESETS.map((s) => (
                <View key={s} style={styles.grow}>
                  <Button
                    label={`${s / 60}:00`}
                    accessibilityLabel={presetLabel(s)}
                    onPress={() => pickPreset(s)}
                  />
                </View>
              ))}
            </View>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

/** Moves only this timer's end. The ready window keeps its length. */
export const shiftRest = (timer: RestTimer, s: number): RestTimer => ({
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

const useStyles = themedStyles((c, dark) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  grow: { flex: 1 },
  track: { height: 6, backgroundColor: c.line },
  fill: { height: 6, backgroundColor: c.primary },
  inverted: { backgroundColor: c.primary, paddingTop: 18 },
  invertedText: { color: c.onPrimary },
  // Skip on the ink strip: light outlines in `bg`, dark fills light grey (mockup).
  skip: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    ...(dark
      ? { backgroundColor: "#D4D4D4" }
      : { borderWidth: 1.5, borderColor: c.onPrimary }),
  },
  skipText: {
    fontSize: 16,
    fontWeight: "600",
    color: dark ? "#000000" : c.onPrimary,
  },
  pressed: { opacity: 0.7 },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.3)",
  },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
    paddingBottom: 32,
    gap: 16,
  },
  sheetRow: { flexDirection: "row", gap: 8 },
}));
