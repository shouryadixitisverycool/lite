import { restState } from "@lite/core";
import { usePathname } from "expo-router";
import { type ReactNode, useEffect, useReducer, useState } from "react";
import { View } from "react-native";
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { useBannerShown } from "@/data/app-store";
import { durationLabel } from "@/friends/logic";
import { useAppearance } from "@/ui/appearance";
import { WindowBottomInset } from "@/ui/bottom-sheet";
import { Icon } from "@/ui/icon";
import { NavigationBar } from "@/ui/navigation-bar";
import { Pressable } from "@/ui/pressable";
import { tabForPath } from "@/ui/tab-paths";
import { CardRoom, TabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  type RunningWorkout,
  useActiveWorkout,
  useOpenWorkout,
  useStopwatchState,
} from "./active-workout";
import {
  cardRoom,
  FLOATING_MAX,
  FloatingBar,
  FloatingCard,
  floatingRoom,
  useKeyboardUp,
} from "./floating-bar";
import { spokenTime, timeLabel } from "./stopwatch";

/** Routes that hide the bar: the workout itself, and the add-friend sheet, which covers everything. */
const NO_BAR = new Set(["/workout", "/add-friend"]);

/**
 * Lays the screens out above the in-progress bar while a workout runs off
 * screen. The bar sits under the screens rather than over them, so pinned
 * buttons stay clear, and the screens get no bottom inset, since the bar
 * carries it.
 *
 * With the One UI choice, a screen fills the whole height instead. The
 * in-progress bar floats over it as a card, above the tabs where there are any.
 * `TabRoom` tells a tab screen how much they cover. Any other screen has it in
 * its bottom inset, for what's pinned there, and in `CardRoom`, for the end of
 * a list. With the keyboard up they'd take room from the field you type in, so
 * the tabs hide and the in-progress bar docks at the bottom of the window,
 * behind the keyboard, where it is with the Material choice.
 */
export function WorkoutBarFrame({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { workout } = useActiveWorkout();
  const show = !!workout && !NO_BAR.has(pathname);
  const oneUi = useAppearance().nav === "one-ui";
  const tab = tabForPath(pathname);
  const keyboardUp = useKeyboardUp();
  const floats = oneUi && !keyboardUp;
  const under = useBannerShown() ? 0 : insets.bottom;
  // The in-progress card and the inset change its height, so one measured with others doesn't count.
  const card = !!workout;
  const [measured, setMeasured] = useState({ card, under, room: 0 });
  const room =
    measured.room > 0 && measured.card === card && measured.under === under
      ? measured.room
      : floatingRoom(under, card);
  const [alone, setAlone] = useState({ under, room: 0 });
  // Kept on the tab screens, so a list doesn't jump while its screen leaves for one.
  const covered =
    !show || !floats
      ? 0
      : alone.room > 0 && alone.under === under
        ? alone.room
        : cardRoom(under);
  return (
    <WindowBottomInset.Provider value={insets.bottom}>
      <View style={styles.flex}>
        <SafeAreaInsetsContext.Provider
          value={show ? { ...insets, bottom: covered } : insets}
        >
          {/* Kept off the tab screens too, so a list doesn't jump while its screen leaves. */}
          <TabRoom.Provider value={oneUi ? room : null}>
            <CardRoom.Provider value={covered}>{children}</CardRoom.Provider>
          </TabRoom.Provider>
        </SafeAreaInsetsContext.Provider>
        {floats && tab !== null && (
          <FloatingBar
            active={tab}
            bottomInset={under}
            onRoom={(room) => setMeasured({ card, under, room })}
          >
            {show && (
              <WorkoutBar workout={workout} bottomInset={0} floats="tabs" />
            )}
          </FloatingBar>
        )}
        {floats && tab === null && show && (
          <FloatingCard
            bottomInset={under}
            onRoom={(room) => setAlone({ under, room })}
          >
            <WorkoutBar workout={workout} bottomInset={0} floats="alone" />
          </FloatingCard>
        )}
      </View>
      {show && !floats && (
        <WorkoutBar
          workout={workout}
          // On a tab screen the tab bar sits under the bar and carries the inset, and elsewhere the sync banner does while it shows.
          bottomInset={tab === null ? under : 0}
        />
      )}
    </WindowBottomInset.Provider>
  );
}

/** "Push A, 24 min" with the rest time, or a timed set's stopwatch, on the right. One tap goes back to the workout. */
export function WorkoutBar({
  workout,
  bottomInset,
  floats,
}: {
  workout: RunningWorkout;
  bottomInset: number;
  /** With One UI, a card over the screen rather than a strip under it. It's above the tabs or on its own. */
  floats?: "tabs" | "alone";
}) {
  const styles = useStyles();
  const c = useColors();
  const openWorkout = useOpenWorkout();
  const {
    rest: main,
    otherRest,
    restDirection,
    stopwatch,
  } = useActiveWorkout();
  // One side can rest while the other is up next.
  const rest = main ?? otherRest?.timer ?? null;
  const timing = useStopwatchState(stopwatch);
  const up = restDirection === "up";
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    // Seconds matter only while resting. The elapsed time shows whole minutes.
    const id = setInterval(tick, rest ? 250 : 15_000);
    return () => clearInterval(id);
  }, [rest]);

  const now = Date.now();
  const title = workout.title.trim() || "Workout";
  const elapsed =
    durationLabel(Math.max(0, now - Date.parse(workout.startedAt))) ?? "";
  const state = rest ? restState(rest, now, restDirection) : null;
  // Ready and over invert the bar, as they do the rest strip (spec call 1).
  const inverted = state !== null && state.phase !== "resting";
  const restText =
    state === null
      ? null
      : state.phase !== "ready"
        ? state.label
        : up
          ? `Ready ${state.label}`
          : "Ready";
  const restSpoken =
    state === null
      ? ""
      : state.phase === "resting"
        ? `, resting ${up ? "for " : ""}${state.label}`
        : up
          ? `, rest ${state.phase}, rested for ${state.label}`
          : state.phase === "ready"
            ? ", rest ready"
            : `, rest over ${state.label}`;
  // Start ends the rest, so there's one of the two at most.
  const timeText =
    timing === null
      ? restText
      : timing.countdown !== null
        ? `Starts in ${timing.countdown}`
        : timeLabel(timing.seconds);
  const timeSpoken =
    timing === null
      ? restSpoken
      : timing.countdown !== null
        ? `, stopwatch starts in ${timing.countdown}`
        : `, stopwatch at ${spokenTime(timing.seconds)}`;

  return (
    <Pressable
      feedback="dim"
      onPress={openWorkout}
      accessibilityRole="button"
      accessibilityLabel={`Workout in progress, ${title}, ${elapsed}${timeSpoken}`}
      accessibilityHint="Opens the workout"
      testID="workout-bar"
      style={[
        styles.bar,
        floats && styles.floating,
        inverted && styles.inverted,
        { paddingBottom: bottomInset },
      ]}
    >
      {!floats && (
        <NavigationBar
          color={inverted ? c.accent : c.surface}
          layer="workout bar"
        />
      )}
      <View style={styles.row}>
        <View style={styles.flex}>
          <Text
            style={[styles.title, inverted && styles.onAccent]}
            numberOfLines={1}
          >
            {title}
          </Text>
          <Text role="small" style={inverted && styles.onAccent}>
            {elapsed}
          </Text>
        </View>
        {timeText !== null && (
          <Text role="value" style={[styles.rest, inverted && styles.onAccent]}>
            {timeText}
          </Text>
        )}
        {/* The button beside the tabs goes there too, so one sign is enough. */}
        {floats !== "tabs" && (
          <Icon
            name="keyboard_arrow_up"
            color={inverted ? "onAccent" : "text"}
          />
        )}
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  flex: { flex: 1, minWidth: 0 },
  bar: {
    backgroundColor: c.surface,
    // Light mode needs the line to part the bar from a light screen; dark has the surface step.
    ...(dark ? {} : { borderTopWidth: 1, borderColor: c.line }),
  },
  floating: {
    width: "100%",
    maxWidth: FLOATING_MAX,
    alignSelf: "center",
    borderRadius: 18,
    borderWidth: 1,
    borderColor: c.line,
    boxShadow: `0 4px 16px rgba(0,0,0,${dark ? 0.5 : 0.16})`,
  },
  inverted: { backgroundColor: c.accent, borderColor: c.accent },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    minHeight: 56,
    paddingLeft: 16,
    paddingRight: 14,
    paddingVertical: 8,
  },
  title: { fontSize: 16, fontWeight: "600" },
  rest: { fontVariant: ["tabular-nums"] },
  onAccent: { color: c.onAccent },
}));
