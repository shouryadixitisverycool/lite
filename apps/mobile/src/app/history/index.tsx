import { formatWeight, type Uuid } from "@lite/core";
import { useNavigation, useRouter } from "expo-router";
import {
  type ComponentRef,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  Image,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { countLabel } from "@/friends/stats";
import { Calendar, HEAD, MonthName, type Place } from "@/history/calendar";
import {
  type Best,
  bestText,
  byMonth,
  type Month,
  nearestMonth,
  type Trained,
  topOfMonth,
} from "@/history/trained";
import { useAllWorkouts, useNames } from "@/history/use-all-workouts";
import { dayOf, type Opens, socialOf, WorkoutRow } from "@/history/workout-row";
import { LARGE, liftFrame, useLiftPicture } from "@/history/your-pictures";
import { carry } from "@/stage/carry";
import { holdStills } from "@/stage/stills";
import { BigText } from "@/ui/big-text";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { ScreenTitle } from "@/ui/screen-title";
import { Segmented } from "@/ui/segmented";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { tie } from "@/ui/tie";
import { PrMark } from "@/workout/pr-mark";

type Row =
  | {
      kind: "month";
      key: string;
      startMs: number;
      items: Trained[];
      top: ReturnType<typeof topOfMonth>;
    }
  | { kind: "workout"; key: string; item: Trained };

/**
 * Every finished workout with a logged set, newest first. Each month starts
 * with you doing the lift that went up most, and its button shows the month as
 * a calendar instead. A name at the top shows only the workouts with it.
 */
export default function WorkoutsScreen() {
  const end = useListEnd(40);
  const styles = useStyles();
  const list = useAllWorkouts();
  const names = useNames(list.workouts);
  const router = useRouter();
  const navigation = useNavigation();
  const open = useCallback(
    (id: Uuid) => {
      // The second of two quick taps would open it twice.
      if (!navigation.isFocused()) return false;
      router.push({ pathname: "/history/[id]", params: { id } });
      return true;
    },
    [router, navigation],
  );
  const [calendar, setCalendar] = useState(false);
  const months = useMemo(() => byMonth(names.shown ?? []), [names.shown]);
  const rows = useMemo(
    () =>
      months.flatMap((m): Row[] => {
        const top = topOfMonth(m.items);
        return [
          { kind: "month", ...m, top },
          ...m.items
            .filter((w) => w !== top?.w)
            .map(
              (item): Row => ({ kind: "workout", key: item.workout.id, item }),
            ),
        ];
      }),
    [months],
  );
  // The month you're at, in both views.
  const [month, setMonth] = useState<Pick<Month, "key" | "startMs"> | null>(
    null,
  );
  const toggle = (to: Pick<Month, "key" | "startMs">) => {
    setMonth(to);
    setCalendar(!calendar);
  };
  const scroll = useRef<FlatList<Row>>(null);
  /** How often it may still try to get to that month. */
  const tries = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only right after the switch
  useEffect(() => {
    const key = months[nearestMonth(months, month)]?.key;
    const index = rows.findIndex((r) => r.key === key);
    if (calendar || index <= 0) return;
    tries.current = 20;
    scroll.current?.scrollToIndex({ index, animated: false });
  }, [calendar]);
  // The day's workout starts near the bottom of the screen when you tap it.
  const still = useReduceMotion() !== false;
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  const view = useRef({ y: 0, height: 0 });
  const reveal = useCallback(
    ({ row, top, bottom }: Place) => {
      const room = view.current.height - end.paddingBottom;
      // All of it, but with the day you tapped still there. Its first lines come before that.
      const y = Math.max(Math.min(bottom - room, row - 8), top + HEAD - room);
      if (y > view.current.y) page.current?.scrollTo({ y, animated: !still });
    },
    [end, still],
  );
  const { unit, nowMs } = list;
  if (calendar)
    return (
      <Ends list={list}>
        <ScrollView
          ref={page}
          contentContainerStyle={end}
          scrollEventThrottle={32}
          onScroll={(e) => {
            holdStills();
            view.current.y = e.nativeEvent.contentOffset.y;
          }}
          onLayout={(e) => {
            view.current.height = e.nativeEvent.layout.height;
          }}
        >
          <NameFilter names={names} />
          <Calendar
            months={months}
            month={month}
            onMonth={setMonth}
            unit={unit}
            nowMs={nowMs}
            open={open}
            reveal={reveal}
            action={
              <IconButton
                icon="format_list_bulleted"
                color="text"
                label="Show workouts"
                onPress={() => setCalendar(false)}
              />
            }
          />
        </ScrollView>
      </Ends>
    );
  return (
    <Ends list={list}>
      <FlatList
        ref={scroll}
        data={rows}
        keyExtractor={(r) => r.key}
        onScroll={holdStills}
        scrollEventThrottle={32}
        initialNumToRender={5}
        windowSize={7}
        contentContainerStyle={end}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          // Far down, it isn't measured yet. Go near it, then to it, unless you scroll yourself.
          if (tries.current-- <= 0) return;
          scroll.current?.scrollToOffset({
            offset: averageItemLength * index,
            animated: false,
          });
          setTimeout(() => {
            if (tries.current > 0)
              scroll.current?.scrollToIndex({ index, animated: false });
          }, 60);
        }}
        onScrollBeginDrag={() => {
          tries.current = 0;
        }}
        ListHeaderComponent={<NameFilter names={names} />}
        ListFooterComponent={
          list.complete ? (
            <Text role="small" style={styles.end}>
              {countLabel(names.shown?.length ?? 0, "workout")}
            </Text>
          ) : undefined
        }
        renderItem={({ item: r }) =>
          r.kind === "month" ? (
            <MonthHead
              startMs={r.startMs}
              items={r.items}
              top={r.top}
              unit={unit}
              nowMs={nowMs}
              open={open}
              action={
                <IconButton
                  icon="calendar_month"
                  color="text"
                  label="Show calendar"
                  onPress={() => toggle(r)}
                />
              }
            />
          ) : (
            <WorkoutRow w={r.item} unit={unit} open={open} />
          )
        }
      />
    </Ends>
  );
}

function MonthHead({
  startMs,
  items,
  top,
  nowMs,
  action,
  ...opens
}: Opens & {
  /** Beside the month's name. */
  action: ReactNode;
  startMs: number;
  items: readonly Trained[];
  top: ReturnType<typeof topOfMonth>;
  nowMs: number;
}) {
  const styles = useStyles();
  return (
    <View style={styles.month}>
      <View style={styles.pad}>
        <MonthName
          startMs={startMs}
          items={items}
          unit={opens.unit}
          nowMs={nowMs}
          action={action}
        />
      </View>
      {top && <Poster {...top} {...opens} />}
    </View>
  );
}

function Ends({
  list,
  children,
}: {
  list: ReturnType<typeof useAllWorkouts>;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <>
      <ScreenTitle title="Workouts" />
      {list.failure ? (
        <FailedRead {...list.failure} />
      ) : !list.workouts ||
        (list.workouts.length === 0 && !list.complete) ? null : list.workouts
          .length === 0 ? (
        <View style={{ padding: 16, gap: 16 }}>
          <Text role="title">No workouts yet</Text>
          <Button
            haptic="none"
            label="Back to home"
            kind="primary"
            onPress={() => router.dismissTo("/")}
          />
        </View>
      ) : (
        children
      )}
    </>
  );
}

/** Nothing until you've trained under two names more than once. */
function NameFilter({ names }: { names: ReturnType<typeof useNames> }) {
  if (names.options.length === 0) return null;
  return (
    // The row has the page's margin itself, and scrolls to its edges.
    <View style={{ paddingTop: 8 }}>
      <Segmented
        label="Show"
        options={names.options}
        value={names.name}
        onChange={names.setName}
        scrolls
      />
    </View>
  );
}

/** You doing the month's best set. */
function Poster({
  w,
  best,
  wasG,
  unit,
  open,
}: Opens & { w: Trained; best: Best; wasG: number }) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const { uri, failed } = useLiftPicture(best, unit, LARGE);
  const picture = useRef<ComponentRef<typeof Image>>(null);
  const side = Math.min(width - 32, 320);
  const social = socialOf(w);
  const text = bestText(best, unit);
  // Help stays with its unit, or "20 kg help" would read as 20 kg lifted.
  const [, number = text, size] = text.match(/^(\S+)\s(.+)$/) ?? [];
  const up = wasG > 0 && `${formatWeight((best.weightG ?? 0) - wasG, unit)} up`;
  return (
    <Pressable
      feedback="dim"
      style={styles.pad}
      onPress={() =>
        carry(
          picture.current,
          uri,
          () => open(w.workout.id),
          liftFrame(best, unit),
        )
      }
      accessibilityRole="button"
      accessibilityLabel={[
        best.name,
        text,
        up ? `${up} this month` : best.record && "New best",
        w.title,
        dayOf(w.startMs),
        social,
        w.workout.private && "only you can see it",
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <View style={styles.words}>
        <View style={styles.big}>
          {best.record && <PrMark />}
          <BigText size={88} width={width - 120}>
            {number}
          </BigText>
          {size && <Text role="value">{size}</Text>}
        </View>
        <Text role="heading">{best.name}</Text>
        <Text role="small">
          {[up && `${tie(up)} this month`, w.title, dayOf(w.startMs)]
            .filter(Boolean)
            .join(", ")}
        </Text>
        {(social !== "" || w.workout.private) && (
          <View style={styles.social}>
            {w.workout.private && <Icon name="lock" size="small" />}
            {social !== "" && <Text role="small">{social}</Text>}
          </View>
        )}
      </View>
      {!failed && (
        <View style={[styles.picture, { width: side, height: side }]}>
          {uri && (
            <Image
              ref={picture}
              source={{ uri }}
              style={{ width: side, height: side }}
              accessible={false}
            />
          )}
        </View>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  end: { textAlign: "center", paddingVertical: 16 },
  social: { flexDirection: "row", alignItems: "center", gap: 6 },
  pad: { paddingHorizontal: 16 },
  month: { paddingTop: 24, paddingBottom: 8, gap: 16 },
  // The picture has air over the head, and the words use it.
  picture: { alignSelf: "flex-end", marginTop: -24, marginRight: -16 },
  words: { zIndex: 1 },
  big: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 6,
  },
}));
