// D: A, and this week as a list. What you did since Monday and what's still
// planned, each with a small picture of the muscles it works.
import type { SelfWorkoutSummary } from "@lite/core";
import { useRouter } from "expo-router";
import { Image, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { WorkoutSummaryRow } from "@/history/components";
import { readable } from "@/ui/color-math";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { useOpenWorkout } from "@/workout/active-workout";
import { TodayFirst } from "./a";
import { Head } from "./parts";
import { useStill } from "./stills";
import { Tick } from "./strip";
import { type WeekList, type WeekRow, weekList } from "./week-list";

/** Enough to say what came before, since "All workouts" has the rest. */
const EARLIER = 2;
const PICTURE = 64;

export default function HomeD() {
  return (
    <TodayFirst
      under={(data, days) => <ThisWeek {...weekList(data, days)} />}
      last={(data, days, nowMs) => (
        <Earlier workouts={weekList(data, days).earlier} nowMs={nowMs} />
      )}
    />
  );
}

function ThisWeek({ rows, done, of }: WeekList) {
  const styles = useStyles();
  const large = useLargeText();
  if (rows.length === 0) return null;
  return (
    <View style={styles.section}>
      <View style={[styles.head, large && styles.headLarge]}>
        <Text role="heading" accessibilityRole="header">
          This week
        </Text>
        <Text style={styles.count}>
          {of === null ? `${done} complete` : `${done} of ${of} complete`}
        </Text>
      </View>
      {rows.map((r) => (
        <Row key={r.key} row={r} />
      ))}
    </View>
  );
}

/** What Recent is in A, without the workouts that "This week" already has. */
function Earlier({
  workouts,
  nowMs,
}: {
  workouts: readonly SelfWorkoutSummary[];
  nowMs: number;
}) {
  const styles = useStyles();
  const router = useRouter();
  const { weightUnit } = useAppStore();
  return (
    <View style={styles.section}>
      <Head
        title={workouts.length > 0 ? "Earlier" : ""}
        action="All workouts"
        onAction={() => router.push("/history")}
      />
      {workouts.slice(0, EARLIER).map((w, i) => (
        <WorkoutSummaryRow
          key={w.id}
          workout={w}
          unit={weightUnit}
          maxExercises={2}
          divider={i > 0}
          nowMs={nowMs}
          onPress={() =>
            router.push({ pathname: "/history/[id]", params: { id: w.id } })
          }
        />
      ))}
    </View>
  );
}

function Row({ row }: { row: WeekRow }) {
  const styles = useStyles();
  const router = useRouter();
  const openWorkout = useOpenWorkout();
  const large = useLargeText();
  const { weightUnit } = useAppStore();
  const { uri, failed } = useStill(row.show, row.muscles, weightUnit);
  const { id, kind } = row;
  const line = [
    kind === "running" ? "Training now" : row.day,
    `${row.lifts} ${row.lifts === 1 ? "lift" : "lifts"}`,
  ].join(", ");
  return (
    <Pressable
      feedback="dim"
      style={styles.row}
      onPress={() => {
        if (kind === "running") openWorkout();
        else if (kind === "done")
          router.push({ pathname: "/history/[id]", params: { id } });
        else router.push({ pathname: "/routines/edit", params: { id } });
      }}
      accessibilityRole="button"
      accessibilityLabel={[
        row.name,
        line,
        kind === "done" && "done",
        kind === "planned" && "planned",
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={
        kind === "planned" ? "Opens the routine" : "Opens the workout"
      }
    >
      <View style={styles.picture}>
        {uri ? (
          <Image source={{ uri }} style={styles.image} />
        ) : (
          failed && <Icon name="fitness_center" color="muted" />
        )}
      </View>
      <View style={styles.words}>
        <Text style={styles.name}>{row.name}</Text>
        <Text role="small">{line}</Text>
      </View>
      {kind === "done" && <Tick size={24} on="page" />}
      {/* Large words need its room more. */}
      {!large && <Icon name="chevron_right" color="muted" />}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  section: { paddingHorizontal: 16, marginTop: 24 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    minHeight: 48,
  },
  headLarge: { flexWrap: "wrap" },
  count: {
    fontWeight: "600",
    color: readable(c.accent, [c.background], 4.5),
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: PICTURE + 12,
    paddingVertical: 6,
  },
  picture: {
    width: PICTURE,
    height: PICTURE,
    alignItems: "center",
    justifyContent: "center",
  },
  image: { width: PICTURE, height: PICTURE },
  words: { flex: 1 },
  name: { fontWeight: "600" },
}));
