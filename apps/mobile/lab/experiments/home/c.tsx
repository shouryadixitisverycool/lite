// C: alive. You in 3D, doing today's first lift or lit up by what you trained,
// with what friends left for you beside you. Tap a friend to bring them on.
import {
  type FriendOverview,
  type IncomingActivityItem,
  muscleLabel,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { Avatar, LiveDot } from "@/friends/components";
import { friendLifting, heatOfWork, mostWorked } from "@/friends/figure";
import { inOrder } from "@/friends/floor-plan";
import { whenLabel } from "@/friends/logic";
import { OnYourWorkouts } from "@/friends/on-your-workouts";
import { useIsLive } from "@/friends/use-is-live";
import { todayTitle, weekStrip } from "@/history/logic";
import { currentMonth, periodName } from "@/recap/logic";
import { people, type Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { isLow, moveOf } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import {
  doingSet,
  figureSpec,
  type PersonFigure,
  standing,
} from "@/stage/person-figure";
import { StageBox } from "@/stage/stage-box";
import { TurnArea } from "@/stage/turn-area";
import { useRoom } from "@/stage/use-room";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { useOpenWorkout } from "@/workout/active-workout";
import { type Crew, readCrew, workOf } from "./crew";
import {
  dayName,
  FirstSteps,
  Head,
  More,
  Page,
  Recent,
  Shelf,
  useOpenMonth,
  weightText,
} from "./parts";
import { type HomeData, useHome, useLateAchievements } from "./use-home";

const STAGE = 440;
/** Said beside you, so the list below starts after them. */
const SAID = 2;

type Data = HomeData & { extra: Crew };

/** Whoever is on stage, and the words that go with them. */
interface OnStage {
  id: string;
  figure: PersonFigure;
  training: boolean;
  title: string;
  lines: string[];
  action: { label: string; open: () => void } | null;
}

export default function HomeC() {
  const styles = useStyles();
  const router = useRouter();
  const { ownerId, weightUnit, sync } = useAppStore();
  const extra = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readCrew(db, ownerId, nowMs, sync.liveData.era()),
    [ownerId, sync],
  );
  const { data, failure, serverNow } = useHome(extra);
  const achievements = useLateAchievements(data);
  const openMonth = useOpenMonth(serverNow);
  const hidden = useHiddenFriends();
  const scroller = useRef<ScrollViewInstance>(null);
  const still = useReduceMotion() !== false;
  const isLive = useIsLive(data?.extra.era ?? null);
  const [picked, setPicked] = useState<string | null>(null);
  const you = useYou(data, serverNow, weightUnit);
  const friends = useMemo(
    () =>
      inOrder(
        (data?.extra.friends ?? []).filter((f) => !hidden.has(f.owner.userId)),
      ).shown,
    [data, hidden],
  );
  const friend = friends.find((f) => f.owner.userId === picked);
  const them = useFriend(friend, data, isLive, weightUnit);
  const started = (data?.home.stats.totalWorkouts ?? 0) > 0;
  const said = (data?.incoming.items ?? []).filter(
    (i) => !hidden.has(i.authorId),
  );
  const streak = data?.home.streak.currentStreakWeeks ?? 0;
  const on = them ?? you;

  return (
    <Page data={data} failure={failure} scroller={scroller}>
      {data && on && (
        <Stage
          on={on}
          selfId={ownerId}
          crew={data.extra}
          date={todayTitle(serverNow)}
          said={them ? [] : said.slice(0, SAID)}
        />
      )}
      {started && (
        <View style={styles.exercises}>
          <More
            label="All exercises"
            onPress={() => router.push("/exercises")}
          />
        </View>
      )}
      {data && !started && <FirstSteps data={data} />}
      {data && (started || friends.length > 0) && (
        <>
          <View style={styles.section}>
            <Head
              title={streak >= 2 ? `${streak} weeks in a row` : "This week"}
              {...(started && {
                action: periodName(currentMonth(serverNow), serverNow),
                onAction: () => openMonth(),
                hint: "Shows your month",
              })}
            />
            <WeekOfAll
              data={data}
              friends={friends}
              isLive={isLive}
              nowMs={serverNow}
              picked={friend ? picked : null}
              onPick={(id) => {
                setPicked(id);
                // They're at the top, which large text can push out of view.
                scroller.current?.scrollTo({ y: 0, animated: !still });
              }}
            />
          </View>
          {started && <Shelf list={achievements} />}
          <View style={styles.section}>
            <OnYourWorkouts
              activity={{ ...data.incoming, items: said.slice(SAID) }}
              unit={weightUnit}
              nowMs={serverNow}
            />
          </View>
          <Recent data={data} nowMs={serverNow} />
        </>
      )}
    </Page>
  );
}

function useYou(
  data: Data | undefined,
  nowMs: number,
  unit: WeightUnit,
): OnStage | null {
  const { ownerId } = useAppStore();
  const router = useRouter();
  const openWorkout = useOpenWorkout();
  return useMemo(() => {
    if (!data) return null;
    const heat = heatOfWork(workOf(data.extra, data.customs));
    const rest = standing(heat);
    const base = { id: ownerId, training: false, figure: rest };
    const [s] = data.sessions;
    if (!s)
      return {
        ...base,
        title:
          data.home.stats.totalWorkouts > 0 ? "Nothing planned" : "Day one",
        lines:
          data.home.stats.totalWorkouts > 0
            ? []
            : ["The muscles you train light up."],
        action: null,
      };
    const exercise = (id: string) => () =>
      router.push({ pathname: "/exercises/[id]", params: { id } });
    if (s.kind === "done" || s.kind === "next") {
      const worked = mostWorked(heat).map(muscleLabel).join(", ");
      return {
        ...base,
        title: s.name,
        lines: [
          s.kind === "done"
            ? "Done today"
            : s.weekday
              ? `Next, on ${dayName(s.weekday)}`
              : "Next",
          s.kind === "next" && worked ? `Trained lately: ${worked}` : worked,
        ],
        action:
          s.kind === "done"
            ? {
                label: "See it",
                open: () =>
                  router.push({
                    pathname: "/history/[id]",
                    params: { id: s.id },
                  }),
              }
            : null,
      };
    }
    const lift = s.lifts.find((l) => !l.done) ?? s.lifts[0];
    const running = s.kind === "running";
    const more = data.sessions.filter((x) => x !== s && x.kind === "today");
    return {
      ...base,
      training: running,
      figure: lift?.item
        ? doingSet(lift.item, { id: lift.key, weightG: lift.weightG }, unit)
        : rest,
      title: [s.name, ...more.map((x) => x.name)].join(", "),
      lines: [
        running
          ? `Now, ${Math.max(0, Math.round((nowMs - (s.startedMs ?? nowMs)) / 60_000))} min`
          : "Today",
        lift ? (weightText(lift, unit) ?? lift.sets) : "",
      ],
      action: running
        ? { label: "Back to it", open: openWorkout }
        : lift
          ? { label: lift.name, open: exercise(lift.exerciseId) }
          : null,
    };
  }, [data, nowMs, unit, ownerId, router, openWorkout]);
}

function useFriend(
  f: FriendOverview | undefined,
  data: Data | undefined,
  isLive: boolean,
  unit: WeightUnit,
): OnStage | null {
  const router = useRouter();
  return useMemo(() => {
    if (!f || !data) return null;
    const id = f.owner.userId;
    const body = data.extra.bodies.bodies[id];
    const figure = friendLifting(body, unit);
    const { activity } = f;
    if (activity.kind === "training_now") {
      const workoutId = activity.workout.id;
      return {
        id,
        figure,
        training: isLive,
        title: f.owner.displayName,
        lines: [
          isLive ? "Training now" : "Last seen training",
          body?.lift?.exercise.name ?? "",
        ],
        action: {
          label: isLive ? "Follow along" : "See the workout",
          open: () =>
            router.push({
              pathname: "/friend-workout/[id]",
              params: { id: workoutId },
            }),
        },
      };
    }
    const worked = mostWorked(figure.heat).map(muscleLabel).join(", ");
    return {
      id,
      figure,
      training: false,
      title: f.owner.displayName,
      lines: [worked],
      action: {
        label: "Profile",
        open: () =>
          router.push({ pathname: "/friend/[userId]", params: { userId: id } }),
      },
    };
  }, [f, data, isLive, unit, router]);
}

const NO_EQUIPMENT: readonly never[] = [];

function Stage({
  on,
  selfId,
  crew,
  date,
  said,
}: {
  on: OnStage;
  selfId: string;
  crew: Crew;
  date: string;
  said: readonly IncomingActivityItem[];
}) {
  const styles = useStyles();
  const router = useRouter();
  const room = useRoom();
  const works = useGlWorks();
  const { width, fontScale } = useWindowDimensions();
  // Under the date and the title, which grow with the text.
  const top = 72 * Math.min(fontScale, 1.3) + (fontScale > 1.5 ? 32 : 0);
  const { id, figure, training } = on;
  const scene = useMemo((): Scene | null => {
    const person = castCrew(selfId, crew.bodies.friendIds).get(id);
    if (!person) return null;
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      figures: [{ id, person, at: [0, 0], ...figureSpec(figure, training) }],
      camera: {
        at: [0, tall / 2 - 0.05, 0],
        height: tall + 0.28,
        width: isLow(figure.move)
          ? 2
          : Math.max(wide, figure.tool === "bar" ? 1.8 : 0),
      },
      inset: { top, bottom: 8, left: width * 0.32, right: 0 },
      floor: { radius: training ? 0 : 0.6 },
    };
  }, [id, figure, training, room, width, top, selfId, crew]);
  // A turn by hand is for the one you turned.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the person or the move changes
  useEffect(() => people.straighten(), [id, figure.move]);
  const lit = mostWorked(figure.heat).map(muscleLabel).join(", ");
  const words = (
    <>
      <View style={styles.words} pointerEvents="box-none">
        <Text role="small">{date}</Text>
        <Text
          role="timer"
          style={styles.title}
          maxFontSizeMultiplier={1.3}
          accessibilityRole="header"
        >
          {on.title}
        </Text>
        <View style={styles.beside} pointerEvents="box-none">
          {on.lines.filter(Boolean).map((l) => (
            <Text key={l}>{l}</Text>
          ))}
          {on.action && (
            <More label={on.action.label} onPress={on.action.open} />
          )}
        </View>
      </View>
      <View style={styles.said} pointerEvents="box-none">
        {said.map((i) => (
          <Said
            key={i.id}
            item={i}
            onPress={() =>
              router.push({
                pathname: "/history/[id]",
                params: { id: i.workoutId },
              })
            }
          />
        ))}
      </View>
    </>
  );
  if (!works) return <View style={styles.flat}>{words}</View>;
  return (
    <StageBox
      testID="home-stage"
      nodes={NO_EQUIPMENT}
      scene={scene}
      style={styles.stage}
    >
      <TurnArea
        id={id}
        label={`Turn around${lit ? `. Lit up: ${lit}` : ""}`}
        style={styles.turn}
      />
      {words}
    </StageBox>
  );
}

/** What someone left on your workout, said out loud. */
function Said({
  item,
  onPress,
}: {
  item: IncomingActivityItem;
  onPress: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const name = item.displayName?.trim() || "Someone";
  const text = item.kind === "comment" ? item.text : item.emoji;
  return (
    <Pressable
      style={styles.bubble}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${item.unread ? "New. " : ""}${name}: ${text}`}
      accessibilityHint="Opens the workout"
    >
      <Text role="small">{name}</Text>
      <Text
        style={item.kind === "reaction" && styles.emoji}
        numberOfLines={large ? 6 : 3}
      >
        {text}
      </Text>
    </Pressable>
  );
}

/** Everyone's week, one row each. A tap brings them on stage. */
function WeekOfAll({
  data,
  friends,
  isLive,
  nowMs,
  picked,
  onPick,
}: {
  data: Data;
  friends: readonly FriendOverview[];
  isLive: boolean;
  nowMs: number;
  picked: string | null;
  onPick: (id: string | null) => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const days = weekStrip(data.home.trainedDays, nowMs);
  const rows = [
    {
      id: null as string | null,
      name: "You",
      status: data.sessions[0]?.kind === "running" ? "Training now" : null,
      live: data.sessions[0]?.kind === "running",
      trained: days.map((d) => d.trained),
    },
    ...friends.map((f) => {
      const training = f.activity.kind === "training_now";
      return {
        id: f.owner.userId,
        name: f.owner.displayName,
        status: training
          ? isLive
            ? "Training now"
            : "Last seen training"
          : f.activity.kind === "last_workout"
            ? whenLabel(Date.parse(f.activity.workout.startedAt), nowMs)
            : "No workouts yet",
        live: training && isLive,
        trained: f.trainedDays,
      };
    }),
  ];
  return (
    <View>
      <View style={[styles.letters, large && styles.lettersLarge]}>
        {days.map((d) => (
          <Text
            key={d.date}
            role="minimum"
            style={[styles.letter, d.isToday && styles.today]}
            maxFontSizeMultiplier={1.3}
          >
            {d.letter}
          </Text>
        ))}
      </View>
      {rows.map((r) => {
        const on = r.id === picked;
        const n = r.trained.filter(Boolean).length;
        return (
          <Pressable
            key={r.id ?? "you"}
            feedback="dim"
            haptic="tick"
            style={[styles.person, on && styles.personOn]}
            onPress={() => onPick(r.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={[
              r.name,
              r.status,
              `trained ${n} ${n === 1 ? "day" : "days"} this week`,
            ]
              .filter(Boolean)
              .join(", ")}
            accessibilityHint="Shows them above"
          >
            <Avatar name={r.name} size={40} highlight={r.id === null} />
            <View style={styles.grow}>
              <View style={styles.nameRow}>
                <Text style={styles.strong}>{r.name}</Text>
                <View style={styles.status}>
                  {r.live && <LiveDot size={8} />}
                  {r.status && <Text role="small">{r.status}</Text>}
                </View>
              </View>
              <View style={styles.cells}>
                {r.trained.map((t, i) => (
                  <View
                    key={days[i]?.date ?? i}
                    style={[
                      styles.cell,
                      days[i]?.isFuture && styles.cellAhead,
                      t && styles.cellOn,
                    ]}
                  />
                ))}
              </View>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  stage: { minHeight: STAGE },
  flat: { paddingBottom: 16 },
  turn: { position: "absolute", top: 72, bottom: 0, right: 0, left: "32%" },
  words: { paddingHorizontal: 16, paddingTop: 12 },
  title: { lineHeight: 68, letterSpacing: -0.5 },
  beside: { width: "42%", alignItems: "flex-start" },
  said: {
    flexGrow: 1,
    justifyContent: "flex-end",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  bubble: {
    maxWidth: "44%",
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderBottomRightRadius: 0,
    backgroundColor: c.secondary,
  },
  emoji: { fontSize: 24, lineHeight: 30 },
  exercises: { alignItems: "flex-end", paddingHorizontal: 16 },
  section: { paddingHorizontal: 16, marginTop: 16 },
  letters: { flexDirection: "row", gap: 4, marginLeft: 60, marginRight: 8 },
  lettersLarge: { marginBottom: 4 },
  letter: { flex: 1, textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  person: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 8,
    minHeight: 60,
    borderRadius: 8,
  },
  personOn: { backgroundColor: c.secondary },
  grow: { flex: 1, minWidth: 0, gap: 8 },
  nameRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: 8,
  },
  status: { flexDirection: "row", alignItems: "center", gap: 8 },
  strong: { fontWeight: "600" },
  cells: { flexDirection: "row", gap: 4 },
  cell: { flex: 1, height: 8, borderRadius: 4, backgroundColor: c.faint },
  cellAhead: { opacity: 0.4 },
  cellOn: { backgroundColor: c.accent, opacity: 1 },
}));
