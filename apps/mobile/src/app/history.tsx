import { gramsToUnit } from "@lite/core";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, SectionList, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Text, themedStyles } from "@/ui/theme";
import { PrMark } from "@/workout/pr-mark";
import { type HistoryRow, readHistory } from "@/workout/read-history";
import {
  groupByWeek,
  minutesBetween,
  shortDay,
  thousands,
} from "@/workout/summary-logic";

/** Every finished workout, newest first, grouped by week (spec, "History"). A row opens its summary. */
export default function HistoryScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useFocusEffect(
    useCallback(() => {
      void app.store.read((db) => readHistory(db, app.ownerId)).then(setRows);
    }, [app]),
  );
  const unit = app.weightUnit;
  return (
    <>
      <Stack.Screen options={{ title: "Workouts" }} />
      {rows?.length === 0 && <Text style={styles.empty}>No workouts yet</Text>}
      {rows && rows.length > 0 && (
        <SectionList
          sections={groupByWeek(rows, Date.now())}
          keyExtractor={(r) => r.id}
          stickySectionHeadersEnabled={false}
          renderSectionHeader={({ section }) => (
            <View style={styles.section}>
              <Text role="heading" style={styles.grow}>
                {section.title}
              </Text>
              <Text role="small">
                {section.data.length}{" "}
                {section.data.length === 1 ? "workout" : "workouts"}
              </Text>
            </View>
          )}
          renderItem={({ item, index }) => {
            const meta = `${item.sets} ${item.sets === 1 ? "set" : "sets"}, ${minutesBetween(item.startedAtMs, item.finishedAtMs)} min, ${thousands(gramsToUnit(item.volumeG, unit))} ${unit}`;
            const day = new Date(item.startedAtMs).getDate();
            return (
              <Pressable
                onPress={() =>
                  router.push({
                    pathname: "/summary/[id]",
                    params: { id: item.id },
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`${item.title}, ${shortDay(item.startedAtMs)} ${day}, ${meta}${item.hasPr ? ", new best" : ""}`}
                style={({ pressed }) => [
                  styles.item,
                  index > 0 && styles.divider,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.date}>
                  <Text role="date">{day}</Text>
                  <Text role="minimum">{shortDay(item.startedAtMs)}</Text>
                </View>
                <View style={styles.grow}>
                  <Text style={styles.strong}>{item.title}</Text>
                  <Text role="small">{meta}</Text>
                </View>
                {item.hasPr && <PrMark />}
              </Pressable>
            );
          }}
        />
      )}
    </>
  );
}

const useStyles = themedStyles((c) => ({
  empty: { padding: 16 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
  section: {
    flexDirection: "row",
    alignItems: "baseline",
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 8,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 48,
  },
  divider: { borderTopWidth: 1, borderColor: c.line },
  date: { width: 40, alignItems: "center" },
}));
