import {
  readSelfWorkouts,
  type SelfWorkoutCursor,
  type SelfWorkoutSummary,
} from "@lite/core";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import { WorkoutSummaryRow } from "@/history/components";
import { groupByMonth } from "@/history/logic";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Button } from "@/ui/button";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE_SIZE = 20;

interface Loaded {
  workouts: SelfWorkoutSummary[];
  nextCursor: SelfWorkoutCursor | null;
}

type Row =
  | { kind: "month"; key: string; title: string }
  | {
      kind: "workout";
      key: string;
      workout: SelfWorkoutSummary;
      first: boolean;
    };

/** Every finished workout with a logged set, newest first, a page at a time. */
export default function HistoryScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const [data, setData] = useState<Loaded | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  // Every read takes a ticket. A page that lands after a newer read is dropped,
  // so a load-more can't append to a list a refresh just replaced.
  const ticket = useRef(0);
  const loadedCount = useRef(0);
  const mounted = useRef(true);
  const failing = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fail = useCallback((e: unknown) => {
    if (!mounted.current || failing.current) return;
    failing.current = true;
    Alert.alert("Couldn't load history", String(e));
  }, []);

  // Re-reads from the top, keeping as many rows as are already loaded.
  const refresh = useCallback(() => {
    const mine = ++ticket.current;
    const limit = Math.max(PAGE_SIZE, loadedCount.current);
    return app.store
      .read((db) => readSelfWorkouts(db, { ownerId: app.ownerId, limit }))
      .then((page) => {
        if (!mounted.current || mine !== ticket.current) return;
        failing.current = false;
        loadedCount.current = page.workouts.length;
        setData({
          workouts: page.workouts,
          nextCursor: page.nextCursor,
        });
      }, fail);
  }, [app, fail]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      return app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      });
    }, [app, refresh]),
  );

  const loadMore = () => {
    const cursor = data?.nextCursor;
    if (!cursor || loadingMore) return;
    const mine = ++ticket.current;
    setLoadingMore(true);
    void app.store
      .read((db) =>
        readSelfWorkouts(db, {
          ownerId: app.ownerId,
          limit: PAGE_SIZE,
          cursor,
        }),
      )
      .then((page) => {
        if (!mounted.current || mine !== ticket.current) return;
        setData((prev) => {
          if (!prev) return prev;
          const seen = new Set(prev.workouts.map((w) => w.id));
          const workouts = [
            ...prev.workouts,
            ...page.workouts.filter((w) => !seen.has(w.id)),
          ];
          loadedCount.current = workouts.length;
          return { ...prev, workouts, nextCursor: page.nextCursor };
        });
      }, fail)
      .finally(() => {
        if (mounted.current) setLoadingMore(false);
      });
  };

  const header = <Stack.Screen options={{ title: "Workouts" }} />;
  if (!data) return header;

  // A workout finished with nothing logged says nothing here, as on home's Recent.
  const shown = data.workouts.filter((w) => w.totalSets > 0);
  const rows: Row[] = groupByMonth(shown, (w) =>
    Date.parse(w.startedAt),
  ).flatMap((section) => [
    {
      kind: "month" as const,
      key: `month-${section.title}`,
      title: section.title,
    },
    ...section.items.map((w, i) => ({
      kind: "workout" as const,
      key: w.id,
      workout: w,
      first: i === 0,
    })),
  ]);

  return (
    <>
      {header}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={styles.screen}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text role="small">No workouts yet</Text>
            <View style={styles.emptyAction}>
              <Button
                label="Back to home"
                kind="primary"
                onPress={() => router.dismissTo("/")}
              />
            </View>
          </View>
        }
        ListFooterComponent={
          shown.length === 0 &&
          !data.nextCursor ? undefined : data.nextCursor ? (
            <View style={styles.footer}>
              {loadingMore ? (
                <ActivityIndicator color={c.primary} />
              ) : (
                <Button label="Load more" kind="plain" onPress={loadMore} />
              )}
            </View>
          ) : (
            <Text role="small" style={styles.end}>
              {countLabel(shown.length, "workout")}. That's all of them.
            </Text>
          )
        }
        renderItem={({ item }) =>
          item.kind === "month" ? (
            <Text
              role="heading"
              style={styles.month}
              accessibilityRole="header"
            >
              {item.title}
            </Text>
          ) : (
            <WorkoutSummaryRow
              workout={item.workout}
              unit={app.weightUnit}
              divider={!item.first}
              onPress={() =>
                router.push({
                  pathname: "/history/[id]",
                  params: { id: item.workout.id },
                })
              }
            />
          )
        }
      />
    </>
  );
}

const useStyles = themedStyles(() => ({
  screen: { paddingHorizontal: 16, paddingBottom: 40 },
  month: { marginTop: 20, marginBottom: 2 },
  empty: { alignItems: "flex-start", gap: 16, paddingVertical: 24 },
  emptyAction: { alignSelf: "stretch" },
  footer: { paddingVertical: 12, alignItems: "center" },
  end: { textAlign: "center", paddingVertical: 16 },
}));
