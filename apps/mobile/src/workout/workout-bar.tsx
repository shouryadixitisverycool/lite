import { restState } from "@lite/core";
import { usePathname } from "expo-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useReducer,
  useState,
} from "react";
import { View } from "react-native";
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { useBannerShown } from "@/data/app-store";
import { durationLabel } from "@/friends/logic";
import { useAppearance } from "@/ui/appearance";
import { Icon } from "@/ui/icon";
import { NavigationBar } from "@/ui/navigation-bar";
import { Pressable } from "@/ui/pressable";
import { tabForPath } from "@/ui/tab-paths";
import { TabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  type RunningWorkout,
  useActiveWorkout,
  useOpenWorkout,
  useStopwatchState,
} from "./active-workout";
import {
  FLOATING_MAX,
  FloatingBar,
  floatingRoom,
  useKeyboardUp,
} from "./floating-bar";
import { spokenTime, timeLabel } from "./stopwatch";

/** Routes that hide the bar: the workout itself, and the add-friend sheet, which covers everything. */
const NO_BAR = new Set(["/workout", "/add-friend"]);

/** The window's bottom inset, which the frame hides from screens while the bar shows. */
const WindowBottomInset = createContext<number | null>(null);

/** For a modal sheet, which covers the bar and so needs the real bottom inset. */
export function useWindowBottomInset(): number {
  const own = useSafeAreaInsets().bottom;
  return useContext(WindowBottomInset) ?? own;
}

/**
 * Lays the screens out above the in-progress bar while a workout runs off
 * screen. The bar sits under the screens rather than over them, so pinned
 * buttons stay clear, and the screens get no bottom inset, since the bar
 * carries it.
 *
 * With the One UI choice, a tab screen fills the whole height instead. The
 * tabs and the in-progress bar float over it, and `TabRoom` tells it how much
 * they cover. With the keyboard up they'd take room from the field you type in,
 * so the tabs hide and the in-progress bar docks at the bottom of the window,
 * where it is with the Material choice.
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
  const floats = oneUi && tab !== null && !keyboardUp;
  const under = useBannerShown() ? 0 : insets.bottom;
  // The in-progress card and the inset change its height, so one measured with others doesn't count.
  const card = !!workout;
  const [measured, setMeasured] = useState({ card, under, room: 0 });
  const room =
    measured.room > 0 && measured.card === card && measured.under === under
      ? measured.room
      : floatingRoom(under, card);
  return (
    <WindowBottomInset.Provider value={insets.bottom}>
      <View style={styles.flex}>
        <SafeAreaInsetsContext.Provider
          value={show && !floats ? { ...insets, bottom: 0 } : insets}
        >
          {/* Kept off the tab screens too, so a list doesn't jump while its screen leaves. */}
          <TabRoom.Provider value={oneUi ? room : null}>
            {children}
          </TabRoom.Provider>
        </SafeAreaInsetsContext.Provider>
        {floats && (
          <FloatingBar
            active={tab}
            bottomInset={under}
            onRoom={(room) => setMeasured({ card, under, room })}
          >
            {show && <WorkoutBar workout={workout} bottomInset={0} floating />}
          </FloatingBar>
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
  floating = false,
}: {
  workout: RunningWorkout;
  bottomInset: number;
  /** A card over the screen, with the One UI tabs, rather than a strip under it. */
  floating?: boolean;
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
        floating && styles.floating,
        inverted && styles.inverted,
        { paddingBottom: bottomInset },
      ]}
    >
      {!floating && (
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
        <Icon name="keyboard_arrow_up" color={inverted ? "onAccent" : "text"} />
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
