import {
  type RestDirection,
  type RestTimer,
  restState,
  startRest,
} from "@lite/core";
import { useEffect, useReducer, useState } from "react";
import { Modal, Pressable as NativePressable, View } from "react-native";
import { Button } from "@/ui/button";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The labels beside the time don't grow with the system font, or they'd cut the time off. */
const BESIDE_TIME = 1;
const PRESETS = [60, 120, 180];

const presetLabel = (s: number) => `Rest ${s / 60} minute${s > 60 ? "s" : ""}`;

/**
 * The rest strip at the bottom of the deck (docs/UI.md, "Rest timer"). With no
 * timer it shows the presets, so a rest is always one tap away. While resting
 * it shows the time, −15, +15 and Skip; tapping the time offers the presets.
 * The time is what's left, or with `direction` "up" the time since the set was
 * logged. Ready and over turn the strip solid accent.
 *
 * −15 and +15 move only this timer's end. The exercise's rest stays as it was,
 * so the next logged set rests for the usual time again.
 */
export function RestBar(props: {
  timer: RestTimer | null;
  direction: RestDirection;
  onChange(timer: RestTimer | null): void;
}) {
  const styles = useStyles();
  const { timer, direction, onChange } = props;
  const up = direction === "up";
  const state = useRestTick(timer, direction);
  const [presetsOpen, setPresetsOpen] = useState(false);
  // Ready unmounts the sheet, so close it too or the next rest would reopen it.
  const phase = state?.phase;
  useEffect(() => {
    if (phase !== "resting") setPresetsOpen(false);
  }, [phase]);
  const pickPreset = (s: number) => {
    setPresetsOpen(false);
    const next = startRest(Date.now(), s);
    // A preset picked mid-rest moves the end. The set was still logged when it was.
    onChange(timer ? { ...next, startedAt: timer.startedAt } : next);
  };

  if (!timer || !state)
    return (
      <View style={styles.row}>
        {PRESETS.map((s) => (
          <View key={s} style={styles.grow}>
            <Button
              label={`${s / 60}:00`}
              accessibilityLabel={presetLabel(s)}
              haptic="tick"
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
          accessibilityLabel={
            up
              ? `${ready ? "Ready" : "Rest over"}, rested for ${state.label}`
              : ready
                ? "Ready"
                : `Rest over ${state.label}`
          }
        >
          {ready && !up ? "0:00" : state.label}
        </Text>
        <Text style={[styles.grow, styles.invertedText]}>
          {ready ? "Ready" : "Rest over"}
        </Text>
        <Pressable
          haptic="tap"
          style={styles.skip}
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
          haptic="tap"
          feedback="dim"
          style={styles.grow}
          onPress={() => setPresetsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Resting ${up ? "for " : ""}${state.label}`}
          accessibilityHint="Pick another rest"
        >
          <Text role="timer" numberOfLines={1} adjustsFontSizeToFit>
            {state.label}
          </Text>
        </Pressable>
        <Button
          label="−15"
          maxFontSizeMultiplier={BESIDE_TIME}
          accessibilityLabel="15 seconds less"
          haptic="tick"
          onPress={() => onChange(shiftRest(timer, -15))}
        />
        <Button
          label="+15"
          maxFontSizeMultiplier={BESIDE_TIME}
          accessibilityLabel="15 seconds more"
          haptic="tick"
          onPress={() => onChange(shiftRest(timer, 15))}
        />
        <Button
          label="Skip"
          maxFontSizeMultiplier={BESIDE_TIME}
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
        <NativePressable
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
                    haptic="tick"
                    onPress={() => pickPreset(s)}
                  />
                </View>
              ))}
            </View>
          </View>
        </NativePressable>
      </Modal>
    </View>
  );
}

/** Moves only this timer's end. The ready window keeps its length. */
export const shiftRest = (timer: RestTimer, s: number): RestTimer => ({
  ...timer,
  endsAt: timer.endsAt + s * 1000,
});

/** Re-renders every 250 ms while a timer runs. Haptics and the lock-screen notification live in ActiveWorkoutProvider, so they keep going off this screen. */
function useRestTick(timer: RestTimer | null, direction: RestDirection) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timer]);
  return timer ? restState(timer, Date.now(), direction) : null;
}

const useStyles = themedStyles((c) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  grow: { flex: 1 },
  track: { height: 6, backgroundColor: c.line },
  fill: { height: 6, backgroundColor: c.accent },
  inverted: { backgroundColor: c.accent, paddingTop: 18 },
  invertedText: { color: c.onAccent },
  skip: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: c.onAccent,
  },
  skipText: {
    fontSize: 16,
    fontWeight: "600",
    color: c.onAccent,
  },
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
