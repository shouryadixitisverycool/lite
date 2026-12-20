import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { SectionList, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Text, themedStyles } from "@/ui/theme";
import { HistoryItem } from "@/workout/history-item";
import { type HistoryRow, readHistory } from "@/workout/read-history";
import { groupByWeek } from "@/workout/summary-logic";

/** Every finished workout, newest first, grouped by week (spec, "History"). A row opens its summary. */
export default function HistoryScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useFocusEffect(
    useCallback(() => {
      void app.store.read((db) => readHistory(db, app.ownerId)).then(setRows);
    }, [app]),
  );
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
          renderItem={({ item, index }) => (
            <HistoryItem
              item={item}
              unit={app.weightUnit}
              divider={index > 0}
            />
          )}
        />
      )}
    </>
  );
}

const useStyles = themedStyles(() => ({
  empty: { padding: 16 },
  grow: { flex: 1, minWidth: 0 },
  section: {
    flexDirection: "row",
    alignItems: "baseline",
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 8,
  },
}));
