import { useRouter } from "expo-router";
import { Image, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useStill } from "@/stage/stills";
import { readable } from "@/ui/color-math";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { useOpenWorkout } from "@/workout/active-workout";
import type { Week, WeekRow } from "./week";
import { Tick } from "./week-strip";

const PICTURE = 64;

/** What you did since Monday and what's still planned, each with the muscles it works. */
export function ThisWeek({ rows, done, of }: Week) {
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

function Row({ row }: { row: WeekRow }) {
  const styles = useStyles();
  const router = useRouter();
  const openWorkout = useOpenWorkout();
  const large = useLargeText();
  const { weightUnit } = useAppStore();
  const { uri, failed } = useStill(row.show, row.muscles, weightUnit);
  const { id, kind } = row;
  const line = [
    kind === "running" ? "Training now" : row.day.name,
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
