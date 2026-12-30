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
import { Icon, type IconName } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The words beside the time grow this far with the system font, or they'd cut the time off. */
const BESIDE_TIME = 1.3;
/** "1:00" has to fit on one line in a third of the closed deck, on a phone 320 wide. */
const PRESET_TEXT = 1.7;
const PRESETS = [60, 120, 180];
/** The progress line, which also divides the strip from what's above it. */
const TRACK = 6;
/** A button's touch area reaches this far past its box on each side. */
const BUTTON_PAD = 6;

const presetLabel = (s: number) => `Rest ${s / 60} minute${s > 60 ? "s" : ""}`;

/**
 * The rest strip at the bottom of the deck (docs/UI.md, "Rest timer"). With no
 * timer it shows the presets, so a rest is always one tap away. While resting
 * it shows the time, and a minus, a plus and a skip icon: 15 seconds less, 15
 * more, or no more rest. Tapping the time offers the presets.
 * The time is what's left, or with `direction` "up" the time since the set was
 * logged. Ready and over turn the strip solid accent. Once over, "Done" takes skip's place.
 *
 * While both sides of a split set rest, the big time is the side you do next. The
 * other one is small, and tapping it swaps them. It can also rest alone, when
 * the side you do next is free.
 *
 * Minus and plus move only this timer's end. The exercise's rest stays as it was,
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
      <View style={[styles.row, styles.presets]}>
        {PRESETS.map((s) => (
          <View key={s} style={styles.grow}>
            <StripButton
              label={`${s / 60}:00`}
              maxText={PRESET_TEXT}
              spoken={presetLabel(s)}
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
          style={[styles.time, styles.invertedText]}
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
        <Text maxFontSizeMultiplier={BESIDE_TIME} style={styles.invertedText}>
          {ready ? "Ready" : "Rest over"}
        </Text>
      </>
    );
    // Once the rest is over there is nothing left to skip.
    const skip = (
      <StripButton
        {...(ready ? { icon: "skip_next" } : { label: "Done" })}
        spoken={ready ? "Skip rest" : "Done resting"}
        onAccent
        onPress={() => onChange(null)}
      />
    );
    return other ? (
      <View style={[styles.sides, styles.inverted]}>
        <View style={[styles.times, styles.wraps]}>
          {label}
          {small(true)}
        </View>
        <View style={styles.buttons}>{skip}</View>
      </View>
    ) : (
      <View style={[styles.row, styles.inverted]}>
        <View style={styles.over}>{label}</View>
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
      // Growing beside another time, it would fill the line and push the buttons off it.
      style={[styles.timeButton, !other && styles.grow]}
      onPress={props.onPresets}
      accessibilityRole="button"
      accessibilityLabel={`${spokenSide}${side ? "resting" : "Resting"} ${up ? "for " : ""}${state.label}`}
      accessibilityHint="Pick another rest"
    >
      <Text
        role="timer"
        numberOfLines={1}
        adjustsFontSizeToFit
        style={styles.time}
      >
        {side && <Text style={styles.letter}>{SIDE_LETTERS[side]} </Text>}
        {state.label}
      </Text>
    </Pressable>
  );
  const buttons = (
    <View style={styles.buttons}>
      <StripButton
        icon="remove"
        spoken="15 seconds less"
        haptic="tick"
        onPress={() => onChange(shiftRest(timer, -15))}
      />
      <StripButton
        icon="add"
        spoken="15 seconds more"
        haptic="tick"
        onPress={() => onChange(shiftRest(timer, 15))}
      />
      <StripButton
        icon="skip_next"
        spoken="Skip rest"
        onPress={() => onChange(null)}
      />
    </View>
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
          {buttons}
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
      style={[styles.button, styles.small]}
    >
      <View style={[styles.box, props.onAccent && styles.boxOnAccent]}>
        <Text style={[styles.label, ink]} maxFontSizeMultiplier={BESIDE_TIME}>
          {SIDE_LETTERS[side]} {resting ? state.label : "Ready"}
        </Text>
      </View>
    </Pressable>
  );
}

/** A button on the strip, a word or an icon. It looks smaller than what a finger can hit. */
function StripButton(props: {
  label?: string;
  icon?: IconName;
  spoken: string;
  /** It's on the solid accent strip. */
  onAccent?: boolean;
  haptic?: "tick" | "tap";
  /** How far the label grows with the system font. */
  maxText?: number;
  onPress(): void;
}) {
  const styles = useStyles();
  const { onAccent, maxText = BESIDE_TIME } = props;
  return (
    <Pressable
      haptic={props.haptic ?? "tap"}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.spoken}
      style={styles.button}
    >
      <View style={[styles.box, onAccent && styles.boxOnAccent]}>
        {props.icon ? (
          <Icon name={props.icon} color={onAccent ? "onAccent" : "text"} />
        ) : (
          <Text
            style={[styles.label, onAccent && styles.invertedText]}
            maxFontSizeMultiplier={maxText}
          >
            {props.label}
          </Text>
        )}
      </View>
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
    paddingLeft: 16,
    paddingRight: 16 - BUTTON_PAD,
  },
  // Also at 2x on a narrow phone, "1:00" fits in a third of this.
  presets: { gap: 0, paddingLeft: 16 - BUTTON_PAD },
  sheetRowLarge: { gap: 4, marginHorizontal: -4 },
  grow: { flex: 1 },
  // On a narrow phone two times don't fit beside the buttons, so those go under them.
  sides: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    paddingLeft: 16,
    paddingRight: 16 - BUTTON_PAD,
  },
  // On the narrowest phones the small time goes under the big one.
  wraps: { flexWrap: "wrap" },
  // `maxWidth` and not `flexShrink`: Yoga starts a lone child that grows and shrinks at width 0,
  // so the buttons would never wrap and would cover the times.
  times: {
    flexGrow: 1,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  buttons: { marginLeft: "auto", flexDirection: "row" },
  // Large text puts the words under the time when both don't fit beside the button.
  over: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignContent: "center",
    columnGap: 8,
  },
  // Well under the 44 of the set's own numbers above it.
  time: { fontSize: 28, lineHeight: 34 },
  timeButton: {
    flexShrink: 1,
    minHeight: 48,
    minWidth: 48,
    justifyContent: "center",
  },
  letter: { fontSize: 16, fontWeight: "600" },
  button: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: BUTTON_PAD,
    justifyContent: "center",
  },
  small: { marginLeft: "auto" },
  box: {
    minHeight: 36,
    minWidth: 36,
    paddingHorizontal: 6,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  boxOnAccent: {
    backgroundColor: "transparent",
    borderWidth: 1.5,
    borderColor: c.onAccent,
  },
  label: { fontSize: 14, fontWeight: "600" },
  track: { height: TRACK, backgroundColor: c.line },
  fill: { height: TRACK, backgroundColor: c.accent },
  // As tall as with the track, so nothing moves when the rest is over.
  inverted: { backgroundColor: c.accent, paddingTop: TRACK },
  invertedText: { color: c.onAccent },
  sheet: { gap: 16 },
  sheetRow: { flexDirection: "row", gap: 8 },
}));
