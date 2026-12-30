import {
  type RestDirection,
  type RestTimer,
  restState,
  type SideName,
  startRest,
} from "@lite/core";
import { useEffect, useReducer, useState } from "react";
import { View } from "react-native";
import { BottomSheet } from "@/ui/bottom-sheet";
import { Button } from "@/ui/button";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The labels beside the time don't grow with the system font, or they'd cut the time off. */
const BESIDE_TIME = 1;
/** "1:00" has to fit on one line in a third of the closed deck, on a phone 320 wide. */
const PRESET_TEXT = 1.7;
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
  /** You tapped the time, to pick another rest. */
  onPresets(): void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { timer, side, other, direction, onChange } = props;
  const up = direction === "up";
  const state = useRestTick(timer, direction);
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
      <View style={[styles.row, large && styles.presetsLarge]}>
        {PRESETS.map((s) => (
          <View key={s} style={styles.grow}>
            <Button
              label={`${s / 60}:00`}
              compact={large}
              maxFontSizeMultiplier={PRESET_TEXT}
              accessibilityLabel={presetLabel(s)}
              haptic="tick"
              onPress={() => onChange(pickedRest(timer, s))}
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
        <Text style={[!large && styles.grow, styles.invertedText]}>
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
        {large ? <View style={styles.over}>{label}</View> : label}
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
      onPress={props.onPresets}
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
    </View>
  );
}

/** A preset picked mid-rest moves the end. The set was still logged when it was. */
function pickedRest(timer: RestTimer | null, seconds: number): RestTimer {
  const next = startRest(Date.now(), seconds);
  return timer ? { ...next, startedAt: timer.startedAt } : next;
}

/** The sheet with the presets, for the rest that runs. It's not in the strip, because the open deck and the closed one each have a strip. */
export function RestPresets(props: {
  open: boolean;
  timer: RestTimer | null;
  side: SideName | null;
  onChange(timer: RestTimer): void;
  onClose(): void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { open, timer, side } = props;
  const resting = useRestTick(open ? timer : null, "down")?.phase === "resting";
  const forRest = side ?? "both";
  const [openedFor, setOpenedFor] = useState(forRest);
  if (!open && openedFor !== forRest) setOpenedFor(forRest);
  // The rest is over, or it's now the other side's, which isn't the one you opened this for.
  const visible = open && resting && openedFor === forRest;
  const { onClose } = props;
  useEffect(() => {
    if (open && !visible) onClose();
  }, [open, visible, onClose]);
  return (
    <BottomSheet visible={visible} style={styles.sheet} onClose={onClose}>
      <Text role="heading">Rest</Text>
      <View style={[styles.sheetRow, large && styles.sheetRowLarge]}>
        {PRESETS.map((s) => (
          <View key={s} style={styles.grow}>
            <Button
              label={`${s / 60}:00`}
              compact={large}
              accessibilityLabel={presetLabel(s)}
              haptic="tick"
              onPress={() => {
                onClose();
                props.onChange(pickedRest(timer, s));
              }}
            />
          </View>
        ))}
      </View>
    </BottomSheet>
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
  // At 2x on a narrow phone, "1:00" only just fits in a third of the width.
  presetsLarge: { gap: 4, paddingHorizontal: 12 },
  sheetRowLarge: { gap: 4, marginHorizontal: -4 },
  grow: { flex: 1 },
  // Two times don't fit beside the buttons, so those go under them.
  sides: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  // On the narrowest phones the small time goes under the big one.
  wraps: { flexWrap: "wrap" },
  times: { flexDirection: "row", alignItems: "center", gap: 8 },
  // Large text puts the words under the time when both don't fit beside the button.
  over: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
  },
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
  sheet: { gap: 16 },
  sheetRow: { flexDirection: "row", gap: 8 },
}));
