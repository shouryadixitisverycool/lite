// One month of your workouts, with you on each day you trained.
import type { WeightUnit } from "@lite/core";
import {
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  useWindowDimensions,
  View,
} from "react-native";
import { countLabel } from "@/friends/stats";
import { holdStills } from "@/stage/stills";
import { BigText } from "@/ui/big-text";
import { IconButton } from "@/ui/icon-button";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { tie } from "@/ui/tie";
import { compactVolume, MONTHS_LONG } from "./logic";
import { heightOf, keyOf, MonthDays, topOf, Weekdays } from "./month-days";
import { Opened } from "./opened";
import { type Month, nearestMonth, type Trained } from "./trained";
import { type Opens, WorkoutRow } from "./workout-row";

/** Where the day you tapped and its workout are. */
export interface Place {
  /** The top of the week the day is in. */
  row: number;
  /** Where its workout starts and ends. */
  top: number;
  bottom: number;
}
/** What should show of a workout at least. */
export const HEAD = 250;

/** One month, a swipe or an arrow from the next, and under it its workouts or those of the day you tap. */
export function Calendar({
  months,
  month,
  onMonth,
  nowMs,
  reveal,
  action,
  ...opens
}: Opens & {
  /** The newest first. Only the ones you trained in. */
  months: readonly Month[];
  month: Pick<Month, "key" | "startMs"> | null;
  onMonth: (month: Month) => void;
  nowMs: number;
  /** Scrolls down to the day's workout. */
  reveal: (place: Place) => void;
  action: ReactNode;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  const pager = useRef<FlatList<Month>>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // Where an arrow is taking you. The months on the way don't count.
  const going = useRef<number | null>(null);
  // Another name may not have this month.
  const at = nearestMonth(months, month);
  /** Where the days are, and the page's width when it put them there. */
  const x = useRef(at * width);
  const wide = useRef(0);
  const slide = (i: number, animated: boolean) => {
    // Already there, nothing scrolls, and the next scroll is yours.
    going.current = Math.abs(x.current - i * width) > 1 ? i : null;
    pager.current?.scrollToOffset({ offset: i * width, animated });
  };
  const shown = months[at];
  // The swipe goes on while the workouts under it change.
  const under = useDeferredValue(shown);
  // A day tapped on a month that was already leaving doesn't count.
  const day = under?.items.some((w) => keyOf(w) === picked) ? picked : null;
  // Another name has other months, and a turned phone another width.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a swipe moves it itself
  useEffect(() => {
    // A read that changes nothing here leaves your swipe alone.
    if (wide.current === width && Math.round(x.current / width) === at) return;
    wide.current = width;
    slide(at, false);
  }, [width, months]);
  const turn = (i: number) => {
    const to = months[i];
    if (!to || i === at) return;
    onMonth(to);
    setPicked(null);
  };
  const go = (i: number) => {
    turn(i);
    slide(i, !still);
  };
  const scrolled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    holdStills();
    x.current = e.nativeEvent.contentOffset.x;
    const i = Math.round(x.current / width);
    if (going.current !== null && i !== going.current) return;
    going.current = null;
    turn(i);
  };
  const pick = useCallback(
    (key: string) => setPicked((old) => (old === key ? null : key)),
    [],
  );
  if (!shown || !under) return null;
  return (
    <>
      <View style={styles.head}>
        <MonthName
          startMs={shown.startMs}
          items={shown.items}
          unit={opens.unit}
          nowMs={nowMs}
          action={action}
        >
          <View style={styles.arrows}>
            <IconButton
              icon="chevron_left"
              color="text"
              label="Earlier month"
              disabled={at === months.length - 1}
              onPress={() => go(at + 1)}
            />
            <IconButton
              icon="chevron_right"
              color="text"
              label="Later month"
              disabled={at === 0}
              onPress={() => go(at - 1)}
            />
          </View>
        </MonthName>
        <Weekdays />
      </View>
      <FlatList
        ref={pager}
        data={months}
        keyExtractor={(m) => m.key}
        horizontal
        // The newest is at the right, and older ones come in at the left.
        inverted
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        initialScrollIndex={at}
        getItemLayout={(_, index) => ({
          length: width,
          offset: width * index,
          index,
        })}
        initialNumToRender={1}
        windowSize={3}
        style={{ height: heightOf(shown), flexGrow: 0 }}
        scrollEventThrottle={16}
        testID="month-pager"
        onScroll={scrolled}
        onScrollBeginDrag={() => {
          going.current = null;
        }}
        onScrollEndDrag={scrolled}
        onMomentumScrollEnd={(e) => {
          going.current = null;
          scrolled(e);
        }}
        renderItem={({ item }) => (
          <View style={[styles.pad, { width }]} aria-hidden={item !== shown}>
            <MonthDays
              month={item}
              nowMs={nowMs}
              picked={item === shown ? picked : null}
              onPick={pick}
            />
          </View>
        )}
      />
      <View
        // A new one for each day, so each has its place measured.
        key={day}
        style={styles.under}
        onLayout={(e) => {
          if (!day) return;
          const { y, height } = e.nativeEvent.layout;
          reveal({
            row: y - heightOf(under) + topOf(under, day),
            top: y,
            bottom: y + height,
          });
        }}
      >
        {day
          ? under.items
              .filter((w) => keyOf(w) === day)
              .map((w) => <Opened key={w.workout.id} w={w} {...opens} />)
          : under.items.map((w) => (
              <WorkoutRow key={w.workout.id} w={w} {...opens} />
            ))}
      </View>
    </>
  );
}

export function MonthName({
  startMs,
  items,
  unit,
  nowMs,
  action,
  children,
}: {
  startMs: number;
  items: readonly Trained[];
  unit: WeightUnit;
  nowMs: number;
  action: ReactNode;
  /** Beside the line under the name. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const d = new Date(startMs);
  const volume = items.reduce((n, w) => n + w.workout.totalVolumeG, 0);
  const year = d.getFullYear();
  return (
    <View>
      <View style={styles.name}>
        <BigText width={width - 88} accessibilityRole="header">
          {MONTHS_LONG[d.getMonth()] ?? ""}
        </BigText>
        {action}
      </View>
      <View style={styles.name}>
        <Text role="small" style={styles.grow}>
          {[
            year !== new Date(nowMs).getFullYear() && String(year),
            countLabel(items.length, "workout"),
            volume > 0 && `${tie(compactVolume(volume, unit))} lifted`,
          ]
            .filter(Boolean)
            .join(", ")}
        </Text>
        {children}
      </View>
    </View>
  );
}

const useStyles = themedStyles(() => ({
  pad: { paddingHorizontal: 16 },
  head: { paddingHorizontal: 16, paddingTop: 24, paddingBottom: 4 },
  arrows: { flexDirection: "row" },
  under: { paddingTop: 8 },
  // The button's own margin makes up the rest of the padding.
  name: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginRight: -12,
  },
  grow: { flex: 1, minWidth: 0 },
}));
