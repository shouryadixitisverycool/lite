import { formatWeight, readSelfHome, type SqlDatabase } from "@lite/core";
import { type Href, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { namesLabel, whenLabel } from "@/friends/logic";
import { countLabel } from "@/friends/stats";
import { displayNodes } from "@/iron/display";
import { Glyph } from "@/iron/glyph";
import { IconButton, Pad } from "@/iron/kit";
import { bare, heft, loadBar, plateSpec, toUnit } from "@/iron/load";
import { BAR_ROT } from "@/iron/loader";
import { axisOf } from "@/iron/math";
import { Reading } from "@/iron/missing";
import { Pucks } from "@/iron/parts";
import { Pegs } from "@/iron/pegs";
import { prBell } from "@/iron/props";
import { readPegs } from "@/iron/read-pegs";
import { Sheet } from "@/iron/sheet";
import { type NodeSpec, stage } from "@/iron/stage";
import { usePan } from "@/iron/use-pan";
import { useStage } from "@/iron/use-stage";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  REST_NAMES,
  type Running,
  useRest,
  useSession,
} from "@/workout/session";
import { groupReactionsBySet, weekStrip } from "./logic";
import { useSelfRead } from "./use-self-read";

const AXIS = axisOf(BAR_ROT);
const LIFT_PX = 70;

/**
 * The gym floor. A bar waits in the rack with your heaviest set from last
 * time on it. Lift it off the hooks to start. The bell rings when friends
 * have rung it for you.
 */
export function HomeScreen({
  onStart,
  onReturn,
  parked,
}: {
  onStart: () => void;
  onReturn: () => void;
  /** The workout you stepped away from. It waits here in place of the empty bar. */
  parked: Running | null;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const [bells, setBells] = useState(false);
  const [rungAt, setRungAt] = useState<number | null>(null);
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const home = await readSelfHome(db, {
        ownerId: app.ownerId,
        nowMs,
        // Monday is at most six days back, so a week of days covers the strip.
        calendarDays: 7,
        recentWorkoutsLimit: 6,
        incomingReactionsLimit: 20,
      });
      const pegs = await readPegs(
        db,
        home.recentWorkouts.map((w) => w.id),
      );
      return { home, pegs };
    },
    [app.ownerId],
  );
  const { data, error, nowMs, refresh } = useSelfRead(
    read,
    "Couldn't load home",
  );
  const { rest } = useSession();
  const restNow = useRest(rest);

  const unit = app.weightUnit;
  const heaviest = useMemo(() => {
    const last = data?.home.recentWorkouts[0];
    const sets = last ? (data?.pegs[last.id] ?? []).flat() : [];
    return Math.max(0, ...sets.map((s) => s.weightG ?? 0));
  }, [data]);
  const rungFor = data ? groupReactionsBySet(data.home.incomingReactions) : [];

  const cy = height * 0.42;
  const size = Math.min(width * 0.33, height * 0.16);
  const nodes = useMemo((): NodeSpec[] => {
    if (!data) return [];
    const out: NodeSpec[] = [];
    if (parked) {
      out.push(
        ...displayNodes({
          equipment: parked.equipment,
          grams: parked.grams,
          unit,
          pos: [width * 0.4 + size * 0.4, cy, 0],
          size,
          id: "parked",
        }),
      );
    } else {
      const { plates } = loadBar(
        toUnit(heaviest, unit),
        unit === "kg" ? [20] : [45],
        unit,
      );
      out.push({
        id: "bar",
        model: { kind: "bar", label: unit === "kg" ? "20" : "45" },
        pos: [width * 0.4, cy, 0],
        rot: BAR_ROT,
        size,
        heft: 0.6,
        from: { pos: [width * 0.4, -300, 0] },
        exit: { pos: [width * 0.4, -300, 0], fade: 1 },
        shadow: { y: cy + size * 1.5, w: size * 1.7 },
      });
      let x = 0.012;
      plates.forEach((v, i) => {
        const spec = plateSpec(v, unit);
        out.push({
          id: `home-${i}`,
          parent: "bar",
          model: { kind: "plate", spec },
          pos: [x, 0, 0],
          from: { pos: [x + 3, 0, 0], fade: 0 },
          onSeat: () => Haptic.plateOn(0.3),
        });
        x += spec.t + 0.012;
      });
    }
    // Yours is off the hooks until you finish.
    if (!parked)
      out.push({
        id: "hook",
        model: { kind: "hook" },
        pos: [
          width * 0.4 - AXIS[0] * size * 0.75,
          cy - AXIS[1] * size * 0.75,
          -AXIS[2] * size * 0.75,
        ],
        rot: BAR_ROT,
        size: size * 0.86,
        from: { fade: 0 },
        exit: { fade: 0 },
      });
    if (rungFor.length > 0)
      out.push(
        prBell({
          id: "home-bell",
          pos: [width - 56, top + 14, 30],
          size: 52,
          rungAt,
        }),
      );
    return out;
  }, [
    data,
    parked,
    heaviest,
    unit,
    width,
    cy,
    size,
    top,
    rungAt,
    rungFor.length,
  ]);
  useStage(nodes);

  const go = () => {
    Haptic.lift(parked ? heft(parked.grams) : 0.7);
    if (parked) onReturn();
    else onStart();
  };
  // Whatever is standing here comes up with your thumb, plates and all.
  const loose = nodes.filter(
    (n) => !n.parent && n.id !== "hook" && n.id !== "home-bell",
  );
  const lift = usePan({
    axis: "y",
    onStart: () => Haptic.click(),
    onMove: ({ dy }) => {
      const by = Math.min(20, Math.max(-150, dy));
      for (const n of loose)
        stage.hold(n.id, { pos: [n.pos[0], n.pos[1] + by, n.pos[2] - by] });
    },
    onEnd: ({ dy, vy }, cancelled) => {
      for (const n of loose) stage.release(n.id);
      if (cancelled || (dy > -LIFT_PX && vy > -0.8)) return;
      go();
    },
  });
  // An empty workout has nothing to count yet.
  const left = parked?.total ? `${parked.done}/${parked.total}` : "";

  if (!data)
    return <Reading what="home" error={error} onRetry={() => void refresh()} />;
  const { home, pegs } = data;
  // Server time, the same clock core used for the streak and trained days.
  const serverNow = nowMs + home.serverClockOffsetMs;
  const days = weekStrip(home.trainedDays, serverNow);
  const trained = days.filter((d) => d.trained);
  const { currentStreakWeeks: streak, longestStreakWeeks: best } = home.streak;

  return (
    <View style={[styles.flex, { paddingTop: top + 6 }]}>
      <View style={styles.head}>
        <View
          accessible
          accessibilityLabel={`Weekly streak: ${countLabel(streak, "week")}. Best: ${countLabel(best, "week")}.`}
        >
          <Text style={styles.streak} maxFontSizeMultiplier={1.1}>
            {streak}
          </Text>
          <Text style={styles.muted}>
            {streak === 1 ? "week" : "weeks"}
            {best > streak ? ` / ${best}` : ""}
          </Text>
        </View>
        {rungFor.length > 0 && (
          <Pressable
            onPress={() => {
              Haptic.bell();
              setRungAt(Date.now());
              setBells(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Your bell was rung for ${countLabel(rungFor.length, "PR")}`}
            style={styles.bell}
          >
            <Text style={styles.bellCount}>{rungFor.length}</Text>
          </Pressable>
        )}
      </View>
      <View style={styles.week}>
        <Pucks
          days={days.map((d) => ({
            key: d.date,
            letter: d.letter,
            on: d.trained,
            today: d.isToday,
          }))}
          label={`Trained ${countLabel(trained.length, "day")} this week${trained.length > 0 ? `: ${trained.map((d) => d.name).join(", ")}` : ""}`}
        />
      </View>

      <View {...lift} style={styles.flex}>
        <Pressable
          style={styles.lift}
          onPress={() => {
            for (const n of loose) stage.push(n.id, { pos: [0, -900, 200] });
            go();
          }}
          accessibilityRole="button"
          accessibilityLabel={
            parked
              ? `Back to your workout. ${parked.exercise}${left ? `, ${left} sets` : ""}${restNow ? `, ${REST_NAMES[restNow.phase]} ${restNow.label}` : ""}`
              : "Start empty workout"
          }
        >
          <View style={styles.flex} />
          {parked ? (
            <View style={styles.parked}>
              <View style={styles.flex}>
                <Text style={styles.muted} numberOfLines={1}>
                  {parked.exercise}
                </Text>
                {left !== "" && (
                  <Text style={styles.parkedLoad} numberOfLines={1}>
                    {bare(parked.grams, unit)}×{parked.reps}
                  </Text>
                )}
              </View>
              <View style={styles.cue}>
                <Glyph name="up" size={34} color={c.text} weight={3.2} />
                <Text
                  style={[
                    styles.parkedTime,
                    restNow && restNow.phase !== "resting" && styles.ready,
                  ]}
                >
                  {restNow?.label ?? left}
                </Text>
              </View>
            </View>
          ) : (
            <>
              <View style={styles.cue}>
                <Glyph name="up" size={34} color={c.text} weight={3.2} />
                <Text style={styles.cueText}>Lift</Text>
              </View>
              {heaviest > 0 && (
                <Text style={styles.last}>{bare(heaviest, unit)}</Text>
              )}
            </>
          )}
        </Pressable>
      </View>

      <View style={styles.doors}>
        <Pad
          style={styles.flex}
          glyph="rack"
          label="Routines"
          onPress={() => router.push("/routines" as Href)}
        />
        <IconButton
          glyph="dumbbell"
          label="Exercises"
          size={30}
          onPress={() => router.push("/exercises")}
        />
        <IconButton
          glyph="history"
          label="History"
          size={30}
          onPress={() => router.push("/history")}
        />
      </View>
      {home.recentWorkouts.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.floor}
          contentContainerStyle={styles.piles}
        >
          {home.recentWorkouts.map((w) => {
            const when = whenLabel(Date.parse(w.startedAt), serverNow);
            const title = w.title.trim() || "Workout";
            return (
              <Pressable
                key={w.id}
                onPress={() =>
                  router.push({
                    pathname: "/history/[id]",
                    params: { id: w.id },
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`${title}, ${when ?? ""}, ${countLabel(w.totalSets, "set")}${w.prCount > 0 ? `, ${countLabel(w.prCount, "PR")}` : ""}`}
                style={({ pressed }) => pressed && styles.sunk}
              >
                <Pegs pegs={pegs[w.id] ?? []} height={64} unit={unit} />
                <Text style={styles.pileTitle} numberOfLines={1}>
                  {title}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <Sheet visible={bells} onClose={() => setBells(false)}>
        {rungFor.map(({ setId, first, names }) => (
          <Pressable
            key={setId}
            onPress={() => {
              setBells(false);
              router.push({
                pathname: "/history/[id]",
                params: { id: first.workoutId },
              });
            }}
            accessibilityRole="button"
            accessibilityLabel={`${namesLabel(names)} rang the bell for your ${[
              first.exerciseName ?? "lift",
              first.weightG !== null && formatWeight(first.weightG, unit),
              first.reps !== null && countLabel(first.reps, "rep"),
            ]
              .filter(Boolean)
              .join(", ")}`}
            style={styles.rung}
          >
            <Glyph name="bell" size={28} color={c.brass} />
            <View style={styles.flex}>
              <Text style={styles.rungWho} numberOfLines={1}>
                {namesLabel(names)}
              </Text>
              <Text style={styles.muted} numberOfLines={1}>
                {first.exerciseName ?? "Unknown exercise"}
              </Text>
            </View>
            <Text style={styles.rungValue}>
              {first.weightG !== null ? bare(first.weightG, unit) : ""}
              {first.reps !== null ? `×${first.reps}` : ""}
            </Text>
          </Pressable>
        ))}
      </Sheet>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  head: { flexDirection: "row", paddingHorizontal: 20 },
  streak: { fontSize: 104, lineHeight: 100, fontWeight: "800" },
  muted: { fontSize: 19, color: c.muted },
  bell: {
    marginLeft: "auto",
    width: 112,
    height: 92,
    marginRight: -8,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  bellCount: { fontSize: 26, fontWeight: "800", color: c.brass },
  week: { paddingHorizontal: 20, paddingTop: 14 },
  lift: { flex: 1, padding: 20 },
  cue: { alignSelf: "flex-end", alignItems: "center", marginRight: 4 },
  parked: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
  parkedLoad: { fontSize: 44, lineHeight: 46, fontWeight: "800" },
  parkedTime: { fontSize: 44, lineHeight: 46, fontWeight: "800" },
  /** Rest is up: the digits flip over. */
  ready: {
    color: c.onPrimary,
    backgroundColor: c.primary,
    borderRadius: 8,
    paddingHorizontal: 10,
    overflow: "hidden",
  },
  cueText: { fontSize: 30, fontWeight: "800" },
  last: {
    position: "absolute",
    left: 20,
    bottom: 18,
    fontSize: 30,
    color: c.muted,
  },
  doors: { flexDirection: "row", gap: 6, paddingHorizontal: 20 },
  floor: { flexGrow: 0, marginTop: 14 },
  piles: { paddingHorizontal: 20, gap: 26 },
  pileTitle: { fontSize: 17, color: c.muted, marginTop: 4, maxWidth: 120 },
  sunk: { opacity: 0.7 },
  rung: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 14 },
  rungWho: { fontSize: 22, fontWeight: "800" },
  rungValue: { fontSize: 26, fontWeight: "800" },
}));
