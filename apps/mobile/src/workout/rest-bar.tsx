import {
  type RestDirection,
  type RestTimer,
  restState,
  type SideName,
  startRest,
} from "@lite/core";
import { type ReactNode, useEffect, useReducer } from "react";
import { Animated, View } from "react-native";
import { Button } from "@/ui/button";
import { Icon, type IconName } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The words beside the time in the full strip don't grow with the system font, or they'd cut the time off. */
const BESIDE_TIME = 1;
/** In the small strip they're smaller, so they have room to grow this far. */
const BESIDE_SMALL_TIME = 1.3;
/** "1:00" has to fit on one line in a third of the closed deck, on a phone 320 wide. */
const PRESET_TEXT = 1.7;
const PRESETS = [60, 120, 180];
/** The progress line, which also divides the strip from what's above it. */
const TRACK = 6;
/** A small button's touch area reaches this far past its box on each side. */
const BUTTON_PAD = 6;

const presetLabel = (s: number) => `Rest ${s / 60} minute${s > 60 ? "s" : ""}`;

/** Takes back the last set. `spoken` names it. */
export interface UndoButton {
  spoken: string;
  onPress(): void;
}

/**
 * The rest strip at the bottom of the deck (docs/UI.md, "Rest timer"), full in
 * the open deck and small in the closed one. With no timer it shows the presets,
 * so a rest is always one tap away. While resting it shows the time, −15, +15 and
 * Skip, which are icons in the small strip. Tapping the time opens the dial (`RestNowSheet`).
 * The time is what's left, or with `direction` "up" the time since the set was
 * logged. Once the rest is over the strip turns solid accent, the time counts up from
 * the end as "+0:12", and the one button left is Done.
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
  /** The closed deck's strip. */
  small?: boolean;
  /** At the left of the small strip, away from the rest's own buttons. The open deck has it above its check. */
  undo?: UndoButton | null;
  /** There's no rest to show or start, so the small strip has only Undo. */
  off?: boolean;
  /** How much you see of what's in the strip, as the deck slides. The strip itself stays. */
  fade?: Animated.AnimatedInterpolation<number> | null;
  onChange(timer: RestTimer | null): void;
  /** You tapped the other side's time. */
  onSwap(): void;
  /** You tapped the time, to pick another rest. */
  onTime(): void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { timer, side, other, direction, onChange, small = false } = props;
  const up = direction === "up";
  const state = useRestTick(timer, direction);
  const second = (onAccent: boolean) =>
    other && (
      <OtherRest
        side={other.side}
        timer={other.timer}
        direction={direction}
        small={small}
        onAccent={onAccent}
        onPress={props.onSwap}
      />
    );
  const undoIcon = (onAccent: boolean) =>
    props.undo && (
      <SmallButton
        icon="undo"
        spoken={props.undo.spoken}
        haptic="none"
        onAccent={onAccent}
        onPress={props.undo.onPress}
      />
    );
  const spokenSide = side ? `${SIDE_NAMES[side]}, ` : "";
  const letter = small ? styles.letterSmall : styles.letter;
  const row = small ? [styles.rowSmall, props.undo && styles.undo] : styles.row;
  const sides = small
    ? [styles.sidesSmall, props.undo && styles.undo]
    : styles.sides;
  const times = small ? styles.timesSmall : styles.times;
  // One tree for every phase, so a rest that ends halfway a slide doesn't start its fade over.
  const strip = (content: ReactNode, inverted: boolean, track?: ReactNode) => (
    <View style={[styles.strip, inverted && styles.inverted]}>
      {track}
      <Animated.View style={props.fade && { opacity: props.fade }}>
        {content}
      </Animated.View>
    </View>
  );

  if (props.off && small)
    return strip(<View style={row}>{undoIcon(false)}</View>, false);

  if (!timer || !state)
    return strip(
      other ? (
        <View style={row}>
          {undoIcon(false)}
          {second(false)}
        </View>
      ) : (
        <View
          style={[
            row,
            small ? styles.presetsSmall : large && styles.presetsLarge,
          ]}
        >
          {undoIcon(false)}
          {PRESETS.map((s) => (
            <View key={s} style={styles.grow}>
              {small ? (
                <SmallButton
                  label={`${s / 60}:00`}
                  maxText={PRESET_TEXT}
                  spoken={presetLabel(s)}
                  haptic="tick"
                  onPress={() => onChange(pickedRest(timer, s))}
                />
              ) : (
                <Button
                  label={`${s / 60}:00`}
                  compact={large}
                  maxFontSizeMultiplier={PRESET_TEXT}
                  accessibilityLabel={presetLabel(s)}
                  haptic="tick"
                  onPress={() => onChange(pickedRest(timer, s))}
                />
              )}
            </View>
          ))}
        </View>
      ),
      false,
    );

  if (state.phase === "over") {
    const label = (
      <>
        <Text
          role="timer"
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[
            styles.shrinks,
            small && styles.timeSmall,
            styles.invertedText,
          ]}
          accessibilityLabel={`${spokenSide}${side ? "rest" : "Rest"} over ${state.label}`}
        >
          {side && (
            <Text style={[letter, styles.invertedText]}>
              {SIDE_LETTERS[side]}{" "}
            </Text>
          )}
          {state.label}
        </Text>
        <Text
          maxFontSizeMultiplier={
            small && !other ? BESIDE_SMALL_TIME : BESIDE_TIME
          }
          style={[
            // Against the button, so a longer time doesn't move it.
            small ? styles.shrinks : styles.toButton,
            styles.invertedText,
          ]}
        >
          Rest over
        </Text>
      </>
    );
    const done = small ? (
      <SmallButton
        icon="check"
        spoken="Done resting"
        onAccent
        onPress={() => onChange(null)}
      />
    ) : (
      <Pressable
        haptic="tap"
        style={styles.done}
        onPress={() => onChange(null)}
        accessibilityRole="button"
        accessibilityLabel="Done resting"
      >
        <Text style={styles.doneText} maxFontSizeMultiplier={BESIDE_TIME}>
          Done
        </Text>
      </Pressable>
    );
    return strip(
      other ? (
        <View style={sides}>
          <View style={times}>
            {undoIcon(true)}
            {label}
            {second(true)}
          </View>
          {small ? <View style={styles.buttonsSmall}>{done}</View> : done}
        </View>
      ) : (
        <View style={row}>
          {undoIcon(true)}
          {small ? <View style={styles.overSmall}>{label}</View> : label}
          {done}
        </View>
      ),
      true,
    );
  }

  const left = Math.max(0, timer.endsAt - Date.now());
  const elapsed = Math.min(1, Math.max(0, 1 - left / timer.readyMs));
  const time = (
    <Pressable
      haptic="tap"
      feedback="dim"
      // Growing beside another time, it would fill the small strip's line and push the buttons off it.
      style={
        small ? [styles.timeButtonSmall, !other && styles.grow] : styles.grow
      }
      onPress={props.onTime}
      accessibilityRole="button"
      accessibilityLabel={`${spokenSide}${side ? "resting" : "Resting"} ${up ? "for " : ""}${state.label}`}
      accessibilityHint="Pick another rest"
    >
      <Text
        role="timer"
        numberOfLines={1}
        adjustsFontSizeToFit
        style={small && styles.timeSmall}
      >
        {side && <Text style={letter}>{SIDE_LETTERS[side]} </Text>}
        {state.label}
      </Text>
    </Pressable>
  );
  const actions = [
    {
      label: "−15",
      icon: "remove",
      spoken: "15 seconds less",
      haptic: "tick",
      onPress: () => onChange(shiftRest(timer, -15)),
    },
    {
      label: "+15",
      icon: "add",
      spoken: "15 seconds more",
      haptic: "tick",
      onPress: () => onChange(shiftRest(timer, 15)),
    },
    {
      label: "Skip",
      icon: "skip_next",
      spoken: "Skip rest",
      haptic: "tap",
      onPress: () => onChange(null),
    },
  ] as const;
  const buttons = small ? (
    <View style={styles.buttonsSmall}>
      {actions.map(({ icon, spoken, haptic, onPress }) => (
        <SmallButton
          key={spoken}
          icon={icon}
          spoken={spoken}
          haptic={haptic}
          onPress={onPress}
        />
      ))}
    </View>
  ) : (
    actions.map(({ label, spoken, haptic, onPress }) => (
      <View key={spoken} style={other && styles.grow}>
        <Button
          label={label}
          compact={!other}
          maxFontSizeMultiplier={BESIDE_TIME}
          accessibilityLabel={spoken}
          haptic={haptic}
          onPress={onPress}
        />
      </View>
    ))
  );
  return strip(
    other ? (
      <View style={sides}>
        <View style={times}>
          {undoIcon(false)}
          {time}
          {second(false)}
        </View>
        {small ? buttons : <View style={styles.times}>{buttons}</View>}
      </View>
    ) : (
      <View style={row}>
        {undoIcon(false)}
        {time}
        {buttons}
      </View>
    ),
    false,
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${elapsed * 100}%` }]} />
    </View>,
  );
}

/** A rest picked mid-rest moves the end. The set was still logged when it was. */
export function pickedRest(
  timer: RestTimer | null,
  seconds: number,
): RestTimer {
  const next = startRest(Date.now(), seconds);
  return timer ? { ...next, startedAt: timer.startedAt } : next;
}

const SIDE_LETTERS: Record<SideName, string> = { left: "L", right: "R" };
export const SIDE_NAMES: Record<SideName, string> = {
  left: "Left",
  right: "Right",
};

/** The rest of the side you don't do next. Tapping it makes that side the next one. */
function OtherRest(props: {
  side: SideName;
  timer: RestTimer;
  direction: RestDirection;
  /** In the closed deck's strip. */
  small: boolean;
  /** It's on the solid accent strip. */
  onAccent: boolean;
  onPress(): void;
}) {
  const styles = useStyles();
  const { side, direction, small, onAccent } = props;
  const state = useRestTick(props.timer, direction);
  if (!state) return null;
  const resting = state.phase === "resting";
  const text = (
    <Text
      style={[
        small ? styles.labelSmall : styles.otherText,
        onAccent && styles.invertedText,
      ]}
      maxFontSizeMultiplier={small ? BESIDE_SMALL_TIME : BESIDE_TIME}
    >
      {SIDE_LETTERS[side]} {state.label}
    </Text>
  );
  return (
    <Pressable
      haptic="tick"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={`${SIDE_NAMES[side]}, ${resting ? `resting ${direction === "up" ? "for " : ""}` : "rest over "}${state.label}`}
      accessibilityHint="Does this side next"
      style={
        small
          ? [styles.buttonSmall, styles.toEnd]
          : [styles.other, styles.toEnd, onAccent && styles.onAccent]
      }
    >
      {small ? (
        <View style={[styles.box, onAccent && styles.onAccent]}>{text}</View>
      ) : (
        text
      )}
    </Pressable>
  );
}

/** A button on the small strip, a word or an icon. It looks smaller than what a finger can hit. */
function SmallButton(props: {
  label?: string;
  icon?: IconName;
  spoken: string;
  /** It's on the solid accent strip. */
  onAccent?: boolean;
  haptic?: "tick" | "tap" | "none";
  /** How far the label grows with the system font. */
  maxText?: number;
  onPress(): void;
}) {
  const styles = useStyles();
  const { onAccent, maxText = BESIDE_SMALL_TIME } = props;
  return (
    <Pressable
      haptic={props.haptic ?? "tap"}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.spoken}
      style={styles.buttonSmall}
    >
      <View style={[styles.box, onAccent && styles.onAccent]}>
        {props.icon ? (
          <Icon name={props.icon} color={onAccent ? "onAccent" : "text"} />
        ) : (
          <Text
            style={[styles.labelSmall, onAccent && styles.invertedText]}
            maxFontSizeMultiplier={maxText}
          >
            {props.label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** Moves only this timer's end. */
export const shiftRest = (timer: RestTimer, s: number): RestTimer => ({
  ...timer,
  endsAt: timer.endsAt + s * 1000,
});

/** Re-renders every 250 ms while a timer runs. Haptics and the lock-screen notification live in ActiveWorkoutProvider, so they keep going off this screen. */
export function useRestTick(timer: RestTimer | null, direction: RestDirection) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timer]);
  return timer ? restState(timer, Date.now(), direction) : null;
}

const useStyles = themedStyles((c) => ({
  // Fills the height the deck gives it during a slide.
  strip: { flexGrow: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  rowSmall: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 16 - BUTTON_PAD,
  },
  // At 2x on a narrow phone, "1:00" only just fits in a third of the width.
  presetsLarge: { gap: 4, paddingHorizontal: 12 },
  // Its box starts where the time would.
  undo: { paddingLeft: 16 - BUTTON_PAD },
  presetsSmall: { gap: 0, paddingLeft: 16 - BUTTON_PAD },
  grow: { flex: 1 },
  // Two times don't fit beside the buttons, so those go under them.
  sides: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  // Beside the icons they do, except on a narrow phone.
  sidesSmall: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    paddingLeft: 16,
    paddingRight: 16 - BUTTON_PAD,
  },
  times: { flexDirection: "row", alignItems: "center", gap: 8 },
  // `maxWidth` and not `flexShrink`: Yoga starts a lone child that grows and shrinks at width 0,
  // so the buttons would never wrap and would cover the times.
  timesSmall: {
    flexGrow: 1,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  buttonsSmall: { marginLeft: "auto", flexDirection: "row" },
  overSmall: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  // Well under the 44 of the set's own numbers above it.
  timeSmall: { fontSize: 28, lineHeight: 34 },
  timeButtonSmall: {
    flexShrink: 1,
    minHeight: 48,
    minWidth: 48,
    justifyContent: "center",
  },
  letter: { fontSize: 20, fontWeight: "600" },
  letterSmall: { fontSize: 16, fontWeight: "600" },
  other: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  otherText: { fontSize: 16, fontWeight: "600", fontVariant: ["tabular-nums"] },
  // Wide enough for "over", so a long time on a narrow phone shrinks before the word breaks.
  toButton: { flex: 1, minWidth: 40, textAlign: "right" },
  shrinks: { flexShrink: 1 },
  toEnd: { marginLeft: "auto" },
  buttonSmall: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: BUTTON_PAD,
    justifyContent: "center",
  },
  box: {
    minHeight: 36,
    minWidth: 36,
    paddingHorizontal: 6,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  labelSmall: { fontSize: 14, fontWeight: "600" },
  onAccent: {
    backgroundColor: "transparent",
    borderWidth: 1.5,
    borderColor: c.onAccent,
  },
  track: { height: TRACK, backgroundColor: c.line },
  fill: { height: TRACK, backgroundColor: c.accent },
  // As tall as with the track, so nothing moves when the rest is over.
  inverted: { backgroundColor: c.accent, paddingTop: TRACK },
  invertedText: { color: c.onAccent },
  done: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: c.onAccent,
  },
  doneText: { fontSize: 16, fontWeight: "600", color: c.onAccent },
}));
