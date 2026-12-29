import {
  type RestDirection,
  type RestTimer,
  restState,
  type SideName,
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
 * logged. Ready and over turn the strip solid accent. Once over, Skip says Done.
 *
 * While both sides of a split set rest, the big time is the side you do next. The
 * other one is small, and tapping it swaps them. It can also rest alone, when
 * the side you do next is free.
 *
 * −15 and +15 move only this timer's end. The exercise's rest stays as it was,
 * so the next logged set rests for the usual time again.
 */
export function RestBar(props: {
  timer: RestTimer | null;
  /** The side that rests in `timer`. Null for an even set. */
  side: SideName | null;
  /** The side you don't do next, while it rests. */
  other: { side: SideName; timer: RestTimer } | null;
  direction: RestDirection;
  onChange(timer: RestTimer | null): void;
  /** You tapped the other side's time. */
  onSwap(): void;
}) {
  const styles = useStyles();
  const { timer, side, other, direction, onChange } = props;
  const up = direction === "up";
  const state = useRestTick(timer, direction);
  const [presetsOpen, setPresetsOpen] = useState(false);
  // Ready unmounts the sheet, so close it too or the next rest would reopen it. The other side's
  // rest isn't the one it was opened for.
  const phase = state?.phase;
  const forRest = phase === "resting" ? (side ?? "both") : null;
  const [openedFor, setOpenedFor] = useState(forRest);
  if (openedFor !== forRest) {
    setOpenedFor(forRest);
    setPresetsOpen(false);
  }
  const pickPreset = (s: number) => {
    setPresetsOpen(false);
    const next = startRest(Date.now(), s);
    // A preset picked mid-rest moves the end. The set was still logged when it was.
    onChange(timer ? { ...next, startedAt: timer.startedAt } : next);
  };

  const small = (onAccent: boolean) =>
    other && (
      <SmallRest
        side={other.side}
        timer={other.timer}
        direction={direction}
        onAccent={onAccent}
        onPress={props.onSwap}
      />
    );
  const spokenSide = side ? `${SIDE_NAMES[side]}, ` : "";

  if (!timer || !state)
    return other ? (
      <View style={styles.row}>{small(false)}</View>
    ) : (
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
    const label = (
      <>
        <Text
          role="timer"
          numberOfLines={1}
          style={styles.invertedText}
          accessibilityLabel={
            spokenSide +
            (up
              ? `${ready ? "Ready" : "Rest over"}, rested for ${state.label}`
              : ready
                ? "Ready"
                : `Rest over ${state.label}`)
          }
        >
          {side && (
            <Text style={[styles.letter, styles.invertedText]}>
              {SIDE_LETTERS[side]}{" "}
            </Text>
          )}
          {ready && !up ? "0:00" : state.label}
        </Text>
        <Text style={[styles.grow, styles.invertedText]}>
          {ready ? "Ready" : "Rest over"}
        </Text>
      </>
    );
    // Once the rest is over there is nothing left to skip.
    const skip = (
      <Pressable
        haptic="tap"
        style={styles.skip}
        onPress={() => onChange(null)}
        accessibilityRole="button"
        accessibilityLabel={ready ? "Skip rest" : "Done resting"}
      >
        <Text style={styles.skipText}>{ready ? "Skip" : "Done"}</Text>
      </Pressable>
    );
    return other ? (
      <View style={[styles.sides, styles.inverted]}>
        <View style={[styles.times, styles.wraps]}>
          {label}
          {small(true)}
        </View>
        {skip}
      </View>
    ) : (
      <View style={[styles.row, styles.inverted]}>
        {label}
        {skip}
      </View>
    );
  }

  const left = Math.max(0, timer.endsAt - Date.now());
  const elapsed = Math.min(1, Math.max(0, 1 - left / timer.readyMs));
  const time = (
    <Pressable
      haptic="tap"
      feedback="dim"
      style={styles.grow}
      onPress={() => setPresetsOpen(true)}
      accessibilityRole="button"
      accessibilityLabel={`${spokenSide}${side ? "resting" : "Resting"} ${up ? "for " : ""}${state.label}`}
      accessibilityHint="Pick another rest"
    >
      <Text role="timer" numberOfLines={1} adjustsFontSizeToFit>
        {side && <Text style={styles.letter}>{SIDE_LETTERS[side]} </Text>}
        {state.label}
      </Text>
    </Pressable>
  );
  const buttons = (
    <>
      <View style={other && styles.grow}>
        <Button
          label="−15"
          compact={!other}
          maxFontSizeMultiplier={BESIDE_TIME}
          accessibilityLabel="15 seconds less"
          haptic="tick"
          onPress={() => onChange(shiftRest(timer, -15))}
        />
      </View>
      <View style={other && styles.grow}>
        <Button
          label="+15"
          compact={!other}
          maxFontSizeMultiplier={BESIDE_TIME}
          accessibilityLabel="15 seconds more"
          haptic="tick"
          onPress={() => onChange(shiftRest(timer, 15))}
        />
      </View>
      <View style={other && styles.grow}>
        <Button
          label="Skip"
          compact={!other}
          maxFontSizeMultiplier={BESIDE_TIME}
          accessibilityLabel="Skip rest"
          onPress={() => onChange(null)}
        />
      </View>
    </>
  );
  return (
    <View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${elapsed * 100}%` }]} />
      </View>
      {other ? (
        <View style={styles.sides}>
          <View style={styles.times}>
            {time}
            {small(false)}
          </View>
          <View style={styles.times}>{buttons}</View>
        </View>
      ) : (
        <View style={styles.row}>
          {time}
          {buttons}
        </View>
      )}
      <Modal
        visible={presetsOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setPresetsOpen(false)}
      >
        <View style={styles.sheetRoot}>
          <NativePressable
            style={styles.backdrop}
            onPress={() => setPresetsOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Close"
          />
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
        </View>
      </Modal>
    </View>
  );
}

const SIDE_LETTERS: Record<SideName, string> = { left: "L", right: "R" };
export const SIDE_NAMES: Record<SideName, string> = {
  left: "Left",
  right: "Right",
};

/** The rest of the side you don't do next. Tapping it makes that side the next one. */
function SmallRest(props: {
  side: SideName;
  timer: RestTimer;
  direction: RestDirection;
  /** It's on the solid accent strip. */
  onAccent: boolean;
  onPress(): void;
}) {
  const styles = useStyles();
  const { side, direction } = props;
  const state = useRestTick(props.timer, direction);
  if (!state) return null;
  const resting = state.phase === "resting";
  const ink = props.onAccent && styles.invertedText;
  return (
    <Pressable
      haptic="tick"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={`${SIDE_NAMES[side]}, ${resting ? `resting ${direction === "up" ? "for " : ""}${state.label}` : "ready"}`}
      accessibilityHint="Does this side next"
      style={[styles.small, props.onAccent && styles.smallOnAccent]}
    >
      <Text style={[styles.smallText, ink]} maxFontSizeMultiplier={BESIDE_TIME}>
        {SIDE_LETTERS[side]} {resting ? state.label : "Ready"}
      </Text>
    </Pressable>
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
  // Two times don't fit beside the buttons, so those go under them.
  sides: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  // On the narrowest phones the small time goes under the big one.
  wraps: { flexWrap: "wrap" },
  times: { flexDirection: "row", alignItems: "center", gap: 8 },
  letter: { fontSize: 20, fontWeight: "600" },
  small: {
    marginLeft: "auto",
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  smallOnAccent: {
    backgroundColor: "transparent",
    borderWidth: 1.5,
    borderColor: c.onAccent,
  },
  smallText: { fontSize: 16, fontWeight: "600", fontVariant: ["tabular-nums"] },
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
  sheetRoot: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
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
